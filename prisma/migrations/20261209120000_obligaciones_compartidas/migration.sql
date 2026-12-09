-- Obligaciones compartidas entre familia/pareja (varias personas, % por persona)
CREATE TABLE "shared_obligations" (
  "id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "debt_id" TEXT,
  "fixed_expense_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "shared_obligations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shared_obligations_debt_id_key" ON "shared_obligations"("debt_id");
CREATE UNIQUE INDEX "shared_obligations_fixed_expense_id_key" ON "shared_obligations"("fixed_expense_id");
CREATE INDEX "shared_obligations_owner_id_idx" ON "shared_obligations"("owner_id");
ALTER TABLE "shared_obligations" ADD CONSTRAINT "shared_obligations_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shared_obligations" ADD CONSTRAINT "shared_obligations_debt_id_fkey" FOREIGN KEY ("debt_id") REFERENCES "debts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shared_obligations" ADD CONSTRAINT "shared_obligations_fixed_expense_id_fkey" FOREIGN KEY ("fixed_expense_id") REFERENCES "fixed_expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "shared_obligation_members" (
  "id" TEXT NOT NULL,
  "obligation_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "porcentaje" DECIMAL(5,2) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shared_obligation_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shared_obligation_members_obligation_id_user_id_key" ON "shared_obligation_members"("obligation_id", "user_id");
CREATE INDEX "shared_obligation_members_user_id_idx" ON "shared_obligation_members"("user_id");
ALTER TABLE "shared_obligation_members" ADD CONSTRAINT "shared_obligation_members_obligation_id_fkey" FOREIGN KEY ("obligation_id") REFERENCES "shared_obligations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shared_obligation_members" ADD CONSTRAINT "shared_obligation_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "shared_obligation_pagos" (
  "id" TEXT NOT NULL,
  "obligation_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "periodo" TEXT NOT NULL,
  "monto" DECIMAL(12,2) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDIENTE',
  "nota" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmed_at" TIMESTAMP(3),
  CONSTRAINT "shared_obligation_pagos_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "shared_obligation_pagos_obligation_id_periodo_idx" ON "shared_obligation_pagos"("obligation_id", "periodo");
CREATE INDEX "shared_obligation_pagos_user_id_idx" ON "shared_obligation_pagos"("user_id");
ALTER TABLE "shared_obligation_pagos" ADD CONSTRAINT "shared_obligation_pagos_obligation_id_fkey" FOREIGN KEY ("obligation_id") REFERENCES "shared_obligations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shared_obligation_pagos" ADD CONSTRAINT "shared_obligation_pagos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Préstamo grupal
ALTER TABLE "loans" ADD COLUMN "grupo_id" TEXT;

-- Las deudas compartidas de antes (entre dos, por montos) pasan al modelo nuevo
-- con el mismo reparto en porcentaje.
INSERT INTO "shared_obligations" ("id", "owner_id", "debt_id", "created_at", "updated_at")
SELECT gen_random_uuid()::text, d."user_id", d."id", d."created_at", CURRENT_TIMESTAMP
FROM "debts" d
WHERE d."es_compartida" = true AND d."connection_id" IS NOT NULL;

INSERT INTO "shared_obligation_members" ("id", "obligation_id", "user_id", "porcentaje")
SELECT gen_random_uuid()::text, so."id", d."user_id",
  CASE WHEN COALESCE(d."monto_participante_a", 0) + COALESCE(d."monto_participante_b", 0) > 0
    THEN ROUND(COALESCE(d."monto_participante_a", 0) * 100 / (COALESCE(d."monto_participante_a", 0) + COALESCE(d."monto_participante_b", 0)), 2)
    ELSE 50 END
FROM "shared_obligations" so JOIN "debts" d ON d."id" = so."debt_id";

INSERT INTO "shared_obligation_members" ("id", "obligation_id", "user_id", "porcentaje")
SELECT gen_random_uuid()::text, so."id",
  CASE WHEN c."requester_id" = d."user_id" THEN c."addressee_id" ELSE c."requester_id" END,
  100 - m."porcentaje"
FROM "shared_obligations" so
JOIN "debts" d ON d."id" = so."debt_id"
JOIN "connections" c ON c."id" = d."connection_id"
JOIN "shared_obligation_members" m ON m."obligation_id" = so."id" AND m."user_id" = d."user_id";
