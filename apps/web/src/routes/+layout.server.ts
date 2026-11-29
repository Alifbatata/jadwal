import type { Langue } from '#lib/i18n.js';
import { currentOrganisation } from '#lib/server/context.js';
import { liveSettings } from '#lib/server/live.js';
import type { LayoutServerLoad } from './$types.js';

/**
 * Le côté public ne porte rien de l'espace des responsables : ni en-tête, ni navigation, ni adresse
 * de compte. Une page d'organisation s'affiche dans l'iframe d'un autre site (ADR 0027) ; y faire
 * apparaître « jadwal » et un bouton de déconnexion n'aurait aucun sens.
 */
const PUBLIC = /^\/(m\/|api\/v1\/|annuaire(\/|$))/;
/** L'annuaire est public, mais il ne s'affiche jamais dans un cadre (ADR 0060). */
const ANNUAIRE = /^\/annuaire(\/|$)/;
/**
 * Les pages qui se rendent seules, sans la coquille des responsables et sans être publiques : la
 * page d'essai du widget, qui doit ressembler au site d'une organisation et non au nôtre. Elle
 * garde en revanche son `noindex`, comme tout ce qui n'est pas `/m/**` (ADR 0029).
 */
const NUES = /^\/widget\//;

export const load: LayoutServerLoad = async ({ locals, url }) => {
	// Le mode intégré, et le seul endroit du code qui le décide : c'est lui qui fait charger le
	// script d'annonce de hauteur, et rien d'autre ne l'ajoute jamais (ADR 0005).
	const integre =
		PUBLIC.test(url.pathname) &&
		!ANNUAIRE.test(url.pathname) &&
		url.searchParams.get('embed') === '1';
	// La langue de l'espace, que le hook a déjà calculée : chaque écran la lit dans ses données
	// (`data.language`), sans rien demander d'autre (étape 18). Une page publique porte la sienne
	// dans ses propres données ; ici, elle n'est lue que par la page d'erreur racine, et c'est le
	// français que le hook écrit alors sur `<html>`.
	const language: Langue = PUBLIC.test(url.pathname) ? 'fr' : (locals.langue ?? 'fr');
	if (PUBLIC.test(url.pathname)) {
		return { person: null, organisation: null, cotePublic: true, nu: false, integre, language };
	}
	if (NUES.test(url.pathname)) {
		return {
			person: null,
			organisation: null,
			cotePublic: false,
			nu: true,
			integre: false,
			language
		};
	}
	const person = locals.person;
	if (!person) {
		return {
			person: null,
			organisation: null,
			cotePublic: false,
			nu: false,
			integre: false,
			language
		};
	}
	// L'organisation en contexte sert à la navigation et à la bannière du super-admin. Elle vient
	// de la session, comme partout ailleurs, jamais de l'URL (ADR 0013).
	const context = await currentOrganisation(person);
	return {
		cotePublic: false,
		nu: false,
		integre: false,
		language,
		// Rien d'autre que ce que la page a besoin d'afficher.
		person: {
			email: person.email,
			isSuperAdmin: person.isSuperAdmin,
			hasSuperAdminPowers: person.hasSuperAdminPowers,
			needsPasskey: person.needsPasskey
		},
		organisation: context
			? {
					name: context.organizationName,
					slug: context.organizationSlug,
					// La coquille des responsables prend la couleur de l'organisation, comme ses
					// pages publiques : c'est la même organisation (ADR 0031).
					accentColor: context.organizationAccent,
					// La navigation ne propose pas ce qui n'existe pas pour cette organisation
					// (ADR 0042).
					prayerModule: context.organizationPrayerModule,
					// Le poste « Diffuser », quand le direct est réglé sur cette instance, et pour qui a
					// le droit de diffuser : la personne responsable, un éditeur qui en a reçu
					// l'autorisation, le super-admin entré par ses pouvoirs (ADR 0056 amendée).
					live: liveSettings() !== null && context.canBroadcast,
					role: context.role,
					asSuperAdmin: context.asSuperAdmin,
					// Tant que les conditions ne sont pas acceptées, la navigation n'est pas
					// affichée : chacun de ses liens ramènerait à l'écran d'acceptation (ADR 0044).
					termsAccepted: context.termsAccepted,
					// « Changer d’organisation » dans la navigation, pour toute personne membre de
					// plusieurs, éditeurs compris, et pour qui n'en a qu'une mais a une invitation qui
					// court encore : c'est sur l'écran du choix qu'elle l'accepte, et aucun autre écran
					// de l'espace n'y mène. Le super-admin entré par ses pouvoirs a déjà le lien de sa
					// bannière, vers son propre écran : deux liens du même nom vers deux écrans
					// tromperaient. Sinon, la coquille mène au même écran sous son titre, « Vos
					// organisations », où chacun quitte une organisation (étape 19).
					canSwitch:
						!context.asSuperAdmin &&
						(context.membershipCount > 1 || context.pendingInvitationCount > 0)
				}
			: null
	};
};
