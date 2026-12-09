/**
 * Prueba del Básico vencida y sin plan pago (lib/planes.ts → acceso 'vencido'):
 * la app queda bloqueada salvo lo necesario para suscribirse y manejar la
 * cuenta. Lo demás responde 402 con code PLAN_VENCIDO (la app lleva a Mi plan).
 * Nada se borra: al pagar vuelve todo como estaba.
 */
import type { Request, Response } from 'express'
import { resolverPlan } from '../lib/planes.js'

/** Lo que sí se puede con la prueba vencida */
const PERMITIDO = [
  '/api/plan', '/api/auth', '/api/notifications', '/api/usage-status', '/api/support', '/api/pagos', '/api/invite-links',
]
/** De /api/users: todo menos la plata (Perfil, avatar, guías, avisos, eliminar la cuenta) */
const USUARIO_BLOQUEADO = ['/api/users/wallet', '/api/users/balance', '/api/users/dashboard-summary', '/api/users/search']

export function rutaPermitidaSinPlan(url: string): boolean {
  const p = url.split('?')[0]
  if (PERMITIDO.some(x => p === x || p.startsWith(x + '/'))) return true
  if (p === '/api/users' || p.startsWith('/api/users/')) return !USUARIO_BLOQUEADO.some(x => p === x || p.startsWith(x + '/'))
  return false
}

/** true si siguió; false si ya respondió 402. Nunca bloquea por un error propio. */
export async function exigirAcceso(req: Request, res: Response, userId: string): Promise<boolean> {
  if (rutaPermitidaSinPlan(req.originalUrl || req.url)) return true
  try {
    const plan = await resolverPlan(userId)
    if (plan.acceso !== 'vencido') return true
  } catch {
    return true
  }
  res.status(402).json({
    error: 'Terminó tu prueba gratis. Elige tu plan para seguir usando Kiri: todo lo que registraste sigue aquí.',
    code: 'PLAN_VENCIDO',
  })
  return false
}
