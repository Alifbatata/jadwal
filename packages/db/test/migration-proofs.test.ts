// Les preuves des migrations 0073, 0074, 0075, 0076, 0081, 0083, 0085 et 0089 voient un état
// affaibli (étape 20, relecture du chantier 1 ; étape 22 pour 0076 et 0081 ; étape 24 pour 0083 ;
// étape 25 pour 0085 et 0089). La preuve de 0079
// n'est plus jouée ici :
// elle disait que le super-admin lit la table des demandes et ne fait que lire, ce que 0081 change ;
// la preuve de 0081 dit l'état entier de cette table, et reprend chacun de ses cas.
//
// Chaque migration écrite à la main finit par un bloc `DO $verifie$` qui lève si l'état n'est pas
// exactement celui qu'elle annonce. Une preuve qui ne lit que des fragments laisse passer une règle
// qui ne demande plus rien : `or true` dans une branche, des secondes non bornées, une seconde
// politique de suppression qui s'ajoute à la première. Chaque essai pose un tel état, joue le bloc
// du fichier tel qu'il est, et attend son refus ; puis le même bloc passe sur l'état que la
// migration laisse. Tout se joue sous le propriétaire, dans une transaction annulée à la fin : la
// base de test n'en garde rien.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database, DatabaseHandle, Transaction } from '../src/index.js';
import { openDatabase, sqlStateOf } from './helpers.js';

const migrationsDir = join(dirname(dirname(fileURLToPath(import.meta.url))), 'migrations');

let ownerHandle: DatabaseHandle;
let owner: Database;

beforeAll(() => {
	ownerHandle = openDatabase('owner');
	owner = ownerHandle.db;
});

afterAll(async () => {
	await ownerHandle?.close();
});

/** Le bloc de preuve d'un fichier de migration, tel que Drizzle l'envoie. */
function preuve(tag: string): string {
	const bloc = readFileSync(join(migrationsDir, `${tag}.sql`), 'utf8')
		.split('--> statement-breakpoint')
		.map((text) => text.trim())
		.find((text) =>
			text
				.replace(/^--.*$/gm, '')
				.trim()
				.startsWith('DO $verifie$')
		);
	if (!bloc) throw new Error(`${tag} : pas de bloc $verifie$`);
	return bloc;
}

/**
 * La migration 0089 donne au rôle applicatif « proposer l'écoute », et retire au rôle public la
 * lecture de toute la ligne de l'organisation. Les preuves de 0083 et 0085 disent l'état que leur
 * migration laisse : leurs essais partent donc de l'état d'avant 0089.
 */
const AVANT_0089 = [
	`revoke update ("live_listening") on "organization" from jadwal_app`,
	`grant select on "organization" to jadwal_public`
];

/** L'erreur qui annule une transaction d'essai, une fois le résultat lu. */
class Annulee extends Error {}

/**
 * Pose `etat` dans une transaction du propriétaire, joue la preuve de `tag` dans un point de
 * sauvegarde, puis annule tout. Rend le refus de la preuve, ou `null` si elle passe.
 */
async function refusDeLaPreuve(
	tag: string,
	etat: readonly string[]
): Promise<{ code: string | undefined; message: string } | null> {
	let refus: { code: string | undefined; message: string } | null | undefined;
	try {
		await owner.transaction(async (tx: Transaction) => {
			for (const instruction of etat) await tx.execute(sql.raw(instruction));
			try {
				await tx.transaction((point) => point.execute(sql.raw(preuve(tag))));
				refus = null;
			} catch (error) {
				let cause: unknown = error;
				while (cause instanceof Error && typeof (cause as { code?: unknown }).code !== 'string') {
					cause = (cause as { cause?: unknown }).cause;
				}
				refus = {
					code: sqlStateOf(error),
					message: cause instanceof Error ? cause.message : String(error)
				};
			}
			throw new Annulee();
		});
	} catch (error) {
		if (!(error instanceof Annulee)) throw error;
	}
	if (refus === undefined) throw new Error('essai sans résultat');
	return refus;
}

describe('la preuve de la migration 0081 (les demandes d’accès, et la réponse)', () => {
	const TAG = '0081_access_request_resolve_rights';

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		[
			'row level security no longer forced',
			[`alter table "access_request" no force row level security`]
		],
		['the public role reading the table', [`grant select on "access_request" to jadwal_public`]],
		[
			'the super-admin rewriting what a request says',
			[`grant update ("email") on "access_request" to jadwal_superadmin`]
		],
		[
			'the super-admin writing every column',
			[`grant update on "access_request" to jadwal_superadmin`]
		],
		[
			'the super-admin no longer answering',
			[`revoke update on "access_request" from jadwal_superadmin`]
		],
		['the super-admin deleting', [`grant delete on "access_request" to jadwal_superadmin`]],
		[
			'an answer from inside an organisation',
			[
				`alter policy "access_request_superadmin_resolve" on "access_request"
					using ("status" = 'pending')`
			]
		],
		[
			'an answer that changes an answered request',
			[
				`alter policy "access_request_superadmin_resolve" on "access_request"
					using ((select coalesce(current_setting('jadwal.org_id', true), '')) = '')`
			]
		],
		[
			'an answer dated by the screen',
			[
				`alter policy "access_request_superadmin_resolve" on "access_request"
					with check ("status" in ('accepted', 'refused'))`
			]
		],
		[
			'an answer that puts a request back to pending',
			[
				`alter policy "access_request_superadmin_resolve" on "access_request"
					with check ("status" in ('pending', 'accepted', 'refused') and "resolved_at" = now())`
			]
		],
		[
			'the answer taken away',
			[`drop policy "access_request_superadmin_resolve" on "access_request"`]
		],
		['the application role deleting', [`grant delete on "access_request" to jadwal_app`]],
		[
			'a second policy that opens the table to the public role',
			[
				`create policy "access_request_public_select" on "access_request" as permissive
					for select to jadwal_public using (true)`
			]
		],
		[
			'the super-admin reading from inside an organisation',
			[
				`alter policy "access_request_superadmin_select" on "access_request"
					using ((select coalesce(current_setting('jadwal.org_id', true), '')) = '' or true)`
			]
		],
		[
			'a purge that keeps answered requests longer',
			[
				`alter policy "access_request_owner_purge" on "access_request" using (
					("status" <> 'pending' and "resolved_at" < now() - interval '400 days')
					or ("status" = 'pending' and "created_at" < now() - interval '12 months'))`
			]
		],
		[
			'the writing function open to the application role',
			[
				`grant execute on function jadwal.request_access(text, text, text, text, text, text)
					to jadwal_app`
			]
		],
		[
			'the writing function taken from the public role',
			[
				`revoke execute on function jadwal.request_access(text, text, text, text, text, text)
					from jadwal_public`
			]
		],
		[
			'the purge open to the public role',
			[`grant execute on function jadwal.purge_access_requests() to jadwal_public`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(
				/^(jadwal\.)?(access_request|request_access|purge_access_requests)/
			)
		});
	});
});

describe('la preuve de la migration 0083 (ce que l’organisation dit d’elle)', () => {
	const TAG = '0083_organization_info_rights';
	// La migration 0085 donne en plus au rôle applicatif les langues du direct. La preuve de 0083 dit
	// l'état que 0083 laisse : chaque essai part donc de cet état, la colonne du direct retirée.
	const AVANT_0085 = [
		...AVANT_0089,
		`revoke update ("live_language") on "organization" from jadwal_app`
	];

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, AVANT_0085)).toBeNull();
	});

	it.each([
		[
			'the application role writing the whole row again',
			[`grant update on "organization" to jadwal_app`]
		],
		[
			'the application role writing the public address',
			[`grant update ("slug") on "organization" to jadwal_app`]
		],
		[
			'the application role writing the state of the organisation',
			[`grant update ("status") on "organization" to jadwal_app`]
		],
		[
			'a piece of information the application role can no longer write',
			[`revoke update ("announcement") on "organization" from jadwal_app`]
		],
		[
			'a setting the application role can no longer write',
			[`revoke update ("greeting") on "organization" from jadwal_app`]
		],
		[
			'an editor writing the information',
			[
				`alter policy "organization_update" on "organization"
					using ("id" = (select jadwal.current_org_id()))
					with check ("id" = (select jadwal.current_org_id()))`
			]
		],
		[
			'a piece of information that lost its constraint',
			[`alter table "organization" drop constraint "organization_website_ck"`]
		],
		[
			'a piece of information that became mandatory',
			[
				// Sous le drapeau d'entretien : hors de lui, le propriétaire n'écrit aucune ligne (ADR 0019).
				`set local jadwal.maintenance = 'on'`,
				`update "organization" set "address" = 'x' where "address" is null`,
				`alter table "organization" alter column "address" set not null`
			]
		],
		['a column that went away', [`alter table "organization" drop column "access_note"`]],
		['the super-admin losing the row', [`revoke update on "organization" from jadwal_superadmin`]],
		['the public role no longer reading', [`revoke select on "organization" from jadwal_public`]],
		[
			'the public role writing a piece of information',
			[`grant update ("announcement") on "organization" to jadwal_public`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, [...AVANT_0085, ...etat])).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^organization(\.|_update| )/)
		});
	});
});

describe('la preuve de la migration 0085 (qui diffuse, et vers quelles langues)', () => {
	const TAG = '0085_live_broadcast_rights';

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, AVANT_0089)).toBeNull();
	});

	it.each([
		[
			'the application role writing a whole membership again',
			[`grant update on "membership" to jadwal_app`]
		],
		[
			'the application role moving a membership to another account',
			[`grant update ("user_id") on "membership" to jadwal_app`]
		],
		[
			'the permission the application role can no longer write',
			[`revoke update ("can_broadcast") on "membership" from jadwal_app`]
		],
		[
			'the live languages the application role can no longer write',
			[`revoke update ("live_language") on "organization" from jadwal_app`]
		],
		[
			'the application role writing the public address',
			[`grant update ("slug") on "organization" to jadwal_app`]
		],
		[
			'an editor giving the permission',
			[
				`alter policy "membership_update" on "membership"
					using ("organization_id" = (select jadwal.current_org_id()))
					with check ("organization_id" = (select jadwal.current_org_id()))`
			]
		],
		[
			'an invitee who gives herself the permission',
			[
				`alter policy "membership_insert" on "membership" with check (
					"organization_id" = (select jadwal.current_org_id())
					and "user_id" = (select jadwal.current_user_id())
					and jadwal.invited("organization_id", "user_id", "role"))`
			]
		],
		[
			'a permission given by default',
			[`alter table "membership" alter column "can_broadcast" set default true`]
		],
		[
			'live languages that lost their constraint',
			[`alter table "organization" drop constraint "organization_live_language_ck"`]
		],
		[
			'the super-admin losing a membership',
			[`revoke update on "membership" from jadwal_superadmin`]
		],
		[
			'the public role giving the permission',
			[`grant update ("can_broadcast") on "membership" to jadwal_public`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, [...AVANT_0089, ...etat])).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^(membership|organization)(\.|_update|_insert|_live| )/)
		});
	});
});

describe('la preuve de la migration 0089 (proposer l’écoute, et les réglages de l’instance)', () => {
	const TAG = '0089_live_listening_rights';
	/** Le drapeau d'entretien : hors de lui, le propriétaire n'écrit aucune ligne (ADR 0019). */
	const ENTRETIEN = `set local jadwal.maintenance = 'on'`;
	const CONSOLE = `(select coalesce(current_setting('jadwal.org_id', true), '')) = ''`;

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		[
			'the application role writing the whole row again',
			[`grant update on "organization" to jadwal_app`]
		],
		[
			'the setting the application role can no longer write',
			[`revoke update ("live_listening") on "organization" from jadwal_app`]
		],
		[
			'an editor turning listening on',
			[
				`alter policy "organization_update" on "organization"
					using ("id" = (select jadwal.current_org_id()))
					with check ("id" = (select jadwal.current_org_id()))`
			]
		],
		[
			'listening offered by default',
			[`alter table "organization" alter column "live_listening" set default true`]
		],
		[
			'an offer that no longer follows the setting',
			[
				`alter table "organization" drop column "offered_live_language"`,
				`alter table "organization" add column "offered_live_language" text[]
					generated always as ("live_language") stored not null`,
				`grant select ("offered_live_language") on "organization" to jadwal_public`
			]
		],
		[
			'the public role reading the whole row again',
			[`grant select on "organization" to jadwal_public`]
		],
		[
			'the public role reading the live languages',
			[`grant select ("live_language") on "organization" to jadwal_public`]
		],
		[
			'the public role reading the setting',
			[`grant select ("live_listening") on "organization" to jadwal_public`]
		],
		[
			'the public role no longer reading the offer',
			[`revoke select ("offered_live_language") on "organization" from jadwal_public`]
		],
		[
			'the public role no longer reading the name',
			[`revoke select ("name") on "organization" from jadwal_public`]
		],
		[
			'the public role turning listening on',
			[`grant update ("live_listening") on "organization" to jadwal_public`]
		],
		['the super-admin losing the row', [`revoke update on "organization" from jadwal_superadmin`]],
		[
			'instance settings without forced row security',
			[`alter table "instance_setting" no force row level security`]
		],
		['instance settings without their row', [ENTRETIEN, `delete from "instance_setting"`]],
		[
			'instance settings whose languages lost their constraint',
			[`alter table "instance_setting" drop constraint "instance_setting_live_language_ck"`]
		],
		['the super-admin adding a row', [`grant insert on "instance_setting" to jadwal_superadmin`]],
		[
			'the super-admin writing the whole row',
			[`grant update on "instance_setting" to jadwal_superadmin`]
		],
		[
			'the super-admin no longer able to sign the hour',
			[`revoke update ("updated_at") on "instance_setting" from jadwal_superadmin`]
		],
		[
			'an unsigned write',
			[
				`alter policy "instance_setting_superadmin_update" on "instance_setting"
					with check (${CONSOLE})`
			]
		],
		[
			'a signature that anything satisfies',
			[
				`alter policy "instance_setting_superadmin_update" on "instance_setting"
					with check (${CONSOLE} and "updated_by" = (select jadwal.current_user_id())
						and "updated_at" = now() or true)`
			]
		],
		[
			'a write from inside an organisation',
			[`alter policy "instance_setting_superadmin_update" on "instance_setting" using (true)`]
		],
		[
			'a second write policy, for the application role',
			[
				`create policy "instance_setting_app_update" on "instance_setting"
					for update to jadwal_app using (true) with check (true)`
			]
		],
		[
			'the application role reading the instance',
			[`grant select on "instance_setting" to jadwal_app`]
		],
		[
			'the public role reading the instance',
			[`grant select ("live_language") on "instance_setting" to jadwal_public`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(
				/^(organization|instance_setting)(\.|_update|_superadmin_update| )/
			)
		});
	});
});

describe('la preuve de la migration 0091 (l’annuaire)', () => {
	const TAG = '0091_directory_rights';
	const SLUG_NOMME = `"slug" = (select current_setting('jadwal.public_slug', true))`;
	/** L'annuaire réécrit, de la même forme que celui du fichier sauf ce que `requete` change. */
	const annuaire = (
		requete: string,
		fin = `PERFORM set_config('jadwal.maintenance', avant, true);`
	) => [
		`create or replace function "jadwal"."public_directory"()
			returns table ("slug" text, "name" text, "locality" text)
			language plpgsql security definer set search_path = public, pg_temp
			as $fn$
			declare avant text := coalesce(current_setting('jadwal.maintenance', true), '');
			begin
				perform set_config('jadwal.maintenance', 'on', true);
				return query ${requete};
				${fin}
			end $fn$`
	];
	const LISTEES = `select o."slug", o."name", d."locality" from public."organization" o
		join public."organization_directory" d on d."organization_id" = o."id"`;

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		[
			'the setting table without forced row security',
			[`alter table "organization_directory" no force row level security`]
		],
		[
			'organisations listed by default',
			[`alter table "organization_directory" alter column "listed" set default true`]
		],
		[
			'a listed organisation without a locality',
			[`alter table "organization_directory" drop constraint "organization_directory_listed_ck"`]
		],
		[
			'a locality without bounds',
			[`alter table "organization_directory" drop constraint "organization_directory_locality_ck"`]
		],
		[
			'the public role reading the setting',
			[`grant select on "organization_directory" to jadwal_public`]
		],
		[
			'the application role no longer able to answer',
			[`revoke insert on "organization_directory" from jadwal_app`]
		],
		[
			'an editor answering for the organisation',
			[
				`alter policy "organization_directory_update" on "organization_directory"
					using ("organization_id" = (select jadwal.current_org_id()))
					with check ("organization_id" = (select jadwal.current_org_id()))`
			]
		],
		[
			'the public role reading any active organisation, unnamed',
			[`alter policy "organization_public_select" on "organization" using ("status" = 'active')`]
		],
		[
			'a named organisation, or any other (or true)',
			[
				`alter policy "organization_public_select" on "organization"
					using ("status" = 'active' and ${SLUG_NOMME} or true)`
			]
		],
		[
			'a second public policy that lists every organisation',
			[
				`create policy "organization_public_list" on "organization" as permissive for select
					to jadwal_public using ("status" = 'active')`
			]
		],
		['a directory that lists the absent', annuaire(`${LISTEES} where o."status" = 'active'`)],
		['a directory that lists the suspended', annuaire(`${LISTEES} where d."listed"`)],
		[
			// La requête du fichier, mot pour mot : seule la remise du drapeau manque.
			'a directory that leaves the flag up',
			annuaire(`${LISTEES} WHERE o."status" = 'active' AND d."listed" ORDER BY o."slug"`, '')
		],
		[
			'a directory that hands out one more column',
			[
				`drop function "jadwal"."public_directory"()`,
				`create function "jadwal"."public_directory"()
					returns table ("slug" text, "name" text, "locality" text, "contact_email" text)
					language sql security definer set search_path = public, pg_temp
					as $fn$ select null::text, null::text, null::text, null::text $fn$`,
				`grant execute on function "jadwal"."public_directory"() to jadwal_public`
			]
		],
		[
			'a directory run with the rights of its caller',
			[`alter function "jadwal"."public_directory"() security invoker`]
		],
		[
			'a directory without a fixed search path',
			[`alter function "jadwal"."public_directory"() reset search_path`]
		],
		[
			'the application role calling the directory',
			[`grant execute on function "jadwal"."public_directory"() to jadwal_app`]
		],
		[
			'every role calling the directory',
			[`grant execute on function "jadwal"."public_directory"() to public`]
		],
		[
			'the public role no longer calling the directory',
			[`revoke execute on function "jadwal"."public_directory"() from jadwal_public`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(
				/^(organization_directory|organization_public_select|organization|jadwal\.public_directory)( |\.)/
			)
		});
	});
});

describe('la preuve de la migration 0076 (plus aucun plan)', () => {
	const TAG = '0076_organization_plan_drop';

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		[
			'the plan column back, with its rule',
			[
				`alter table "organization" add column "plan" text default 'free' not null`,
				`alter table "organization" add constraint "organization_plan_ck"
					check (("plan" in ('free', 'sponsored', 'paid')) is true)`
			]
		],
		[
			'the plan column back, without its rule',
			[`alter table "organization" add column "plan" text`]
		],
		[
			'the rule alone, under its name',
			[`alter table "organization" add constraint "organization_plan_ck" check (true)`]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^organization : /)
		});
	});
});

describe('la preuve de la migration 0075 (forme d’une exception)', () => {
	const TAG = '0075_session_exception_cancelled_where_moved';

	/** La contrainte de forme, écrite par branche : chacune remplace celle du fichier. */
	const forme = (annulation: string, deplacement: string) => [
		`alter table "session_exception" drop constraint "session_exception_shape_ck"`,
		`alter table "session_exception" add constraint "session_exception_shape_ck" check ((case "kind"
			when 'cancelled' then ${annulation}
			when 'moved' then ${deplacement}
			else false end) is true)`
	];
	const RIEN = `("to_date" is null and "to_start" is null)`;
	const ARRIVEE = `("to_date" is not null and "to_start" is not null
		and "to_start" < time '24:00:00' and extract(second from "to_start") = 0)`;
	const SECONDES_LIBRES = `("to_date" is not null and "to_start" is not null
		and "to_start" < time '24:00:00' and extract(second from "to_start") >= 0)`;

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		['the form of migration 0003, a cancellation without arrival only', forme(RIEN, ARRIVEE)],
		[
			'a cancellation that takes anything (or true)',
			forme(`${RIEN} or ${ARRIVEE} or true`, ARRIVEE)
		],
		['a move that takes anything (or true)', forme(`${RIEN} or ${ARRIVEE}`, `${ARRIVEE} or true`)],
		[
			'seconds left unbounded in both branches',
			forme(`${RIEN} or ${SECONDES_LIBRES}`, SECONDES_LIBRES)
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^session_exception_shape_ck : n'a pas la forme annoncée/)
		});
	});
});

describe('la preuve de la migration 0074 (une lettre dans l’adresse publique)', () => {
	const TAG = '0074_organization_slug_letter';
	const regle = (condition: string) => [
		`alter table "organization" drop constraint "organization_slug_letter_ck"`,
		`alter table "organization" add constraint "organization_slug_letter_ck" check (${condition})`
	];

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		['a rule not closed by is true', regle(`"slug" ~ '[a-z]'`)],
		['a rule that asks for nothing (or true)', regle(`("slug" ~ '[a-z]' or true) is true`)],
		['a rule that asks for a digit instead', regle(`("slug" ~ '[a-z0-9]') is true`)]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^organization_slug_letter_ck : /)
		});
	});
});

describe('la preuve de la migration 0073 (supprimer une session du vendredi)', () => {
	const TAG = '0073_course_delete_friday_by_manager';

	it('passes on the state the migration leaves', async () => {
		expect(await refusDeLaPreuve(TAG, [])).toBeNull();
	});

	it.each([
		[
			'the Friday branch put back into course_delete',
			[
				`alter policy "course_delete" on "course" to jadwal_app using ("organization_id" = (select jadwal.current_org_id())
					and ("kind" = 'jumua' or (select jadwal.is_org_admin())))`
			]
		],
		[
			'a second delete policy that opens Friday sessions to the editor',
			[
				`create policy "course_delete_jumua" on "course" as permissive for delete to jadwal_app
					using ("organization_id" = (select jadwal.current_org_id()) and "kind" = 'jumua')`
			]
		],
		[
			'a policy for every command, without the manager',
			[
				`create policy "course_all" on "course" as permissive for all to jadwal_app
					using ("organization_id" = (select jadwal.current_org_id()))`
			]
		],
		[
			'a delete policy for every role',
			[
				`create policy "course_delete_public" on "course" as permissive for delete to public
					using ("organization_id" = (select jadwal.current_org_id()))`
			]
		]
	])('refuses %s', async (_cas, etat) => {
		expect(await refusDeLaPreuve(TAG, etat)).toEqual({
			code: 'P0001',
			message: expect.stringMatching(/^course(_delete)? : /)
		});
	});
});
