-- Ahorro sugerido por ingreso (2026-12): la meta del periodo suma lo de cada ingreso
ALTER TABLE "income_records" ADD COLUMN "ahorro_sugerido" DECIMAL(12,2) NOT NULL DEFAULT 0;
