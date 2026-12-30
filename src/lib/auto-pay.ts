/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Pago automático en la fecha de vencimiento
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Antes, "pago automático" (⚡) solo se ejecutaba como efecto secundario de
 * registrar el sueldo en Billetera (ver executeAutoPays en BilleteraTab.tsx) —
 * si el día de vencimiento llegaba y el usuario no registraba su sueldo justo
 * ESE día, la obligación se quedaba sin cobrar pese al ⚡, sin ningún aviso.
 * Esto corre una vez al día (ver cron/auto-pay.ts) y cobra lo que de verdad
 * vence HOY, sin depender de que el usuario haga nada — el usuario le puso el
 * rayo justamente para no tener que acordarse.
 *
 * Usa exactamente las mismas funciones de pago que la ruta HTTP manual
 * (payDebtServer / payFixedExpenseServer) para que un cobro automático calce
 * en centavos con uno manual — nunca dos implementaciones separadas del mismo
 * cálculo de interés/asignación a tarjeta.
 *
 * Reglas de origen del dinero (sin usuario presente para elegir, a diferencia
 * del flujo manual "Saldo insuficiente"):
 *  - Gasto fijo con tarjeta vinculada (tarjetaVinculadaId): siempre se cobra a
 *    esa tarjeta — es exactamente para lo que existe el vínculo.
 *  - Cualquier otro caso (deudas, gastos fijos sin tarjeta vinculada): solo se
 *    cobra si el `cashBalance` alcanza. Si no alcanza, NO se fuerza un saldo
 *    negativo ni se elige una tarjeta por el usuario sin que él lo haya
 *    configurado — se deja pendiente y se avisa por push para que decida a mano.
 */
import { prisma } from '../config/database.js'
import { diasDeCobro, seCobra } from './obligation-schedule.js'
import { mesDeCobroAnual } from './period.js'
import { pendientes } from './pendientes.js'
import { payDebtServer } from './debt-payments.js'
import { payFixedExpenseServer } from './fixed-expense-payments.js'
import { avisar } from './push.js'

export interface AutoPayRunSummary {
  debtsPaid: number
  fixedExpensesPaid: number
  skippedInsufficientFunds: number
  errors: number
}

async function notifyAutoPaySkipped(userId: string, nombre: string, monto: number) {
  await avisar(userId, {
    title: 'No se pudo cobrar automáticamente',
    body: `"${nombre}" vence hoy ($${monto.toLocaleString('es-CO')}) pero tu disponible no alcanza. Págala a mano cuando puedas.`,
    tag: 'auto-pay-skipped',
    url: '/obligaciones',
  }).catch(() => {})
}

/**
 * Corre una vez al día (cron/auto-pay.ts la programa antes del cron de
 * notificaciones de vencimiento, para que algo que se acaba de cobrar solo no
 * dispare además un aviso de "vencido"). Revisa TODAS las deudas y gastos
 * fijos de TODOS los usuarios con pago automático activo — mismo patrón
 * "sin cron por usuario" que ya usa obligation-due-dates.ts.
 */
export async function runAutoPay(now: Date = new Date(), soloUsuarios?: string[]): Promise<AutoPayRunSummary> {
  const summary: AutoPayRunSummary = { debtsPaid: 0, fixedExpensesPaid: 0, skippedInsufficientFunds: 0, errors: 0 }

  // `soloUsuarios` limita la corrida (pruebas)
  const deEllos = soloUsuarios ? { userId: { in: soloUsuarios } } : {}
  const [autoDebts, autoFixed] = await Promise.all([
    prisma.debt.findMany({ where: { estado: 'activa', pagoAutomatico: true, ...deEllos } }),
    prisma.fixedExpense.findMany({ where: { pagoAutomatico: true, ...deEllos } }),
  ])

  const vencenHoy = autoDebts.filter(d => seCobra(diasDeCobro(d.diasPago), now))
  const fijosHoy = autoFixed.filter(f => seCobra(diasDeCobro(f.fechaCorte), now) && (mesDeCobroAnual(f.frecuencia, f.fechaCorte) ?? now.getMonth()) === now.getMonth())
  // Lo que falta de cada cuota: con un abono previo solo se cobra el resto
  const porPagar = await pendientes(vencenHoy, fijosHoy)

  // ─── Deudas ───────────────────────────────────────────────────────────────
  for (const debt of vencenHoy) {
    try {
      const montoPago = porPagar.get(debt.id)?.falta ?? 0
      if (!(montoPago > 0)) continue

      const user = await prisma.user.findUnique({ where: { id: debt.userId }, select: { cashBalance: true } })
      if (!user || Number(user.cashBalance) < montoPago) {
        await notifyAutoPaySkipped(debt.userId, debt.nombre, montoPago)
        summary.skippedInsufficientFunds++
        continue
      }

      await payDebtServer(debt.userId, debt.id)
      summary.debtsPaid++
      console.log(`[AutoPago] Deuda "${debt.nombre}" cobrada automáticamente al vencer`)
    } catch (err) {
      summary.errors++
      console.error(`[AutoPago] Error cobrando deuda "${debt.nombre}":`, err)
    }
  }

  // ─── Gastos fijos ─────────────────────────────────────────────────────────
  for (const fe of fijosHoy) {
    try {
      const montoPago = porPagar.get(fe.id)?.falta ?? 0
      if (!(montoPago > 0)) continue

      // Con tarjeta vinculada, la tarjeta absorbe el pago — no depende de
      // cuánto efectivo tenga el usuario, así que se cobra siempre.
      if (!fe.tarjetaVinculadaId) {
        const user = await prisma.user.findUnique({ where: { id: fe.userId }, select: { cashBalance: true } })
        if (!user || Number(user.cashBalance) < montoPago) {
          await notifyAutoPaySkipped(fe.userId, fe.nombre, montoPago)
          summary.skippedInsufficientFunds++
          continue
        }
      }

      await payFixedExpenseServer(fe.userId, fe.id)
      summary.fixedExpensesPaid++
      console.log(`[AutoPago] Gasto fijo "${fe.nombre}" cobrado automáticamente al vencer`)
    } catch (err) {
      summary.errors++
      console.error(`[AutoPago] Error cobrando gasto fijo "${fe.nombre}":`, err)
    }
  }

  return summary
}
