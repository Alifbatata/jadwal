// L'annuaire, du côté de la base (étape 26, ADR 0060).
//
// Trois règles que l'écran ne suffit pas à tenir :
// - paraître dans l'annuaire est faux par défaut, pour les organisations neuves comme pour celles
//   qui existaient : une organisation sans ligne n'y est pas ;
// - le rôle public n'énumère que l'annuaire, par sa fonction, et n'en lit que trois colonnes : le nom,
//   la localité, l'identifiant d'URL. Sans nommer une organisation, il n'en voit aucune ;
// - une organisation absente de l'annuaire reste lisible par son lien : nommée, elle se lit comme
//   avant, programme compris.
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

let ownerHandle: DatabaseHandle;
let appHandle: DatabaseHandle;
let superAdminHandle: DatabaseHandle;
let publicHandle: DatabaseHandle;
let owner: Database;
let app: Database;
let superAdmin: Database;
let visiteur: Database;
/** Dans l'annuaire. */
let listee: Organisation;
/** Hors de l'annuaire : sa ligne dit non. */
let absente: Organisation;
/** Hors de l'annuaire : elle n'a jamais répondu, aucune ligne. */
let muette: Organisation;
/** Dans l'annuaire, mais suspendue. */
let suspendue: Organisation;
let editor: string;

/** L'écriture de l'écran Réglages : paraître, ou non, avec une localité. */
const repondre = (organisation: Organisation, listed: boolean, locality: string | null) => sql`
	insert into "organization_directory" ("organization_id", "listed", "locality")
	values (${organisation.id}, ${listed}, ${locality})
	on conflict ("organization_id") do update
		set "listed" = excluded."listed", "locality" = excluded."locality", "updated_at" = now()
	returning "listed", "locality"
`;

/** Ce que la base porte vraiment, relevé par le propriétaire. */
async function stored(id: string) {
	return firstRow<{ listed: boolean; locality: string | null }>(
		await withMaintenance(owner, (tx) =>
			tx.execute(sql`
				select "listed", "locality" from "organization_directory" where "organization_id" = ${id}
			`)
		)
	);
}

/** L'annuaire, tel que le rôle public le lit, sans rien nommer. */
async function annuaire(): Promise<string[]> {
	return allRows<{ slug: string }>(
		await visiteur.execute(sql`select "slug" from jadwal.public_directory() order by "slug"`)
	).map((row) => row.slug);
}

beforeAll(async () => {
	ownerHandle = openDatabase('owner');
	appHandle = openDatabase('app');
	superAdminHandle = openDatabase('superadmin');
	publicHandle = openDatabase('public');
	owner = ownerHandle.db;
	app = appHandle.db;
	superAdmin = superAdminHandle.db;
	visiteur = publicHandle.db;
	listee = await seedOrganisation(owner, 'annuaire-listee');
	absente = await seedOrganisation(owner, 'annuaire-absente');
	muette = await seedOrganisation(owner, 'annuaire-muette');
	suspendue = await seedOrganisation(owner, 'annuaire-suspendue');
	editor = newId();
	await withMaintenance(owner, async (tx) => {
		await tx.execute(sql`
			insert into "user" ("id", "email") values (${editor}, 'editeur-annuaire@example.test')
		`);
		// Les deux organisations qui répondent passent par le rôle applicatif plus bas ; la muette
		// n'a jamais répondu : on retire la ligne que `seedOrganisation` pose pour les balayages.
		await tx.execute(sql`
			delete from "organization_directory" where "organization_id" = ${muette.id}
		`);
	});
	await joinOrganisation(owner, app, listee.id, editor, 'editeur-annuaire@example.test');
	await withOrg(app, asAdmin(listee), (tx) => tx.execute(repondre(listee, true, 'Exempleville')));
	await withOrg(app, asAdmin(absente), (tx) => tx.execute(repondre(absente, false, 'Ailleurs')));
	await withOrg(app, asAdmin(suspendue), (tx) =>
		tx.execute(repondre(suspendue, true, 'Exempleville'))
	);
	await withMaintenance(owner, (tx) =>
		tx.execute(sql`update "organization" set "status" = 'suspended' where "id" = ${suspendue.id}`)
	);
});

afterAll(async () => {
	await publicHandle?.close();
	await superAdminHandle?.close();
	await appHandle?.close();
	await ownerHandle?.close();
});

describe('paraître dans l’annuaire : faux par défaut', () => {
	it('keeps out an organisation that never answered: it has no row at all', async () => {
		expect(await stored(muette.id)).toBeUndefined();
		expect(await annuaire()).not.toContain(muette.slug);
	});

	it('defaults a new row to not listed', async () => {
		const neuve = await seedOrganisation(owner, 'annuaire-neuve');
		await withMaintenance(owner, (tx) =>
			tx.execute(sql`delete from "organization_directory" where "organization_id" = ${neuve.id}`)
		);
		await withOrg(app, asAdmin(neuve), (tx) =>
			tx.execute(sql`
				insert into "organization_directory" ("organization_id", "locality")
				values (${neuve.id}, 'Exempleville')
			`)
		);
		expect(await stored(neuve.id)).toEqual({ listed: false, locality: 'Exempleville' });
		expect(await annuaire()).not.toContain(neuve.slug);
	});

	it('lists an organisation only once its manager said yes, with a locality', async () => {
		expect(await annuaire()).toContain(listee.slug);
		expect(await annuaire()).not.toContain(absente.slug);
	});

	it('refuses to list an organisation without a locality', async () => {
		const state = await sqlStateOfFailure(() =>
			withOrg(app, asAdmin(absente), (tx) => tx.execute(repondre(absente, true, null)))
		);
		expect(state).toBe(SQLSTATE.checkViolation);
	});

	it.each([
		['blank', '   '],
		['too long', 'x'.repeat(81)],
		['on two lines', 'Exemple\nville']
	])('refuses a locality that is %s', async (_cas, locality) => {
		const state = await sqlStateOfFailure(() =>
			withOrg(app, asAdmin(absente), (tx) => tx.execute(repondre(absente, false, locality)))
		);
		expect(state).toBe(SQLSTATE.checkViolation);
	});

	it('accepts a locality of 80 characters, the bound itself', async () => {
		const rows = await withOrg(app, asAdmin(absente), async (tx) =>
			allRows<{ locality: string }>(await tx.execute(repondre(absente, false, 'é'.repeat(80))))
		);
		expect(rows[0]?.locality).toHaveLength(80);
		await withOrg(app, asAdmin(absente), (tx) => tx.execute(repondre(absente, false, 'Ailleurs')));
	});
});

describe('qui écrit le réglage', () => {
	it('refuses an editor: only the manager answers for the organisation', async () => {
		const state = await sqlStateOfFailure(() =>
			withOrg(app, { organizationId: listee.id, userId: editor }, (tx) =>
				tx.execute(repondre(listee, false, 'Exempleville'))
			)
		);
		expect(state).toBe(SQLSTATE.insufficientPrivilege);
		expect(await stored(listee.id)).toEqual({ listed: true, locality: 'Exempleville' });
	});

	it('refuses a manager writing the row of another organisation', async () => {
		const state = await sqlStateOfFailure(() =>
			withOrg(app, asAdmin(absente), (tx) => tx.execute(repondre(listee, false, 'Exempleville')))
		);
		expect(state).toBe(SQLSTATE.insufficientPrivilege);
		expect(await stored(listee.id)).toEqual({ listed: true, locality: 'Exempleville' });
	});

	it('lets the super-admin answer in the organisation he entered, and nowhere else', async () => {
		const ecrites = await withOrg(superAdmin, absente.id, async (tx) =>
			allRows(
				await tx.execute(sql`
					update "organization_directory" set "locality" = 'Ailleurs', "updated_at" = now()
					returning "organization_id"
				`)
			)
		);
		expect(ecrites).toEqual([{ organization_id: absente.id }]);
	});

	it('gives the public role no right at all on the setting itself', async () => {
		const state = await sqlStateOfFailure(() =>
			visiteur.execute(sql`select count(*) from "organization_directory"`)
		);
		expect(state).toBe(SQLSTATE.insufficientPrivilege);
	});
});

describe('ce que le rôle public énumère', () => {
	it('sees no organisation at all without naming one', async () => {
		const slugs = allRows<{ slug: string }>(
			await visiteur.execute(sql`select "slug" from "organization"`)
		);
		expect(slugs).toEqual([]);
	});

	it('sees nothing that belongs to an organisation without naming one', async () => {
		for (const table of ['course', 'room', 'course_translation', 'session_exception', 'pause']) {
			const rows = allRows(await visiteur.execute(sql`select 1 from ${sql.identifier(table)}`));
			expect(rows, table).toEqual([]);
		}
	});

	it('lists the active organisations of the directory, and them only', async () => {
		const slugs = await annuaire();
		expect(slugs).toContain(listee.slug);
		for (const autre of [absente, muette, suspendue]) expect(slugs).not.toContain(autre.slug);
	});

	it('reads three columns of the directory, and no other', async () => {
		const ligne = firstRow<Record<string, unknown>>(
			await visiteur.execute(
				sql`select * from jadwal.public_directory() where "slug" = ${listee.slug}`
			)
		);
		expect(ligne).toEqual({
			slug: listee.slug,
			name: `Association ${listee.slug}`,
			locality: 'Exempleville'
		});
	});

	it('is called by the public role, and by no other', async () => {
		const appelants = allRows<{ rolname: string }>(
			await owner.execute(sql`
				select r.rolname from pg_roles r
				where r.rolname in ('jadwal_public', 'jadwal_app', 'jadwal_superadmin', 'jadwal_auth')
					and has_function_privilege(r.oid, 'jadwal.public_directory()', 'EXECUTE')
				order by 1
			`)
		).map((row) => row.rolname);
		expect(appelants).toEqual(['jadwal_public']);
		const state = await sqlStateOfFailure(() =>
			app.execute(sql`select count(*) from jadwal.public_directory()`)
		);
		expect(state).toBe(SQLSTATE.insufficientPrivilege);
	});

	it('cannot ask the directory for more than its columns', async () => {
		const state = await sqlStateOfFailure(() =>
			visiteur.execute(sql`select "contact_email" from jadwal.public_directory()`)
		);
		expect(state).toBe(SQLSTATE.undefinedColumn);
	});

	it('hands its whole list over before a search filters it: it is never inlined', async () => {
		// Une fonction SQL simple serait dépliée dans la requête de l'appelant, et sa recherche
		// rejoindrait les conditions de l'annuaire. Une fonction PL/pgSQL à droits du définisseur ne
		// l'est jamais : la recherche ne voit que ce qu'elle a déjà rendu.
		const fonction = firstRow<{ lanname: string; prosecdef: boolean }>(
			await owner.execute(sql`
				select l.lanname, p.prosecdef from pg_proc p join pg_language l on l.oid = p.prolang
				where p.oid = 'jadwal.public_directory()'::regprocedure
			`)
		);
		expect(fonction).toEqual({ lanname: 'plpgsql', prosecdef: true });
	});

	it('puts the maintenance flag back as it found it, in the caller’s transaction', async () => {
		const apres = await visiteur.transaction(async (tx) => {
			await tx.execute(sql`select count(*) from jadwal.public_directory()`);
			return firstRow<{ flag: string | null }>(
				await tx.execute(sql`select current_setting('jadwal.maintenance', true) as flag`)
			);
		});
		expect(apres?.flag ?? '').toBe('');
	});

	it('finds nothing of an absent organisation by searching its name or its locality', async () => {
		const trouvees = allRows(
			await visiteur.execute(sql`
				select "slug" from jadwal.public_directory()
				where "name" ilike ${`%${absente.slug}%`} or "locality" ilike '%Ailleurs%'
			`)
		);
		expect(trouvees).toEqual([]);
	});
});

describe('le lien direct d’une organisation absente', () => {
	it('still reads the organisation, once named by its address', async () => {
		for (const autre of [absente, muette]) {
			const lues = await withPublicOrganization(visiteur, autre.slug, async (tx) =>
				allRows<{ slug: string }>(await tx.execute(sql`select "slug" from "organization"`))
			);
			expect(lues, autre.slug).toEqual([{ slug: autre.slug }]);
		}
	});

	it('still reads its programme, once named', async () => {
		const cours = await withPublicOrganization(visiteur, muette.slug, async (tx) =>
			allRows<{ organization_id: string }>(
				await tx.execute(sql`select "organization_id" from "course"`)
			)
		);
		expect(cours).toEqual([{ organization_id: muette.id }]);
	});

	it('reads only the organisation it names, never another one', async () => {
		const lues = await withPublicOrganization(visiteur, absente.slug, async (tx) =>
			allRows<{ id: string }>(
				await tx.execute(sql`
					select o."id" from "organization" o
					union all select c."organization_id" from "course" c
					union all select r."organization_id" from "room" r
				`)
			)
		);
		expect(new Set(lues.map((row) => row.id))).toEqual(new Set([absente.id]));
	});

	it('still hides a suspended organisation, even named', async () => {
		const lues = await withPublicOrganization(visiteur, suspendue.slug, async (tx) =>
			allRows(await tx.execute(sql`select "slug" from "organization"`))
		);
		expect(lues).toEqual([]);
	});

	it('names nothing when the address does not have the form of one', async () => {
		const lues = await withPublicOrganization(visiteur, `${absente.slug}' or 'x'='x`, async (tx) =>
			allRows(await tx.execute(sql`select "slug" from "organization"`))
		);
		expect(lues).toEqual([]);
	});

	it('reads in a read-only transaction', async () => {
		const mode = await withPublicOrganization(visiteur, absente.slug, async (tx) =>
			firstRow<{ transaction_read_only: string }>(await tx.execute(sql`show transaction_read_only`))
		);
		expect(mode?.transaction_read_only).toBe('on');
	});

	it('forgets the name with the transaction', async () => {
		await withPublicOrganization(visiteur, absente.slug, async () => undefined);
		const apres = allRows(await visiteur.execute(sql`select "slug" from "organization"`));
		expect(apres).toEqual([]);
	});
});

describe('le propriétaire, sans son drapeau', () => {
	it('still reads nothing: the directory lifts the flag for its own read only', async () => {
		const organisations = allRows(await owner.execute(sql`select "slug" from "organization"`));
		const lignes = allRows(await owner.execute(sql`select 1 from "organization_directory"`));
		expect(organisations).toEqual([]);
		expect(lignes).toEqual([]);
	});

	it('writes nothing there without his flag', async () => {
		const ecrites = allRows(
			await owner.execute(sql`
				update "organization_directory" set "locality" = 'Ailleurs'
				where "organization_id" = ${listee.id} returning 1
			`)
		);
		expect(ecrites).toEqual([]);
	});
});
