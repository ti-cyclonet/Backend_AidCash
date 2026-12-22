/**
 * Movimientos del banco que llegan por correo (KIRI PRO, función openBanking).
 *
 *   GET  /api/movimientos-banco/estado      dirección, si ya llegan correos, enlace de Gmail
 *   POST /api/movimientos-banco/direccion   dirección nueva (la anterior deja de recibir)
 *   POST /api/movimientos-banco/gmail-listo ya aprobó el reenvío en Gmail
 *   GET  /api/movimientos-banco             los pendientes de confirmar
 *   POST /api/movimientos-banco/:id/registrado { gastoId | ingresoId }
 *   POST /api/movimientos-banco/:id/descartar
 *
 * Al confirmar, la app crea el gasto o el ingreso con sus rutas de siempre
 * (alertas, misiones, tarjeta…) y luego lo marca aquí como registrado.
 */
import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { env } from '../config/env.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { requireFeature } from '../middleware/limit-enforcement.js'
import { asegurarDireccion, cambiarDireccion, clasificarPendientes, direccionDe } from '../lib/movimientos-correo/entrante.js'
import { categoriaNuevaPara } from '../lib/movimientos-correo/comercios.js'
import { BANCOS_CORREO } from '../lib/movimientos-correo/bancos.js'

const router = Router()
router.use(authMiddleware)
router.use(requireFeature('openBanking'))

router.get('/estado', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const codigo = await asegurarDireccion(userId)
    const [u, pendientes] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { correoMovimientosDesde: true, reenvioGmailUrl: true, correo: true } }),
      prisma.movimientoBanco.count({ where: { userId, estado: 'pendiente' } }),
    ])
    res.json({
      // Sin el buzón de AWS montado los correos no llegarían: la app muestra "muy pronto"
      disponible: !!env.CORREO_ENTRANTE_TOKEN || env.NODE_ENV !== 'production',
      direccion: direccionDe(codigo),
      activo: !!u?.correoMovimientosDesde,
      desde: u?.correoMovimientosDesde ?? null,
      reenvioGmailUrl: u?.reenvioGmailUrl ?? null,
      pendientes,
      bancos: BANCOS_CORREO.map(b => b.nombre),
      // Para armar el filtro del correo con los dominios de sus bancos
      bancosDetalle: BANCOS_CORREO.map(b => ({ id: b.id, nombre: b.nombre, dominios: b.dominios })),
      // Con qué correo entra a Kiri: la guía elige Gmail u Outlook y explica el reenvío a mano
      correoCuenta: u?.correo ?? null,
    })
  } catch (e) {
    console.error('[MovimientosBanco:estado]', e)
    res.status(500).json({ error: 'No se pudo cargar tu dirección' })
  }
})

router.post('/direccion', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ direccion: direccionDe(await cambiarDireccion(req.user!.userId)) })
  } catch (e) {
    console.error('[MovimientosBanco:direccion]', e)
    res.status(500).json({ error: 'No se pudo cambiar la dirección' })
  }
})

router.post('/gmail-listo', async (req: Request, res: Response): Promise<void> => {
  await prisma.user.update({ where: { id: req.user!.userId }, data: { reenvioGmailUrl: null } })
  res.json({ ok: true })
})

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    // Los que llegaron antes de saber identificar comercios se leen otra vez
    await clasificarPendientes(userId).catch(e => console.warn('[MovimientosBanco:clasificar]', (e as Error).message))
    const lista = await prisma.movimientoBanco.findMany({
      where: { userId, estado: 'pendiente' }, orderBy: { fecha: 'desc' }, take: 100,
      select: { id: true, tipo: true, monto: true, comercio: true, banco: true, ultimos4: true, medio: true, fecha: true, budgetCategoryId: true, createdAt: true, nombreSugerido: true, rubro: true, esHormiga: true, textoOriginal: true },
    })
    res.json({
      movimientos: lista.map(({ textoOriginal, ...m }) => ({
        ...m, monto: Number(m.monto),
        // Si no tiene una categoría donde encaje, la app le propone crearla
        categoriaNueva: m.tipo === 'gasto' && !m.budgetCategoryId ? categoriaNuevaPara(m.rubro) : null,
        // Lo que escribió el banco, para reconocer el gasto si el nombre no basta
        texto: textoOriginal.slice(0, 400),
      })),
    })
  } catch (e) {
    console.error('[MovimientosBanco:lista]', e)
    res.status(500).json({ error: 'No se pudieron cargar tus movimientos' })
  }
})

const registradoSchema = z.object({ gastoId: z.string().uuid().optional(), ingresoId: z.string().uuid().optional() })
  .refine(b => !!b.gastoId !== !!b.ingresoId, 'Manda gastoId o ingresoId')

router.post('/:id/registrado', validate(registradoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const mov = await prisma.movimientoBanco.findFirst({ where: { id: req.params.id as string, userId, estado: 'pendiente' } })
    if (!mov) { res.status(404).json({ error: 'Movimiento no encontrado' }); return }
    const { gastoId, ingresoId } = req.body as z.infer<typeof registradoSchema>
    const existe = gastoId
      ? await prisma.impulseExpense.count({ where: { id: gastoId, userId } })
      : await prisma.incomeRecord.count({ where: { id: ingresoId!, userId } })
    if (!existe) { res.status(400).json({ error: 'No encontramos ese registro' }); return }
    await prisma.movimientoBanco.update({ where: { id: mov.id }, data: { estado: 'registrado', registroId: gastoId ?? ingresoId, resueltoEn: new Date() } })
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:registrado]', e)
    res.status(500).json({ error: 'No se pudo marcar' })
  }
})

router.post('/:id/descartar', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await prisma.movimientoBanco.updateMany({ where: { id: req.params.id as string, userId: req.user!.userId, estado: 'pendiente' }, data: { estado: 'descartado', resueltoEn: new Date() } })
    if (!r.count) { res.status(404).json({ error: 'Movimiento no encontrado' }); return }
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:descartar]', e)
    res.status(500).json({ error: 'No se pudo descartar' })
  }
})

export default router
