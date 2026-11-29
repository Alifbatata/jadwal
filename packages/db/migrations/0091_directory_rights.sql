-- @rejouable : ce fichier est écrit à la main et doit pouvoir être rejoué tel quel.
-- L'annuaire (étape 26, ADR 0060) : ce que Drizzle Kit n'émet pas.
--
-- La migration 0090 crée `organization_directory` (une ligne par organisation qui a répondu,
-- `listed` faux par défaut ; sans ligne, une organisation n'est pas dans l'annuaire), et change la
-- politique publique de l'organisation : le rôle public ne lit plus qu'une organisation que sa
-- transaction nomme par son identifiant d'URL (`jadwal.public_slug`). Il ne peut donc plus les
-- énumérer.
--
-- Quatre idées :
-- 1. la table du réglage est forcée, et ses droits sont ceux que les boucles des migrations 0034
--    et 0039 donnent au rejeu : les quatre opérations au rôle applicatif et au super-admin, rien au
--    rôle public, ni à la connexion. Écrire reste réservé à la personne responsable, par les
--    politiques de 0090 ;
-- 2. les politiques d'entretien du propriétaire, comme partout (ADR 0019) ;
-- 3. **l'annuaire, par une fonction**, `jadwal.public_directory()`, la seule façon pour le rôle public
--    d'énumérer des organisations : celles qui sont actives et listées, et seulement leur identifiant
--    d'URL, leur nom et leur localité. Elle rend sa liste entière avant qu'une recherche la filtre :
--    une condition de l'appelant n'est jamais évaluée sur une organisation absente, donc ni le
--    résultat ni le temps de la réponse ne disent rien d'elle. `SECURITY DEFINER`, avec les
--    précautions de `all_memberships` (migration 0086) : chemin de recherche figé, `pg_temp` en
--    dernier, droit d'exécution retiré à tous puis donné au seul rôle public. Le propriétaire ne lit
--    les organisations que sous son drapeau d'entretien : la fonction le lève le temps de la lecture,
--    puis le remet comme elle l'a trouvé. Ses deux conditions sont donc écrites dans sa requête, et la
--    preuve les relit. Volatile, parce qu'elle lève un drapeau ; aucune politique ne l'appelle ;
-- 4. la preuve, qui dit l'état entier : la table, ses droits, la fonction, ses droits, et la
--    politique publique de l'organisation.

-- 1. La table du réglage. Forçage d'abord : Drizzle sait activer, jamais forcer.
ALTER TABLE "organization_directory" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "organization_directory" TO "jadwal_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "organization_directory" TO "jadwal_superadmin";
--> statement-breakpoint
REVOKE ALL ON "organization_directory" FROM "jadwal_public";
--> statement-breakpoint
REVOKE ALL ON "organization_directory" FROM "jadwal_auth";
--> statement-breakpoint
REVOKE ALL ON "organization_directory" FROM PUBLIC;
--> statement-breakpoint

-- 2. Les politiques d'entretien du propriétaire : la boucle de 0019 les créerait au rejeu.
DROP POLICY IF EXISTS "organization_directory_owner_select" ON "organization_directory";
--> statement-breakpoint
CREATE POLICY "organization_directory_owner_select" ON "organization_directory"
	AS PERMISSIVE FOR SELECT TO "jadwal_owner" USING (jadwal.maintenance());
--> statement-breakpoint
DROP POLICY IF EXISTS "organization_directory_owner_insert" ON "organization_directory";
--> statement-breakpoint
CREATE POLICY "organization_directory_owner_insert" ON "organization_directory"
	AS PERMISSIVE FOR INSERT TO "jadwal_owner" WITH CHECK (jadwal.maintenance());
--> statement-breakpoint
DROP POLICY IF EXISTS "organization_directory_owner_update" ON "organization_directory";
--> statement-breakpoint
CREATE POLICY "organization_directory_owner_update" ON "organization_directory"
	AS PERMISSIVE FOR UPDATE TO "jadwal_owner"
	USING (jadwal.maintenance()) WITH CHECK (jadwal.maintenance());
--> statement-breakpoint
DROP POLICY IF EXISTS "organization_directory_owner_delete" ON "organization_directory";
--> statement-breakpoint
CREATE POLICY "organization_directory_owner_delete" ON "organization_directory"
	AS PERMISSIVE FOR DELETE TO "jadwal_owner" USING (jadwal.maintenance());
--> statement-breakpoint

-- 3. L'annuaire.
CREATE OR REPLACE FUNCTION "jadwal"."public_directory"()
RETURNS TABLE ("slug" text, "name" text, "locality" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
	avant text := coalesce(current_setting('jadwal.maintenance', true), '');
BEGIN
	PERFORM set_config('jadwal.maintenance', 'on', true);
	RETURN QUERY
		SELECT o."slug", o."name", d."locality"
		FROM public."organization" o
		JOIN public."organization_directory" d ON d."organization_id" = o."id"
		WHERE o."status" = 'active' AND d."listed"
		ORDER BY lower(o."name"), lower(d."locality"), o."slug";
	PERFORM set_config('jadwal.maintenance', avant, true);
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "jadwal"."public_directory"() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "jadwal"."public_directory"() TO "jadwal_public";
--> statement-breakpoint

-- 4. La preuve, dans la même transaction.
DO $verifie$
DECLARE
	o CONSTANT text := 'public.organization';
	d CONSTANT text := 'public.organization_directory';
	f CONSTANT text := 'jadwal.public_directory()';
	corps text;
	role_name text;
BEGIN
	-- La table : sécurité de ligne forcée, le réglage obligatoire et faux par défaut.
	IF NOT EXISTS (
		SELECT 1 FROM pg_class WHERE oid = d::regclass AND relrowsecurity AND relforcerowsecurity
	) THEN
		RAISE EXCEPTION 'organization_directory : sécurité de ligne non activée ou non forcée';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_attribute a JOIN pg_attrdef x ON x.adrelid = a.attrelid AND x.adnum = a.attnum
		WHERE a.attrelid = d::regclass AND a.attname = 'listed' AND a.attnotnull
			AND a.atttypid = 'boolean'::regtype AND pg_get_expr(x.adbin, x.adrelid) = 'false'
	) THEN
		RAISE EXCEPTION 'organization_directory.listed : manque, ou n''est pas un booléen obligatoire, faux par défaut';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = d::regclass AND conname = 'organization_directory_listed_ck' AND contype = 'c'
			AND convalidated
			AND pg_get_constraintdef(oid) ~* 'NOT\s+listed\)?\s+OR\s+\(?locality\s+IS\s+NOT\s+NULL'
	) OR NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = d::regclass AND conname = 'organization_directory_locality_ck' AND contype = 'c'
			AND convalidated AND pg_get_constraintdef(oid) LIKE '%<= 80%'
			AND pg_get_constraintdef(oid) LIKE '%[[:cntrl:]]%'
	) THEN
		RAISE EXCEPTION 'organization_directory : contrainte de la localité absente ou affaiblie';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conrelid = d::regclass AND contype = 'f' AND confrelid = o::regclass
			AND confdeltype = 'c'
	) THEN
		RAISE EXCEPTION 'organization_directory : la ligne ne part plus avec son organisation';
	END IF;

	-- Ses droits : les quatre au rôle applicatif et au super-admin, un à un (avec une liste,
	-- `has_table_privilege` dit si l'un d'eux est accordé), et rien aux autres.
	FOREACH role_name IN ARRAY ARRAY['jadwal_app', 'jadwal_superadmin'] LOOP
		IF NOT (has_table_privilege(role_name, d, 'SELECT') AND has_table_privilege(role_name, d, 'INSERT')
			AND has_table_privilege(role_name, d, 'UPDATE') AND has_table_privilege(role_name, d, 'DELETE'))
		THEN
			RAISE EXCEPTION 'organization_directory : % a perdu un droit', role_name;
		END IF;
	END LOOP;
	FOREACH role_name IN ARRAY ARRAY['jadwal_public', 'jadwal_auth', 'public'] LOOP
		IF has_any_column_privilege(role_name, d, 'SELECT, INSERT, UPDATE')
			OR has_table_privilege(role_name, d, 'DELETE, TRUNCATE') THEN
			RAISE EXCEPTION 'organization_directory : % y a un droit', role_name;
		END IF;
	END LOOP;
	-- Écrire est réservé à la personne responsable : chaque écriture du rôle applicatif l'exige, et
	-- aucune autre politique ne lui en ouvre une.
	IF (SELECT count(*) FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'organization_directory'
			AND roles = ARRAY['jadwal_app']::name[] AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
			AND coalesce(qual, '') NOT LIKE '% OR %' AND coalesce(with_check, '') NOT LIKE '% OR %'
			AND (cmd = 'INSERT' OR qual LIKE '%is_org_admin()%')
			AND (cmd = 'DELETE' OR with_check LIKE '%is_org_admin()%')) <> 3
		OR EXISTS (SELECT 1 FROM pg_policies
			WHERE schemaname = 'public' AND tablename = 'organization_directory'
				AND 'jadwal_app' = ANY (roles) AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
				AND roles <> ARRAY['jadwal_app']::name[])
	THEN
		RAISE EXCEPTION 'organization_directory : une écriture du rôle applicatif n''exige plus une personne responsable';
	END IF;

	-- La politique publique de l'organisation : active, et nommée par la transaction. Aucune autre
	-- ne donne une organisation au rôle public.
	IF NOT EXISTS (
		SELECT 1 FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'organization'
			AND policyname = 'organization_public_select' AND cmd = 'SELECT'
			AND roles = ARRAY['jadwal_public']::name[]
			AND qual LIKE '%status = ''active''%'
			AND qual LIKE '%slug = ( SELECT current_setting(''jadwal.public_slug''::text, true)%'
			AND qual NOT LIKE '% OR %'
	) THEN
		RAISE EXCEPTION 'organization_public_select : ne demande plus une organisation active et nommée';
	END IF;
	IF EXISTS (
		SELECT 1 FROM pg_policies
		WHERE schemaname = 'public' AND tablename = 'organization'
			AND policyname <> 'organization_public_select'
			AND ('jadwal_public' = ANY (roles) OR 'public' = ANY (roles))
	) THEN
		RAISE EXCEPTION 'organization : une autre politique donne des organisations au rôle public';
	END IF;

	-- La fonction : à droits du définisseur, chemin figé, trois colonnes, les deux conditions.
	IF NOT EXISTS (
		SELECT 1 FROM pg_proc
		WHERE oid = f::regprocedure AND prosecdef AND provolatile = 'v' AND NOT proleakproof
			AND proconfig = ARRAY['search_path=public, pg_temp']
			AND proargnames = ARRAY['slug', 'name', 'locality']
			AND proallargtypes = ARRAY['text'::regtype, 'text'::regtype, 'text'::regtype]::oid[]
	) THEN
		RAISE EXCEPTION 'jadwal.public_directory : n''est plus la fonction à droits du définisseur qui rend trois colonnes';
	END IF;
	corps := regexp_replace((SELECT prosrc FROM pg_proc WHERE oid = f::regprocedure), '\s+', ' ', 'g');
	IF corps NOT LIKE '%WHERE o."status" = ''active'' AND d."listed" ORDER BY%'
		OR corps LIKE '% OR %' OR corps ILIKE '%UNION%' THEN
		RAISE EXCEPTION 'jadwal.public_directory : ne demande plus une organisation active et listée';
	END IF;
	IF corps NOT LIKE '%set_config(''jadwal.maintenance'', avant, true)%' THEN
		RAISE EXCEPTION 'jadwal.public_directory : ne remet plus le drapeau d''entretien comme il était';
	END IF;

	-- Seul le rôle public l'appelle.
	IF NOT has_function_privilege('jadwal_public', f, 'EXECUTE') THEN
		RAISE EXCEPTION 'jadwal.public_directory : le rôle public ne peut pas l''appeler';
	END IF;
	IF EXISTS (
		SELECT 1 FROM pg_roles r
		WHERE r.rolname IN ('jadwal_app', 'jadwal_auth', 'jadwal_superadmin')
			AND has_function_privilege(r.oid, f, 'EXECUTE')
	) OR EXISTS (
		SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
		WHERE p.oid = f::regprocedure AND x.grantee = 0
	) THEN
		RAISE EXCEPTION 'jadwal.public_directory : un autre rôle que le rôle public peut l''appeler';
	END IF;
END
$verifie$;
