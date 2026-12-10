-- Compras con la tienda pendientes de registrar en Authoriza
CREATE TABLE "sincro_tienda" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "evento" JSONB NOT NULL,
    "intentos" INTEGER NOT NULL DEFAULT 0,
    "ultimo_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sincro_tienda_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sincro_tienda_created_at_idx" ON "sincro_tienda"("created_at");
