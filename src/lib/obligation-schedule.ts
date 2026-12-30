/**
 * Helpers de "¿cuándo vence esto?" compartidos entre el cron de notificaciones
 * (obligation-due-dates.ts, que solo avisa) y el cron de pago automático
 * (auto-pay.ts, que además cobra) — ambos deben coincidir exactamente en qué
 * día consideran "vence hoy"/"vencido", si no, uno podría notificar un día y
 * el otro cobrar otro. Cuánto falta por pagar: ver lib/pendientes.ts.
 */
import { parseDiasPago } from './period.js'

/** Días del mes en que se cobra — acepta "15", "15,30" o "2026-08-15". */
export const diasDeCobro = parseDiasPago

const ultimoDia = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()

/** ¿Se cobra ese día? Un día 30 o 31 se cobra el último en los meses cortos. */
export function seCobra(dias: number[], fecha: Date): boolean {
  const ultimo = ultimoDia(fecha)
  return dias.some(d => Math.min(d, ultimo) === fecha.getDate())
}

/** Días que faltan para el próximo cobro (0 = hoy). */
export function diasParaCobro(dias: number[], hoy: Date): number {
  for (let i = 0; i < 62; i++) if (seCobra(dias, new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + i))) return i
  return Number.POSITIVE_INFINITY
}
