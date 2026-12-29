-- Otros correos suyos desde los que reenvía las alertas (además del de su cuenta)
ALTER TABLE "users" ADD COLUMN "correos_reenvio" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- El último correo que llegó y no se pudo usar, para decirle qué corregir: { resultado, de, firmado, cuando }
ALTER TABLE "users" ADD COLUMN "correo_ultimo" JSONB;
-- De qué correo llegó un movimiento que espera el "sí, es mío"
ALTER TABLE "movimientos_banco" ADD COLUMN "remitente" TEXT;
