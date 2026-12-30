import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { emitToUser, SOCKET_EVENTS } from '../lib/socket.js'
import { checkLimit, requireFeature } from '../middleware/limit-enforcement.js'
import { requireConnection } from '../lib/connections.js'
import { planPocketDeduction } from '../lib/wallet.js'
import { ingresoPromedioMensual, ingresoReferenciaMensual } from '../lib/ingresos.js'
import { avisar } from '../lib/push.js'
import { abonarAhorro, sinFallar } from '../lib/economia.js'
import { tipoGrupoSchema, tipoSugerido, validarGrupo } from '../lib/grupos.js'

const router = Router()
router.use(authMiddleware)

// ─── Schemas ──────────────────────────────────────────────────────────────────

const createSchema = z.object({
  partnerIds: z.array(z.string().min(1)).min(1), // Ahora soporta múltiples miembros
  // Entre amigos (cualquiera), en familia (familia y pareja) o en pareja
  tipoGrupo: tipoGrupoSchema.optional(),
  nombre: z.string().min(1),
  meta: z.number().min(0).optional(),
  // Ahorro que ya tenían antes de Kiri (queda como aporte de quien lo crea,
  // sin descontarlo de su billetera)
  montoInicial: z.number().min(0).optional(),
})

const depositSchema = z.object({
  monto: z.number().min(0.01),
  nota: z.string().optional(),
  tipo: z.enum(['aporte', 'retiro']).default('aporte'),
  // "Esta plata ya la tenía ahorrada": suma al bolsillo SIN descontar de la billetera
  yaAhorrado: z.boolean().optional(),
})

// Marca en la nota de un aporte de plata que ya estaba ahorrada (no salió de la billetera)
const TAG_PREVIO = '[APORTE_PREVIO]'

export function calculateProportionalSplit(
  gastoTotal: number, ingresoA: number, ingresoB: number
): { montoA: number; montoB: number; pctA: number; pctB: number } {
  const total = ingresoA + ingresoB
  if (total <= 0) return { montoA: gastoTotal / 2, montoB: gastoTotal / 2, pctA: 50, pctB: 50 }
  const pctA = Math.round((ingresoA / total) * 100)
  const pctB = 100 - pctA
  return { montoA: Math.round((gastoTotal * pctA) / 100), montoB: gastoTotal - Math.round((gastoTotal * pctA) / 100), pctA, pctB }
}

// ─── GET /shared-pockets ──────────────────────────────────────────────────────

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    // Buscar bolsillos donde el usuario es miembro
    const pockets = await prisma.sharedPocket.findMany({
      where: { members: { some: { userId } } },
      include: {
        members: {
          include: { user: { select: { id: true, nombre: true, correo: true } } },
        },
        deposits: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
      orderBy: { createdAt: 'desc' },
    })

    // Cuánto ha puesto cada persona (todo el historial, no solo los últimos 20
    // movimientos): aportes menos retiros aprobados
    const movimientos = pockets.length === 0 ? [] : await prisma.sharedDeposit.findMany({
      where: { sharedPocketId: { in: pockets.map(p => p.id) } },
      select: { sharedPocketId: true, userId: true, monto: true, nota: true },
    })
    const aportesDe = (pocketId: string, uid: string) => movimientos
      .filter(m => m.sharedPocketId === pocketId && m.userId === uid)
      .reduce((a, m) => {
        const n = Number(m.monto)
        if (n > 0) return a + n
        if (n < 0 && (m.nota ?? '').includes('RETIRO_APROBADO')) return a + n
        return a
      }, 0)

    res.json({
      pockets: pockets.map(p => ({
        id: p.id,
        nombre: p.nombre,
        balance: Number(p.balance),
        meta: Number(p.meta),
        tipoGrupo: p.tipoGrupo,
        createdAt: p.createdAt,
        members: p.members.map(m => ({
          id: m.user.id,
          nombre: m.user.nombre,
          correo: m.user.correo,
          role: m.role,
          aportado: Math.round(aportesDe(p.id, m.user.id)),
        })),
        deposits: p.deposits.map(d => ({
          ...d,
          monto: Number(d.monto),
        })),
      })),
    })
  } catch (error) {
    console.error('[GetSharedPockets]', error)
    res.status(500).json({ error: 'Error al obtener ahorros compartidos' })
  }
})

// ─── POST /shared-pockets — Crear bolsillo compartido ─────────────────────────

router.post('/', validate(createSchema), requireFeature('sharedPockets'), checkLimit('nBolsillosCompartidos'), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { partnerIds, nombre, meta = 0, montoInicial = 0, tipoGrupo: tipoPedido } = req.body as z.infer<typeof createSchema>

    // Verificar que no se incluya a sí mismo
    const uniquePartners = partnerIds.filter(id => id !== userId)
    if (uniquePartners.length === 0) {
      res.status(400).json({ error: 'Debes incluir al menos un miembro diferente a ti' })
      return
    }

    // Verificar conexiones
    for (const pid of uniquePartners) {
      const connected = await requireConnection(userId, pid)
      if (!connected) {
        res.status(403).json({ error: `No estás conectado con el usuario ${pid}` })
        return
      }
    }
    // Quiénes pueden entrar depende del tipo: entre amigos cualquiera, en
    // familia solo familia y pareja, en pareja solo la pareja.
    const tipoGrupo = tipoPedido ?? await tipoSugerido(userId, uniquePartners)
    const errorGrupo = await validarGrupo(userId, tipoGrupo, uniquePartners)
    if (errorGrupo) { res.status(400).json({ error: errorGrupo }); return }

    // Crear bolsillo + miembros en una transacción
    const pocket = await prisma.sharedPocket.create({
      data: {
        nombre,
        meta,
        tipoGrupo,
        balance: montoInicial,
        ...(montoInicial > 0 ? { deposits: { create: [{ userId, monto: montoInicial, nota: `${TAG_PREVIO} Lo que ya tenían ahorrado` }] } } : {}),
        members: {
          create: [
            { userId, role: 'owner' },
            ...uniquePartners.map(pid => ({ userId: pid, role: 'member' })),
          ],
        },
      },
      include: {
        members: { include: { user: { select: { id: true, nombre: true } } } },
      },
    })

    // Notificar a los miembros
    const creador = pocket.members.find(m => m.userId === userId)?.user.nombre
    for (const pid of uniquePartners) {
      emitToUser(pid, SOCKET_EVENTS.SHARED_DEPOSIT, {
        type: 'pocket_created',
        pocketId: pocket.id,
        nombre: pocket.nombre,
        by: { id: userId, nombre: creador },
      })
    }

    res.status(201).json({
      pocket: { ...pocket, balance: Number(pocket.balance), meta: Number(pocket.meta) },
    })
  } catch (error) {
    console.error('[CreateSharedPocket]', error)
    res.status(500).json({ error: 'Error al crear ahorro compartido' })
  }
})

// ─── POST /shared-pockets/:id/deposit — Aporte o retiro ──────────────────────
// - Aportes: descuentan del cashBalance del usuario inmediatamente
// - Retiros: requieren aprobación del owner, al aprobar se suma al cashBalance del solicitante
// - Notifica a todos los miembros del movimiento

router.post('/:id/deposit', validate(depositSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const pocketId = req.params.id as string
    const { monto, nota, tipo = 'aporte', yaAhorrado = false } = req.body as { monto: number; nota?: string; tipo?: 'aporte' | 'retiro'; yaAhorrado?: boolean }
    const previo = tipo === 'aporte' && yaAhorrado

    // Verificar que el usuario es miembro del bolsillo
    const membership = await prisma.sharedPocketMember.findFirst({
      where: { sharedPocketId: pocketId, userId },
    })
    if (!membership) {
      res.status(404).json({ error: 'No eres miembro de este ahorro' })
      return
    }

    if (previo) {
      // Plata que ya estaba ahorrada por fuera de Kiri: solo suma al bolsillo
      await prisma.sharedPocket.update({ where: { id: pocketId }, data: { balance: { increment: monto } } })
    } else if (tipo === 'aporte') {
      // Verificar que el usuario tiene saldo suficiente en su wallet
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { cashBalance: true } })
      if (!user || Number(user.cashBalance) < monto) {
        res.status(400).json({
          error: 'Saldo insuficiente',
          disponible: Number(user?.cashBalance ?? 0),
          requerido: monto,
        })
        return
      }

      // Descontar del wallet del usuario inmediatamente. El aporte ya se validó
      // contra el cashBalance total (no solo contra el bolsillo de ahorro), así
      // que cashBalance se descuenta completo — y walletAhorro por ese MISMO
      // monto para que ambos campos no se desincronicen.
      await prisma.user.update({ where: { id: userId }, data: planPocketDeduction('ahorro', monto) })

      // Sumar al balance del bolsillo compartido
      await prisma.sharedPocket.update({
        where: { id: pocketId },
        data: { balance: { increment: monto } },
      })
    }

    if (tipo === 'retiro') {
      // Verificar que hay saldo en el bolsillo
      const pocket = await prisma.sharedPocket.findUnique({ where: { id: pocketId } })
      if (!pocket || Number(pocket.balance) < monto) {
        res.status(400).json({ error: 'Saldo insuficiente en el ahorro compartido' })
        return
      }
      // El retiro NO se aplica inmediatamente — requiere aprobación del owner
    }

    // Crear registro del movimiento
    const deposit = await prisma.sharedDeposit.create({
      data: {
        sharedPocketId: pocketId,
        userId,
        monto: tipo === 'retiro' ? -monto : monto,
        nota: `${previo ? TAG_PREVIO : `[${tipo === 'retiro' ? 'RETIRO_PENDIENTE' : 'APORTE'}]`}${nota ? ` ${nota}` : ''}`,
      },
    })

    // Notificar a TODOS los otros miembros
    const allMembers = await prisma.sharedPocketMember.findMany({
      where: { sharedPocketId: pocketId, userId: { not: userId } },
      include: { user: { select: { id: true } } },
    })
    const depositor = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
    const pocketInfo = await prisma.sharedPocket.findUnique({ where: { id: pocketId }, select: { nombre: true } })

    for (const m of allMembers) {
      emitToUser(m.user.id, SOCKET_EVENTS.SHARED_DEPOSIT, {
        type: tipo,
        pocketId,
        pocketName: pocketInfo?.nombre,
        depositId: deposit.id,
        monto,
        nota,
        by: { id: userId, nombre: depositor?.nombre },
        requiresApproval: tipo === 'retiro',
      })
    }

    // Push notification a todos
    const { pushSavingsDeposit, pushSavingsWithdrawal } = await import('../lib/push.js')
    const avisarCelular = tipo === 'retiro' ? pushSavingsWithdrawal : pushSavingsDeposit
    for (const m of allMembers) {
      await avisarCelular(m.user.id, pocketInfo?.nombre ?? 'ahorro', depositor?.nombre ?? 'Alguien')
    }

    // Monedas del árbol por ahorrar (+15, tope diario); "ya lo tenía ahorrado" no cuenta como ahorro nuevo
    if (tipo === 'aporte' && !previo) await sinFallar('aporte compartido', () => abonarAhorro(userId, `sd:${deposit.id}`))

    res.status(201).json({
      deposit: { ...deposit, monto: Number(deposit.monto) },
      applied: tipo === 'aporte', // Aportes se aplican inmediatamente
      requiresApproval: tipo === 'retiro', // Retiros esperan aprobación del owner
    })
  } catch (error) {
    console.error('[SharedDeposit]', error)
    res.status(500).json({ error: 'Error al registrar movimiento' })
  }
})

// ─── POST /shared-pockets/:id/deposit/:depositId/approve — Solo el OWNER aprueba ─

router.post('/:id/deposit/:depositId/approve', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const pocketId = req.params.id as string
    const depositId = req.params.depositId as string

    // Aprueba OTRO miembro del bolsillo (antes solo el creador, y como nadie
    // aprueba lo suyo, un retiro pedido por el creador quedaba bloqueado).
    const membership = await prisma.sharedPocketMember.findFirst({
      where: { sharedPocketId: pocketId, userId },
    })
    if (!membership) {
      res.status(403).json({ error: 'No eres miembro de este ahorro' })
      return
    }

    // Obtener el depósito
    const deposit = await prisma.sharedDeposit.findFirst({
      where: { id: depositId, sharedPocketId: pocketId },
    })
    if (!deposit) {
      res.status(404).json({ error: 'Movimiento no encontrado' })
      return
    }

    // No puede aprobar su propio movimiento (a menos que sea un retiro solicitado por otro)
    if (deposit.userId === userId) {
      res.status(400).json({ error: 'No puedes aprobar tu propio movimiento' })
      return
    }

    const montoNum = Number(deposit.monto)
    const isRetiro = montoNum < 0
    const montoAbsoluto = Math.abs(montoNum)

    if (isRetiro) {
      // Retiro aprobado: descontar del bolsillo y SUMAR al cashBalance del solicitante
      await prisma.$transaction([
        prisma.sharedPocket.update({
          where: { id: pocketId },
          data: { balance: { decrement: montoAbsoluto } },
        }),
        prisma.user.update({
          where: { id: deposit.userId },
          data: { cashBalance: { increment: montoAbsoluto } },
        }),
        prisma.sharedDeposit.update({
          where: { id: depositId },
          data: { nota: deposit.nota?.replace('RETIRO_PENDIENTE', 'RETIRO_APROBADO') ?? '[RETIRO_APROBADO]' },
        }),
      ])
    } else {
      // Aporte ya fue aplicado al crear — solo marcar como aprobado
      await prisma.sharedDeposit.update({
        where: { id: depositId },
        data: { nota: deposit.nota?.replace('APORTE', 'APORTE_APROBADO') ?? '[APORTE_APROBADO]' },
      })
    }

    const [updated, quien] = await Promise.all([
      prisma.sharedPocket.findUnique({ where: { id: pocketId } }),
      prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } }),
    ])

    // Notificar al solicitante
    emitToUser(deposit.userId, SOCKET_EVENTS.SHARED_DEPOSIT, {
      type: 'approved',
      pocketId,
      pocketName: updated?.nombre,
      by: { id: userId, nombre: quien?.nombre },
      depositId,
      monto: montoAbsoluto,
      isRetiro,
      newBalance: Number(updated?.balance ?? 0),
      approvedBy: userId,
    })

    res.json({ newBalance: Number(updated?.balance ?? 0), message: isRetiro ? 'Retiro aprobado. Se sumó al saldo del solicitante.' : 'Movimiento aprobado' })
  } catch (error) {
    console.error('[ApproveDeposit]', error)
    res.status(500).json({ error: 'Error al aprobar movimiento' })
  }
})

// ─── POST /shared-pockets/:id/deposit/:depositId/reject — Rechazar movimiento ─

router.post('/:id/deposit/:depositId/reject', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const pocketId = req.params.id as string
    const depositId = req.params.depositId as string

    const membership = await prisma.sharedPocketMember.findFirst({
      where: { sharedPocketId: pocketId, userId },
    })
    if (!membership) {
      res.status(403).json({ error: 'No eres miembro de este ahorro' })
      return
    }

    const deposit = await prisma.sharedDeposit.findFirst({
      where: { id: depositId, sharedPocketId: pocketId },
    })
    if (!deposit) {
      res.status(404).json({ error: 'Movimiento no encontrado' })
      return
    }

    // Eliminar el depósito (rechazado)
    await prisma.sharedDeposit.delete({ where: { id: depositId } })
    const [pocket, quien] = await Promise.all([
      prisma.sharedPocket.findUnique({ where: { id: pocketId }, select: { nombre: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } }),
    ])

    emitToUser(deposit.userId, SOCKET_EVENTS.SHARED_DEPOSIT, {
      type: 'rejected',
      pocketId,
      pocketName: pocket?.nombre,
      by: { id: userId, nombre: quien?.nombre },
      depositId,
      rejectedBy: userId,
    })

    res.json({ message: 'Movimiento rechazado' })
  } catch (error) {
    console.error('[RejectDeposit]', error)
    res.status(500).json({ error: 'Error al rechazar movimiento' })
  }
})

// ─── DELETE /shared-pockets/:id — Solicitar eliminación (timer 5 días) ────────

// ─── PATCH /shared-pockets/:id — subir o bajar la meta (y renombrar) ────────
// Cualquier miembro puede cambiarla; a los demás les llega el aviso. El saldo
// no se edita aquí: se mueve con aportes y retiros (que los demás aprueban).

const updateSchema = z.object({
  nombre: z.string().trim().min(1).max(80).optional(),
  meta: z.number().min(0).optional(),
}).refine(d => d.nombre !== undefined || d.meta !== undefined, 'Nada que cambiar')

router.patch('/:id', validate(updateSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const pocketId = req.params.id as string
    const { nombre, meta } = req.body as z.infer<typeof updateSchema>
    const pocket = await prisma.sharedPocket.findFirst({
      where: { id: pocketId, members: { some: { userId } } },
      include: { members: { select: { userId: true } } },
    })
    if (!pocket) { res.status(404).json({ error: 'Ahorro no encontrado' }); return }

    const updated = await prisma.sharedPocket.update({
      where: { id: pocketId },
      data: { ...(nombre !== undefined ? { nombre } : {}), ...(meta !== undefined ? { meta } : {}) },
    })

    const yo = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
    const quien = yo?.nombre.split(' ')[0] ?? 'Alguien'
    const fmt = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`
    const antes = Number(pocket.meta)
    for (const m of pocket.members.filter(x => x.userId !== userId)) {
      emitToUser(m.userId, SOCKET_EVENTS.SHARED_DEPOSIT, { type: 'updated', pocketId }, { guardar: false }) // solo refresca: el aviso va abajo
      avisar(m.userId, {
        title: `${quien} cambió el ahorro "${updated.nombre}"`,
        body: meta !== undefined && meta !== antes ? `La meta pasó de ${fmt(antes)} a ${fmt(meta)}.` : 'Ahora se llama así.',
        url: '/social?tab=pockets',
        tag: `pocket-edit-${pocketId}`,
        tipo: 'ahorro',
      }).catch(() => {})
    }

    res.json({ pocket: { ...updated, balance: Number(updated.balance), meta: Number(updated.meta) } })
  } catch (error) {
    console.error('[UpdateSharedPocket]', error)
    res.status(500).json({ error: 'Error al editar el ahorro' })
  }
})

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const pocketId = req.params.id as string

    const membership = await prisma.sharedPocketMember.findFirst({
      where: { sharedPocketId: pocketId, userId },
    })
    if (!membership) {
      res.status(404).json({ error: 'Ahorro no encontrado' })
      return
    }

    // Verificar si ya tiene una solicitud de eliminación pendiente
    // Usamos el campo nota del último depósito como marcador (hack temporal)
    const pocket = await prisma.sharedPocket.findUnique({
      where: { id: pocketId },
      include: { members: { select: { userId: true } } },
    })
    if (!pocket) {
      res.status(404).json({ error: 'Ahorro no encontrado' })
      return
    }

    const otherMembers = pocket.members.filter(m => m.userId !== userId)

    if (otherMembers.length === 0) {
      // Si es el único miembro, eliminar directamente
      await prisma.sharedPocket.delete({ where: { id: pocketId } })
      res.json({ message: 'Ahorro eliminado', immediate: true })
      return
    }

    // Crear un depósito "marcador" de solicitud de eliminación
    await prisma.sharedDeposit.create({
      data: {
        sharedPocketId: pocketId,
        userId,
        monto: 0,
        nota: `[DELETE_REQUEST] Solicitud de eliminación. Se eliminará automáticamente en 5 días si no se rechaza.`,
      },
    })

    // Notificar a los otros miembros
    const requester = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
    for (const m of otherMembers) {
      emitToUser(m.userId, SOCKET_EVENTS.SHARED_DEPOSIT, {
        type: 'delete_request',
        pocketId,
        pocketName: pocket.nombre,
        by: { id: userId, nombre: requester?.nombre },
        expiresIn: '5 días',
      })
    }

    res.json({
      message: 'Solicitud de eliminación enviada. Se eliminará en 5 días si no se rechaza.',
      immediate: false,
      expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    })
  } catch (error) {
    console.error('[DeleteSharedPocket]', error)
    res.status(500).json({ error: 'Error al solicitar eliminación' })
  }
})

// ─── GET /shared-pockets/split-calculator ────────────────────────────────────

router.get('/split-calculator', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const partnerId = req.query.partnerId as string
    const gasto = Number(req.query.gasto ?? 0)

    if (!partnerId || gasto <= 0) {
      res.status(400).json({ error: 'partnerId y gasto son requeridos' })
      return
    }

    const connected = await requireConnection(userId, partnerId)
    if (!connected) {
      res.status(403).json({ error: 'Solo puedes calcular con usuarios conectados' })
      return
    }

    const [userA, userB] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { nombre: true, ingresoBase: true, frecuenciaIngreso: true, tipoIngreso: true, ingresoQuincena1: true, ingresoQuincena2: true } }),
      prisma.user.findUnique({ where: { id: partnerId }, select: { nombre: true, ingresoBase: true, frecuenciaIngreso: true, tipoIngreso: true, ingresoQuincena1: true, ingresoQuincena2: true } }),
    ])
    const refA = userA ? ingresoReferenciaMensual(userA, userA.tipoIngreso === 'variable' ? await ingresoPromedioMensual(userId) : 0) : 0
    const refB = userB ? ingresoReferenciaMensual(userB, userB.tipoIngreso === 'variable' ? await ingresoPromedioMensual(partnerId) : 0) : 0

    const split = calculateProportionalSplit(gasto, refA, refB)

    res.json({
      gasto,
      userA: { id: userId, nombre: userA?.nombre, ingreso: refA, monto: split.montoA, pct: split.pctA },
      userB: { id: partnerId, nombre: userB?.nombre, ingreso: refB, monto: split.montoB, pct: split.pctB },
    })
  } catch (error) {
    console.error('[SplitCalculator]', error)
    res.status(500).json({ error: 'Error al calcular división' })
  }
})

export default router
