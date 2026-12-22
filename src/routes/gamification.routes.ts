import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { resolverPlan } from '../lib/planes.js'
import { recordDailyStreak, recordJuegoAction, recordOnboardingAction, weekPeriodo } from '../lib/missions.js'
import { estadoCapullos } from '../lib/capullos.js'
import { rachaGlobal } from '../lib/racha-global.js'
import { respuestaFuncion } from '../middleware/limit-enforcement.js'
import { estadoJardin, cosecharFruto, sacudirArbol, regarArbol, premioToques } from '../lib/jardin-juego.js'
import { INSIGNIAS_LOGRO } from '../lib/insignias.js'
import { estadoTienda, comprar, comprarCofre, regalarCofre, esTipoCofre, equipar, abrirCofre, cofresRecibidosPendientes, EconomiaError, TIPOS } from '../lib/economia.js'

const router = Router()
router.use(authMiddleware)

// ─── Schemas ──────────────────────────────────────────────────────────────────

const updateStreakSchema = z.object({
  streakActual: z.number().int().min(0),
  streakMejor: z.number().int().min(0).optional(),
})

const addBadgeSchema = z.object({
  badgeId: z.string().min(1),
})

// ─── GET /gamification/status ─────────────────────────────────────────────────

router.get('/status', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        streakActual: true,
        streakMejor: true,
        streakUltimoCheck: true,
        xpFromMissions: true,
        xpFromWatering: true,
        xpFromJardin: true,
        xpFromRacha: true,
      },
    })

    const [badges, capullos] = await Promise.all([
      prisma.userBadge.findMany({ where: { userId }, orderBy: { unlockedAt: 'desc' } }),
      estadoCapullos(userId, weekPeriodo()).catch(() => null),
    ])

    res.json({
      streak: {
        actual: user?.streakActual ?? 0,
        mejor: user?.streakMejor ?? 0,
        ultimoCheck: user?.streakUltimoCheck,
      },
      badges,
      capullos,
      xpFromMissions: user?.xpFromMissions ?? 0,
      xpFromWatering: user?.xpFromWatering ?? 0,
      xpFromJardin: user?.xpFromJardin ?? 0,
      xpFromRacha: user?.xpFromRacha ?? 0,
    })
  } catch (error) {
    console.error('[GetGamification]', error)
    res.status(500).json({ error: 'Error al obtener estado de gamificación' })
  }
})

// ─── POST /gamification/checkin ───────────────────────────────────────────────
// Entrar a la app cuenta para la racha (y da la XP del día al árbol): el
// cliente lo llama al abrir y al volver a la app. Como mucho suma 1 por día;
// si pasó más de un día sin entrar, arranca de nuevo en 1.

router.post('/checkin', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    await recordDailyStreak(userId)
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { streakActual: true, streakMejor: true, streakUltimoCheck: true } })
    res.json({ streak: { actual: user?.streakActual ?? 0, mejor: user?.streakMejor ?? 0, ultimoCheck: user?.streakUltimoCheck ?? null } })
  } catch (error) {
    console.error('[Checkin]', error)
    res.status(500).json({ error: 'Error al registrar la entrada' })
  }
})

// ─── PATCH /gamification/streak ───────────────────────────────────────────────
// El incremento diario real ya no pasa por acá — lo hace recordDailyStreak()
// en el backend, atómico y sin depender de lo que mande el cliente (ver
// lib/missions.ts). Este endpoint hoy solo lo usa breakStreak() para
// reiniciar a 0 tras mucha inactividad.

router.patch('/streak', validate(updateStreakSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { streakActual, streakMejor } = req.body

    const updateData: Record<string, unknown> = { streakActual }
    // Solo marcar "hoy" como chequeado cuando de verdad se está registrando
    // una racha activa (>0) — si streakActual llega en 0 es un reinicio por
    // inactividad, no una acción de hoy. Estampar "hoy" en ese caso bloqueaba
    // el incremento real si el usuario luego SÍ actuaba más tarde ese mismo
    // día (recordDailyStreak lo habría visto como "ya contado hoy").
    if (streakActual > 0) updateData.streakUltimoCheck = new Date()

    if (streakMejor !== undefined) {
      updateData.streakMejor = streakMejor
    } else if (streakActual > 0) {
      // Actualiza mejor si la actual lo supera
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { streakMejor: true },
      })
      if (user && streakActual > user.streakMejor) {
        updateData.streakMejor = streakActual
      }
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: updateData,
      select: { streakActual: true, streakMejor: true, streakUltimoCheck: true },
    })

    res.json({ streak: updated })
  } catch (error) {
    console.error('[UpdateStreak]', error)
    res.status(500).json({ error: 'Error al actualizar racha' })
  }
})

// ─── POST /gamification/badges ────────────────────────────────────────────────

router.post('/badges', validate(addBadgeSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { badgeId } = req.body

    // Las de invitar amigos ("ref_") solo las entrega el servidor (lib/referidos.ts)
    if (String(badgeId).startsWith('ref_')) {
      res.status(403).json({ error: 'Esta insignia se gana invitando amigos a Kiri' })
      return
    }

    // Las de logros con la plata las da el servidor cuando pasa el logro (lib/insignias.ts); la cerca la pide el Jardín
    if (badgeId in INSIGNIAS_LOGRO && badgeId !== 'cerca_completa') {
      res.status(403).json({ error: 'Esta insignia se gana con tus movimientos' })
      return
    }

    // Las insignias "pro_" son exclusivas de KIRI PRO
    if (String(badgeId).startsWith('pro_')) {
      const plan = await resolverPlan(userId)
      if (!plan.features.exclusiveBadges) { res.status(403).json(respuestaFuncion(plan, 'exclusiveBadges')); return }
    }

    // Upsert — no falla si ya existe
    const badge = await prisma.userBadge.upsert({
      where: { userId_badgeId: { userId, badgeId } },
      create: { userId, badgeId },
      update: {},
    })

    res.status(201).json({ badge })
  } catch (error) {
    console.error('[AddBadge]', error)
    res.status(500).json({ error: 'Error al desbloquear insignia' })
  }
})

// ─── POST /gamification/badges/tarjeta ─────────────────────────────────────────
// Hasta 3 insignias ganadas para mostrar en la tarjeta de Social, en orden.
// Las de racha se reconocen también por la mejor racha (por si el registro
// de la insignia no alcanzó a guardarse).

const RACHA_MINIMA: Record<string, number> = {
  primer_periodo: 1, dos_periodos: 3, racha_5: 5, tres_periodos: 7, racha_10: 10, cuatro_periodos: 14,
  racha_21: 21, seis_periodos: 30, racha_50: 50, racha_60: 60, doce_periodos: 100, racha_150: 150,
  racha_200: 200, racha_365: 365,
}

router.post('/badges/tarjeta', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const ids = Array.isArray(req.body?.ids) ? [...new Set((req.body.ids as unknown[]).filter((x): x is string => typeof x === 'string'))] : null
    if (!ids || ids.length > 3) { res.status(400).json({ error: 'Elige hasta 3 insignias' }); return }

    const [tiene, u] = await Promise.all([
      prisma.userBadge.findMany({ where: { userId, badgeId: { in: ids } }, select: { badgeId: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { streakMejor: true, streakActual: true } }),
    ])
    const mejor = Math.max(u?.streakMejor ?? 0, u?.streakActual ?? 0)
    const propias = new Set(tiene.map(b => b.badgeId))
    for (const id of ids) {
      if (propias.has(id)) continue
      if (RACHA_MINIMA[id] && mejor >= RACHA_MINIMA[id]) continue
      res.status(403).json({ error: 'Solo puedes mostrar insignias que ya ganaste' }); return
    }

    await prisma.$transaction([
      prisma.userBadge.updateMany({ where: { userId, enTarjeta: { not: null } }, data: { enTarjeta: null } }),
      ...ids.map((badgeId, i) => prisma.userBadge.upsert({
        where: { userId_badgeId: { userId, badgeId } },
        create: { userId, badgeId, enTarjeta: i + 1 },
        update: { enTarjeta: i + 1 },
      })),
    ])
    res.json({ tarjeta: ids })
  } catch (error) {
    console.error('[BadgesTarjeta]', error)
    res.status(500).json({ error: 'No se pudieron guardar las insignias' })
  }
})

// ─── GET /gamification/racha-global — ranking de rachas de toda la comunidad ──

router.get('/racha-global', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await rachaGlobal(req.user!.userId))
  } catch (error) {
    console.error('[RachaGlobal]', error)
    res.status(500).json({ error: 'No se pudo cargar la racha de Kiri' })
  }
})

// ─── GET /gamification/badges ─────────────────────────────────────────────────

router.get('/badges', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    const badges = await prisma.userBadge.findMany({
      where: { userId },
      orderBy: { unlockedAt: 'desc' },
    })

    res.json({ badges })
  } catch (error) {
    console.error('[GetBadges]', error)
    res.status(500).json({ error: 'Error al obtener insignias' })
  }
})

// ─── Monedas ganadas (para el aviso en pantalla) ──────────────────────────────
// La app guarda hasta cuándo ya mostró el aviso y pregunta por lo nuevo. Solo
// lo que se GANA: compras, regalos, reversos y lo que sale de un cofre (ese
// tiene su propia animación) no cuentan. Las de las misiones tampoco: se
// anuncian en el premio al reclamarlas.

const MOTIVOS_GANADOS = ['ahorro', 'obligaciones', 'deuda', 'semana', 'amigo', 'plan']

router.get('/monedas/ganadas', async (req: Request, res: Response): Promise<void> => {
  try {
    const ahora = new Date()
    const desde = new Date(String(req.query.desde ?? ''))
    if (Number.isNaN(desde.getTime())) { res.json({ ahora: ahora.toISOString(), ganadas: [] }); return }
    const filas = await prisma.coinLedger.findMany({
      where: { userId: req.user!.userId, delta: { gt: 0 }, motivo: { in: MOTIVOS_GANADOS }, createdAt: { gt: desde, lte: ahora } },
      orderBy: { createdAt: 'asc' }, take: 20,
      select: { id: true, delta: true, motivo: true, detalle: true, createdAt: true },
    })
    res.json({ ahora: ahora.toISOString(), ganadas: filas })
  } catch (error) {
    console.error('[Monedas:ganadas]', error)
    res.status(500).json({ error: 'No se pudieron cargar tus monedas' })
  }
})

// ─── Minijuego del árbol (lib/jardin-juego.ts) ────────────────────────────────

router.get('/jardin', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await estadoJardin(req.user!.userId))
  } catch (error) {
    console.error('[Jardin]', error)
    res.status(500).json({ error: 'No se pudo cargar tu jardín' })
  }
})

const cosecharSchema = z.object({ indice: z.number().int().min(0).max(20) })

router.post('/jardin/cosechar', validate(cosecharSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await cosecharFruto(req.user!.userId, req.body.indice)
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
    res.json(r)
  } catch (error) {
    console.error('[Jardin cosechar]', error)
    res.status(500).json({ error: 'No se pudo cosechar el fruto' })
  }
})

router.post('/jardin/sacudir', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await sacudirArbol(req.user!.userId)
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
    res.json(r)
  } catch (error) {
    console.error('[Jardin sacudir]', error)
    res.status(500).json({ error: 'No se pudo sacudir el árbol' })
  }
})

router.post('/jardin/regar', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await regarArbol(req.user!.userId)
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
    await recordJuegoAction(req.user!.userId, 'regar_arbol')
    await recordOnboardingAction(req.user!.userId, 'primer_riego')
    res.json(r)
  } catch (error) {
    console.error('[Jardin regar]', error)
    res.status(500).json({ error: 'No se pudo regar el árbol' })
  }
})

router.post('/jardin/toques', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await premioToques(req.user!.userId)
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
    await recordJuegoAction(req.user!.userId, 'sacudir_50')
    res.json(r)
  } catch (error) {
    console.error('[Jardin toques]', error)
    res.status(500).json({ error: 'No se pudo entregar el premio' })
  }
})

// ─── Tienda del árbol 3D: monedas, cosméticos y cofres (lib/economia.ts) ──────
// Los precios, el saldo y el premio de cada cofre los decide el servidor.

function responderEconomia(res: Response, error: unknown, etiqueta: string, mensaje: string) {
  if (error instanceof EconomiaError) { res.status(error.status).json({ error: error.message }); return }
  console.error(`[Tienda ${etiqueta}]`, error)
  res.status(500).json({ error: mensaje })
}

router.get('/jardin/tienda', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await estadoTienda(req.user!.userId))
  } catch (error) {
    responderEconomia(res, error, 'estado', 'No se pudo cargar la tienda')
  }
})

const articuloSchema = z.object({ tipo: z.string().min(1).max(20), clave: z.string().min(1).max(30) })

/** Comprar un cosmético con monedas, o un cofre ({ tipo: "cofre", clave: "comun" | "raro" | "legendario" }). */
router.post('/jardin/tienda/comprar', validate(articuloSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId, { tipo, clave } = req.body as { tipo: string; clave: string }
    if (tipo === 'cofre') {
      if (!esTipoCofre(clave)) { res.status(400).json({ error: 'Ese cofre no existe.' }); return }
      const cofre = await comprarCofre(userId, clave)
      res.json({ cofre, tienda: await estadoTienda(userId) })
      return
    }
    if (!TIPOS.includes(tipo as (typeof TIPOS)[number])) { res.status(400).json({ error: 'Ese artículo no existe.' }); return }
    await comprar(userId, tipo, clave)
    res.json({ tienda: await estadoTienda(userId) })
  } catch (error) {
    responderEconomia(res, error, 'comprar', 'No se pudo completar la compra')
  }
})

/** Regalar un cofre a un amigo de Social: se cobra al que regala y le llega al amigo. */
const regaloSchema = z.object({ amigoId: z.string().uuid(), tipo: z.enum(['comun', 'raro', 'legendario']) })
router.post('/jardin/tienda/regalar', validate(regaloSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { amigoId, tipo } = req.body as z.infer<typeof regaloSchema>
    const regalo = await regalarCofre(req.user!.userId, amigoId, tipo)
    res.json({ regalo, tienda: await estadoTienda(req.user!.userId) })
  } catch (error) {
    responderEconomia(res, error, 'regalar', 'No se pudo regalar el cofre')
  }
})

router.post('/jardin/tienda/equipar', validate(articuloSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const equipado = await equipar(req.user!.userId, req.body.tipo, req.body.clave)
    res.json({ equipado })
  } catch (error) {
    responderEconomia(res, error, 'equipar', 'No se pudo equipar')
  }
})

/** Cofres recibidos (regalados o ganados) que aún no abre (para mostrarlos con su animación al entrar a la app). */
router.get('/jardin/cofres/regalados', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ cofres: await cofresRecibidosPendientes(req.user!.userId) })
  } catch (error) {
    responderEconomia(res, error, 'cofre', 'No se pudieron consultar los cofres')
  }
})

router.post('/jardin/cofres/:id/abrir', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const premio = await abrirCofre(userId, String(req.params.id))
    res.json({ premio, tienda: await estadoTienda(userId) })
  } catch (error) {
    responderEconomia(res, error, 'cofre', 'No se pudo abrir el cofre')
  }
})

export default router
