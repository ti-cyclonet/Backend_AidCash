/**
 * "Con esa plata pagué…": un movimiento del banco que fue el pago de una deuda
 * o de un gasto fijo. Usa el mismo pago de Obligaciones (cuota, intereses,
 * atrasos, tarjeta), con el monto y la fecha del banco, y resuelve el
 * movimiento. Si ese pago ya estaba anotado, solo lo enlaza: no sale dos veces.
 */
import { prisma } from '../../config/database.js'
import { debtPeriodo } from '../debt-calc.js'
import { PagoExcedeSaldoError, PeriodoInvalidoError, payDebtServer } from '../debt-payments.js'
import { PeriodoFijoInvalidoError, fixedPeriodo, payFixedExpenseServer } from '../fixed-expense-payments.js'
import { CambioSimultaneoError } from '../cambio-simultaneo.js'
import { TarjetaInvalidaError, TarjetaNoEncontradaError } from '../tarjeta-pago.js'

export class ErrorObligacion extends Error { constructor(message: string, readonly status: number) { super(message) } }

export interface PedidoObligacion {
  tipo: 'deuda' | 'fijo'
  obligacionId: string
  periodo?: string
  cuotaCompleta?: boolean
  tarjeta?: { id: string; cuotas: number } | null
  fecha?: Date
  yaAnotado?: boolean
}

export async function pagarObligacion(userId: string, movId: string, p: PedidoObligacion): Promise<{ pagoId: string; liquidada: boolean }> {
  const mov = await prisma.movimientoBanco.findFirst({ where: { id: movId, userId, tipo: 'gasto' } })
  // Se aparta primero: dos toques seguidos no pagan dos veces
  const tomado = mov ? await prisma.movimientoBanco.updateMany({ where: { id: mov.id, estado: 'pendiente' }, data: { estado: 'registrado', resueltoEn: new Date() } }) : { count: 0 }
  if (!mov || !tomado.count) throw new ErrorObligacion('Movimiento no encontrado', 404)
  let r: { pagoId: string; liquidada: boolean }
  try {
    r = p.yaAnotado ? { pagoId: await pagoAnotado(userId, p), liquidada: false } : await pagar(userId, Number(mov.monto), p)
  } catch (e) {
    await prisma.movimientoBanco.update({ where: { id: mov.id }, data: { estado: 'pendiente', resueltoEn: null } })
    if (e instanceof PagoExcedeSaldoError || e instanceof PeriodoInvalidoError || e instanceof PeriodoFijoInvalidoError || e instanceof TarjetaInvalidaError) throw new ErrorObligacion(e.message, 400)
    if (e instanceof CambioSimultaneoError) throw new ErrorObligacion(e.message, 409)
    if (e instanceof TarjetaNoEncontradaError) throw new ErrorObligacion(e.message, 404)
    throw e
  }
  await prisma.movimientoBanco.update({ where: { id: mov.id }, data: { registroId: r.pagoId, noTraspaso: true } })
  return r
}

async function pagar(userId: string, monto: number, p: PedidoObligacion) {
  if (p.tipo === 'deuda') {
    const r = await payDebtServer(userId, p.obligacionId, monto, p.periodo, { fecha: p.fecha, cuotaCompleta: p.cuotaCompleta })
    if (!r) throw new ErrorObligacion('Deuda activa no encontrada', 404)
    return { pagoId: r.pagoId, liquidada: r.liquidada }
  }
  const r = await payFixedExpenseServer(userId, p.obligacionId, monto, p.periodo, p.cuotaCompleta, { fecha: p.fecha, tarjeta: p.tarjeta })
  if (!r) throw new ErrorObligacion('Gasto fijo no encontrado', 404)
  return { pagoId: r.pagoId, liquidada: false }
}

/** El último pago del periodo que todavía no tiene su movimiento del banco */
async function pagoAnotado(userId: string, p: PedidoObligacion): Promise<string> {
  const pagos = p.tipo === 'deuda'
    ? await prisma.debt.findFirst({ where: { id: p.obligacionId, userId } })
      .then(d => d ? prisma.debtPayment.findMany({ where: { debtId: d.id, periodo: debtPeriodo(d) }, orderBy: { createdAt: 'desc' }, select: { id: true } }) : null)
    : await prisma.fixedExpense.findFirst({ where: { id: p.obligacionId, userId } })
      .then(f => f ? prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: f.id, periodo: fixedPeriodo(f) }, orderBy: { createdAt: 'desc' }, select: { id: true } }) : null)
  if (!pagos) throw new ErrorObligacion(p.tipo === 'deuda' ? 'Deuda activa no encontrada' : 'Gasto fijo no encontrado', 404)
  const conMovimiento = new Set((await prisma.movimientoBanco.findMany({ where: { userId, registroId: { in: pagos.map(x => x.id) } }, select: { registroId: true } })).map(m => m.registroId))
  const libre = pagos.find(x => !conMovimiento.has(x.id))
  if (!libre) throw new ErrorObligacion('Ese pago ya tiene su movimiento del banco. Regístralo como otro pago.', 409)
  return libre.id
}
