-- Belvo (open banking) ya no existe: el registro automático va por correo
DROP TABLE IF EXISTS "belvo_transactions";
DROP TABLE IF EXISTS "belvo_accounts";
DROP TABLE IF EXISTS "belvo_links";
ALTER TABLE "bank_entities" DROP COLUMN IF EXISTS "api_provider";
ALTER TABLE "bank_entities" DROP COLUMN IF EXISTS "provider_item_id";
