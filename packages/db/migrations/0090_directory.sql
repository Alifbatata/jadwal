-- L'annuaire, étape 26 (ADR 0060) : « paraître dans l'annuaire », faux par défaut et pour toute
-- organisation qui existait (elle n'a pas de ligne), avec la localité ; et le rôle public qui ne lit
-- plus une organisation sans que sa transaction la nomme par son identifiant d'URL.
-- Fichier produit par Drizzle Kit, sans retouche. Ce qu'il ne sait pas émettre, le forçage, les
-- droits, la fonction de l'annuaire et la preuve, est dans la migration 0091.
CREATE TABLE "organization_directory" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"listed" boolean DEFAULT false NOT NULL,
	"locality" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_directory_locality_ck" CHECK (("organization_directory"."locality" is null or ("organization_directory"."locality" !~ '^[[:space:]]*$' and "organization_directory"."locality" !~ '[[:cntrl:]]' and char_length("organization_directory"."locality") <= 80)) is true),
	CONSTRAINT "organization_directory_listed_ck" CHECK ((not "organization_directory"."listed" or "organization_directory"."locality" is not null) is true)
);
--> statement-breakpoint
ALTER TABLE "organization_directory" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization_directory" ADD CONSTRAINT "organization_directory_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "organization_directory_select" ON "organization_directory" AS PERMISSIVE FOR SELECT TO "jadwal_app" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id()));--> statement-breakpoint
CREATE POLICY "organization_directory_insert" ON "organization_directory" AS PERMISSIVE FOR INSERT TO "jadwal_app" WITH CHECK ("organization_directory"."organization_id" = (select jadwal.current_org_id()) and (select jadwal.is_org_admin()));--> statement-breakpoint
CREATE POLICY "organization_directory_update" ON "organization_directory" AS PERMISSIVE FOR UPDATE TO "jadwal_app" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id()) and (select jadwal.is_org_admin())) WITH CHECK ("organization_directory"."organization_id" = (select jadwal.current_org_id()) and (select jadwal.is_org_admin()));--> statement-breakpoint
CREATE POLICY "organization_directory_delete" ON "organization_directory" AS PERMISSIVE FOR DELETE TO "jadwal_app" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id()) and (select jadwal.is_org_admin()));--> statement-breakpoint
CREATE POLICY "organization_directory_superadmin_select" ON "organization_directory" AS PERMISSIVE FOR SELECT TO "jadwal_superadmin" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id()));--> statement-breakpoint
CREATE POLICY "organization_directory_superadmin_insert" ON "organization_directory" AS PERMISSIVE FOR INSERT TO "jadwal_superadmin" WITH CHECK ("organization_directory"."organization_id" = (select jadwal.current_org_id()));--> statement-breakpoint
CREATE POLICY "organization_directory_superadmin_update" ON "organization_directory" AS PERMISSIVE FOR UPDATE TO "jadwal_superadmin" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id())) WITH CHECK ("organization_directory"."organization_id" = (select jadwal.current_org_id()));--> statement-breakpoint
CREATE POLICY "organization_directory_superadmin_delete" ON "organization_directory" AS PERMISSIVE FOR DELETE TO "jadwal_superadmin" USING ("organization_directory"."organization_id" = (select jadwal.current_org_id()));--> statement-breakpoint
ALTER POLICY "organization_public_select" ON "organization" TO jadwal_public USING ("organization"."status" = 'active' and "organization"."slug" = (select current_setting('jadwal.public_slug', true)));