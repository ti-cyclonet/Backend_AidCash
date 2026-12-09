/**
 * Préstamos de Social a cuotas. `fechaCompromiso` es la fecha de la primera
 * cuota; las demás caen cada quincena (+15 días, alternando) o cada mes. Lo
 * pagado (monto − saldo) va cubriendo las cuotas en orden, así que la próxima
 * cuota es la primera que todavía no está cubierta del todo.
 * Misma lógica en el Frontend: lib/prestamo-cuotas.ts.
 */
export type FrecuenciaCuotas = 'quincenal' | 'mensual'

export interface PrestamoConCuotas {
  amount: number | { toString(): string }
  remainingAmount: number | { toString(): string }
  fechaCompromiso: Date | null
  cuotas?: number | null
  frecuenciaCuotas?: string | null
  /** Lo que se repartió en cuotas (saldo al armar el plan); null = el monto */
  baseCuotas?: number | { toString(): string } | null
}

/** Fecha (medianoche UTC, columna DATE) de la cuota `i` (0 = la primera). */
export function fechaDeCuota(primera: Date, i: number, frecuencia: FrecuenciaCuotas): Date {
  const y = primera.getUTCFullYear(), m = primera.getUTCMonth(), d = primera.getUTCDate()
  const meses = frecuencia === 'quincenal' ? Math.floor(i / 2) : i
  const extra = frecuencia === 'quincenal' && i % 2 === 1 ? 15 : 0
  const ultimo = new Date(Date.UTC(y, m + meses + 1, 0)).getUTCDate()
  const base = new Date(Date.UTC(y, m + meses, Math.min(d, ultimo)))
  base.setUTCDate(base.getUTCDate() + extra)
  return base
}

export interface PlanCuotas {
  cuotas: number
  frecuencia: FrecuenciaCuotas
  montoCuota: number
  /** Cuotas cubiertas del todo con lo ya pagado */
  pagadas: number
  /** La próxima por pagar (null si ya se pagó todo) */
  proxima: { numero: number; fecha: Date | null; monto: number } | null
}

export function planDeCuotas(l: PrestamoConCuotas): PlanCuotas {
  const total = Math.max(0, Number(l.baseCuotas ?? l.amount))
  const saldo = Math.max(0, Number(l.remainingAmount))
  const n = Math.max(1, Math.min(48, Math.round(Number(l.cuotas) || 1)))
  const frecuencia: FrecuenciaCuotas = l.frecuenciaCuotas === 'quincenal' ? 'quincenal' : 'mensual'
  const pagado = Math.max(0, total - saldo)
  const hasta = (k: number) => Math.round((total * k) / n)
  let k = 1
  while (k <= n && hasta(k) - pagado <= 0.5) k++
  // Si el saldo creció después de armar el plan, lo que sobra va en la última cuota
  const ultima = k > n
  if (ultima) k = n
  const proxima = saldo <= 0.5 ? null : {
    numero: k,
    fecha: l.fechaCompromiso ? fechaDeCuota(l.fechaCompromiso, k - 1, frecuencia) : null,
    monto: ultima ? saldo : Math.min(saldo, hasta(k) - pagado),
  }
  return { cuotas: n, frecuencia, montoCuota: Math.round(total / n), pagadas: proxima ? k - 1 : n, proxima }
}
