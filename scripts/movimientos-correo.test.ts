/**
 * Lectura de alertas del banco (lib/movimientos-correo/leer.ts).
 *   npx tsx scripts/movimientos-correo.test.ts
 */
import assert from "node:assert/strict"
import { leerAlerta, leerMonto } from "../src/lib/movimientos-correo/leer"
import { nombreBonito, rubroConocido } from "../src/lib/movimientos-correo/comercios"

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

const comercioDe = (txt: string) => leerAlerta(txt, correo)?.comercio

t("saca el comercio de cada forma de escribirlo", () => {
  assert.equal(comercioDe("Bancolombia: Compraste COP25.000,00 en FRISBY CC UNICO con tu T.Deb *1234, el 20/12/2026 a las 13:20."), "FRISBY CC UNICO")
  assert.equal(comercioDe("Compraste $18.000 en EDS EL PRADO con tu T.Deb *1234"), "EDS EL PRADO")
  assert.equal(comercioDe("Compraste $18.000 en E.D.S. LA 45 con tu T.Deb *1234"), "EDS LA 45")
  assert.equal(comercioDe("Compraste $30.000 en LA BRASA ROJA con tu tarjeta"), "LA BRASA ROJA")
  assert.equal(comercioDe("Compraste en FRISBY por $25.000 con tu tarjeta de crédito"), "FRISBY")
  assert.equal(comercioDe("Apreciado cliente: le informamos que se ha registrado el siguiente movimiento de su Cuenta de Ahorros: Fecha: 2026/12/08 Hora: 12:30:00 Valor Transacción: $20,000 Clase de Movimiento: Compra. Lugar de Transacción: BOMBA TERPEL CIRCUNVALAR Tarjeta: *1234"), "BOMBA TERPEL CIRCUNVALAR")
  assert.equal(comercioDe("Hiciste una compra. Comercio FRISBY BARRANQUILLA Valor $25.000 Fecha 08/12/2026"), "FRISBY BARRANQUILLA")
  assert.equal(comercioDe("Tu compra por $9.900 en BOLD*TIENDA LA 14 fue aprobada"), "BOLD*TIENDA LA 14")
})

t("el pie de página del correo no se confunde", () => {
  const m = leerAlerta("Compraste $20.000 con tu T.Deb *1234. En caso de dudas llama. Si recibiste este correo por error bórralo. Producto con seguro de depósitos Fogafín.", correo)!
  assert.equal(m.tipo, "gasto"); assert.equal(m.comercio, "Gasto")
})

t("sin comercio, la hora no se toma como nombre", () => {
  assert.equal(leerAlerta("Bancolombia: Compraste $25.000,00 con tu T.Deb *1234, el 19/12/2026 a las 11:20.", correo)!.comercio, "Gasto")
  assert.equal(leerAlerta("Compraste $25.000 en LAS DELICIAS el 19/12/2026 a las 11:20.", correo)!.comercio, "LAS DELICIAS")
})

t("fecha al revés (2026/12/07)", () => {
  const m = leerAlerta("Compra por $20.000 en ARA 2026/12/07 18:05", correo)!
  assert.equal(m.fecha.getDate(), 7); assert.equal(m.fecha.getHours(), 18); assert.equal(m.comercio, "ARA")
})

t("sabe qué es cada comercio", () => {
  const casos: [string, string | null][] = [
    ["FRISBY CC UNICO BARRANQUILLA", "restaurante"], ["EDS EL PRADO", "gasolina"], ["BOMBA TERPEL CIRCUNVALAR", "gasolina"], ["ESTACION DE SERVICIO LA 30", "gasolina"], ["PRIMAX CALLE 72", "gasolina"],
    ["TIENDAS D1 CR 43", "mercado"], ["OLIMPICA SAO 53", "mercado"], ["DROGUERIA OLIMPICA", "farmacia"], ["METRO DE MEDELLIN", "transporte"], ["RAPPI COLOMBIA", "domicilio"], ["UBER TRIP", "transporte"], ["UBER EATS", "domicilio"],
    ["NETFLIX.COM", "suscripcion"], ["MERCADO LIBRE", "compras"], ["LAIKA MASCOTAS", "mascotas"], ["CINE COLOMBIA", "entretenimiento"], ["JUAN VALDEZ CAFE", "cafe"], ["PANADERIA EL TRIGO", "cafe"], ["DOMINO'S PIZZA", "restaurante"],
    ["PARQUEADERO CENTRO", "parqueadero"], ["CLARO MOVIL", "servicios"], ["SMART FIT", "deporte"], ["ZXQ INVERSIONES", null], ["JUAN PEREZ", null], ["ELA MARIA RODRIGUEZ", null],
  ]
  for (const [c, r] of casos) assert.equal(rubroConocido(c), r, c)
})

t("nombre que se entiende", () => {
  assert.equal(nombreBonito("FRISBY CC UNICO BARRANQUILLA COL"), "Frisby CC Unico")
  assert.equal(nombreBonito("BOLD*TIENDA LA 14"), "Tienda la 14")
  assert.equal(nombreBonito("MERCADO PAGO*FERRETERIA EL TORNILLO"), "Ferreteria el Tornillo")
  assert.equal(nombreBonito("OXXO 00231"), "Oxxo")
  assert.equal(nombreBonito("NETFLIX.COM"), "Netflix")
  assert.equal(nombreBonito("Éxito Calle 80"), "Éxito Calle 80")
})

console.log(`${ok} pruebas ok`)
