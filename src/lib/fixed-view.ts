import type { FixedExpense, FixedExpensePayment } from '@prisma/client'
import { prisma } from '../config/database.js'
import { estadoDelPeriodo } from './cuota-periodo.js'
import { resumenPagosPeriodo } from './debt-calc.js'
import { calcularAtrasosFijo, cuotaDelFijo, fixedPeriodo, fixedPeriodoSiguiente, fixedPeriodosRevisables, fixedProximos } from './fixed-expense-payments.js'
import { esPendienteProximoPeriodo } from './period.js'

/**
 * Forma única en que el cliente recibe un gasto fijo (como serializarDeuda en
 * debt-view.ts). Antes solo la lista traía atrasos y adelantos: al crear,
 * editar, pagar o deshacer la tarjeta los perdía hasta recargar.
 */
export async function cargarPagosFijos(fijos: FixedExpense[]): Promise<Map<string, FixedExpensePayment[]>> {
  const porGasto = new Map<string, FixedExpensePayment[]>()
  if (fijos.length === 0) return porGasto
  // Por periodo y no por fecha de creación: una cuota puede pagarse semanas antes o después
  const periodos = [...new Set(fijos.flatMap(f => [fixedPeriodo(f), ...fixedProximos(f), ...fixedPeriodosRevisables(f)]))]
  const pagos = await prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: { in: fijos.map(f => f.id) }, periodo: { in: periodos } } })
  for (const p of pagos) porGasto.set(p.fixedExpenseId, [...(porGasto.get(p.fixedExpenseId) ?? []), p])
  return porGasto
}

export function serializarFijo(f: FixedExpense, pagos: FixedExpensePayment[]) {
  const periodo = fixedPeriodo(f), periodoSiguiente = fixedPeriodoSiguiente(f)
  const cuotaPeriodo = cuotaDelFijo(f, periodo), cuotaSiguiente = cuotaDelFijo(f, periodoSiguiente)
  const actual = estadoDelPeriodo(pagos, periodo, cuotaPeriodo)
  const siguiente = estadoDelPeriodo(pagos, periodoSiguiente, cuotaSiguiente)
  const proximos = fixedProximos(f)
  const adelantado = pagos.filter(p => !p.esMarcador && proximos.includes(p.periodo)).reduce((s, p) => s + Number(p.montoPagado), 0)
  const atrasos = calcularAtrasosFijo(f, pagos)
  return {
    ...f,
    monto: Number(f.monto),
    // Lo que toca en ESTE periodo (la mitad en una quincenal; la que ya se pagó si después cambió el monto)
    cuotaPeriodo,
    cuotaSiguiente,
    pagadoEstePeriodo: actual.resuelto,
    montoPagadoEstePeriodo: actual.pagado > 0 ? actual.pagado : null,
    faltaEstePeriodo: actual.falta,
    pagadoPorFuera: actual.marcado && actual.pagado === 0,
    pendienteProximoPeriodo: esPendienteProximoPeriodo(f.activoDesdePeriodo, periodo),
    periodoActual: periodo,
    pagosPeriodo: resumenPagosPeriodo(pagos, periodo),
    periodoSiguiente,
    montoAdelantado: adelantado > 0 ? Math.round(adelantado * 100) / 100 : null,
    faltaSiguiente: siguiente.falta,
    proximaCuotaCubierta: (siguiente.pagado > 0 || siguiente.marcado) && siguiente.resuelto,
    // Cuotas de periodos ya cerrados que quedaron sin cubrir
    atrasos,
    montoAtrasado: Math.round(atrasos.reduce((s, a) => s + a.falta, 0) * 100) / 100,
  }
}

export async function serializarUnFijo(id: string) {
  const f = await prisma.fixedExpense.findUniqueOrThrow({ where: { id } })
  return serializarFijo(f, (await cargarPagosFijos([f])).get(id) ?? [])
}
