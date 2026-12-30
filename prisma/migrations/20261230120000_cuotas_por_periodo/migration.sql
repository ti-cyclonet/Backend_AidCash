-- Con qué cuota quedó cada periodo ya resuelto: { "2026-11": 300000 }. Cambiar
-- la cuota o las fechas de una obligación no reescribe lo que ya se pagó.
ALTER TABLE "debts" ADD COLUMN "cuotas_por_periodo" JSONB;
ALTER TABLE "fixed_expenses" ADD COLUMN "cuotas_por_periodo" JSONB;
-- Pagos hechos con una tarjeta que después se eliminó: deshacerlos no devuelve plata a la billetera
ALTER TABLE "debt_payments" ADD COLUMN "tarjeta_borrada" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "fixed_expense_payments" ADD COLUMN "tarjeta_borrada" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "impulse_expenses" ADD COLUMN "tarjeta_borrada" BOOLEAN NOT NULL DEFAULT false;
