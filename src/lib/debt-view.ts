import { prisma } from '../config/database.js'
import { esPendienteProximoPeriodo } from './period.js'
import {
  debtPeriodo, debtPeriodoSiguiente, debtProximos, computePeriodStatus, resumenPagosPeriodo,
  cuotaBaseDelPeriodo, calcularAtrasos, periodosRevisables, esLineaCredito, cupoDisponible,
  calcularPagoDeuda, tasaDelPeriodo,
} from './debt-calc.js'
import { cuotaEfectivaTarjeta, cuotaExigibleLinea, type CompraConTarjeta } from './installments.js'
import { cuotaGuardada, estadoDelPeriodo } from './cuota-periodo.js'
import type { Debt, DebtAjuste, DebtCardInstallment, DebtPayment, Prisma } from '@prisma/client'

/**
 * Forma única en que el frontend recibe una deuda — antes GET, PATCH y
 * undo-pay armaban la respuesta cada uno a mano y divergían (ej. PATCH
 * devolvía la cuota base de una tarjeta en vez de la efectiva).
 */

/** Periodos de pago que hacen falta para mostrar una deuda: el actual, el siguiente y los cerrados revisables. */
function periodosNecesarios(d: Debt): string[] {
  return [debtPeriodo(d), ...debtProximos(d), ...periodosRevisables(d)]
}

/** Trae en 2 queries todo lo que `serializarDeuda` necesita para un lote de deudas. */
export async function cargarContextoDeudas(debts: Debt[]) {
  const periodos = [...new Set(debts.flatMap(periodosNecesarios))]
  const lineaIds = debts.filter(d => esLineaCredito(d.tipoDeuda)).map(d => d.id)
  const hace120 = new Date(Date.now() - 120 * 86_400_000)
  const hace40 = new Date(Date.now() - 40 * 86_400_000)
  const [payments, installments, ajustes, pagosConBanco, gastosDirectos, fijosDirectos] = await Promise.all([
    debts.length > 0
      ? prisma.debtPayment.findMany({ where: { debtId: { in: debts.map(d => d.id) }, periodo: { in: periodos } } })
      : Promise.resolve([] as DebtPayment[]),
    lineaIds.length > 0
      ? prisma.debtCardInstallment.findMany({ where: { tarjetaId: { in: lineaIds } } })
      : Promise.resolve([] as DebtCardInstallment[]),
    // Intereses detectados (Actualizar saldo) y pagos con el saldo del banco
    lineaIds.length > 0
      ? prisma.debtAjuste.findMany({ where: { debtId: { in: lineaIds }, tipo: 'interes', createdAt: { gte: hace120 } } })
      : Promise.resolve([] as DebtAjuste[]),
    lineaIds.length > 0
      ? prisma.debtPayment.findMany({ where: { debtId: { in: lineaIds }, saldoBanco: { not: null }, pagoInteres: { gt: 0 }, createdAt: { gte: hace120 } }, select: { debtId: true, periodo: true, pagoInteres: true } })
      : Promise.resolve([] as { debtId: string; periodo: string; pagoInteres: Prisma.Decimal }[]),
    // Lo que se cargó directo al saldo, sin plan de cuotas: "compras sin registrar" y los
    // gastos fijos con tarjeta vinculada. Como cualquier compra, se cobran en el próximo corte
    lineaIds.length > 0
      ? prisma.impulseExpense.findMany({ where: { tarjetaId: { in: lineaIds }, installmentId: null, createdAt: { gte: hace40 } }, select: { tarjetaId: true, monto: true, createdAt: true } })
      : Promise.resolve([]),
    lineaIds.length > 0
      ? prisma.fixedExpensePayment.findMany({ where: { tarjetaId: { in: lineaIds }, installmentId: null, createdAt: { gte: hace40 } }, select: { tarjetaId: true, montoPagado: true, createdAt: true } })
      : Promise.resolve([]),
  ])
  const paymentsByDebt = new Map<string, DebtPayment[]>()
  for (const p of payments) paymentsByDebt.set(p.debtId, [...(paymentsByDebt.get(p.debtId) ?? []), p])
  const installmentsByTarjeta = new Map<string, DebtCardInstallment[]>()
  for (const i of installments) installmentsByTarjeta.set(i.tarjetaId, [...(installmentsByTarjeta.get(i.tarjetaId) ?? []), i])
  const directasByTarjeta = new Map<string, CompraConTarjeta[]>()
  for (const c of [...gastosDirectos, ...fijosDirectos.map(f => ({ ...f, monto: f.montoPagado }))]) {
    directasByTarjeta.set(c.tarjetaId!, [...(directasByTarjeta.get(c.tarjetaId!) ?? []), { cuotaMensual: c.monto, cuotasTotal: 1, montoAbonado: 0, createdAt: c.createdAt }])
  }
  // Interés detectado por deuda y periodo
  const interesesByDebt = new Map<string, Map<string, number>>()
  const sumar = (debtId: string, periodo: string, monto: number) => {
    const m = interesesByDebt.get(debtId) ?? new Map<string, number>()
    m.set(periodo, Math.round(((m.get(periodo) ?? 0) + monto) * 100) / 100)
    interesesByDebt.set(debtId, m)
  }
  for (const a of ajustes) sumar(a.debtId, a.periodo, Number(a.monto))
  for (const p of pagosConBanco) sumar(p.debtId, p.periodo, Number(p.pagoInteres))
  return { paymentsByDebt, installmentsByTarjeta, directasByTarjeta, interesesByDebt }
}

export type ContextoDeudas = Awaited<ReturnType<typeof cargarContextoDeudas>>

/** Tasa mensual que se usa: la que mostró el banco o, si no, la que registró. */
export function tasaMensualDe(d: Debt): number | null {
  return d.tasaInteresAplicada != null ? Number(d.tasaInteresAplicada) : d.tasaInteres != null ? Number(d.tasaInteres) : null
}

/**
 * Lo que hay que pagar de la deuda en `periodo`: la cuota normal (o la que ya
 * quedó fija); en una línea de crédito, más las compras a cuotas que ya se
 * cobran y nunca más de lo que se debía al empezar.
 */
export function cuotaDeLaDeuda(d: Debt, ctx: ContextoDeudas, periodo: string): number {
  const base = cuotaBaseDelPeriodo(d, periodo)
  if (cuotaGuardada(d, periodo) !== null) return base
  const status = computePeriodStatus(ctx.paymentsByDebt.get(d.id) ?? [], periodo, Number(d.saldoRestante))
  if (!esLineaCredito(d.tipoDeuda)) {
    // La última cuota de un préstamo es lo que queda (con su interés), no la cuota completa
    const interes = status.saldoAlIniciarPeriodo * (tasaDelPeriodo(tasaMensualDe(d), d.frecuenciaPago) ?? 0) / 100
    return Math.min(base, Math.round((status.saldoAlIniciarPeriodo + interes) * 100) / 100)
  }
  const installments = ctx.installmentsByTarjeta.get(d.id) ?? []
  return cuotaExigibleLinea(
    cuotaEfectivaTarjeta(base, installments, { tarjeta: d, periodo }), status.saldoAlIniciarPeriodo,
    [...installments, ...(ctx.directasByTarjeta.get(d.id) ?? [])], { tarjeta: d, periodo }, status.primerPago,
  )
}

export function serializarDeuda(
  d: Debt,
  ctx: ContextoDeudas,
  extra: Record<string, unknown> = {},
) {
  const payments = ctx.paymentsByDebt.get(d.id) ?? []
  const periodo = debtPeriodo(d)
  const periodoSiguiente = debtPeriodoSiguiente(d)

  const esLinea = esLineaCredito(d.tipoDeuda)
  const status = computePeriodStatus(payments, periodo, Number(d.saldoRestante))
  const cuotaPeriodo = cuotaDeLaDeuda(d, ctx, periodo)
  const actual = estadoDelPeriodo(payments, periodo, cuotaPeriodo)
  const cuotaSiguiente = cuotaDeLaDeuda(d, ctx, periodoSiguiente)
  const siguiente = estadoDelPeriodo(payments, periodoSiguiente, cuotaSiguiente)
  const proximos = debtProximos(d)
  const adelantado = payments.filter(p => !p.esMarcador && proximos.includes(p.periodo)).reduce((s, p) => s + Number(p.montoPagado), 0)
  const saldo = Number(d.saldoRestante)
  const cupo = d.cupoTotal != null ? Number(d.cupoTotal) : null
  const disponible = esLinea ? cupoDisponible(cupo, saldo) : null

  // "Pago total" (como el de la tarjeta): el saldo más el interés que falta del
  // periodo — lo mismo que payDebtServer acepta como máximo para dejarla en 0.
  const tasaMensual = tasaMensualDe(d)
  const interesPendiente = calcularPagoDeuda(saldo, tasaDelPeriodo(tasaMensual, d.frecuenciaPago), status, Number.MAX_SAFE_INTEGER).pagoInteres
  const pagoTotal = Math.round((saldo + interesPendiente) * 100) / 100

  // Nunca se pide por atrasos más de lo que de verdad queda debiendo (ej. una
  // deuda de una sola cuota que no se pagó: el atraso es el saldo, no más).
  let restante = Number(d.saldoRestante)
  const atrasos = calcularAtrasos(d, payments)
    .map(a => {
      const falta = Math.round(Math.min(a.falta, restante) * 100) / 100
      restante = Math.max(0, restante - falta)
      return { ...a, falta }
    })
    .filter(a => a.falta > 0.009)

  return {
    ...d,
    montoTotal: Number(d.montoTotal),
    saldoRestante: Number(d.saldoRestante),
    pagoTotal,
    cuotaPeriodo,
    // Cuota normal (sin el ajuste "solo este periodo") — para mostrar "normal: $X".
    cuotaBase: Number(d.cuotaPeriodo),
    cuotaSiguiente,
    cuotaAjustadaEstePeriodo: !esLinea && cuotaPeriodo !== Number(d.cuotaPeriodo),
    cuotaOverride: d.cuotaOverride != null ? Number(d.cuotaOverride) : null,
    tasaInteres: d.tasaInteres ? Number(d.tasaInteres) : null,
    tasaInteresAplicada: d.tasaInteresAplicada != null ? Number(d.tasaInteresAplicada) : null,
    // Línea de crédito (tarjeta / crédito de compras): cupo, ocupado y disponible
    esLineaCredito: esLinea,
    cupoTotal: cupo,
    cupoDisponible: disponible,
    cupoUsoPct: esLinea && cupo && cupo > 0 ? Math.round((saldo / cupo) * 100) : null,
    // Último mes en que se detectaron intereses y cargos (con el saldo del banco)
    ultimoInteres: (() => {
      const m = ctx.interesesByDebt.get(d.id)
      if (!m || m.size === 0) return null
      const periodoUlt = [...m.keys()].sort().pop()!
      return { periodo: periodoUlt, monto: m.get(periodoUlt)! }
    })(),
    pagadoEstePeriodo: actual.resuelto,
    montoPagadoEstePeriodo: actual.pagado > 0 ? actual.pagado : null,
    faltaEstePeriodo: actual.falta,
    // La marcó como pagada sin registrar plata (se muestra distinto: no hay abono)
    pagadoPorFuera: actual.marcado && actual.pagado === 0,
    // Nada que cobrar este periodo (tarjeta sin saldo facturado o sin cuota)
    sinCobro: cuotaPeriodo <= 0 && actual.pagado === 0 && !actual.marcado,
    montoParticipanteA: d.montoParticipanteA ? Number(d.montoParticipanteA) : null,
    montoParticipanteB: d.montoParticipanteB ? Number(d.montoParticipanteB) : null,
    pendienteProximoPeriodo: esPendienteProximoPeriodo(d.activoDesdePeriodo, periodo),
    // Periodo con que se etiquetan sus pagos ahora ("2026-11", "2026-11-Q2"): el
    // cliente lo usa para saber a qué cuota corresponde cada fecha de pago
    periodoActual: periodo,
    pagosPeriodo: resumenPagosPeriodo(payments, periodo),
    // Pago adelantado de la PRÓXIMA cuota (ver "Adelantar próxima cuota").
    periodoSiguiente,
    montoAdelantado: adelantado > 0 ? Math.round(adelantado * 100) / 100 : null,
    faltaSiguiente: siguiente.falta,
    proximaCuotaCubierta: siguiente.pagado > 0 && siguiente.resuelto,
    // Cuotas de periodos ya cerrados que quedaron sin cubrir.
    atrasos,
    montoAtrasado: Math.round(atrasos.reduce((s, a) => s + a.falta, 0) * 100) / 100,
    ...extra,
  }
}

/**
 * Aviso tras una compra o pago con una línea de crédito: solo avisa, nunca
 * bloquea (el banco puede haber subido el cupo). null si no tiene cupo
 * registrado o si queda por debajo del 80%.
 */
export function avisoDeCupo(d: { nombre: string; cupoTotal: number | null; cupoDisponible: number | null; cupoUsoPct: number | null }) {
  if (d.cupoTotal == null || d.cupoDisponible == null || d.cupoUsoPct == null) return null
  if (d.cupoDisponible < 0) {
    return { nivel: 'excedido' as const, usoPct: d.cupoUsoPct, disponible: d.cupoDisponible, mensaje: `Te pasaste del cupo de ${d.nombre} por $${Math.round(-d.cupoDisponible).toLocaleString('es-CO')}. Si tu banco te subió el cupo, actualízalo en Obligaciones.` }
  }
  if (d.cupoUsoPct >= 80) {
    return { nivel: 'alto' as const, usoPct: d.cupoUsoPct, disponible: d.cupoDisponible, mensaje: `${d.nombre} va en el ${d.cupoUsoPct}% de su cupo: te quedan $${Math.round(d.cupoDisponible).toLocaleString('es-CO')} disponibles.` }
  }
  return null
}

/** Atajo para responder UNA deuda (PATCH, undo-pay…). */
export async function serializarUnaDeuda(debtId: string, extra: Record<string, unknown> = {}) {
  const d = await prisma.debt.findUniqueOrThrow({ where: { id: debtId } })
  return serializarDeuda(d, await cargarContextoDeudas([d]), extra)
}
