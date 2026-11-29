// L'annuaire, par le vrai chemin (étape 26, ADR 0060, docs/maquettes/public-annuaire.md) : la page
// `/annuaire` sans JavaScript, dans les cinq langues ; le choix gardé dans un cookie, et oublié ;
// la route `/api/v1/organisations` ; le plan de site ; et le réglage dans l'écran Réglages, envoyé
// comme le ferait un navigateur sans JavaScript.
//
// Ce que ce fichier garde : l'annuaire ne montre que les organisations qui ont choisi d'y paraître,
// et d'elles, seulement le nom, la localité et le lien ; une organisation absente reste lisible
// par son lien ; une recherche est bornée, et ses jokers se cherchent comme des lettres.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, newId, sql, withOrg, type DatabaseHandle } from '@jadwal/db';
import { directoryTexts } from '../src/lib/i18n/directory.js';
import { settingsTexts } from '../src/lib/i18n/settings.js';
import { conditionsAcceptees } from './conditions-acceptees.js';
import { frenchLeft } from './textes-lus.js';

const origin = inject('origin');
const outbox = inject('outbox');
const testDatabase = inject('testDatabase');

/** Une localité à ce fichier : d'autres fichiers mettent aussi des organisations dans l'annuaire. */
const VILLE = 'Annuaireville';
const PAGEVILLE = 'Paginaville';

const ORGS = {
	belle: { slug: 'annuaire-belle', name: 'Association Belle Étoile', listed: true },
	cachee: { slug: 'annuaire-cachee', name: 'Association Cachée Annuaire', listed: false },
	muette: { slug: 'annuaire-muette', name: 'Association Muette Annuaire', listed: null },
	suspendue: { slug: 'annuaire-suspendue', name: 'Association Suspendue Annuaire', listed: true },
	joker: { slug: 'annuaire-joker', name: 'Cent %_ pour cent', listed: true },
	reglee: { slug: 'annuaire-reglee', name: 'Association Réglée Annuaire', listed: null }
} as const;

const RESPONSABLE = 'annuaire-responsable@example.test';
const EDITEUR = 'annuaire-editeur@example.test';
const EXPLOITANT = 'annuaire-exploitant@example.test';

let ownerHandle: DatabaseHandle;
let appHandle: DatabaseHandle;
const ids: Record<string, string> = {};
const userIds: Record<string, string> = {};
const cookies: Record<string, string> = {};

async function maintenance<T>(
	travail: (tx: Parameters<Parameters<DatabaseHandle['db']['transaction']>[0]>[0]) => Promise<T>
): Promise<T> {
	return ownerHandle.db.transaction(async (tx) => {
		await tx.execute(sql`set local jadwal.maintenance = 'on'`);
		return travail(tx);
	});
}

function lignes<T>(resultat: unknown): T[] {
	if (Array.isArray(resultat)) return resultat as T[];
	return ((resultat as { rows?: unknown[] }).rows ?? []) as T[];
}

function get(chemin: string, cookie?: string): Promise<Response> {
	return fetch(`${origin}${chemin}`, {
		redirect: 'manual',
		headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) }
	});
}

async function page(chemin: string, cookie?: string): Promise<{ statut: number; html: string }> {
	const reponse = await get(chemin, cookie);
	return { statut: reponse.status, html: await reponse.text() };
}

/** Un formulaire envoyé comme un navigateur sans JavaScript. */
function envoyer(
	chemin: string,
	champs: Record<string, string>,
	options: { cookie?: string; depuis?: string } = {}
): Promise<Response> {
	return fetch(`${origin}${chemin}`, {
		method: 'POST',
		redirect: 'manual',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			accept: 'text/html',
			origin: options.depuis ?? origin,
			...(options.cookie ? { cookie: options.cookie } : {})
		},
		body: new URLSearchParams(champs).toString()
	});
}

async function json(chemin: string): Promise<{ statut: number; corps: Record<string, unknown> }> {
	const reponse = await fetch(`${origin}${chemin}`);
	return { statut: reponse.status, corps: (await reponse.json()) as Record<string, unknown> };
}

/** Le cookie du choix, tel que la réponse le pose, ou `undefined`. */
function choixPose(reponse: Response): string | undefined {
	return (reponse.headers.getSetCookie?.() ?? []).find((valeur) =>
		valeur.startsWith('jadwal_organisation=')
	);
}

/** Les identifiants d'URL des organisations que la page relie. */
function liees(html: string): string[] {
	return [...html.matchAll(/href="[^"]*\/?m\/([a-z0-9-]+)"/g)].map((trouve) => trouve[1] as string);
}

async function signIn(email: string): Promise<string> {
	await fetch(`${origin}/connexion`, {
		method: 'POST',
		redirect: 'manual',
		headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', origin },
		body: new URLSearchParams({ email }).toString()
	});
	const noms = (await readdir(outbox)).filter((nom) => nom.endsWith('.json')).sort();
	const messages = await Promise.all(
		noms.map(
			async (nom) =>
				JSON.parse(await readFile(join(outbox, nom), 'utf8')) as { to: string; text: string }
		)
	);
	const lien = messages
		.filter((message) => message.to === email)
		.at(-1)
		?.text.match(/https?:\/\/\S+/)?.[0];
	expect(lien, `aucun lien magique reçu pour ${email}`).toBeTruthy();
	const suivi = await fetch(lien as string, { redirect: 'manual' });
	const pose = (suivi.headers.getSetCookie?.() ?? []).find((valeur) =>
		valeur.startsWith('better-auth.session_token=')
	);
	expect(pose, `aucune session posée pour ${email}`).toBeTruthy();
	return (pose as string).split(';')[0] as string;
}

/** La réponse de l'organisation réglée, relevée par le propriétaire. */
async function enBase(): Promise<{ listed: boolean; locality: string | null } | undefined> {
	const trouvees = await maintenance(async (tx) =>
		lignes<{ listed: boolean; locality: string | null }>(
			await tx.execute(sql`
				select "listed", "locality" from "organization_directory"
				where "organization_id" = ${ids['reglee']}
			`)
		)
	);
	return trouvees[0];
}

/** Le journal de l'annuaire, lu comme la personne responsable le lit (ADR 0020). */
async function journal(): Promise<{ actor_id: string; after: unknown }[]> {
	return withOrg(
		appHandle.db,
		{ organizationId: ids['reglee'] as string, userId: userIds[RESPONSABLE] as string },
		async (tx) =>
			lignes<{ actor_id: string; after: unknown }>(
				await tx.execute(sql`
					select "actor_id", "after" from "audit_log"
					where "action" = 'organization.directory' order by "created_at", "id"
				`)
			)
	);
}

beforeAll(async () => {
	ownerHandle = createDatabase({ role: 'owner', overrides: { database: testDatabase } });
	appHandle = createDatabase({ role: 'app', overrides: { database: testDatabase } });
	for (const email of [RESPONSABLE, EDITEUR, EXPLOITANT]) userIds[email] = newId();
	await maintenance(async (tx) => {
		for (const [cle, org] of Object.entries(ORGS)) {
			ids[cle] = newId();
			await tx.execute(sql`
				insert into "organization" ("id", "slug", "name", "time_zone", "default_language",
					"enabled_language")
				values (${ids[cle]}, ${org.slug}, ${org.name}, 'Europe/Zurich', 'fr', array['fr'])
			`);
			if (org.listed !== null) {
				await tx.execute(sql`
					insert into "organization_directory" ("organization_id", "listed", "locality")
					values (${ids[cle]}, ${org.listed}, ${VILLE})
				`);
			}
		}
		await tx.execute(
			sql`update "organization" set "status" = 'suspended' where "id" = ${ids['suspendue']}`
		);
		// Vingt-cinq de plus, dans une autre localité : deux pages.
		for (let rang = 1; rang <= 25; rang += 1) {
			const id = newId();
			const numero = String(rang).padStart(2, '0');
			await tx.execute(sql`
				insert into "organization" ("id", "slug", "name", "time_zone", "default_language",
					"enabled_language")
				values (${id}, ${`annuaire-page-${numero}`}, ${`Paginée ${numero}`}, 'Europe/Zurich',
					'fr', array['fr'])
			`);
			await tx.execute(sql`
				insert into "organization_directory" ("organization_id", "listed", "locality")
				values (${id}, true, ${PAGEVILLE})
			`);
		}
		for (const [email, userId] of Object.entries(userIds)) {
			await tx.execute(sql`
				insert into "user" ("id", "email", "name", "email_verified", "is_super_admin")
				values (${userId}, ${email}, 'Personne fictive', true, ${email === EXPLOITANT})
			`);
		}
		for (const [email, role] of [
			[RESPONSABLE, 'org_admin'],
			[EDITEUR, 'editor']
		] as const) {
			await tx.execute(sql`
				insert into "membership" ("id", "organization_id", "user_id", "role")
				values (${newId()}, ${ids['reglee']}, ${userIds[email]}, ${role})
			`);
			await tx.execute(conditionsAcceptees(ids['reglee'] as string, userIds[email] as string));
		}
		await tx.execute(sql`delete from "rate_limit"`);
	});
	for (const email of [RESPONSABLE, EDITEUR, EXPLOITANT]) cookies[email] = await signIn(email);
	// L'exploitant a prouvé sa passkey et choisi cette organisation : il y entre par ses pouvoirs.
	await maintenance((tx) =>
		tx.execute(sql`
			update "session" set "passkey_verified_at" = now(), "active_organization_id" = ${ids['reglee']}
			where "user_id" = ${userIds[EXPLOITANT]}
		`)
	);
});

afterAll(async () => {
	await appHandle?.close();
	await ownerHandle?.close();
});

describe('la page de l’annuaire', () => {
	it('lists the organisations of the directory, and them only, with their locality', async () => {
		const { statut, html } = await page(`/annuaire?q=${VILLE}`);
		expect(statut).toBe(200);
		expect(liees(html)).toEqual([ORGS.belle.slug, ORGS.joker.slug]);
		expect(html).toContain(ORGS.belle.name);
		expect(html).toContain(VILLE);
		for (const absente of [ORGS.cachee, ORGS.muette, ORGS.suspendue]) {
			expect(html, absente.slug).not.toContain(absente.name);
			expect(html, absente.slug).not.toContain(absente.slug);
		}
	});

	it('searches the name as well, whatever the case', async () => {
		expect(liees((await page('/annuaire?q=belle%20%C3%89TOILE')).html)).toEqual([ORGS.belle.slug]);
	});

	it('finds nothing of an absent organisation, even by its exact name', async () => {
		const { statut, html } = await page(`/annuaire?q=${encodeURIComponent(ORGS.cachee.name)}`);
		expect(statut).toBe(200);
		expect(liees(html)).toEqual([]);
		expect(html).toContain(directoryTexts.fr.noMatch(ORGS.cachee.name).slice(0, 20));
	});

	it('searches the LIKE wildcards as letters', async () => {
		expect(liees((await page('/annuaire?q=%25')).html)).toEqual([ORGS.joker.slug]);
		expect(liees((await page('/annuaire?q=_')).html)).toEqual([ORGS.joker.slug]);
		expect(liees((await page('/annuaire?q=%25_')).html)).toEqual([ORGS.joker.slug]);
		// L'échappement est le point d'exclamation : seul, il n'est qu'une lettre de plus.
		expect(liees((await page('/annuaire?q=!')).html)).toEqual([]);
		expect(liees((await page('/annuaire?q=%5C')).html)).toEqual([]);
	});

	it('pages twenty at a time, and keeps the search from page to page', async () => {
		const premiere = await page(`/annuaire?q=${PAGEVILLE}`);
		expect(liees(premiere.html)).toHaveLength(20);
		expect(premiere.html).toContain(directoryTexts.fr.count(25));
		expect(premiere.html).toContain(directoryTexts.fr.pageOf(1, 2));
		expect(premiere.html).toMatch(new RegExp(`href="[^"]*annuaire\\?q=${PAGEVILLE}&amp;page=2"`));
		const seconde = await page(`/annuaire?q=${PAGEVILLE}&page=2`);
		expect(liees(seconde.html)).toEqual([
			'annuaire-page-21',
			'annuaire-page-22',
			'annuaire-page-23',
			'annuaire-page-24',
			'annuaire-page-25'
		]);
		const audela = await page(`/annuaire?q=${PAGEVILLE}&page=3`);
		expect(audela.statut).toBe(200);
		expect(liees(audela.html)).toEqual([]);
		expect(audela.html).toContain(directoryTexts.fr.pastEnd.slice(0, 12));
	});

	it('ignores an unreadable page, and refuses a page beyond the hundredth', async () => {
		expect(liees((await page(`/annuaire?q=${PAGEVILLE}&page=abc`)).html)).toHaveLength(20);
		expect((await page(`/annuaire?q=${PAGEVILLE}&page=100`)).statut).toBe(200);
		const refusee = await page(`/annuaire?q=${PAGEVILLE}&page=101`);
		expect(refusee.statut).toBe(400);
		expect(refusee.html).toContain('role="alert"');
		expect(refusee.html).toContain(directoryTexts.fr.pageOutOfRange(100).slice(0, 20));
	});

	it('bounds the search to sixty characters', async () => {
		expect((await page(`/annuaire?q=${'a'.repeat(60)}`)).statut).toBe(200);
		const refusee = await page(`/annuaire?q=${'a'.repeat(61)}`);
		expect(refusee.statut).toBe(400);
		expect(refusee.html).toContain(directoryTexts.fr.tooLong(60));
		expect(refusee.html).toContain('name="q"');
		// Les blancs autour ne comptent pas.
		expect((await page(`/annuaire?q=${encodeURIComponent(` ${'a'.repeat(60)} `)}`)).statut).toBe(
			200
		);
	});

	it('runs no script, sets no cookie, lives in no frame and in no shared cache', async () => {
		const reponse = await get('/annuaire');
		const html = await reponse.text();
		expect(reponse.status).toBe(200);
		expect(html).not.toMatch(/<script/i);
		expect(reponse.headers.getSetCookie?.() ?? []).toEqual([]);
		expect(reponse.headers.get('cache-control')).toBe('private, no-store');
		expect(reponse.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
		expect(reponse.headers.get('x-frame-options')).toBe('DENY');
		expect(html).not.toContain('name="robots"');
	});

	it('keeps a search out of the engines, and names its five languages', async () => {
		const { html } = await page(`/annuaire/de?q=${VILLE}`);
		expect(html).toContain('<meta name="robots" content="noindex"');
		const liste = (await page('/annuaire/de')).html;
		expect(liste).toContain(`<link rel="canonical" href="${origin}/annuaire/de"`);
		for (const langue of ['fr', 'de', 'it', 'en', 'ar', 'x-default']) {
			expect(liste, langue).toMatch(new RegExp(`hreflang="${langue}"`));
		}
	});

	it.each(['de', 'it', 'en', 'ar'] as const)(
		'speaks %s, with nothing left in French',
		async (langue) => {
			const francais = (await page(`/annuaire?q=${VILLE}`)).html;
			const { statut, html } = await page(`/annuaire/${langue}?q=${VILLE}`);
			expect(statut).toBe(200);
			expect(html).toContain(`<html lang="${langue}"`);
			if (langue === 'ar') expect(html).toContain('dir="rtl"');
			expect(html).toContain(directoryTexts[langue].title);
			expect(liees(html)).toEqual([ORGS.belle.slug, ORGS.joker.slug]);
			expect(frenchLeft(francais, html, [ORGS.belle.name, ORGS.joker.name, VILLE])).toEqual([]);
		}
	);

	it('answers an unknown language like a page that does not exist', async () => {
		expect((await page('/annuaire/xx')).statut).toBe(404);
	});

	it('changes the language without leaving the directory', async () => {
		const vers = (cible: string) =>
			get(`/annuaire/langue?vers=${encodeURIComponent(cible)}`).then((reponse) =>
				reponse.headers.get('location')
			);
		expect(await vers(`/annuaire/de?q=${VILLE}`)).toBe(`/annuaire/de?q=${VILLE}`);
		expect(await vers('/annuaire')).toBe('/annuaire');
		expect(await vers('https://example.test/annuaire/de')).toBe('/annuaire');
		expect(await vers('/reglages')).toBe('/annuaire');
		expect(await vers('/annuaire/xx')).toBe('/annuaire');
	});
});

describe('le choix gardé sur l’appareil', () => {
	it('keeps the choice in a first-party cookie for the directory only, on request', async () => {
		const reponse = await envoyer('/annuaire?/garder', { slug: ORGS.belle.slug });
		expect(reponse.status).toBe(200);
		const pose = choixPose(reponse);
		expect(pose).toBeDefined();
		const attributs = (pose as string).split(';').map((morceau) => morceau.trim().toLowerCase());
		expect(attributs[0]).toBe(`jadwal_organisation=${ORGS.belle.slug}`);
		expect(attributs).toContain('path=/annuaire');
		expect(attributs).toContain('httponly');
		expect(attributs).toContain('samesite=lax');
		expect(attributs).toContain('max-age=31536000');
		const html = await reponse.text();
		expect(html).toContain(directoryTexts.fr.kept);
		expect(html).toContain(directoryTexts.fr.keptTitle);
	});

	it('shows the kept choice first, with its link, and only on the directory', async () => {
		const cookie = `jadwal_organisation=${ORGS.belle.slug}`;
		const { html } = await page('/annuaire', cookie);
		expect(html).toContain(directoryTexts.fr.keptTitle);
		expect(liees(html)[0]).toBe(ORGS.belle.slug);
		expect(html).toContain(directoryTexts.fr.forget);
	});

	it('keeps nothing of an organisation outside the directory', async () => {
		for (const slug of [ORGS.cachee.slug, ORGS.muette.slug, ORGS.suspendue.slug, 'inventee']) {
			const reponse = await envoyer('/annuaire?/garder', { slug });
			expect(reponse.status, slug).toBe(400);
			expect(choixPose(reponse), slug).toBeUndefined();
			expect(await reponse.text()).toContain(directoryTexts.fr.gone.slice(0, 20));
		}
	});

	it('forgets a kept choice whose organisation has left the directory', async () => {
		const reponse = await get('/annuaire', `jadwal_organisation=${ORGS.cachee.slug}`);
		const html = await reponse.text();
		expect(html).not.toContain(directoryTexts.fr.keptTitle);
		expect(html).not.toContain(ORGS.cachee.name);
		expect(choixPose(reponse)?.toLowerCase()).toMatch(/max-age=0|expires=thu, 01 jan 1970/);
	});

	it('forgets the choice on request', async () => {
		const reponse = await envoyer(
			'/annuaire?/oublier',
			{},
			{ cookie: `jadwal_organisation=${ORGS.belle.slug}` }
		);
		expect(reponse.status).toBe(200);
		expect(choixPose(reponse)?.toLowerCase()).toMatch(/max-age=0|expires=thu, 01 jan 1970/);
		const html = await reponse.text();
		expect(html).toContain(directoryTexts.fr.forgotten);
		expect(html).not.toContain(directoryTexts.fr.keptTitle);
	});

	it('refuses to keep a choice sent from another site', async () => {
		const reponse = await envoyer(
			'/annuaire?/garder',
			{ slug: ORGS.belle.slug },
			{ depuis: 'https://example.test' }
		);
		expect(reponse.status).toBe(403);
		expect(choixPose(reponse)).toBeUndefined();
	});
});

describe('une organisation absente de l’annuaire', () => {
	it('still opens by its link, its programme and its feed', async () => {
		for (const org of [ORGS.cachee, ORGS.muette]) {
			expect((await get(`/m/${org.slug}`)).status, org.slug).toBe(200);
			expect((await json(`/api/v1/organisations/${org.slug}`)).statut, org.slug).toBe(200);
			expect((await get(`/m/${org.slug}/agenda.ics`)).status, org.slug).toBe(200);
			expect((await get(`/sitemap-${org.slug}.xml`)).status, org.slug).toBe(200);
		}
	});

	it('is not announced by the sitemap index, which lists the directory only', async () => {
		const index = await (await get('/sitemap.xml')).text();
		expect(index).toContain(`${origin}/sitemap-${ORGS.belle.slug}.xml`);
		for (const absente of [ORGS.cachee, ORGS.muette, ORGS.suspendue]) {
			expect(index, absente.slug).not.toContain(absente.slug);
		}
	});

	it('is still hidden once suspended, even by its link', async () => {
		expect((await get(`/m/${ORGS.suspendue.slug}`)).status).toBe(404);
	});
});

describe('la route de l’API', () => {
	it('serves the directory, three fields per organisation, with its cache', async () => {
		const reponse = await fetch(`${origin}/api/v1/organisations?q=${VILLE}`);
		expect(reponse.status).toBe(200);
		const corps = (await reponse.json()) as {
			query: string;
			page: number;
			pageSize: number;
			total: number;
			organizations: Record<string, unknown>[];
		};
		expect(corps).toEqual({
			query: VILLE,
			page: 1,
			pageSize: 20,
			total: 2,
			organizations: [
				{ slug: ORGS.belle.slug, name: ORGS.belle.name, locality: VILLE },
				{ slug: ORGS.joker.slug, name: ORGS.joker.name, locality: VILLE }
			]
		});
		expect(reponse.headers.get('cache-control')).toBe(
			'public, max-age=300, stale-while-revalidate=86400'
		);
		expect(reponse.headers.get('access-control-allow-origin')).toBe('*');
		expect(reponse.headers.get('x-robots-tag')).toBe('noindex');
		const etag = reponse.headers.get('etag');
		expect(etag).toMatch(/^"[A-Za-z0-9_-]{27}"$/);
		const revalidee = await fetch(`${origin}/api/v1/organisations?q=${VILLE}`, {
			headers: { 'if-none-match': etag as string }
		});
		expect(revalidee.status).toBe(304);
		expect(await revalidee.text()).toBe('');
	});

	it('changes its ETag when an organisation leaves the directory', async () => {
		const avant = (await fetch(`${origin}/api/v1/organisations?q=${VILLE}`)).headers.get('etag');
		await maintenance((tx) =>
			tx.execute(sql`
				update "organization_directory" set "listed" = false where "organization_id" = ${ids['joker']}
			`)
		);
		const apres = await fetch(`${origin}/api/v1/organisations?q=${VILLE}`);
		expect(apres.headers.get('etag')).not.toBe(avant);
		expect(((await apres.json()) as { total: number }).total).toBe(1);
		await maintenance((tx) =>
			tx.execute(sql`
				update "organization_directory" set "listed" = true where "organization_id" = ${ids['joker']}
			`)
		);
	});

	it('has the bounds of the page, and the error shape of the API', async () => {
		expect(await json(`/api/v1/organisations?q=${'a'.repeat(61)}`)).toEqual({
			statut: 400,
			corps: { error: 'query_too_long', message: 'q must be 60 characters or less.' }
		});
		expect(await json(`/api/v1/organisations?page=101`)).toEqual({
			statut: 400,
			corps: { error: 'page_out_of_range', message: 'page must be 100 or less.' }
		});
		const audela = await json(`/api/v1/organisations?q=${PAGEVILLE}&page=3`);
		expect(audela.statut).toBe(200);
		expect(audela.corps['organizations']).toEqual([]);
		expect(audela.corps['total']).toBe(25);
		const joker = await json('/api/v1/organisations?q=%25');
		expect((joker.corps['organizations'] as { slug: string }[]).map((o) => o.slug)).toEqual([
			ORGS.joker.slug
		]);
	});

	it('never names an absent organisation', async () => {
		const tout = await fetch(`${origin}/api/v1/organisations?q=Annuaire`).then((r) => r.text());
		for (const absente of [ORGS.cachee, ORGS.muette, ORGS.suspendue]) {
			expect(tout, absente.slug).not.toContain(absente.slug);
		}
	});
});

describe('les liens vers l’annuaire', () => {
	it('lets robots read the directory', async () => {
		expect(await (await get('/robots.txt')).text()).toContain('Allow: /annuaire\n');
	});

	it('is offered from the sign-in screen, in the language of the screen', async () => {
		expect((await page('/connexion')).html).toMatch(/href="\/annuaire"/);
		expect((await page('/connexion?lang=de')).html).toMatch(/href="\/annuaire\/de"/);
	});
});

describe('le réglage dans l’écran Réglages', () => {
	it('starts absent, for an organisation that has never answered', async () => {
		expect(await enBase()).toBeUndefined();
		const { html } = await page('/reglages', cookies[RESPONSABLE]);
		expect(html).toContain(settingsTexts.fr.directory.title);
		expect(html).toContain(settingsTexts.fr.directory.join);
		expect(html).not.toContain(settingsTexts.fr.directory.leave);
	});

	it('refuses to appear without a locality, and writes nothing', async () => {
		const reponse = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'oui', locality: '   ' },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(reponse.status).toBe(400);
		expect(await enBase()).toBeUndefined();
		expect(await journal()).toEqual([]);
	});

	it('refuses a locality beyond eighty characters, and a forged choice', async () => {
		const longue = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'oui', locality: 'x'.repeat(81) },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(longue.status).toBe(400);
		const forge = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'peut-etre' },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(forge.status).toBe(400);
		expect(await enBase()).toBeUndefined();
	});

	it('lets the manager appear, with a journal line, and the directory shows it', async () => {
		const reponse = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'oui', locality: ` ${VILLE}  Nord ` },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(reponse.status).toBe(200);
		expect(await reponse.text()).toContain(settingsTexts.fr.directory.joined);
		expect(await enBase()).toEqual({ listed: true, locality: `${VILLE} Nord` });
		expect(await journal()).toEqual([
			{
				actor_id: userIds[RESPONSABLE],
				after: { listed: true, locality: `${VILLE} Nord` }
			}
		]);
		expect(liees((await page(`/annuaire?q=${VILLE}`)).html)).toContain(ORGS.reglee.slug);
	});

	it('is not switched off by another form of the screen', async () => {
		await envoyer(
			'/reglages?/infos',
			{ address: '', contactPhone: '', contactEmail: '', website: '', accessNote: '' },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(await enBase()).toEqual({ listed: true, locality: `${VILLE} Nord` });
	});

	it('writes nothing for a send that changes nothing', async () => {
		await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'oui', locality: `${VILLE} Nord` },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(await journal()).toHaveLength(1);
	});

	it('refuses the editor, who changes nothing', async () => {
		const reponse = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'non' },
			{ cookie: cookies[EDITEUR] as string }
		);
		expect([303, 403]).toContain(reponse.status);
		expect(await enBase()).toEqual({ listed: true, locality: `${VILLE} Nord` });
		expect(await journal()).toHaveLength(1);
	});

	it('lets the super-admin who entered change the locality', async () => {
		const reponse = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'oui', locality: VILLE },
			{ cookie: cookies[EXPLOITANT] as string }
		);
		expect(reponse.status).toBe(200);
		expect(await enBase()).toEqual({ listed: true, locality: VILLE });
		expect((await journal()).at(-1)?.actor_id).toBe(userIds[EXPLOITANT]);
	});

	it('lets the manager leave, keeping the locality, and the directory forgets it', async () => {
		const reponse = await envoyer(
			'/reglages?/annuaire',
			{ paraitre: 'non' },
			{ cookie: cookies[RESPONSABLE] as string }
		);
		expect(reponse.status).toBe(200);
		expect(await reponse.text()).toContain(settingsTexts.fr.directory.left.slice(0, 30));
		expect(await enBase()).toEqual({ listed: false, locality: VILLE });
		expect(liees((await page(`/annuaire?q=${VILLE}`)).html)).not.toContain(ORGS.reglee.slug);
		// Son lien marche comme avant.
		expect((await get(`/m/${ORGS.reglee.slug}`)).status).toBe(200);
	});

	it.each(['de', 'it', 'en', 'ar'] as const)(
		'says the setting in %s, with nothing left in French',
		async (langue) => {
			const francais = (await page('/reglages?lang=fr', cookies[RESPONSABLE])).html;
			const { html } = await page(`/reglages?lang=${langue}`, cookies[RESPONSABLE]);
			const section = (texte: string) =>
				`<body>${texte.match(/<section aria-labelledby="annuaire-titre">[\s\S]*?<\/section>/)?.[0] ?? ''}</body>`;
			expect(section(html)).toContain(settingsTexts[langue].directory.title);
			expect(frenchLeft(section(francais), section(html), [VILLE])).toEqual([]);
		}
	);
});
