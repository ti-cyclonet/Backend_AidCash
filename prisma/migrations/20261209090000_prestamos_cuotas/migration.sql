-- Préstamos de Social a cuotas (2026-12)
ALTER TABLE "loans" ADD COLUMN "cuotas" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "loans" ADD COLUMN "frecuencia_cuotas" TEXT NOT NULL DEFAULT 'mensual';
ALTER TABLE "loans" ADD COLUMN "base_cuotas" DECIMAL(12,2);
