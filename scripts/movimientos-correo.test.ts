/**
 * Lectura de alertas del banco (lib/movimientos-correo/leer.ts).
 *   npx tsx scripts/movimientos-correo.test.ts
 */
import assert from "node:assert/strict"
import { leerAlerta, leerMonto } from "../src/lib/movimientos-correo/leer"
import { cuotasDe, elegirCredito, operacionDe, pareceNomina, type CreditoUsuario } from "../src/lib/movimientos-correo/credito"
import { textoAviso, type DatosAviso } from "../src/lib/movimientos-correo/aviso"
import { traducir } from "../src/lib/i18n"
import { emparejar, type MovParaTraspaso } from "../src/lib/movimientos-correo/traspasos"
import { elegirDeudor, parecido, type ContextoPrestamos } from "../src/lib/movimientos-correo/prestamos"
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

// ─── Crédito ───
const op = (txt: string, banco = "Bancolombia") => {
  const entidad = ["Addi", "Sistecrédito", "Tuya", "RappiCard"].includes(banco)
  const m = leerAlerta(txt, correo, { entidadCredito: entidad })!
  return { ...m, operacion: operacionDe({ ...m, banco, texto: txt }) }
}

t("compra a crédito: tarjeta, RappiCard, Addi, Sistecrédito", () => {
  const casos: [string, string, string][] = [
    ["Compraste $45.000 en EXITO con tu T.Cred *1234, el 08/12/2026 a las 14:32", "Bancolombia", "EXITO"],
    ["Compra aprobada por $89.900 en KOAJ con tu Tarjeta de Crédito terminada en 5566", "Davivienda", "KOAJ"],
    ["Pagaste $30.000 en LA BRASA ROJA con tu RappiCard *7788", "RappiPay", "LA BRASA ROJA"],
    ["Tu compra por $320.000 en TOTTO fue aprobada. La pagarás en 3 cuotas.", "Addi", "TOTTO"],
    ["Hiciste una compra a crédito por $210.000 en CALZATODO a 4 cuotas", "Sistecrédito", "CALZATODO"],
    ["Realizaste un pago por $50.000 en FARMATODO con tu tarjeta de crédito *1234", "BBVA", "FARMATODO"],
  ]
  for (const [txt, banco, comercio] of casos) {
    const m = op(txt, banco)
    assert.equal(m.tipo, "gasto", txt); assert.equal(m.medio, "tarjeta_credito", txt); assert.equal(m.operacion, "compra", txt); assert.equal(m.comercio, comercio, txt)
  }
})

t("débito y cuenta no son crédito, aunque el correo ofrezca créditos", () => {
  assert.equal(op("Compraste $20.000 en ARA con tu T.Deb *1234. Conoce nuestros créditos y tarjetas de crédito.").medio, "debito")
  assert.equal(op("Transferiste $20.000 a JUAN PEREZ desde tu cuenta de ahorros, etc. Solicita tu crédito en la App").medio, "cuenta")
})

t("avances: en cajero o por la app", () => {
  for (const txt of ["Realizaste un avance por $200.000 en CAJERO CALLE 72 con tu T.Cred *1234", "Avance en efectivo por $500.000 con tu tarjeta de crédito *1234", "Retiraste $300.000 en CAJERO CENTRO con tu T.Cred *1234"]) {
    assert.equal(op(txt).operacion, "avance", txt); assert.equal(op(txt).tipo, "gasto", txt)
  }
  assert.equal(op("Compraste $20.000 en DROGUERIA AVANCE con tu T.Cred *1234").operacion, "compra")
  assert.equal(op("Retiraste $300.000 en CAJERO CENTRO con tu T.Deb *1234").operacion, "compra")
})

t("un domicilio de Rappi es una compra, no el pago de la RappiCard", () => {
  const op = (comercio: string) => operacionDe({ tipo: "gasto", medio: "cuenta", comercio, banco: "Bancolombia", texto: `Compraste $25.000 en ${comercio}` })
  assert.notEqual(op("RAPPI"), "pago_credito"); assert.notEqual(op("RAPPI COLOMBIA"), "pago_credito")
  assert.equal(op("RAPPICARD"), "pago_credito"); assert.equal(op("PAGO ADDI"), "pago_credito")
})
t("pagar la tarjeta no es una compra con la tarjeta", () => {
  const casos: [string, string][] = [
    ["Recibimos el pago de tu tarjeta de crédito *1234 por $450.000 el 08/12/2026", "Bancolombia"],
    ["Recibimos tu abono por $450.000 a tu tarjeta de crédito *1234", "Davivienda"],
    ["Pagaste $120.000 a tu crédito desde tu cuenta *4455", "BBVA"],
    ["Recibimos tu pago por $80.000. Gracias por estar al día.", "Addi"],
    ["Pagaste $80.000 a ADDI desde tu cuenta de ahorros *4455", "Bancolombia"],
    ["Compraste $80.000 en SISTECREDITO con tu T.Deb *1234", "Bancolombia"],
  ]
  for (const [txt, banco] of casos) { const m = op(txt, banco); assert.equal(m.operacion, "pago_credito", txt); assert.equal(m.tipo, "gasto", txt); assert.notEqual(m.medio, "tarjeta_credito", txt) }
})

t("cuotas", () => {
  assert.equal(cuotasDe("Compra por $100.000 a 12 cuotas"), 12)
  assert.equal(cuotasDe("La pagarás en 3 cuotas sin interés"), 3)
  assert.equal(cuotasDe("Número de cuotas: 6"), 6)
  assert.equal(cuotasDe("Compra por $100.000 en EXITO"), null)
})

t("a cuál de sus créditos va", () => {
  const c = (id: string, nombre: string, tipoDeuda = "TARJETA_CREDITO", acreedor = ""): CreditoUsuario => ({ id, nombre, tipoDeuda, acreedor, banco: null })
  const mios = [c("bc", "Visa Bancolombia"), c("nu", "Nu"), c("ad", "Addi", "CREDITO_COMPRAS"), c("cas", "Hipoteca", "PRESTAMO", "Davivienda")]
  const de = (banco: string, txt: string, creditos = mios, aprendido = new Map<string, string>()) => { const m = op(txt, banco); return elegirCredito({ ...m, banco, texto: txt }, creditos, aprendido) }
  const compra = "Compraste $45.000 en EXITO con tu tarjeta de crédito *1234"
  assert.equal(de("Bancolombia", compra), "bc")
  assert.equal(de("Nu", compra), "nu")
  assert.equal(de("Addi", "Tu compra por $320.000 en TOTTO fue aprobada"), "ad")
  assert.equal(de("BBVA", compra), null, "una tarjeta que no tiene en Kiri no se adivina")
  assert.equal(de("Bancolombia", "Compraste $45.000 en EXITO con tu T.Deb *9999"), null, "débito sale de su plata")
  assert.equal(de("Bancolombia", compra, [c("a", "Visa Bancolombia 1234"), c("b", "Master Bancolombia 5678")]), "a")
  assert.equal(de("Bancolombia", compra, [c("a", "Visa Bancolombia"), c("b", "Master Bancolombia")]), null, "dos del mismo banco: que elija")
  assert.equal(de("Bancolombia", compra, [c("a", "Visa Bancolombia"), c("b", "Master Bancolombia")], new Map([["Bancolombia|1234", "b"]])), "b")
  assert.equal(de("BBVA", compra, [c("t", "Tarjeta")]), "t")
  assert.equal(de("Bancolombia", "Pagaste $80.000 a ADDI desde tu cuenta *4455"), "ad")
  assert.equal(de("Davivienda", "Pagaste $900.000 a tu crédito desde tu cuenta *4455"), "cas")
  assert.equal(de("Addi", "Avance en efectivo por $50.000 con tu tarjeta de crédito"), null, "los avances son solo de tarjetas")
})

t("la nómina se sugiere si se acerca o pasa del sueldo base", () => {
  const mensual = { tipoIngreso: "fijo", frecuenciaIngreso: "mensual", ingresoBase: 2000000 }
  assert.equal(pareceNomina(1840000, "Recibiste una transferencia", mensual), "monto")
  assert.equal(pareceNomina(2600000, "Recibiste una transferencia", mensual), "monto")
  assert.equal(pareceNomina(1000000, "Recibiste una transferencia", mensual), null)
  assert.equal(pareceNomina(950000, "Recibiste una transferencia", { ...mensual, frecuenciaIngreso: "quincenal" }), "monto")
  assert.equal(pareceNomina(300000, "Pago de nómina por $300.000", mensual), "texto")
  assert.equal(pareceNomina(5000000, "Recibiste una transferencia", { tipoIngreso: "variable", frecuenciaIngreso: "mensual", ingresoBase: 2000000 }), null)
})

t("la fecha en que pasó de verdad", () => {
  const f = (txt: string, dia = correo, diasAtras?: number) => { const d = leerAlerta("Compraste $20.000 en ARA " + txt, dia, { diasAtras })!.fecha; return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].join("-") }
  assert.equal(f("el 3 de diciembre de 2026 a las 7:05 p. m."), "2026-12-3-19-5")
  assert.equal(f("el 03 dic 2026 09:10"), "2026-12-3-9-10")
  assert.equal(f("el 03-DIC-2026 09:10"), "2026-12-3-9-10")
  assert.equal(f("Dec 3, 2026 at 9:10 AM"), "2026-12-3-9-10")
  assert.equal(f("el 28 de diciembre 10:00", new Date(2027, 0, 4)), "2026-12-28-10-0")
  assert.equal(f("sin decir cuándo"), "2026-12-8-15-0")
  assert.equal(f("el 01/09/2026"), "2026-12-8-15-0", "muy vieja para una alerta automática")
  assert.equal(f("el 01/09/2026 08:00", correo, 400), "2026-9-1-8-0", "reenviada a mano sí")
  assert.equal(f("vence 01/01/2030. Fecha: 08/12/2026 11:00"), "2026-12-8-11-0")
})

// ─── Entre sus cuentas ───
t("una transferencia entre dos bancos propios se junta", () => {
  let k = 0
  const mov = (banco: string, txt: string, cuando: string, estado = "pendiente"): MovParaTraspaso => {
    const m = leerAlerta(txt, new Date(cuando))!
    return { id: `${banco}-${k++}`, banco, tipo: m.tipo, monto: m.monto, ultimos4: m.ultimos4, medio: m.medio, comercio: m.comercio, fecha: m.fecha, texto: txt, estado, registroId: null }
  }
  const yo = "Alfredo Mamby"
  const sale = mov("Bancolombia", "Transferiste $500.000 a la cuenta *9988 desde tu cuenta *1234", "2026-12-08T10:00:00")
  const entra = mov("Nequi", "Recibiste $500.000 de ALFREDO MAMBY en tu Nequi", "2026-12-08T10:02:00")
  const pares = (l: MovParaTraspaso[]) => emparejar(l, yo).map(p => [p.salida.banco, p.entrada.banco].join(">"))
  assert.deepEqual(pares([sale, entra]), ["Bancolombia>Nequi"])
  assert.deepEqual(pares([{ ...sale, estado: "registrado" }, entra]), ["Bancolombia>Nequi"], "la salida ya se había anotado como gasto")
  assert.deepEqual(pares([{ ...sale, estado: "registrado" }, { ...entra, estado: "registrado" }]), [])
  assert.deepEqual(pares([sale, mov("Davivienda", "Recibiste una transferencia por $500.000", "2026-12-11T09:00:00")]), ["Bancolombia>Davivienda"], "ACH que llega días después")
  assert.deepEqual(pares([sale, mov("Davivienda", "Recibiste una transferencia por $500.000", "2026-12-20T09:00:00")]), [])
  assert.deepEqual(pares([sale, mov("Nequi", "Recibiste $480.000 de ALFREDO MAMBY", "2026-12-08T10:02:00")]), [], "otro monto")
  assert.deepEqual(pares([sale, mov("Nequi", "Recibiste $500.000 de MARIA LOPEZ en tu Nequi", "2026-12-08T11:00:00")]), [], "se la mandó otra persona")
  assert.deepEqual(pares([mov("Bancolombia", "Transferiste $500.000 a JUAN PEREZ desde tu cuenta *1234", "2026-12-08T10:00:00"), mov("Nequi", "Recibiste $500.000 en tu Nequi", "2026-12-08T11:00:00")]), [], "le mandó a otra persona")
  assert.deepEqual(pares([sale, mov("Davivienda", "Pago de nómina por $500.000 abonado a tu cuenta", "2026-12-08T11:00:00")]), [], "la nómina no")
  assert.deepEqual(pares([mov("Bancolombia", "Compraste $500.000 en EXITO con tu T.Deb *1234", "2026-12-08T10:00:00"), mov("Nequi", "Recibiste $500.000 en tu Nequi", "2026-12-08T11:00:00")]), [], "una compra no")
  assert.deepEqual(pares([sale, mov("Bancolombia", "Recibiste una transferencia por $500.000 en tu cuenta *1234", "2026-12-08T10:01:00")]), [], "la misma cuenta no")
  assert.equal(pares([sale, entra, mov("Bancolombia", "Transferiste $500.000 a la cuenta *9988 desde tu cuenta *1234", "2026-12-09T10:00:00")]).length, 1, "cada uno en una sola pareja")
})

t("el nombre de la transferencia es el de la persona a la que le prestó", () => {
  const si: [string, string][] = [["Laura Gómez", "LAURA GOMEZ"], ["Laura Gómez", "GOMEZ PEREZ LAURA SOFIA"], ["Laura Sofía Gómez Pérez", "LAURA GOMEZ"], ["Carlos, mi primo", "CARLOS ANDRES RUIZ"], ["Caro", "CAROLINA DIAZ"],
    ["Juan Pérez", "JUA*** PER***"], ["Laura", "LAURA MARCELA DIAZ"], ["Doña Rosa de la tienda", "ROSA ELENA CRUZ"], ["Laura Gómez", "LAURA"]]
  for (const [persona, banco] of si) assert.ok(parecido(persona, banco) > 0, persona + " = " + banco)
  const no: [string, string][] = [["Laura Gómez", "LAURA DIAZ"], ["Laura Gómez", "MARIA GOMEZ"], ["Juan Carlos Pérez", "JUAN CARLOS GOMEZ"], ["Ana", "MARIANA LOPEZ"], ["Laura", "EMPRESA XYZ SAS"], ["Alejandro", "MARIA JOSE ALEJANDRO"], ["Mi primo", "PRIMO TV SAS"]]
  for (const [persona, banco] of no) assert.equal(parecido(persona, banco), 0, persona + " ≠ " + banco)
})

t("quién pagó: el más parecido, el del monto exacto, el que ya eligió antes y lo que ya anotó", () => {
  const d = (clave: string, persona: string, ...saldos: number[]) => ({ clave, persona, origen: "externo" as const, saldo: saldos.reduce((a, b) => a + b, 0), saldos })
  const ctx = (deudores: ContextoPrestamos["deudores"], o: Partial<ContextoPrestamos> = {}): ContextoPrestamos => ({ deudores, previos: [], aprendido: new Map(), ...o })
  const m = (comercio: string, monto = 100000, texto = `Recibiste $${monto} de ${comercio}`) => ({ tipo: "ingreso", comercio, monto, fecha: correo, texto })
  const lauraG = d("externo:laura gomez", "Laura Gómez", 300000), laura = d("externo:laura", "Laura", 100000), lauraD = d("externo:laura diaz", "Laura Díaz", 80000, 20000)
  assert.equal(elegirDeudor(m("LAURA GOMEZ"), ctx([laura, lauraG]))?.clave, lauraG.clave, "nombre y apellido gana")
  assert.equal(elegirDeudor(m("LAURA", 70000), ctx([lauraG, lauraD])), null, "dos Lauras: que elija")
  assert.equal(elegirDeudor(m("LAURA", 80000), ctx([lauraG, lauraD]))?.clave, lauraD.clave, "la que debe justo eso")
  assert.equal(elegirDeudor(m("EMPRESA XYZ SAS"), ctx([lauraG])), null)
  assert.equal(elegirDeudor({ ...m("LAURA GOMEZ"), tipo: "gasto" }, ctx([lauraG])), null)
  assert.equal(elegirDeudor(m("LAURA GOMEZ", 100000, "Pago de nómina de LAURA GOMEZ"), ctx([lauraG])), null, "la nómina no")
  assert.equal(elegirDeudor(m("Ingreso", 100000, "Recibiste $100.000. Remitente LAURA GOMEZ"), ctx([lauraG]))?.clave, lauraG.clave, "el nombre estaba en el texto")
  assert.equal(elegirDeudor(m("INVERSIONES LG SAS"), ctx([lauraG], { aprendido: new Map([["inversiones lg sas", lauraG.clave]]) }))?.clave, lauraG.clave, "lo que eligió antes")
  const previos = [{ id: "ab1", clave: lauraG.clave, persona: "Laura Gómez", monto: 100000, fecha: correo }]
  assert.equal(elegirDeudor(m("LAURA GOMEZ"), ctx([], { previos }))?.yaAnotadoId, "ab1", "ya lo había anotado, aunque ya no deba nada")
  assert.equal(elegirDeudor(m("LAURA GOMEZ", 90000), ctx([lauraG], { previos }))?.yaAnotadoId, null, "otro monto es otro pago")
})

t("el nombre de quien envía, en cualquiera de las formas del banco", () => {
  const de = (texto: string) => { const m = leerAlerta(texto, correo); return [m?.tipo, m?.monto, m?.comercio] }
  assert.deepEqual(de("Recibiste $100.000 de LAURA GOMEZ en tu Nequi"), ["ingreso", 100000, "LAURA GOMEZ"])
  assert.deepEqual(de("Nequi: LAURA GOMEZ te envió $100.000 el 08/12/2026"), ["ingreso", 100000, "LAURA GOMEZ"])
  assert.deepEqual(de("Bancolombia: Recibiste una transferencia por $100.000 de LAURA GOMEZ en tu cuenta *1234, el 08/12/2026"), ["ingreso", 100000, "LAURA GOMEZ"])
  assert.equal(leerAlerta("Enviaste $50.000 a LAURA GOMEZ. Tu banco te envio este correo por seguridad", correo)?.tipo, "gasto")
})

t("el aviso dice qué pasó y pregunta si se registra (también en inglés)", () => {
  const base: DatosAviso = { tipo: "gasto", monto: 45000, banco: "Bancolombia", nombre: "Éxito", operacion: "compra", credito: null, aCredito: false, categoria: "Mercado", nomina: false }
  const casos: [Partial<DatosAviso>, string, string][] = [
    [{}, "Gastaste $45.000 en Éxito", "¿Lo registramos en Mercado?"],
    [{ credito: "Visa Oro", aCredito: true }, "Gastaste $45.000 en Éxito", "¿Lo registramos en Visa Oro?"],
    [{ aCredito: true }, "Gastaste $45.000 en Éxito", "Fue a crédito: dinos a cuál tarjeta va y regístralo."],
    [{ nombre: "" }, "Hiciste un gasto de $45.000 con Bancolombia", "¿En qué fue? Entra, ponle nombre y regístralo."],
    [{ operacion: "avance", credito: "Visa Oro" }, "Hiciste un avance de $45.000", "¿Lo registramos en Visa Oro?"],
    [{ operacion: "pago_credito" }, "Pagaste $45.000 de Bancolombia", "¿Registramos el pago? Así baja lo que debes."],
    [{ tipo: "ingreso", nombre: "Empresa XYZ", nomina: true }, "Te llegaron $45.000 de Empresa XYZ", "¿Es tu sueldo? Entra y regístralo con un toque."],
    [{ tipo: "ingreso", nombre: "Laura Gómez", prestamo: { persona: "Laura Gómez", yaAnotado: false } }, "Laura Gómez te pagó $45.000", "¿Es de lo que te debe? Entra y se lo descontamos."],
    [{ tipo: "ingreso", nombre: "Laura Gómez", prestamo: { persona: "Laura Gómez", yaAnotado: true } }, "Laura Gómez te pagó $45.000", "Ya tenías anotado ese pago. Entra y confírmalo para no contarlo dos veces."],
    [{ traspaso: { de: "Bancolombia", a: "Nequi" } }, "Pasaste $45.000 de Bancolombia a Nequi", "¿Es plata tuya? Confírmalo y no cuenta como gasto ni como ingreso."],
  ]
  for (const [cambio, title, body] of casos) {
    const a = textoAviso({ ...base, ...cambio })
    assert.deepEqual(a, { title, body })
    assert.notEqual(traducir(a.title, "en"), a.title, a.title)
    assert.notEqual(traducir(a.body, "en"), a.body, a.body)
  }
})

console.log(`${ok} pruebas ok`)
