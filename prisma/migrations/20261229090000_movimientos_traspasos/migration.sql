-- "No, son dos movimientos": no volver a proponerlo como transferencia entre sus cuentas
ALTER TABLE "movimientos_banco" ADD COLUMN "no_traspaso" BOOLEAN NOT NULL DEFAULT false;
