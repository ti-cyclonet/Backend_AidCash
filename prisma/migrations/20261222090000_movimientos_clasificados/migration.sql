-- Qué es cada movimiento del banco: nombre que se entiende, rubro y si es hormiga
ALTER TABLE "movimientos_banco" ADD COLUMN "nombre_sugerido" TEXT;
ALTER TABLE "movimientos_banco" ADD COLUMN "rubro" TEXT;
ALTER TABLE "movimientos_banco" ADD COLUMN "es_hormiga" BOOLEAN;
-- false = llegó antes de esto (o la IA no respondió): se vuelve a leer al abrir la lista
ALTER TABLE "movimientos_banco" ADD COLUMN "clasificado" BOOLEAN NOT NULL DEFAULT false;
