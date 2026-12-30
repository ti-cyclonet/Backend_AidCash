/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Cron: Vencimiento de deudas y gastos fijos
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Distinto del cron de "día de pago" (payment-notifications.ts, que avisa cuando
 * se acerca TU sueldo) — este avisa cuando se acerca la fecha de vencimiento de
 * CADA deuda o gasto fijo individual, usando su propio `diasPago`/`fechaCorte`.
 *
 * Se ejecuta todos los días a las 9:00 AM (una hora después del cron de sueldo,
 * para no competir por el mismo minuto):
 *   - 2 días antes / 1 día antes / el día que vence: recordatorio, solo si sigue
 *     pendiente en el periodo actual (usando el ledger de pagos, no una columna).
 *   - El día siguiente al vencimiento, si sigue sin pagarse: aviso de vencido,
 *     una sola vez (el cron corre una vez al día, así que no se repite).
 */

import cron from 'node-cron'
import { prisma } from '../config/database.js'
import { debtPeriodo, esLineaCredito } from '../lib/debt-calc.js'
import { fixedPeriodo } from '../lib/fixed-expense-payments.js'
import { pushObligationDue, pushObligationOverdue } from '../lib/push.js'
import { diasDeCobro, diasParaCobro, seCobra } from '../lib/obligation-schedule.js'
import { mesDeCobroAnual } from '../lib/period.js'
import { pendientes } from '../lib/pendientes.js'

/** `soloUsuarios` limita la corrida (pruebas). Devuelve los avisos enviados. */
export async function avisarVencimientos(now: Date = new Date(), soloUsuarios?: string[]): Promise<{ nombre: string; aviso: 'vencida' | number }[]> {
  const deEllos = soloUsuarios ? { userId: { in: soloUsuarios } } : {}
  const avisos: { nombre: string; aviso: 'vencida' | number }[] = []
  const ayer = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)

  const [debts, fixedExpenses] = await Promise.all([
    prisma.debt.findMany({ where: { estado: 'activa', ...deEllos } }),
    prisma.fixedExpense.findMany({ where: deEllos }),
  ])
  const porPagar = await pendientes(debts, fixedExpenses)

  const items = [
    ...debts.map(d => ({ id: d.id, userId: d.userId, nombre: d.nombre, dias: diasDeCobro(d.diasPago), periodoDe: (x: Date) => debtPeriodo(d, x), linea: esLineaCredito(d.tipoDeuda), mes: null as number | null })),
    ...fixedExpenses.map(f => ({ id: f.id, userId: f.userId, nombre: f.nombre, dias: diasDeCobro(f.fechaCorte), periodoDe: (x: Date) => fixedPeriodo(f, x), linea: false, mes: mesDeCobroAnual(f.frecuencia, f.fechaCorte) })),
  ]

  for (const o of items) {
    const p = porPagar.get(o.id)
    if (!p || o.dias.length === 0) continue
    // Venció ayer: si con el día cambió el periodo (se cobra el último del mes), lo que
    // quedó debiendo está en los atrasos, no en la cuota nueva
    const cobroAyer = seCobra(o.dias, ayer) && (o.mes ?? ayer.getMonth()) === ayer.getMonth(), periodoAyer = o.periodoDe(ayer)
    const debeAyer = p.periodo === periodoAyer ? p.falta > 0
      // Las tarjetas no guardan atrasos: si ese mes no tuvo ningún pago, se venció
      : o.linea ? cobroAyer && p.falta > 0 && await prisma.debtPayment.count({ where: { debtId: o.id, periodo: periodoAyer } }) === 0
      : p.atrasados.includes(periodoAyer)
    if (cobroAyer && debeAyer) {
      await pushObligationOverdue(o.userId, o.nombre)
      avisos.push({ nombre: o.nombre, aviso: 'vencida' })
      continue
    }
    const faltan = diasParaCobro(o.dias, now)
    if (faltan > 2) continue
    // La cuota que se cobra pasado mañana puede ser ya la del próximo periodo
    const cobro = new Date(now.getFullYear(), now.getMonth(), now.getDate() + faltan)
    if (o.mes !== null && o.mes !== cobro.getMonth()) continue // una anual avisa solo en su mes
    if ((o.periodoDe(cobro) === p.periodo ? p.falta : p.faltaSiguiente) > 0) {
      await pushObligationDue(o.userId, o.nombre, faltan)
      avisos.push({ nombre: o.nombre, aviso: faltan })
    }
  }

  return avisos
}

export function initObligationDueDatesCron() {
  cron.schedule('0 9 * * *', async () => {
    console.log('[Cron] Ejecutando notificaciones de vencimiento de obligaciones...')
    try {
      const avisos = await avisarVencimientos()
      console.log(`[Cron] Notificaciones de vencimiento enviadas: ${avisos.length}`)
    } catch (error) {
      console.error('[Cron] Error en notificaciones de vencimiento:', error)
    }
  }, {
    timezone: 'America/Bogota',
  })

  console.log('[Cron] Obligation due dates programado (9:00 AM diario)')
}
