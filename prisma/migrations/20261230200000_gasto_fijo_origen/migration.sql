-- Gastos fijos que crea Kiri: 'plan_kiri' = la suscripción de la persona (lib/plan-obligacion.ts).
-- Los que ya existían los creaba la app con este nombre al dar la bienvenida.
ALTER TABLE "fixed_expenses" ADD COLUMN "origen" TEXT;
UPDATE "fixed_expenses" f SET "origen" = 'plan_kiri'
WHERE f."id" IN (SELECT DISTINCT ON ("user_id") "id" FROM "fixed_expenses" WHERE "nombre" ILIKE 'Kiri Finance KIRI%' ORDER BY "user_id", "created_at" DESC);
