/**
 * Transferencias entre las cuentas del propio usuario.
 *
 * Con las alertas de dos bancos, pasar $500.000 de Bancolombia a Nequi llega
 * como dos correos: uno de salida y otro de entrada. Registrados por separado
 * serían un gasto y un ingreso que nunca existieron. Aquí se juntan: mismo
 * monto, otra cuenta y pocos días de diferencia → se propone como traspaso, que
 * no toca la billetera, los gastos ni los ingresos.
 *
 * También se junta con una mitad que ya se registró (la entrada puede llegar
 * al otro día): la app deshace ese registro al confirmar.
 */
import { prisma } from '../../config/database.js'
import { normalizarTexto } from '../categorias.js'
import { BANCOS_CORREO } from './bancos.js'
import { comercioDesconocido } from './comercios.js'
import { operacionDe } from './credito.js'
import type { MedioMovimiento, TipoMovimiento } from './leer.js'

export interface MovParaTraspaso {
  id: string; tipo: string; monto: number; banco: string; ultimos4: string | null; medio: string | null
  comercio: string; fecha: Date; texto: string; estado: string; registroId: string | null
}

const DIA = 864e5
/** Un ACH del viernes puede llegar el martes */
const MAX_DIAS = 4

const plano = (t: string) => normalizarTexto(t).replace(/[^a-z0-9*]+/g, ' ').trim()
const ES_ENVIO = /\b(?:transf\w*|traslad\w*|envi(?:o|aste|amos)|pasaste|giro|giraste|pse|bre ?b|llave|recarga(?:ste)?|debito interbancario)\b/
const NO_ES_TRASPASO = /\b(?:nomina|salario|sueldo|reembolso|reversion|devolucion|intereses|rendimientos|compraste)\b/
/** Lo que aparece en vez de un nombre cuando la plata va a otra cuenta */
const GENERICO = new RegExp(String.raw`\b(?:ach|pse|transf\w*|cuentas?|ahorros?|corriente|bre|llave|bancos?|interbancari[ao]|corresponsal|bolsillo|deposito|${BANCOS_CORREO.flatMap(b => b.alias ?? [plano(b.nombre)]).join('|')})\b`)

/** ¿La otra punta es otra persona o un negocio? Los nombres pueden venir recortados ("ALF*** MAM***") */
export function esDeOtro(comercio: string, nombreUsuario: string): boolean {
  if (comercioDesconocido(comercio)) return false
  const c = plano(comercio)
  const mios = plano(nombreUsuario).split(' ').filter(p => p.length >= 3)
  const suyos = c.split(' ').map(p => p.replace(/\*/g, '')).filter(p => p.length >= 3)
  if (suyos.some(s => mios.some(m => m.startsWith(s) || s.startsWith(m)))) return false
  return !GENERICO.test(c)
}

const puedeSer = (m: MovParaTraspaso, nombre: string) => {
  const t = plano(m.texto)
  if (NO_ES_TRASPASO.test(t) || esDeOtro(m.comercio, nombre)) return false
  if (m.tipo === 'ingreso') return true
  return m.medio !== 'tarjeta_credito' && ES_ENVIO.test(t)
    && operacionDe({ tipo: m.tipo as TipoMovimiento, medio: m.medio as MedioMovimiento | null, comercio: m.comercio, banco: m.banco, texto: m.texto }) === 'compra'
}

const otraCuenta = (a: MovParaTraspaso, b: MovParaTraspaso) =>
  a.banco !== b.banco || (!!a.ultimos4 && !!b.ultimos4 && a.ultimos4 !== b.ultimos4)

/** Parejas salida → entrada, cada movimiento en una sola (primero las más cercanas en el tiempo) */
export function emparejar<T extends MovParaTraspaso>(movs: T[], nombreUsuario: string): { salida: T; entrada: T }[] {
  const posibles = movs.filter(m => puedeSer(m, nombreUsuario))
  const pares: { salida: T; entrada: T; dif: number }[] = []
  for (const salida of posibles.filter(m => m.tipo === 'gasto')) {
    for (const entrada of posibles.filter(m => m.tipo === 'ingreso')) {
      const dif = entrada.fecha.getTime() - salida.fecha.getTime()
      if (Math.abs(salida.monto - entrada.monto) >= 1 || !otraCuenta(salida, entrada) || dif < -DIA || dif > MAX_DIAS * DIA) continue
      // Al menos una mitad está sin resolver
      if (salida.estado !== 'pendiente' && entrada.estado !== 'pendiente') continue
      pares.push({ salida, entrada, dif: Math.abs(dif) })
    }
  }
  const usados = new Set<string>()
  return pares.sort((a, b) => a.dif - b.dif).filter(p => {
    if (usados.has(p.salida.id) || usados.has(p.entrada.id)) return false
    usados.add(p.salida.id); usados.add(p.entrada.id)
    return true
  }).map(({ salida, entrada }) => ({ salida, entrada }))
}

/** Los traspasos por confirmar del usuario */
export async function traspasosPendientes(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
  const pendientes = await prisma.movimientoBanco.findMany({ where: { userId, estado: 'pendiente', noTraspaso: false }, orderBy: { fecha: 'desc' }, take: 100 })
  if (!pendientes.length) return []
  const masViejo = pendientes[pendientes.length - 1].fecha.getTime()
  const registrados = await prisma.movimientoBanco.findMany({
    where: { userId, estado: 'registrado', noTraspaso: false, monto: { in: pendientes.map(p => p.monto) }, fecha: { gte: new Date(masViejo - MAX_DIAS * DIA) } },
    orderBy: { fecha: 'desc' }, take: 100,
  })
  const pares = emparejar([...pendientes, ...registrados].map(m => ({
    id: m.id, tipo: m.tipo, monto: Number(m.monto), banco: m.banco, ultimos4: m.ultimos4, medio: m.medio, comercio: m.comercio, fecha: m.fecha,
    texto: m.textoOriginal, estado: m.estado, registroId: m.registroId,
  })), user?.nombre ?? '')
  // La mitad que quedó como pago de una obligación o de un préstamo no fue un traspaso
  const deVerdad = (await Promise.all(pares.map(async p => {
    const ya = [p.salida, p.entrada].find(m => m.estado === 'registrado')
    return ya?.registroId && await fuePago(userId, ya.registroId) ? [] : [p]
  }))).flat()
  return Promise.all(deVerdad.map(async ({ salida, entrada }) => {
    const ya = [salida, entrada].find(m => m.estado === 'registrado')
    const mitad = (m: MovParaTraspaso) => ({ id: m.id, banco: m.banco, ultimos4: m.ultimos4, fecha: m.fecha })
    return {
      monto: salida.monto, salida: mitad(salida), entrada: mitad(entrada),
      // Una mitad ya quedó como gasto o ingreso: al confirmar se deshace
      yaRegistrado: ya && await registroVivo(userId, ya) ? { lado: ya.tipo as 'gasto' | 'ingreso', registroId: ya.registroId! } : null,
    }
  }))
}

/** ¿Sigue existiendo el gasto o ingreso que creó este movimiento? */
export async function registroVivo(userId: string, m: { tipo: string; registroId: string | null }): Promise<boolean> {
  if (!m.registroId) return false
  const where = { id: m.registroId, userId }
  return (m.tipo === 'gasto' ? await prisma.impulseExpense.count({ where }) : await prisma.incomeRecord.count({ where })) > 0 || await fuePago(userId, m.registroId)
}

/** ¿Quedó como pago de una deuda, de un gasto fijo o de un préstamo? */
async function fuePago(userId: string, id: string): Promise<boolean> {
  const [a, b, c] = await Promise.all([
    prisma.debtPayment.count({ where: { id, debt: { userId } } }),
    prisma.fixedExpensePayment.count({ where: { id, fixedExpense: { userId } } }),
    prisma.loanPayment.count({ where: { id, OR: [{ userId }, { loan: { lenderId: userId } }, { loan: { borrowerId: userId } }] } }),
  ])
  return a + b + c > 0
}

/**
 * Al deshacer en Kiri un gasto o un pago que venía de un movimiento del banco,
 * ese movimiento vuelve a quedar por registrar: la plata sí salió del banco, y
 * antes no había forma de anotarla bien.
 */
export async function liberarMovimientos(userId: string, registroIds: string[]): Promise<void> {
  if (registroIds.length === 0) return
  await prisma.movimientoBanco.updateMany({
    where: { userId, estado: 'registrado', registroId: { in: registroIds } },
    data: { estado: 'pendiente', registroId: null, resueltoEn: null },
  }).catch(e => console.error('[MovimientosBanco:liberar]', e))
}
