/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Capullos de la racha
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * En las ramas del árbol cuelgan capullos de mariposa. Si un día no entras a
 * Kiri, un capullo se abre (sale una mariposa) y tu racha sigue como si
 * hubieras entrado. Ese día no suma XP: solo salva la racha.
 *
 *  - KIRI PLUS trae 1 capullo por semana y KIRI PRO 2 (capullosSemana en la
 *    matriz de planes). Los de la semana no se acumulan: el lunes vuelven a estar.
 *  - Invitar amigos da capullos que se guardan (User.capullosGanados) y se usan
 *    después de los de la semana. Así también FREE puede tener.
 *  - Si faltaron más días de los que alcanzan a cubrir los capullos, no se gasta
 *    ninguno y la racha vuelve a empezar.
 */
import { prisma } from '../config/database.js'
import { resolverPlan } from './planes.js'

export interface EstadoCapullos {
  /** Capullos que trae tu plan cada semana */
  porSemana: number
  /** Los de esta semana que todavía no se abren */
  semana: number
  /** Ganados invitando amigos (se guardan) */
  ganados: number
  total: number
  /** Último día que un capullo salvó la racha (YYYY-MM-DD) */
  ultimoUso: string | null
}

async function porSemanaDe(userId: string): Promise<number> {
  try {
    const plan = await resolverPlan(userId)
    return Math.max(0, Math.min(7, plan.limites.capullosSemana?.maxValue ?? 0))
  } catch {
    return 0
  }
}

export async function estadoCapullos(userId: string, semanaActual: string): Promise<EstadoCapullos> {
  const [u, porSemana] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { capullosGanados: true, capullosSemana: true, capullosUsadosSemana: true, capulloUltimoUso: true } }),
    porSemanaDe(userId),
  ])
  const usados = u?.capullosSemana === semanaActual ? u.capullosUsadosSemana : 0
  const semana = Math.max(0, porSemana - usados)
  const ganados = u?.capullosGanados ?? 0
  return { porSemana, semana, ganados, total: semana + ganados, ultimoUso: u?.capulloUltimoUso ? u.capulloUltimoUso.toISOString().slice(0, 10) : null }
}

/**
 * Intenta salvar `dias` días perdidos con capullos. Si alcanzan, los gasta
 * (primero los de la semana) y devuelve cuántos usó; si no, no toca nada y devuelve 0.
 */
export async function abrirCapullos(userId: string, dias: number, semanaActual: string, hoy: Date): Promise<number> {
  if (dias < 1) return 0
  const e = await estadoCapullos(userId, semanaActual)
  if (e.total < dias) return 0
  const deSemana = Math.min(e.semana, dias)
  const deGanados = dias - deSemana
  const usadosAntes = e.porSemana - e.semana
  await prisma.user.update({
    where: { id: userId },
    data: {
      capullosSemana: semanaActual,
      capullosUsadosSemana: usadosAntes + deSemana,
      capullosGanados: { decrement: deGanados },
      capulloUltimoUso: hoy,
    },
  })
  return dias
}

/** Suma capullos que se guardan (premios de Invita y gana). */
export async function darCapullos(userId: string, n: number): Promise<void> {
  if (n > 0) await prisma.user.update({ where: { id: userId }, data: { capullosGanados: { increment: n } } })
}
