import { Router, Request, Response } from 'express'
import { requireInternalKey } from '../middleware/internal-key.js'
import { prisma } from '../config/database.js'

const router = Router()
const DIA_MS = 24 * 60 * 60 * 1000

interface Actividad { email: string; lastAt: Date; events7: number; events30: number }

/**
 * GET /api/internal/metrics — uso de Kiri para el inicio de Authoriza.
 * Kiri no guarda el id de Authoriza: la persona se identifica por su correo.
 * Solo salen fechas y conteos, nunca los movimientos ni sus valores.
 * Server-to-server: exige x-internal-key (INTERNAL_API_KEY).
 */
router.get('/metrics', requireInternalKey, async (_req: Request, res: Response) => {
  try {
    const ahora = Date.now()
    const hace7 = new Date(ahora - 7 * DIA_MS)
    const hace30 = new Date(ahora - 30 * DIA_MS)
    const [activity, invited, invitedPaying] = await Promise.all([
      prisma.$queryRaw<Actividad[]>`
        SELECT u.correo AS email, MAX(e.at) AS "lastAt",
               (COUNT(*) FILTER (WHERE e.at >= ${hace7}))::int AS "events7",
               (COUNT(*) FILTER (WHERE e.at >= ${hace30}))::int AS "events30"
          FROM (
            SELECT user_id, created_at AS at FROM refresh_tokens
            UNION ALL SELECT user_id, created_at FROM impulse_expenses
            UNION ALL SELECT user_id, created_at FROM income_records
            UNION ALL SELECT user_id, created_at FROM extra_incomes
            UNION ALL SELECT d.user_id, p.created_at FROM debt_payments p JOIN debts d ON d.id = p.debt_id
            UNION ALL SELECT f.user_id, p.created_at FROM fixed_expense_payments p JOIN fixed_expenses f ON f.id = p.fixed_expense_id
          ) e
          JOIN users u ON u.id = e.user_id
         GROUP BY u.correo`,
      prisma.user.count({ where: { invitedById: { not: null } } }),
      prisma.user.count({ where: { invitedById: { not: null }, primerPagoEn: { not: null } } }),
    ])
    return res.json({
      application: 'Kiri',
      startedAt: new Date(ahora - process.uptime() * 1000).toISOString(),
      activity,
      metrics: { invited, invitedPaying },
    })
  } catch (e) {
    console.error('[Métricas] No se pudieron calcular:', e)
    return res.status(500).json({ success: false, error: 'No se pudieron calcular las métricas.' })
  }
})

export default router
