-- Movimientos del banco por correo (reemplaza a Belvo)
ALTER TABLE "users" ADD COLUMN "correo_movimientos" TEXT;
ALTER TABLE "users" ADD COLUMN "correo_movimientos_desde" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "reenvio_gmail_url" TEXT;
CREATE UNIQUE INDEX "users_correo_movimientos_key" ON "users"("correo_movimientos");

CREATE TABLE "movimientos_banco" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "monto" DECIMAL(14,2) NOT NULL,
    "comercio" TEXT NOT NULL,
    "banco" TEXT NOT NULL,
    "ultimos_4" TEXT,
    "medio" TEXT,
    "fecha" TIMESTAMP(3) NOT NULL,
    "lectura" TEXT NOT NULL,
    "texto_original" TEXT NOT NULL,
    "huella" TEXT NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'pendiente',
    "budget_category_id" TEXT,
    "registro_id" TEXT,
    "resuelto_en" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "movimientos_banco_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "movimientos_banco_user_id_huella_key" ON "movimientos_banco"("user_id", "huella");
CREATE INDEX "movimientos_banco_user_id_estado_idx" ON "movimientos_banco"("user_id", "estado");
ALTER TABLE "movimientos_banco" ADD CONSTRAINT "movimientos_banco_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
