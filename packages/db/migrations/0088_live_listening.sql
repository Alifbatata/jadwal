-- Le direct, étape 25, chantier E (addenda du 29 novembre 2026 des ADR 0056 et 0057) : « proposer
-- l'écoute », éteint par défaut, ce que le public peut savoir du direct, calculé par la base, et la
-- ligne des réglages de l'instance, où le super-admin fixe les langues d'une organisation neuve.
-- Fichier produit par Drizzle Kit, sans retouche. Ce qu'il ne sait pas émettre, les droits du rôle
-- public et du rôle applicatif, le forçage, la ligne unique et la preuve, est dans la migration 0089.
CREATE TABLE "instance_setting" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"live_language" text[] DEFAULT array['fr', 'de', 'it', 'en', 'sq', 'bs', 'tr']::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "instance_setting_single_ck" CHECK (("instance_setting"."id") is true),
	CONSTRAINT "instance_setting_live_language_ck" CHECK ((cardinality("instance_setting"."live_language") >= 1 and array_position("instance_setting"."live_language", null) is null and "instance_setting"."live_language" <@ array['fr', 'de', 'it', 'en', 'sq', 'bs', 'tr']::text[]) is true)
);
--> statement-breakpoint
ALTER TABLE "instance_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "live_listening" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "offered_live_language" text[] GENERATED ALWAYS AS (case when "live_listening" then "live_language" else '{}'::text[] end) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_setting" ADD CONSTRAINT "instance_setting_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instance_setting_updated_by_idx" ON "instance_setting" USING btree ("updated_by");--> statement-breakpoint
CREATE POLICY "instance_setting_superadmin_select" ON "instance_setting" AS PERMISSIVE FOR SELECT TO "jadwal_superadmin" USING (true);--> statement-breakpoint
CREATE POLICY "instance_setting_superadmin_update" ON "instance_setting" AS PERMISSIVE FOR UPDATE TO "jadwal_superadmin" USING ((select coalesce(current_setting('jadwal.org_id', true), '')) = '') WITH CHECK ((select coalesce(current_setting('jadwal.org_id', true), '')) = '' and "instance_setting"."updated_by" = (select jadwal.current_user_id()) and "instance_setting"."updated_at" = now());