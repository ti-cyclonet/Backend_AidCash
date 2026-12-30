/**
 * Lo que falta de la cuota en curso de cada obligación, con la misma regla que
 * ve el usuario en Obligaciones. Lo usan los avisos de vencimiento, el pago
 * automático y las monedas de "todo al día": antes cada uno sumaba los pagos
 * creados en los últimos 40 días contra la cuota base, y volvía a cobrar una
 * cuota adelantada hace dos meses o no veía lo comprado a cuotas con la tarjeta.
 */
import type { Debt, FixedExpense } from '@prisma/client'
import { cargarContextoDeudas, serializarDeuda } from './debt-view.js'
import { cargarPagosFijos, serializarFijo } from './fixed-view.js'

export interface Pendiente {
  /** Lo que falta de la cuota de este periodo (0 = al día o todavía no empieza) */
  falta: number
  periodo: string
  /** Lo que falta de la cuota que sigue (menos lo adelantado) */
  faltaSiguiente: number
  /** Periodos ya cerrados que quedaron debiendo */
  atrasados: string[]
}

type Vista = {
  pendienteProximoPeriodo: boolean; faltaEstePeriodo: number; periodoActual: string
  activoDesdePeriodo: string | null; periodoSiguiente: string; faltaSiguiente: number
  atrasos: { periodo: string }[]
}
const resumir = (v: Vista): Pendiente => ({
  falta: v.pendienteProximoPeriodo ? 0 : v.faltaEstePeriodo,
  periodo: v.periodoActual,
  faltaSiguiente: v.activoDesdePeriodo && v.activoDesdePeriodo > v.periodoSiguiente ? 0 : v.faltaSiguiente,
  atrasados: v.atrasos.map(a => a.periodo),
})

export async function pendientes(debts: Debt[], fijos: FixedExpense[]): Promise<Map<string, Pendiente>> {
  const [ctx, pagos] = await Promise.all([cargarContextoDeudas(debts), cargarPagosFijos(fijos)])
  return new Map([
    ...debts.map(d => [d.id, resumir(serializarDeuda(d, ctx))] as const),
    ...fijos.map(f => [f.id, resumir(serializarFijo(f, pagos.get(f.id) ?? []))] as const),
  ])
}
