/**
 * Kiri Finance — Cron: cierre del plan semanal
 *
 * Todos los días a las 8:30 AM cierra las semanas del plan que ya terminaron y
 * siguen abiertas (el usuario no abrió la app): calcula lo gastado, abona las
 * monedas si la logró y le avisa. Abrir Billetera también las cierra; nunca se
 * cierran dos veces (ver lib/plan-semanal.ts).
 */
import cron from 'node-cron'
import { cerrarSemanasVencidas } from '../lib/plan-semanal.js'
import { avisarFinDePrueba } from '../lib/prueba-basico.js'
import { quitarPlanesTerminados } from '../lib/plan-obligacion.js'
import { reintentarComprasTienda } from '../lib/compras-tienda.js'

export function initPlanSemanalCron() {
  cron.schedule('30 8 * * *', async () => {
    try {
      const n = await cerrarSemanasVencidas()
      console.log(`[Cron] Plan semanal: ${n} semanas cerradas`)
    } catch (error) {
      console.error('[Cron] Error cerrando semanas del plan:', error)
    }
  }, { timezone: 'America/Bogota' })
  // Quien ya no tiene plan deja de verlo en Obligaciones
  cron.schedule('45 8 * * *', async () => {
    try {
      const n = await quitarPlanesTerminados()
      if (n) console.log(`[Cron] Planes terminados fuera de Obligaciones: ${n}`)
    } catch (error) {
      console.error('[Cron] Error quitando planes terminados:', error)
    }
  }, { timezone: 'America/Bogota' })
  // Prueba gratis: aviso faltando 3, 2 y 1 día, y el día que termina
  cron.schedule('0 9 * * *', async () => {
    try {
      const n = await avisarFinDePrueba()
      console.log(`[Cron] Prueba gratis: ${n} avisos`)
    } catch (error) {
      console.error('[Cron] Error avisando fin de prueba:', error)
    }
  }, { timezone: 'America/Bogota' })
  // Compras con la tienda que no entraron a Authoriza (estaba caído): cada hora
  cron.schedule('20 * * * *', async () => {
    try {
      const r = await reintentarComprasTienda()
      if (r.registradas || r.pendientes) console.log(`[Cron] Compras de tienda a Authoriza: ${r.registradas} registradas, ${r.pendientes} pendientes`)
    } catch (error) {
      console.error('[Cron] Error reintentando compras de tienda:', error)
    }
  })
  console.log('[Cron] Cierre del plan semanal programado (8:30 AM) y avisos de fin de prueba (9:00 AM)')
}
