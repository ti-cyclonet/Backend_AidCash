-- Tipo de grupo (amigos / familia / pareja) en ahorros, préstamos entre
-- varios y obligaciones compartidas; enlaces que solo invitan a Kiri.
CREATE TYPE "TipoGrupo" AS ENUM ('AMIGOS', 'FAMILIA', 'PAREJA');

ALTER TABLE "shared_pockets" ADD COLUMN "tipo_grupo" "TipoGrupo" NOT NULL DEFAULT 'AMIGOS';
ALTER TABLE "shared_obligations" ADD COLUMN "tipo_grupo" "TipoGrupo" NOT NULL DEFAULT 'FAMILIA';
ALTER TABLE "loans" ADD COLUMN "grupo_tipo" "TipoGrupo";

-- Préstamos entre varios que ya existían: eran solo de familia
UPDATE "loans" SET "grupo_tipo" = 'FAMILIA' WHERE "grupo_id" IS NOT NULL;

-- Ahorros y obligaciones de solo dos personas donde la otra es la pareja → PAREJA
UPDATE "shared_pockets" sp SET "tipo_grupo" = 'PAREJA'
WHERE (SELECT count(*) FROM "shared_pocket_members" m WHERE m."shared_pocket_id" = sp."id") = 2
  AND EXISTS (
    SELECT 1 FROM "shared_pocket_members" a
    JOIN "shared_pocket_members" b ON b."shared_pocket_id" = a."shared_pocket_id" AND b."user_id" <> a."user_id"
    JOIN "connections" c ON c."status" = 'ACCEPTED' AND c."role" = 'PARTNER'
      AND ((c."requester_id" = a."user_id" AND c."addressee_id" = b."user_id") OR (c."requester_id" = b."user_id" AND c."addressee_id" = a."user_id"))
    WHERE a."shared_pocket_id" = sp."id"
  );

-- Ahorros de varios que ya existían eran solo de familia/pareja
UPDATE "shared_pockets" sp SET "tipo_grupo" = 'FAMILIA'
WHERE (SELECT count(*) FROM "shared_pocket_members" m WHERE m."shared_pocket_id" = sp."id") > 2;

UPDATE "shared_obligations" so SET "tipo_grupo" = 'PAREJA'
WHERE (SELECT count(*) FROM "shared_obligation_members" m WHERE m."obligation_id" = so."id" AND m."user_id" <> so."owner_id") = 1
  AND EXISTS (
    SELECT 1 FROM "shared_obligation_members" m
    JOIN "connections" c ON c."status" = 'ACCEPTED' AND c."role" = 'PARTNER'
      AND ((c."requester_id" = so."owner_id" AND c."addressee_id" = m."user_id") OR (c."requester_id" = m."user_id" AND c."addressee_id" = so."owner_id"))
    WHERE m."obligation_id" = so."id" AND m."user_id" <> so."owner_id"
  );

ALTER TABLE "invite_links" ADD COLUMN "conectar" BOOLEAN NOT NULL DEFAULT true;
DROP INDEX "invite_links_inviter_id_role_key";
CREATE UNIQUE INDEX "invite_links_inviter_id_role_conectar_key" ON "invite_links"("inviter_id", "role", "conectar");
