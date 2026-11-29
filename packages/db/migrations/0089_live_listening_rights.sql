-- @rejouable : ce fichier est écrit à la main et doit pouvoir être rejoué tel quel.
-- « Proposer l'écoute », et les réglages de l'instance (étape 25, chantier E, addenda du
-- 29 novembre 2026 des ADR 0056 et 0057) : ce que Drizzle Kit n'émet pas.
--
-- La migration 0088 ajoute `organization.live_listening` (faux par défaut, donc faux aussi pour
-- chaque organisation qui existait : aucune n'avait jamais diffusé), `organization.offered_live_language`,
-- que la base calcule (les langues quand l'écoute est proposée, une liste vide sinon), et la table
-- `instance_setting`.
--
-- Quatre idées :
-- 1. le rôle applicatif écrit le réglage, colonne par colonne comme le reste des Réglages
--    (migrations 0083 et 0085) ; écrire reste réservé à une personne responsable
--    (`organization_update`, migration 0059) ;
-- 2. **le rôle public ne lit plus la ligne entière de l'organisation** (ADR 0026) : toutes ses
--    colonnes sauf `live_language` et `live_listening`. Il lit l'offre à leur place. Une route
--    publique ne peut donc pas montrer l'écoute d'une organisation qui ne la propose pas, même en
--    oubliant de lire le réglage : elle n'a pas les langues. Une colonne ajoutée plus tard à
--    l'organisation devra être nommée ici pour que le public la lise : la preuve le rappelle ;
-- 3. les réglages de l'instance : une ligne et une seule, lue par le seul super-admin, écrite par
--    lui seul et seulement ses trois colonnes. Sa politique (migration 0088) exige la console (sans
--    organisation), sa propre personne et l'heure de la transaction : l'écriture est signée par la
--    base. Personne ne l'ajoute ni ne la supprime ;
-- 4. la preuve, qui dit l'état entier des droits du rôle applicatif et du rôle public sur
--    l'organisation, et remplace sur ce point celles des migrations 0083 et 0085.
--
-- Au rejeu, la migration 0039 rend d'abord au rôle public la lecture de toute la ligne, 0083 et 0085
-- ramènent les droits du rôle applicatif à leurs colonnes, et celle-ci reprend les deux juste après :
-- l'ordre des fichiers suffit.

-- 1. Le rôle applicatif : le réglage en plus. Le retrait d'abord : il emporte les droits de colonne.
REVOKE UPDATE ON "organization" FROM "jadwal_app";
--> statement-breakpoint
GRANT UPDATE ("name", "time_zone", "accent_color", "greeting", "enabled_language",
	"default_language", "prayer_module", "updated_at",
	"address", "contact_phone", "contact_email", "website", "access_note", "announcement",
	"live_language", "live_listening")
	ON "organization" TO "jadwal_app";
--> statement-breakpoint

-- 2. Le rôle public : toutes les colonnes, sauf les deux du direct ; l'offre à leur place.
REVOKE SELECT ON "organization" FROM "jadwal_public";
--> statement-breakpoint
GRANT SELECT ("id", "slug", "name", "time_zone", "accent_color", "default_language",
	"enabled_language", "status", "prayer_module", "greeting",
	"address", "contact_phone", "contact_email", "website", "access_note", "announcement",
	"offered_live_language", "created_at", "updated_at")
	ON "organization" TO "jadwal_public";
--> statement-breakpoint

-- 3. Les réglages de l'instance. Forçage d'abord : Drizzle sait activer, jamais forcer.
ALTER TABLE "instance_setting" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON "instance_setting" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON "instance_setting" FROM "jadwal_app";
--> statement-breakpoint
REVOKE ALL ON "instance_setting" FROM "jadwal_superadmin";
--> statement-breakpoint
REVOKE ALL ON "instance_setting" FROM "jadwal_auth";
--> statement-breakpoint
REVOKE ALL ON "instance_setting" FROM "jadwal_public";
--> statement-breakpoint
GRANT SELECT, UPDATE ("live_language", "updated_at", "updated_by")
	ON "instance_setting" TO "jadwal_superadmin";
--> statement-breakpoint

-- Les politiques d'entretien du propriétaire (ADR 0019) : la lecture reste ouverte, les écritures
-- exigent le drapeau d'entretien.
DROP POLICY IF EXISTS "instance_setting_owner_select" ON "instance_setting";
--> statement-breakpoint
CREATE POLICY "instance_setting_owner_select" ON "instance_setting"
	AS PERMISSIVE FOR SELECT TO "jadwal_owner" USING (true);
--> statement-breakpoint
DROP POLICY IF EXISTS "instance_setting_owner_insert" ON "instance_setting";
--> statement-breakpoint
CREATE POLICY "instance_setting_owner_insert" ON "instance_setting"
	AS PERMISSIVE FOR INSERT TO "jadwal_owner" WITH CHECK (jadwal.maintenance());
--> statement-breakpoint
DROP POLICY IF EXISTS "instance_setting_owner_update" ON "instance_setting";
--> statement-breakpoint
CREATE POLICY "instance_setting_owner_update" ON "instance_setting"
	AS PERMISSIVE FOR UPDATE TO "jadwal_owner"
	USING (jadwal.maintenance()) WITH CHECK (jadwal.maintenance());
--> statement-breakpoint
DROP POLICY IF EXISTS "instance_setting_owner_delete" ON "instance_setting";
--> statement-breakpoint
CREATE POLICY "instance_setting_owner_delete" ON "instance_setting"
	AS PERMISSIVE FOR DELETE TO "jadwal_owner" USING (jadwal.maintenance());
--> statement-breakpoint

-- La ligne, une fois pour toutes. Rejouée, l'insertion ne fait rien : la clé n'admet que `true`.
DO $ligne$
DECLARE
	avant text := coalesce(current_setting('jadwal.maintenance', true), '');
BEGIN
	PERFORM set_config('jadwal.maintenance', 'on', true);
	INSERT INTO "instance_setting" ("id") VALUES (true) ON CONFLICT ("id") DO NOTHING;
	PERFORM set_config('jadwal.maintenance', avant, true);
END
$ligne$;
--> statement-breakpoint

-- 4. La preuve, dans la même transaction.
DO $verifie$
DECLARE
	o CONSTANT text := 'public.organization';
	i CONSTANT text := 'public.instance_setting';
	ecrites CONSTANT text[] := ARRAY['name', 'time_zone', 'accent_color', 'greeting',
		'enabled_language', 'default_language', 'prayer_module', 'updated_at',
		'address', 'contact_phone', 'contact_email', 'website', 'access_note', 'announcement',
		'live_language', 'live_listening'];
	cachees CONSTANT text[] := ARRAY['live_language', 'live_listening'];
	signees CONSTANT text[] := ARRAY['live_language', 'updated_at', 'updated_by'];
	colonne text;
	role_name text;
BEGIN
	-- Le réglage existe, obligatoire, faux par défaut ; l'offre est calculée par la base, de lui.
	IF NOT EXISTS (
		SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE a.attrelid = o::regclass AND a.attname = 'live_listening' AND a.attnotnull
			AND a.atttypid = 'boolean'::regtype AND a.attgenerated = ''
			AND pg_get_expr(d.adbin, d.adrelid) = 'false'
	) THEN
		RAISE EXCEPTION 'organization.live_listening : manque, ou n''est pas un booléen obligatoire, faux par défaut';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE a.attrelid = o::regclass AND a.attname = 'offered_live_language' AND a.attnotnull
			AND a.atttypid = 'text[]'::regtype AND a.attgenerated = 's'
			AND pg_get_expr(d.adbin, d.adrelid)
				~ '^\s*CASE\s+WHEN\s+live_listening\s+THEN\s+live_language\s+ELSE\s+''\{\}''::text\[\]\s+END\s*$'
	) THEN
		RAISE EXCEPTION 'organization.offered_live_language : manque, ou n''est pas calculée du réglage et des langues';
	END IF;

	-- Le rôle applicatif : ces colonnes, et aucune autre. Jamais toute la ligne.
	IF has_table_privilege('jadwal_app', o, 'UPDATE') THEN
		RAISE EXCEPTION 'organization : jadwal_app modifie toute la ligne';
	END IF;
	FOR colonne IN
		SELECT attname FROM pg_attribute WHERE attrelid = o::regclass AND attnum > 0 AND NOT attisdropped
	LOOP
		IF has_column_privilege('jadwal_app', o, colonne, 'UPDATE') <> (colonne = ANY (ecrites)) THEN
			RAISE EXCEPTION 'organization : droit de modification de jadwal_app faux sur %', colonne;
		END IF;
	END LOOP;
	IF NOT EXISTS (
		SELECT 1 FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'organization'
			AND policyname = 'organization_update' AND cmd = 'UPDATE'
			AND roles = ARRAY['jadwal_app']::name[]
			AND qual LIKE '%is_org_admin()%' AND with_check LIKE '%is_org_admin()%'
	) THEN
		RAISE EXCEPTION 'organization_update : n''exige plus une personne responsable';
	END IF;

	-- Le rôle public : toutes les colonnes, sauf les deux du direct. Jamais toute la ligne.
	IF has_table_privilege('jadwal_public', o, 'SELECT') THEN
		RAISE EXCEPTION 'organization : le rôle public lit toute la ligne, langues du direct comprises';
	END IF;
	FOR colonne IN
		SELECT attname FROM pg_attribute WHERE attrelid = o::regclass AND attnum > 0 AND NOT attisdropped
	LOOP
		IF has_column_privilege('jadwal_public', o, colonne, 'SELECT') = (colonne = ANY (cachees)) THEN
			RAISE EXCEPTION 'organization : droit de lecture du rôle public faux sur %', colonne;
		END IF;
	END LOOP;

	-- Le super-admin garde toute la ligne (ADR 0025).
	IF NOT (has_table_privilege('jadwal_superadmin', o, 'SELECT')
		AND has_table_privilege('jadwal_superadmin', o, 'UPDATE')) THEN
		RAISE EXCEPTION 'organization : le super-admin a perdu la lecture ou la modification';
	END IF;

	-- Le rôle public et celui de la connexion n'écrivent rien.
	FOREACH role_name IN ARRAY ARRAY['jadwal_public', 'jadwal_auth', 'public'] LOOP
		IF has_any_column_privilege(role_name, o, 'INSERT, UPDATE')
			OR has_table_privilege(role_name, o, 'DELETE, TRUNCATE') THEN
			RAISE EXCEPTION 'organization : % y écrit', role_name;
		END IF;
	END LOOP;

	-- Les réglages de l'instance : sécurité de ligne forcée, une ligne et une seule.
	IF NOT EXISTS (
		SELECT 1 FROM pg_class WHERE oid = i::regclass AND relrowsecurity AND relforcerowsecurity
	) THEN
		RAISE EXCEPTION 'instance_setting : sécurité de ligne non activée ou non forcée';
	END IF;
	IF (SELECT count(*) FROM "instance_setting") <> 1 THEN
		RAISE EXCEPTION 'instance_setting : il faut une ligne et une seule';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = i::regclass AND conname = 'instance_setting_single_ck' AND contype = 'c'
			AND convalidated AND pg_get_constraintdef(oid) ~* 'IS\s+TRUE'
	) OR NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = i::regclass AND conname = 'instance_setting_live_language_ck' AND contype = 'c'
			AND convalidated AND pg_get_constraintdef(oid) ~* 'cardinality'
			AND pg_get_constraintdef(oid) LIKE '%''fr''%''de''%''it''%''en''%''sq''%''bs''%''tr''%'
	) THEN
		RAISE EXCEPTION 'instance_setting : contrainte de la ligne unique ou des langues absente';
	END IF;

	-- Le super-admin lit, et n'écrit que ses trois colonnes ; il n'ajoute ni ne supprime rien.
	IF NOT has_table_privilege('jadwal_superadmin', i, 'SELECT')
		OR has_table_privilege('jadwal_superadmin', i, 'UPDATE')
		OR has_table_privilege('jadwal_superadmin', i, 'INSERT, DELETE, TRUNCATE')
		OR has_any_column_privilege('jadwal_superadmin', i, 'INSERT') THEN
		RAISE EXCEPTION 'instance_setting : le super-admin doit lire, et n''écrire que ses colonnes';
	END IF;
	FOR colonne IN
		SELECT attname FROM pg_attribute WHERE attrelid = i::regclass AND attnum > 0 AND NOT attisdropped
	LOOP
		IF has_column_privilege('jadwal_superadmin', i, colonne, 'UPDATE') <> (colonne = ANY (signees)) THEN
			RAISE EXCEPTION 'instance_setting : droit de modification du super-admin faux sur %', colonne;
		END IF;
	END LOOP;

	-- Son écriture vient de la console, signée de sa personne, à l'heure de la transaction.
	IF NOT EXISTS (
		SELECT 1 FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'instance_setting'
			AND policyname = 'instance_setting_superadmin_update' AND cmd = 'UPDATE'
			AND roles = ARRAY['jadwal_superadmin']::name[]
			AND qual LIKE '%jadwal.org_id%'
			AND with_check LIKE '%jadwal.org_id%'
			AND with_check LIKE '%updated_by = ( SELECT jadwal.current_user_id()%'
			AND with_check LIKE '%updated_at = now()%'
			AND with_check NOT LIKE '% OR %'
	) THEN
		RAISE EXCEPTION 'instance_setting_superadmin_update : n''exige plus la console, la signature et l''heure';
	END IF;
	-- Aucune autre politique d'écriture que celles du propriétaire, sous son drapeau.
	IF EXISTS (
		SELECT 1 FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'instance_setting'
			AND policyname <> 'instance_setting_superadmin_update'
			AND cmd <> 'SELECT'
			AND NOT (roles = ARRAY['jadwal_owner']::name[] AND coalesce(qual, with_check) LIKE '%maintenance()%')
	) THEN
		RAISE EXCEPTION 'instance_setting : une politique d''écriture de trop';
	END IF;

	-- Les autres rôles ne la voient même pas.
	FOREACH role_name IN ARRAY ARRAY['jadwal_app', 'jadwal_public', 'jadwal_auth', 'public'] LOOP
		IF has_any_column_privilege(role_name, i, 'SELECT, INSERT, UPDATE')
			OR has_table_privilege(role_name, i, 'DELETE, TRUNCATE') THEN
			RAISE EXCEPTION 'instance_setting : % y a un droit', role_name;
		END IF;
	END LOOP;
END
$verifie$;
