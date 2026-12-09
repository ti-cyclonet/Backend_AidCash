import { Router, Request, Response } from 'express'
import { authMiddleware } from '../middleware/auth.js'
import { prisma } from '../config/database.js'
import { resumenParaInicio } from '../lib/resumen-coach.js'

const router = Router()
router.use(authMiddleware)

// GET /resumen-coach — el resumen de la semana pasada para el Inicio (null si no hay o ya lo cerró)
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await resumenParaInicio(req.user!.userId)
    res.json({ resumen: r ? { id: r.id, semana: r.semana, titulo: r.titulo, mensaje: r.mensaje, consejo: r.consejo, fecha: r.createdAt.toISOString() } : null })
  } catch (error) {
    console.error('[ResumenCoach]', error)
    res.status(500).json({ error: 'No se pudo traer el resumen' })
  }
})

// POST /resumen-coach/:id/visto — lo cerró en el Inicio
router.post('/:id/visto', async (req: Request, res: Response): Promise<void> => {
  await prisma.resumenCoach.updateMany({ where: { id: String(req.params.id), userId: req.user!.userId }, data: { vistoEn: new Date() } })
  res.json({ ok: true })
})

export default router
