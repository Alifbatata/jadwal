// « Proposer l'écoute », et les réglages de l'instance, du côté de la base (étape 25, chantier E,
// addenda du 29 novembre 2026 des ADR 0056 et 0057).
//
// Deux règles que l'écran ne suffit pas à tenir :
// - le public ne peut pas offrir l'écoute d'une organisation qui ne la propose pas. Le rôle public
//   ne lit ni les langues du direct ni le réglage : il lit `offered_live_language`, que la base
//   calcule, vide quand l'écoute n'est pas proposée ;
// - les langues d'une organisation neuve sont celles de l'instance, que seul le super-admin écrit,
//   depuis sa console, et que la base signe de son nom et de l'heure.
//
// Tout passe par les rôles de connexion, non privilégiés. Le propriétaire ne sert qu'à poser le
// décor et à relever ce qui est réellement en base, sous son drapeau d'entretien (ADR 0019).

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	newId,
	withOrg,
	withPublicOrganization,
	type Database,
	type DatabaseHandle
} from '../src/index.js';
import {
	allRows,
	asAdmin,
	firstRow,
	joinOrganisation,
	openDatabase,
	seedOrganisation,
	SQLSTATE,
	sqlStateOfFailure,
	withMaintenance,
	type Organisation
} from './helpers.js';

const SEVEN = ['fr', 'de', 'it', 'en', 'sq', 'bs', 'tr'];

let ownerHandle: DatabaseHandle;
let appHandle: DatabaseHandle;
let superAdminHandle: DatabaseHandle;
let publicHandle: DatabaseHandle;
let authHandle: DatabaseHandle;
let owner: Database;
let app: Database;
let superAdmin: Database;
let visiteur: Database;
let auth: Database;
let a: Organisation;
let b: Organisation;
let editor: string;
/** Le compte de l'exploitant, qui signe les réglages de l'instance. */
let operator: string;

/** Ce que la base porte vraiment pour une organisation, relevé par le propriétaire. */
async function stored(id: string) {
	return firstRow<{ live_listening: boolean; live_language: string[]; offered: string[] }>(
		await withMaintenance(owner, (tx) =>
			tx.execute(sql`
				select "live_listening", "live_language", "offered_live_language" as offered
				from "organization" where "id" = ${id}
			`)
		)
	);
}

/** L'écriture de l'écran Réglages, mot pour mot. */
const listen = (organisation: Organisation, value: boolean) =>
	sql`update "organization" set "live_listening" = ${value}, "updated_at" = now()
		where "id" = ${organisation.id} returning "live_listening"`;

/** La ligne de l'instance, relevée par le propriétaire. */
async function instance() {
	return allRows<{ live_language: string[]; updated_by: string | null; recent: boolean }>(
		await withMaintenance(owner, (tx) =>
			tx.execute(sql`
				select "live_language", "updated_by",
					"updated_at" > now() - make_interval(mins => 1) as recent
				from "instance_setting"
			`)
		)
	);
}

/** L'écriture de la console, mot pour mot : sans organisation, la personne du super-admin posée. */
function writeInstance(languages: ReturnType<typeof sql>, signedBy: string | null = operator) {
	return superAdmin.transaction(async (tx) => {
		await tx.execute(sql`select set_config('jadwal.org_id', '', true)`);
		await tx.execute(sql`select set_config('jadwal.user_id', ${signedBy ?? ''}, true)`);
		return allRows<{ live_language: string[] }>(
			await tx.execute(sql`
				update "instance_setting"
				set "live_language" = ${languages}, "updated_at" = now(), "updated_by" = ${signedBy}
				returning "live_language"
			`)
		);
	});
}

beforeAll(async () => {
	ownerHandle = openDatabase('owner');
	appHandle = openDatabase('app');
	superAdminHandle = openDatabase('superadmin');
	publicHandle = openDatabase('public');
	authHandle = openDatabase('auth');
	owner = ownerHandle.db;
	app = appHandle.db;
	superAdmin = superAdminHandle.db;
	visiteur = publicHandle.db;
	auth = authHandle.db;
	a = await seedOrganisation(owner, 'ecoute-a');
	b = await seedOrganisation(owner, 'ecoute-b');
	editor = newId();
	operator = newId();
	await withMaintenance(owner, (tx) =>
		tx.execute(sql`
			insert into "user" ("id", "email", "is_super_admin") values
				(${editor}, 'editeur-ecoute-a@example.test', false),
				(${operator}, 'exploitant-ecoute@example.test', true)
		`)
	);
	await joinOrganisation(owner, app, a.id, editor, 'editeur-ecoute-a@example.test');
});

afterAll(async () => {
	// La ligne de l'instance est commune à toute la base de test : elle repart comme elle est née.
	await withMaintenance(owner, (tx) =>
		tx.execute(sql`update "instance_setting" set "live_language" = ${`{${SEVEN.join(',')}}`}::text[],
			"updated_by" = null`)
	);
	await authHandle?.close();
	await publicHandle?.close();
	await superAdminHandle?.close();
	await appHandle?.close();
	await ownerHandle?.close();
});

describe('proposer l’écoute', () => {
	it('is off for a new organisation, and then nothing is offered to the public', async () => {
		expect(await stored(b.id)).toEqual({
			live_listening: false,
			live_language: SEVEN,
			offered: []
		});
	});

	it('is turned on and off by the responsible person, and the offer follows', async () => {
		expect(allRows(await withOrg(app, asAdmin(a), (tx) => tx.execute(listen(a, true))))).toEqual([
			{ live_listening: true }
		]);
		expect(await stored(a.id)).toMatchObject({ live_listening: true, offered: SEVEN });
		await withOrg(app, asAdmin(a), (tx) =>
			tx.execute(sql`update "organization" set "live_language" = array['tr', 'sq']::text[]
				where "id" = ${a.id}`)
		);
		expect((await stored(a.id))?.offered).toEqual(['tr', 'sq']);
		await withOrg(app, asAdmin(a), (tx) => tx.execute(listen(a, false)));
		// Éteinte, l'offre est vide, et les langues choisies restent : elles reviendront.
		expect(await stored(a.id)).toEqual({
			live_listening: false,
			live_language: ['tr', 'sq'],
			offered: []
		});
	});

	it('is turned on by the super-admin entered in the organisation', async () => {
		expect(allRows(await withOrg(superAdmin, b.id, (tx) => tx.execute(listen(b, true))))).toEqual([
			{ live_listening: true }
		]);
		await withOrg(superAdmin, b.id, (tx) => tx.execute(listen(b, false)));
		expect((await stored(b.id))?.live_listening).toBe(false);
	});

	it('is turned on by no editor, and from no other organisation', async () => {
		const byEditor = allRows(
			await withOrg(app, { organizationId: a.id, userId: editor }, (tx) =>
				tx.execute(listen(a, true))
			)
		);
		const fromB = allRows(await withOrg(app, asAdmin(b), (tx) => tx.execute(listen(a, true))));
		expect(byEditor).toEqual([]);
		expect(fromB).toEqual([]);
		expect((await stored(a.id))?.live_listening).toBe(false);
	});

	it('is a column the application role may write', async () => {
		const columns = allRows<{ name: string }>(
			await owner.execute(sql`
				select attname as name from pg_attribute
				where attrelid = 'public.organization'::regclass and attnum > 0 and not attisdropped
					and has_column_privilege('jadwal_app', 'public.organization', attname, 'UPDATE')
				order by attname
			`)
		).map((row) => row.name);
		expect(columns).toContain('live_listening');
		expect(columns).not.toContain('offered_live_language');
	});

	it('is never written in the offer itself: the base computes it', async () => {
		for (const [db, context] of [
			[app, asAdmin(a)],
			[superAdmin, a.id]
		] as const) {
			expect(
				await sqlStateOfFailure(() =>
					withOrg(db, context, (tx) =>
						tx.execute(sql`update "organization"
							set "offered_live_language" = array['fr']::text[] where "id" = ${a.id}`)
					)
				)
			).toMatch(/^(42501|428C9)$/);
		}
		expect((await stored(a.id))?.offered).toEqual([]);
	});
});

describe('ce que le public sait du direct', () => {
	it('reads the offer, empty while listening is not offered, and the languages when it is', async () => {
		const offer = async () =>
			firstRow<{ offered_live_language: string[] }>(
				await withPublicOrganization(visiteur, a.slug, (tx) =>
					tx.execute(sql`select "offered_live_language" from "organization" where "id" = ${a.id}`)
				)
			)?.offered_live_language;
		expect(await offer()).toEqual([]);
		await withOrg(app, asAdmin(a), (tx) => tx.execute(listen(a, true)));
		expect(await offer()).toEqual(['tr', 'sq']);
		await withOrg(app, asAdmin(a), (tx) => tx.execute(listen(a, false)));
		expect(await offer()).toEqual([]);
	});

	it('reads neither the languages nor the setting themselves', async () => {
		for (const column of ['live_language', 'live_listening']) {
			expect(
				await sqlStateOfFailure(() =>
					visiteur.execute(sql`select ${sql.identifier(column)} from "organization"`)
				),
				column
			).toBe(SQLSTATE.insufficientPrivilege);
		}
		// Ni par une étoile, qui nomme toutes les colonnes.
		expect(await sqlStateOfFailure(() => visiteur.execute(sql`select * from "organization"`))).toBe(
			SQLSTATE.insufficientPrivilege
		);
	});

	it('reads every other column of the organisation, as before', async () => {
		const unreadable = allRows<{ name: string }>(
			await owner.execute(sql`
				select attname as name from pg_attribute
				where attrelid = 'public.organization'::regclass and attnum > 0 and not attisdropped
					and not has_column_privilege('jadwal_public', 'public.organization', attname, 'SELECT')
				order by attname
			`)
		).map((row) => row.name);
		expect(unreadable).toEqual(['live_language', 'live_listening']);
		const slug = firstRow<{ slug: string }>(
			await withPublicOrganization(visiteur, a.slug, (tx) =>
				tx.execute(sql`select "slug" from "organization" where "id" = ${a.id}`)
			)
		)?.slug;
		expect(slug).toBe(a.slug);
	});

	it('writes neither the setting nor the offer', async () => {
		for (const column of ['live_listening', 'offered_live_language', 'live_language']) {
			expect(
				await sqlStateOfFailure(() =>
					visiteur.execute(
						sql`update "organization" set ${sql.identifier(column)} = default where "id" = ${a.id}`
					)
				),
				column
			).toBe(SQLSTATE.insufficientPrivilege);
		}
	});
});

describe('les réglages de l’instance', () => {
	it('are one row, born with the seven languages and signed by nobody', async () => {
		expect(await instance()).toMatchObject([{ live_language: SEVEN, updated_by: null }]);
	});

	it('never hold a second row, even for the owner', async () => {
		for (const id of [sql`true`, sql`false`]) {
			expect(
				await sqlStateOfFailure(() =>
					withMaintenance(owner, (tx) =>
						tx.execute(sql`insert into "instance_setting" ("id") values (${id})`)
					)
				)
			).toMatch(new RegExp(`^(${SQLSTATE.uniqueViolation}|${SQLSTATE.checkViolation})$`));
		}
		expect(await instance()).toHaveLength(1);
	});

	it('are written by the super-admin from his console, and signed with his name and the hour', async () => {
		expect(await writeInstance(sql`array['de', 'fr']::text[]`)).toEqual([
			{ live_language: ['de', 'fr'] }
		]);
		expect(await instance()).toEqual([
			{ live_language: ['de', 'fr'], updated_by: operator, recent: true }
		]);
	});

	it('refuse a signature that is not the person of the context, or none', async () => {
		const forged = superAdmin.transaction(async (tx) => {
			await tx.execute(sql`select set_config('jadwal.org_id', '', true)`);
			await tx.execute(sql`select set_config('jadwal.user_id', ${operator}, true)`);
			await tx.execute(sql`update "instance_setting" set "live_language" = array['it']::text[],
				"updated_at" = now(), "updated_by" = ${editor}`);
		});
		expect(await sqlStateOfFailure(() => forged)).toBe(SQLSTATE.rlsViolation);
		expect(await sqlStateOfFailure(() => writeInstance(sql`array['it']::text[]`, null))).toBe(
			SQLSTATE.rlsViolation
		);
		// Une heure fournie n'est pas celle de la transaction.
		const backdated = superAdmin.transaction(async (tx) => {
			await tx.execute(sql`select set_config('jadwal.org_id', '', true)`);
			await tx.execute(sql`select set_config('jadwal.user_id', ${operator}, true)`);
			await tx.execute(sql`update "instance_setting" set "live_language" = array['it']::text[],
				"updated_at" = now() - make_interval(days => 1), "updated_by" = ${operator}`);
		});
		expect(await sqlStateOfFailure(() => backdated)).toBe(SQLSTATE.rlsViolation);
		expect((await instance())[0]?.live_language).toEqual(['de', 'fr']);
	});

	it('are not written from inside an organisation, but read there', async () => {
		const touched = allRows(
			await withOrg(superAdmin, { organizationId: a.id, userId: operator }, (tx) =>
				tx.execute(sql`update "instance_setting" set "live_language" = array['it']::text[],
					"updated_at" = now(), "updated_by" = ${operator} returning "id"`)
			)
		);
		expect(touched).toEqual([]);
		const read = await withOrg(superAdmin, a.id, (tx) =>
			tx.execute(sql`select "live_language" from "instance_setting"`)
		);
		expect(allRows(read)).toEqual([{ live_language: ['de', 'fr'] }]);
	});

	it('refuse an empty list, a missing value, and a language the live cannot serve', async () => {
		for (const value of [
			sql`array[]::text[]`,
			sql`array['fr', null]::text[]`,
			sql`array['ar']::text[]`,
			sql`null`
		]) {
			expect(await sqlStateOfFailure(() => writeInstance(value))).toMatch(
				new RegExp(`^(${SQLSTATE.checkViolation}|23502)$`)
			);
		}
	});

	it('are neither added nor removed by the super-admin, and its key does not move', async () => {
		for (const statement of [
			sql`insert into "instance_setting" ("id") values (true)`,
			sql`delete from "instance_setting"`,
			sql`update "instance_setting" set "id" = false`
		]) {
			expect(await sqlStateOfFailure(() => superAdmin.execute(statement))).toBe(
				SQLSTATE.insufficientPrivilege
			);
		}
	});

	it('are closed to the application, the public and the sign-in roles', async () => {
		for (const [name, db] of [
			['app', app],
			['public', visiteur],
			['auth', auth]
		] as const) {
			expect(
				await sqlStateOfFailure(() => db.execute(sql`select 1 from "instance_setting"`)),
				name
			).toBe(SQLSTATE.insufficientPrivilege);
		}
	});
});
