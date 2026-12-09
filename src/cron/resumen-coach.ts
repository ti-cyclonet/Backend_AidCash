/**
 * Kiri Finance — Cron: Kiri Coach te escribe
 *
 * Lunes 8:00 AM: el resumen de la semana pasada para KIRI PLUS y PRO.
 * Día 1 de cada mes 9:00 AM: aviso de que el balance del mes ya está en PDF.
 * (lib/resumen-coach.ts)
 */
import cron from 'node-cron'
import { enviarResumenesSemanales, avisarBalanceDelMes } from '../lib/resumen-coach.js'

export function initResumenCoachCron() {
  cron.schedule('0 8 * * 1', async () => {
    try {
      const n = await enviarResumenesSemanales()
      console.log(`[Cron] Resumen semanal de Kiri Coach: ${n} enviados`)
    } catch (error) {
      console.error('[Cron] Error enviando resúmenes de Kiri Coach:', error)
    }
  }, { timezone: 'America/Bogota' })
  cron.schedule('0 9 1 * *', async () => {
    try {
      const n = await avisarBalanceDelMes()
      console.log(`[Cron] Balance del mes en PDF: ${n} avisos`)
    } catch (error) {
      console.error('[Cron] Error avisando el balance del mes:', error)
    }
  }, { timezone: 'America/Bogota' })
  console.log('[Cron] Resumen semanal de Kiri Coach (lunes 8:00 AM) y balance del mes (día 1, 9:00 AM)')
}
