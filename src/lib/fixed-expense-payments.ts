import { prisma } from '../config/database.js'
import { planPocketDeduction } from './wallet.js'
import { getPeriodo, getMontoPorPeriodo, parseDiasPago, periodoSiguienteDe, periodosAnteriores, periodosProximos } from './period.js'
import { inicioRevision, type Atraso } from './debt-calc.js'
import { cuotaGuardada, estadoDelPeriodo, fechaDeCobro } from './cuota-periodo.js'
import { tarjetaParaPagar } from './tarjeta-pago.js'
import { sinRepetir } from './cambio-simultaneo.js'
import { serializarUnFijo } from './fixed-view.js'
import { randomUUID } from 'crypto'
import { recordMissionAction } from './missions.js'
import { abonarPago, sinFallar } from './economia.js'

// La frontera Q1/Q2 de un gasto fijo QUINCENAL usa su PROPIA `fechaCorte` (ej.
// "5,28" — las dos fechas reales de cobro de ESE gasto), no los días de pago
// del sueldo del usuario — ver misma nota en debt-calc.ts.
export function fixedPeriodo(fe: { frecuencia: string; fechaCorte: string }, now: Date = new Date()): string {
  if (fe.frecuencia !== 'quincenal') return getPeriodo(fe.frecuencia, [], now)
  return getPeriodo('quincenal', parseDiasPago(fe.fechaCorte), now)
}

/** Periodo siguiente del gasto fijo — destino de "Adelantar próxima cuota". */
export function fixedPeriodoSiguiente(fe: { frecuencia: string; fechaCorte: string }, now: Date = new Date()): string {
  return periodoSiguienteDe(d => fixedPeriodo(fe, d), now)
}

/** Periodos donde puede haber cuotas adelantadas (el siguiente es el primero). */
export function fixedProximos(fe: { frecuencia: string; fechaCorte: string }, now: Date = new Date()): string[] {
  return periodosProximos(d => fixedPeriodo(fe, d), now)
}

/** Máximo de cuotas atrasadas que se muestran (un gasto semanal olvidado 6 meses serían 26). */
export const ATRASOS_FIJO_MAX = 6

type FixedParaAtrasos = { frecuencia: string; fechaCorte: string; monto: unknown; createdAt: Date; activoDesdePeriodo?: string | null; cuotasPorPeriodo?: unknown }

/** Lo que hay que pagar del gasto en `periodo`: la cuota con que quedó ese periodo o la vigente. */
export function cuotaDelFijo(fe: { monto: unknown; frecuencia: string; fechaCorte: string; cuotasPorPeriodo?: unknown }, periodo: string): number {
  // Una semana vale según las semanas de SU mes (4 o 5): con el mes de hoy, una ya pagada quedaba debiendo
  return cuotaGuardada(fe, periodo) ?? getMontoPorPeriodo(Number(fe.monto), fe.frecuencia, fechaDeCobro({ frecuencia: fe.frecuencia, dias: fe.fechaCorte }, periodo))
}

/** Periodos ya cerrados que se revisan por atrasos (mismo criterio que deudas, ver periodosRevisables). */
export function fixedPeriodosRevisables(fe: FixedParaAtrasos, now: Date = new Date()): string[] {
  return periodosAnteriores(d => fixedPeriodo(fe, d), inicioRevision(fe, now), now)
    .filter(p => !fe.activoDesdePeriodo || p >= fe.activoDesdePeriodo)
    .slice(-ATRASOS_FIJO_MAX)
}

/**
 * Cuotas de gasto fijo de periodos YA CERRADOS que quedaron sin cubrir —
 * igual que en deudas: antes, al cambiar de mes el gasto volvía a "pendiente"
 * y el mes que no se pagó desaparecía sin rastro.
 */
export function calcularAtrasosFijo(
  fe: FixedParaAtrasos,
  payments: { periodo: string; montoPagado: unknown; esMarcador?: boolean }[],
  now: Date = new Date(),
): Atraso[] {
  const atrasos: Atraso[] = []
  for (const periodo of fixedPeriodosRevisables(fe, now)) {
    const cuota = cuotaDelFijo(fe, periodo)
    const { pagado, falta } = estadoDelPeriodo(payments, periodo, cuota)
    if (falta > 0) atrasos.push({ periodo, cuota, pagado, falta })
  }
  return atrasos
}

export class PeriodoFijoInvalidoError extends Error {}

export interface OpcionesPagoFijo {
  /** Cuándo se pagó de verdad, si se registra después (movimientos del banco) */
  fecha?: Date
  /**
   * Con qué se pagó ESTA vez. Omitida: como siempre (la tarjeta vinculada, si
   * tiene). null: salió de la billetera aunque tenga una vinculada.
   */
  tarjeta?: { id: string; cuotas: number } | null
}

export interface PayFixedExpenseResult {
  fixedExpense: Record<string, unknown>
  pagoId: string
  pagoConTarjeta: boolean
  tarjetaNombre?: string
  nuevoSaldoTarjeta?: number
}

/**
 * Registra el pago de la cuota de un gasto fijo — misma lógica exacta que usa
 * PATCH /fixed-expenses/:id/pay, extraída para que el cron de pago automático
 * (ver lib/auto-pay.ts) pueda ejecutarlo sin pasar por HTTP. Devuelve `null`
 * si el gasto no existe — quien llama decide qué hacer (404 en la ruta HTTP,
 * skip silencioso en el cron).
 */
/** destino: 'actual' (default) | 'siguiente' (adelantar) | periodo de una cuota atrasada, ej. "2026-08". */
export async function payFixedExpenseServer(userId: string, id: string, montoInput?: number, destino: string = 'actual', cuotaCompleta = false, opciones: OpcionesPagoFijo = {}): Promise<PayFixedExpenseResult | null> {
  const existing = await prisma.fixedExpense.findFirst({ where: { id, userId }, include: { tarjetaVinculada: true } })
  if (!existing) return null
  // La misma tarjeta vinculada y de contado es el pago de siempre; otra (o a cuotas) lleva su plan
  const otraTarjeta = opciones.tarjeta && (opciones.tarjeta.id !== existing.tarjetaVinculadaId || opciones.tarjeta.cuotas > 1)
    ? await tarjetaParaPagar(userId, opciones.tarjeta.id) : null

  let periodo: string
  if (destino === 'actual') periodo = fixedPeriodo(existing)
  else if (destino === 'siguiente') periodo = fixedPeriodoSiguiente(existing)
  else {
    if (!fixedPeriodosRevisables(existing).includes(destino)) throw new PeriodoFijoInvalidoError('Periodo no válido para este gasto')
    const pagosPrevios = await prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: id, periodo: destino } })
    if (!calcularAtrasosFijo(existing, pagosPrevios).some(a => a.periodo === destino)) throw new PeriodoFijoInvalidoError('Esa cuota no está atrasada')
    periodo = destino
  }
  const cuota = cuotaDelFijo(existing, periodo)
  const prevPayments = await prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: id, periodo } })
  const antes = estadoDelPeriodo(prevPayments, periodo, cuota)
  // Sin monto se paga lo que falta de esa cuota (puede haber un abono previo, también en el periodo en curso)
  if (montoInput === undefined && antes.falta <= 0) throw new PeriodoFijoInvalidoError('Esa cuota ya está pagada')
  const montoPago = montoInput ?? antes.falta
  // "Deshacer el último pago" va por fecha: uno registrado tarde nunca queda antes de otro del periodo
  const ultimoPago = Math.max(0, ...prevPayments.map(p => p.createdAt.getTime()))
  const createdAt = new Date(Math.max((opciones.fecha ?? new Date()).getTime(), ultimoPago + 2))
  // "Con este valor quedó pagada la cuota" (ej. el recibo llegó más bajo): un
  // marcador pegado al pago deja el periodo resuelto — no mueve billetera ni
  // tarjeta, no es gasto, y si se deshace el pago se va con él.
  const faltaCuota = Math.round((cuota - antes.pagado - montoPago) * 100) / 100
  const ajusteOps = cuotaCompleta && !antes.marcado && faltaCuota > 0
    ? [prisma.fixedExpensePayment.create({ data: { fixedExpenseId: id, montoPagado: faltaCuota, periodo, esMarcador: true, createdAt: new Date(createdAt.getTime() - 1) } })]
    : []
  const tocar = prisma.fixedExpense.update({ where: { id, updatedAt: existing.updatedAt }, data: { updatedAt: new Date() } })
  /* el id del pago es la referencia de sus monedas (para revertirlas si se deshace) */
  const paymentId = randomUUID()

  if (otraTarjeta) {
    const { cuotas } = opciones.tarjeta!
    const installmentId = randomUUID()
    await sinRepetir(prisma.$transaction([
      tocar,
      ...ajusteOps,
      prisma.debtCardInstallment.create({ data: { id: installmentId, tarjetaId: otraTarjeta.id, cuotaMensual: Math.round((montoPago / cuotas) * 100) / 100, cuotasTotal: cuotas, descripcion: existing.nombre } }),
      prisma.fixedExpensePayment.create({ data: { id: paymentId, fixedExpenseId: id, montoPagado: montoPago, periodo, tarjetaId: otraTarjeta.id, installmentId, createdAt } }),
      prisma.debt.update({ where: { id: otraTarjeta.id }, data: { saldoRestante: { increment: montoPago }, saldoPrincipal: { increment: montoPago } } }),
    ]))
    await recordMissionAction(userId, 'pagar_obligacion')
    await sinFallar('pago de gasto fijo', () => abonarPago(userId, paymentId))
    return {
      fixedExpense: await serializarUnFijo(id),
      pagoId: paymentId,
      pagoConTarjeta: true,
      tarjetaNombre: otraTarjeta.nombre,
      nuevoSaldoTarjeta: Number(otraTarjeta.saldoRestante) + montoPago,
    }
  }

  if (opciones.tarjeta !== null && existing.tarjetaVinculadaId && existing.tarjetaVinculada) {
    await sinRepetir(prisma.$transaction([
      tocar,
      ...ajusteOps,
      prisma.fixedExpensePayment.create({ data: { id: paymentId, fixedExpenseId: id, montoPagado: montoPago, periodo, tarjetaId: existing.tarjetaVinculadaId, createdAt } }),
      prisma.debt.update({
        where: { id: existing.tarjetaVinculadaId },
        data: { saldoRestante: { increment: montoPago }, saldoPrincipal: { increment: montoPago } },
      }),
    ]))

    await recordMissionAction(userId, 'pagar_obligacion')
    await sinFallar('pago de gasto fijo', () => abonarPago(userId, paymentId))

    return {
      fixedExpense: await serializarUnFijo(id),
      pagoId: paymentId,
      pagoConTarjeta: true,
      tarjetaNombre: existing.tarjetaVinculada.nombre,
      nuevoSaldoTarjeta: Number(existing.tarjetaVinculada.saldoRestante) + montoPago,
    }
  }

  const walletDeductionData = planPocketDeduction('obligaciones', montoPago)
  await sinRepetir(prisma.$transaction([
    tocar,
    ...ajusteOps,
    prisma.fixedExpensePayment.create({ data: { id: paymentId, fixedExpenseId: id, montoPagado: montoPago, periodo, createdAt } }),
    prisma.user.update({ where: { id: userId }, data: walletDeductionData }),
  ]))

  await recordMissionAction(userId, 'pagar_obligacion')
  await sinFallar('pago de gasto fijo', () => abonarPago(userId, paymentId))

  return {
    fixedExpense: await serializarUnFijo(id),
    pagoId: paymentId,
    pagoConTarjeta: false,
  }
}
