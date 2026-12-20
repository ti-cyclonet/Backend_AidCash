/**
 * Insignias por logros con la plata (2026-12): además de las de racha
 * (lib/missions.ts), de Invita y gana (lib/referidos.ts) y de KIRI PRO, estas se
 * ganan haciendo cosas reales. El servidor las otorga en el momento en que pasa
 * el logro; el frontend solo las dibuja (components/iconos/InsigniaKiri.tsx y
 * hooks/use-streaks.ts, con los mismos ids).
 *
 * La "cerca completa" (fondo de emergencia al 100 %) la pide el Jardín con
 * POST /gamification/badges, porque el avance de la cerca se calcula allá.
 */
import { prisma } from '../config/database.js'
import { avisar } from './push.js'

export const INSIGNIAS_LOGRO = {
  primer_sueldo: 'Primer sueldo',
  todo_al_dia: 'Todo al día',
  deuda_saldada: 'Deuda saldada',
  cerca_completa: 'Cerca completa',
  plan_4_semanas: 'Un mes en plan',
  primera_meta: 'Meta cumplida',
  buen_vecino: 'Buen vecino',
  arbol_grande: 'Árbol grande',
  primer_regalo: 'Detallista',
  semana_sin_hormigas: 'Semana sin hormigas',
} as const
export type InsigniaLogro = keyof typeof INSIGNIAS_LOGRO

/** Gastos hormiga de una semana lograda por debajo de esta parte de lo planeado: insignia. */
export const HORMIGA_SEMANA_MAX = 0.15

/** Otorga la insignia una sola vez y avisa. Nunca rompe lo que la llamó. */
export async function otorgarInsignia(userId: string, id: InsigniaLogro): Promise<boolean> {
  try {
    const r = await prisma.userBadge.createMany({ data: [{ userId, badgeId: id }], skipDuplicates: true })
    if (r.count === 0) return false
    await avisar(userId, {
      title: '¡Insignia desbloqueada!',
      body: `Ganaste "${INSIGNIAS_LOGRO[id]}". Mírala en tu racha.`,
      tag: `insignia-${id}`, url: '/racha', tipo: 'insignia',
    }).catch(() => {})
    return true
  } catch (e) {
    console.error('[Insignia]', id, (e as Error).message)
    return false
  }
}
