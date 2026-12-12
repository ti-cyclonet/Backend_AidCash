/**
 * Lectura de alertas del banco (lib/movimientos-correo/leer.ts).
 *   npx tsx scripts/movimientos-correo.test.ts
 */
import assert from "node:assert/strict"
import { leerAlerta, leerMonto } from "../src/lib/movimientos-correo/leer"

let ok = 0
const t = (nombre: string, fn: () => void) => { fn(); ok++; console.log("  ok", nombre) }
const correo = new Date(2026, 11, 8, 15, 0)

t("montos en formato colombiano y gringo", () => {
  assert.equal(leerMonto("45.000"), 45000)
  assert.equal(leerMonto("45.000,00"), 45000)
  assert.equal(leerMonto("45,000.00"), 45000)
  assert.equal(leerMonto("1.234.567,89"), 1234567.89)
  assert.equal(leerMonto("12,5"), 12.5)
})

t("compra con tarjeta de crédito (Bancolombia)", () => {
  const m = leerAlerta("Bancolombia: Compraste $45.000,00 en EXITO CALLE 80 con tu T.Cred *1234, el 08/12/2026 a las 14:32. Si tienes dudas llama al 018000", correo)!
  assert.equal(m.tipo, "gasto"); assert.equal(m.monto, 45000); assert.equal(m.comercio, "EXITO CALLE 80")
  assert.equal(m.ultimos4, "1234"); assert.equal(m.medio, "tarjeta_credito")
  assert.equal(m.fecha.getDate(), 8); assert.equal(m.fecha.getHours(), 14)
})

t("formato 'le informa Compra por'", () => {
  const m = leerAlerta("Bancolombia le informa Compra por $23.900 en RAPPI 10:15. 07/12/2026 T.Deb *9876. Inquietudes al 6045109095", correo)!
  assert.equal(m.tipo, "gasto"); assert.equal(m.monto, 23900); assert.equal(m.comercio, "RAPPI"); assert.equal(m.medio, "debito")
})

t("transferencia enviada a una persona", () => {
  const m = leerAlerta("Transferiste $150.000 a JUAN PEREZ desde tu cuenta de ahorros *4455 el 08/12/2026", correo)!
  assert.equal(m.tipo, "gasto"); assert.equal(m.comercio, "JUAN PEREZ"); assert.equal(m.medio, "cuenta")
})

t("ingreso: recibiste una transferencia / nómina", () => {
  const a = leerAlerta("Recibiste una transferencia por $1.900.000 de EMPRESA XYZ SAS en tu cuenta *4455", correo)!
  assert.equal(a.tipo, "ingreso"); assert.equal(a.monto, 1900000); assert.equal(a.comercio, "EMPRESA XYZ SAS")
  assert.equal(leerAlerta("Pago de nómina por $2.300.000 abonado a tu cuenta", correo)?.tipo, "ingreso")
})

t("no son movimientos: códigos e inicios de sesión", () => {
  assert.equal(leerAlerta("Tu código de seguridad es 123456. No lo compartas.", correo), null)
  assert.equal(leerAlerta("Iniciaste sesión en la App Bancolombia desde un iPhone", correo), null)
})

t("sin monto no hay movimiento", () => {
  assert.equal(leerAlerta("Compraste en EXITO con tu tarjeta", correo), null)
})

console.log(`${ok} pruebas ok`)
