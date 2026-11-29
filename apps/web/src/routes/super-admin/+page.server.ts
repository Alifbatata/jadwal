// L'espace du super-admin : créer et suspendre des organisations, inviter leur personne
// responsable, entrer dans l'espace d'une organisation avec tous les pouvoirs, produire un lien de
// connexion de secours. jadwal est gratuit : il n'y a plus de plan à choisir, et c'est le super-admin
// qui donne l'accès (étape 22, ADR 0049) : les demandes d'accès s'affichent en tête, et il les accepte
// en créant l'organisation, ou les refuse.
//
// Depuis l'étape 4, il n'y a plus de fenêtre d'accès à ouvrir : il lit et écrit partout, à tout
// moment (ADR 0025). Ce que cela coûte est écrit dans `docs/SECURITE.md`, et ce que les
// organisations en savent dans `docs/CONDITIONS.md`.
//
// Deux garde-fous demeurent, et ils ne sont pas cosmétiques : aucun pouvoir sans session ouverte
// par passkey, et une organisation à la fois — celle de la session, rappelée par une bannière.
//
// Les actions rendent le nom d'une erreur, jamais sa phrase : la page l'écrit dans la langue de
// l'espace (`i18n/super-admin.ts`, étape 18).
//
// Depuis l'étape 25 (chantier E, addendum de l'ADR 0056), quand le direct est réglé sur l'instance,
// la console fixe aussi les langues du direct qu'une organisation neuve reçoit : la ligne unique de
// `instance_setting`, que la base fait signer du super-admin (migrations 0088 et 0089).

import { fail, redirect } from '@sveltejs/kit';
import { newId, setOrgContext, sql, withOrg } from '@jadwal/db';
import { isLangue, type Langue } from '#lib/i18n.js';
import {
	pendingAccessRequest,
	pendingAccessRequests,
	resolveAccessRequest
} from '#lib/server/access-requests.js';
import { auth, captureMagicLink } from '#lib/server/auth.js';
import { chooseOrganisation, recordAdminAccess } from '#lib/server/context.js';
import { superAdminDatabase } from '#lib/server/database.js';
import { mustBeSuperAdmin, mustHaveLive } from '#lib/server/guard.js';
import { createInvitation, INVITATION_DAYS } from '#lib/server/invitations.js';
import {
	broadcastLanguages,
	keptLiveLanguages,
	liveSettings,
	sameLanguages
} from '#lib/server/live.js';
import { createMailer } from '#lib/server/mail/index.js';
import { invitationEmail } from '#lib/server/mail/messages.js';
import { hasNoLetter, isPublicAddress, proposePublicAddress } from './public-address.js';
import { DEFAULT_TIME_ZONE, isOfferedTimeZone, timeZoneChoices } from './time-zones.server.js';
import type { Actions, PageServerLoad } from './$types.js';

const STATUTS = ['active', 'suspended'] as const;
const ADRESSE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * Un identifiant d'organisation. Autre chose n'atteint pas la base, qui le refuserait en erreur du
 * serveur : c'est une organisation inconnue, et l'écran le dit comme tel.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** La demande d'accès n'attend plus : la transaction qui l'acceptait est annulée. */
class RequestGone extends Error {}

function rows<T>(result: unknown): T[] {
	if (Array.isArray(result)) return result as T[];
	const inner = (result as { rows?: unknown[] }).rows;
	return Array.isArray(inner) ? (inner as T[]) : [];
}

/** Le code SQLSTATE d'une erreur du pilote, lu dans la cause comme ailleurs dans le dépôt. */
function codeSql(error: unknown): string | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string') return code;
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}

/**
 * Vrai quand une organisation porte déjà cette adresse. La base reste juge à la création
 * (`organization_slug_uq`) : ceci ne sert qu'à le dire avant de faire confirmer une adresse.
 */
async function addressTaken(slug: string): Promise<boolean> {
	const found = rows<{ one: number }>(
		await superAdminDatabase().execute(
			sql`select 1 as "one" from "organization" where "slug" = ${slug} limit 1`
		)
	);
	return found.length > 0;
}

/**
 * La langue du courriel d'invitation : celle que le formulaire envoie, sinon celle de l'écran. Elle
 * vient de la personne qui invite, jamais d'un compte lu par l'adresse invitée (ADR 0017).
 */
function emailLanguage(form: FormData, screen: Langue | undefined): Langue {
	const chosen = String(form.get('emailLanguage') ?? '');
	return isLangue(chosen) ? chosen : (screen ?? 'fr');
}

/** Les langues du direct qu'une organisation neuve reçoit, lues dans la ligne de l'instance. */
async function instanceLiveLanguages(): Promise<string[]> {
	const [ligne] = rows<{ live_language: string[] }>(
		await superAdminDatabase().execute(sql`select "live_language" from "instance_setting"`)
	);
	if (!ligne) throw new Error('instance_setting : la ligne de l’instance manque');
	return ligne.live_language;
}

/**
 * Le début de l'adresse d'une page publique, tel que l'écran l'écrit : l'hôte de l'origine publique
 * du service (`ORIGIN`, que l'adaptateur donne à `event.url`), sans le protocole, puis `/m/`.
 */
function publicPrefix(url: URL): string {
	return `${url.host}/m/`;
}

export const load: PageServerLoad = async (event) => {
	mustBeSuperAdmin(event);
	const live = liveSettings();
	// « Créer l'organisation », sur une demande, est un lien vers cette page : la demande remplit le
	// formulaire de création. Une demande qui n'attend plus le dit, et le formulaire reste vide.
	const asked = event.url.searchParams.get('demande');
	const fromRequest =
		asked !== null && UUID.test(asked)
			? await pendingAccessRequest(asked, DEFAULT_TIME_ZONE)
			: null;
	return {
		accessRequests: await pendingAccessRequests(DEFAULT_TIME_ZONE),
		fromRequest,
		requestGone: asked !== null && fromRequest === null,
		organisations: rows<{
			id: string;
			slug: string;
			name: string;
			status: string;
		}>(
			await superAdminDatabase().execute(sql`
				select "id", "slug", "name", "status" from "organization" order by "name"
			`)
		),
		statuts: STATUTS,
		timeZones: timeZoneChoices(),
		defaultTimeZone: DEFAULT_TIME_ZONE,
		publicPrefix: publicPrefix(event.url),
		invitationDays: INVITATION_DAYS,
		// Les langues par défaut du direct, quand il est réglé ici : celles que le relais sert, et
		// parmi elles, celles de l'instance. Sans direct, la section n'existe pas.
		direct: live
			? {
					offertes: live.languages,
					choisies: broadcastLanguages(await instanceLiveLanguages(), live.languages)
				}
			: null
	};
};

export const actions: Actions = {
	/**
	 * Créer une organisation, et, si son adresse est saisie, inviter sa personne responsable dans le
	 * même geste (étape 22). Le nom de l'action date d'avant l'étape 18, où l'écran disait « ouvrir ».
	 */
	ouvrir: async (event) => {
		const person = mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const name = String(form.get('name') ?? '').trim();
		const written = String(form.get('slug') ?? '').trim();
		const timeZone = String(form.get('timeZone') ?? '').trim();
		// Facultative : vide, l'organisation est créée seule, et sa personne responsable s'invite plus
		// tard depuis la liste.
		const managerEmail = String(form.get('managerEmail') ?? '').trim();
		const language = emailLanguage(form, event.locals.langue);
		// La demande d'accès à laquelle la création répond, s'il y en a une : la création la marque
		// acceptée, dans la même transaction.
		const accessRequestId = String(form.get('accessRequestId') ?? '').trim();
		// Ce que la personne a saisi revient dans le formulaire, pour qu'une erreur ne l'efface pas.
		const values = { name, slug: written, timeZone, managerEmail, language, accessRequestId };
		// Sans le lien à la demande : un nouvel envoi crée l'organisation seule.
		const unlinked = { ...values, accessRequestId: '' };
		if (accessRequestId !== '' && !UUID.test(accessRequestId)) {
			return fail(409, { error: 'requestGone' as const, values: unlinked });
		}
		if (name.length === 0) return fail(400, { error: 'nameRequired' as const, values });
		if (managerEmail !== '' && !ADRESSE.test(managerEmail)) {
			return fail(400, { error: 'invalidManagerEmail' as const, values });
		}
		// Sans JavaScript, le champ arrive vide : le serveur propose l'adresse comme l'écran l'aurait
		// fait pendant la frappe. Une adresse écrite, elle, est gardée telle quelle et vérifiée.
		const slug = written || proposePublicAddress(name);
		if (slug === '') return fail(400, { error: 'noAddressFromName' as const, values });
		// Une adresse faite de chiffres seuls, la base la refuse aussi (migration 0074) : l'écran la
		// refuse d'abord, et dit pourquoi.
		if (hasNoLetter(slug)) return fail(400, { error: 'addressWithoutLetter' as const, values });
		if (!isPublicAddress(slug)) return fail(400, { error: 'invalidAddress' as const, values });
		if (!isOfferedTimeZone(timeZone)) {
			return fail(400, { error: 'unknownTimeZone' as const, values });
		}
		if (written === '') {
			// Personne n'a vu l'adresse proposée, et elle ne se change plus une fois l'organisation
			// créée : rien n'est créé. L'écran la montre en entier, dans un champ où on la confirme ou la
			// change (étape 19, D6). Déjà prise, elle est dite tout de suite, et revient dans le champ.
			if (await addressTaken(slug)) {
				return fail(400, { error: 'addressTaken' as const, values: { ...values, slug } });
			}
			return {
				toConfirm: {
					name,
					slug,
					timeZone,
					managerEmail,
					language,
					accessRequestId,
					address: `${publicPrefix(event.url)}${slug}`
				},
				values
			};
		}
		// L'organisation et l'invitation dans une seule transaction : une organisation qui ne se crée
		// pas n'invite personne, et une invitation qui échoue ne laisse pas d'organisation créée sans
		// elle. Le contexte est celui de l'organisation nouvelle, avec la personne du super-admin : la
		// base ne laisse inscrire l'invitation et l'entrée du journal que là (migrations 0033 et 0071),
		// et le journal la signe de son identité (ADR 0025).
		//
		// Une demande d'accès est acceptée dans la même transaction, et d'abord : sans organisation en
		// contexte, seule façon de la voir (migration 0080). Une demande qui n'attend plus annule tout.
		const organizationId = newId();
		try {
			await superAdminDatabase().transaction(async (tx) => {
				if (accessRequestId !== '') {
					if ((await resolveAccessRequest(tx, accessRequestId, 'accepted')) === null) {
						throw new RequestGone();
					}
				}
				await setOrgContext(tx, { organizationId, userId: person.userId });
				// Les langues du direct sont celles de l'instance au moment de la création, lues dans la
				// même transaction ; l'écoute, elle, reste à proposer (addendum de l'ADR 0056).
				await tx.execute(sql`
					insert into "organization" ("id", "slug", "name", "time_zone", "default_language",
						"enabled_language", "live_language")
					values (${organizationId}, ${slug}, ${name}, ${timeZone}, 'fr', array['fr'],
						(select "live_language" from "instance_setting"))
				`);
				if (managerEmail === '') return;
				await createInvitation(tx, {
					organizationId,
					actorId: person.userId,
					email: managerEmail,
					role: 'org_admin'
				});
			});
		} catch (cause) {
			// Refusée dans un autre onglet, ou partie à la purge : rien n'est créé, et le formulaire
			// revient rempli, sans le lien à la demande.
			if (cause instanceof RequestGone) {
				return fail(409, { error: 'requestGone' as const, values: unlinked });
			}
			// L'adresse est unique dans la base (`organization_slug_uq`) : une adresse déjà prise se dit,
			// au lieu de finir en erreur du serveur.
			if (codeSql(cause) === '23505') {
				return fail(400, { error: 'addressTaken' as const, values });
			}
			throw cause;
		}
		// Le courriel part après la transaction : une organisation qui n'a pas été créée n'invite
		// personne.
		if (managerEmail !== '') {
			await createMailer().send(invitationEmail(managerEmail, name, event.url.origin, language));
		}
		return {
			created: {
				name,
				address: `${publicPrefix(event.url)}${slug}`,
				invited: managerEmail === '' ? null : managerEmail,
				requestAccepted: accessRequestId !== ''
			}
		};
	},

	/**
	 * Refuser une demande d'accès (étape 22). Aucun courriel ne part : le formulaire public ne doit
	 * pas servir à écrire à n'importe qui, et une réponse négative en serait un. La demande reste en
	 * base, refusée, quatre-vingt-dix jours, puis la purge l'emporte (migration 0079).
	 */
	refuser: async (event) => {
		mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const accessRequestId = String(form.get('accessRequestId') ?? '');
		// Un identifiant illisible est une demande qui n'existe pas : elle n'attend rien.
		if (!UUID.test(accessRequestId)) return fail(404, { error: 'requestGone' as const });
		const organisation = await superAdminDatabase().transaction((tx) =>
			resolveAccessRequest(tx, accessRequestId, 'refused')
		);
		if (organisation === null) return fail(404, { error: 'requestGone' as const });
		return { refused: organisation };
	},

	/**
	 * Inviter la personne responsable d'une organisation de la liste, sans entrer dans son espace
	 * (étape 22). Le rôle est toujours `org_admin` : la personne responsable invite ensuite qui elle
	 * veut depuis Membres. La session ne change pas d'organisation : l'invitation s'inscrit dans une
	 * transaction posée sur celle du formulaire, à laquelle la base la borne. La réponse ne dépend
	 * jamais de l'existence d'un compte pour l'adresse (ADR 0017).
	 */
	inviter: async (event) => {
		const person = mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const organizationId = String(form.get('organizationId') ?? '');
		const email = String(form.get('email') ?? '').trim();
		const language = emailLanguage(form, event.locals.langue);
		// Ce qui a été saisi revient au formulaire de cette organisation.
		const invite = { organizationId, email, language };
		if (!UUID.test(organizationId)) {
			return fail(404, { error: 'unknownOrganisation' as const, invite });
		}
		if (!ADRESSE.test(email)) return fail(400, { error: 'invalidManagerEmail' as const, invite });
		const organisation = await withOrg(
			superAdminDatabase(),
			{ organizationId, userId: person.userId },
			async (tx) => {
				const [found] = rows<{ name: string }>(
					await tx.execute(
						sql`select "name" from "organization" where "id" = (select jadwal.current_org_id())`
					)
				);
				if (!found) return null;
				await createInvitation(tx, {
					organizationId,
					actorId: person.userId,
					email,
					role: 'org_admin'
				});
				return found.name;
			}
		);
		if (organisation === null) {
			return fail(404, { error: 'unknownOrganisation' as const, invite });
		}
		await createMailer().send(invitationEmail(email, organisation, event.url.origin, language));
		return { invited: { name: organisation, email } };
	},

	statut: async (event) => {
		mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const organizationId = String(form.get('organizationId') ?? '');
		const status = String(form.get('status') ?? '');
		if (!(STATUTS as readonly string[]).includes(status)) {
			return fail(400, { error: 'unknownStatus' as const });
		}
		if (!UUID.test(organizationId)) return fail(404, { error: 'unknownOrganisation' as const });
		const touched = rows<{ name: string }>(
			await superAdminDatabase().execute(
				sql`update "organization" set "status" = ${status}, "updated_at" = now()
					where "id" = ${organizationId} returning "name"`
			)
		);
		if (touched.length === 0) return fail(404, { error: 'unknownOrganisation' as const });
		return { statusSaved: touched[0]?.name ?? '' };
	},

	/**
	 * Les langues du direct d'une organisation neuve (addendum de l'ADR 0056). Au moins une, parmi
	 * celles que le relais sert : l'écran ne propose qu'elles. Celles du défaut que le relais ne sert
	 * pas restent (`keptLiveLanguages`, comme dans les Réglages). Les organisations qui existent
	 * gardent les leurs. L'écriture se fait sans organisation en contexte, la personne du super-admin
	 * posée : la base exige les deux, et l'heure de la transaction (migration 0088). Le crochet inscrit
	 * la requête au registre, comme toutes les siennes. Un choix inchangé n'écrit rien.
	 */
	languesDirect: async (event) => {
		const live = mustHaveLive();
		const person = mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const cochees = form.getAll('liveLanguages').map(String);
		if (cochees.length === 0) return fail(400, { error: 'noLiveLanguage' as const });
		if (cochees.some((langue) => !live.languages.includes(langue))) {
			return fail(400, { error: 'unknownLiveLanguage' as const });
		}
		await superAdminDatabase().transaction(async (tx) => {
			await tx.execute(sql`select set_config('jadwal.org_id', '', true)`);
			await tx.execute(sql`select set_config('jadwal.user_id', ${person.userId}, true)`);
			const [ligne] = rows<{ live_language: string[] }>(
				await tx.execute(sql`select "live_language" from "instance_setting" for update`)
			);
			if (!ligne) throw new Error('instance_setting : la ligne de l’instance manque');
			const apres = keptLiveLanguages(cochees, ligne.live_language, live.languages);
			if (sameLanguages(ligne.live_language, apres)) return;
			await tx.execute(sql`
				update "instance_setting"
				set "live_language" = ${`{${apres.join(',')}}`}::text[], "updated_at" = now(),
					"updated_by" = ${person.userId}
			`);
		});
		return { liveDefaultsSaved: true };
	},

	/** Entrer dans l'espace d'une organisation. Le contexte est posé sur la session, jamais sur l'URL. */
	entrer: async (event) => {
		const person = mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const organizationId = String(form.get('organizationId') ?? '');
		// Un identifiant illisible rend `false` comme une organisation inconnue : la garde est dans
		// `chooseOrganisation`, commune à cet écran et au choix des membres.
		if (!(await chooseOrganisation(person, organizationId))) {
			return fail(404, { error: 'unknownOrganisation' as const });
		}
		redirect(303, '/');
	},

	/**
	 * Lien de connexion de secours : le service doit rester utilisable même si le courriel tombe
	 * entièrement (ADR 0024). Le lien a la même durée de vie et le même usage unique qu'un lien
	 * envoyé ; il s'affiche à l'écran et se transmet par un autre canal. Il ouvre une session par
	 * lien magique, donc sans aucun pouvoir de super-admin (ADR 0025), et crée un compte sans
	 * organisation pour une adresse qui n'en a pas. Chaque production est inscrite au registre
	 * interne.
	 */
	lienSecours: async (event) => {
		const person = mustBeSuperAdmin(event);
		const form = await event.request.formData();
		const email = String(form.get('email') ?? '')
			.trim()
			.toLowerCase();
		if (!ADRESSE.test(email)) return fail(400, { error: 'invalidEmail' as const });
		const link = await captureMagicLink(() =>
			auth().api.signInMagicLink({
				body: { email, callbackURL: '/organisations' },
				// L'API serveur exige des en-têtes : ce sont ceux de la requête en cours, ce qui fait
				// aussi que la limitation de débit voit la bonne adresse IP.
				headers: event.request.headers
			})
		);
		await recordAdminAccess(person, 'magic_link', event.url.pathname);
		if (!link) return fail(500, { error: 'linkFailed' as const });
		return { link, email };
	}
};
