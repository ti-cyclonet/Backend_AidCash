import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { avisar } from '../lib/push.js'
import { planPocketCredit, planPocketDeduction } from '../lib/wallet.js'
import { tipoGrupoSchema } from '../lib/grupos.js'
import { cargarContextoDeudas, serializarDeuda } from '../lib/debt-view.js'
import { cargarPagosFijos, serializarFijo } from '../lib/fixed-view.js'
import { INCLUDE_OBLIGACION, cargarObligacion, cuotaActual, rolesConDueno, serializarObligacion, validarMiembros } from '../lib/shared-obligations.js'

/**
 * Obligaciones compartidas (Social > Obligaciones): una deuda o un gasto fijo
 * del dueño repartido en % entre amigos, en familia o en pareja (lib/grupos.ts).
 * Los demás le pasan su parte de cada periodo; con la pareja se confirma sola,
 * con los demás la confirma el dueño (igual que los abonos de préstamos).
 */
const router = Router()
router.use(authMiddleware)

const miembrosSchema = z.array(z.object({
  userId: z.string().min(1),
  porcentaje: z.number().min(0).max(100),
})).min(2).max(8)

const crearSchema = z.object({
  debtId: z.string().uuid().optional(),
  fixedExpenseId: z.string().uuid().optional(),
  miembros: miembrosSchema,
  tipoGrupo: tipoGrupoSchema.default('FAMILIA'),
}).refine(d => !!d.debtId !== !!d.fixedExpenseId, { message: 'Escoge una deuda o un gasto fijo' })

const editarSchema = z.object({ miembros: miembrosSchema, tipoGrupo: tipoGrupoSchema.optional() })
const pagarSchema = z.object({ monto: z.number().positive().optional(), nota: z.string().max(200).optional() })
const responderSchema = z.object({ aceptar: z.boolean() })

const fmt = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`
const primerNombre = (n: string) => n.split(' ')[0]
const URL_SOCIAL = '/social?tab=debts'

// ─── GET / — las obligaciones donde estoy (como dueño o como miembro) ─────────
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const lista = await prisma.sharedObligation.findMany({
      where: { members: { some: { userId } } },
      include: INCLUDE_OBLIGACION,
      orderBy: { createdAt: 'desc' },
    })
    const obligaciones = []
    for (const o of lista) {
      // Una deuda ya saldada deja de salir
      if (o.debt && o.debt.estado === 'saldada') continue
      obligaciones.push(await serializarObligacion(o, userId))
    }
    res.json({ obligaciones })
  } catch (error) {
    console.error('[SharedObligations:list]', error)
    res.status(500).json({ error: 'Error al cargar las obligaciones compartidas' })
  }
})

// ─── GET /compartibles — mis deudas y gastos fijos que aún no comparto ───────
router.get('/compartibles', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const [deudas, gastos] = await Promise.all([
      prisma.debt.findMany({ where: { userId, estado: { not: 'saldada' }, compartida: null }, orderBy: { createdAt: 'desc' } }),
      prisma.fixedExpense.findMany({ where: { userId, compartida: null }, orderBy: { createdAt: 'desc' } }),
    ])
    // La cuota de cada periodo, la misma que se ve en Obligaciones (una quincenal es la mitad del mes)
    const [ctx, pagos] = await Promise.all([cargarContextoDeudas(deudas), cargarPagosFijos(gastos)])
    res.json({
      deudas: deudas.map(d => ({ id: d.id, nombre: d.nombre, cuota: serializarDeuda(d, ctx).cuotaPeriodo, frecuencia: d.frecuenciaPago, saldo: Number(d.saldoRestante) })),
      gastosFijos: gastos.map(g => ({ id: g.id, nombre: g.nombre, cuota: serializarFijo(g, pagos.get(g.id) ?? []).cuotaPeriodo || Number(g.monto), frecuencia: g.frecuencia })),
    })
  } catch (error) {
    console.error('[SharedObligations:compartibles]', error)
    res.status(500).json({ error: 'Error al cargar tus obligaciones' })
  }
})

// ─── POST / — compartir una deuda o gasto fijo mío ───────────────────────────
router.post('/', validate(crearSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { debtId, fixedExpenseId, miembros, tipoGrupo } = req.body as z.infer<typeof crearSchema>

    const item = debtId
      ? await prisma.debt.findFirst({ where: { id: debtId, userId }, include: { compartida: true } })
      : await prisma.fixedExpense.findFirst({ where: { id: fixedExpenseId, userId }, include: { compartida: true } })
    if (!item) { res.status(404).json({ error: 'No encontramos esa obligación' }); return }
    if (item.compartida) { res.status(409).json({ error: 'Esa obligación ya está compartida' }); return }

    const error = await validarMiembros(userId, miembros, tipoGrupo)
    if (error) { res.status(400).json({ error }); return }

    const o = await prisma.sharedObligation.create({
      data: {
        ownerId: userId, debtId: debtId ?? null, fixedExpenseId: fixedExpenseId ?? null, tipoGrupo,
        members: { create: miembros.map(m => ({ userId: m.userId, porcentaje: m.porcentaje })) },
      },
      include: INCLUDE_OBLIGACION,
    })
    const yo = primerNombre(o.owner.nombre)
    const c = await cuotaActual(o)
    for (const m of miembros) {
      if (m.userId === userId) continue
      avisar(m.userId, {
        title: `${yo} compartió "${c.nombre}" contigo`,
        body: `Te toca el ${m.porcentaje}%: ${fmt((c.cuota * m.porcentaje) / 100)} ${c.frecuencia === 'quincenal' ? 'por quincena' : 'al mes'}. Kiri te recuerda cada pago.`,
        url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida',
      }).catch(() => {})
    }
    res.status(201).json({ obligacion: await serializarObligacion(o, userId) })
  } catch (error) {
    console.error('[SharedObligations:create]', error)
    res.status(500).json({ error: 'No se pudo compartir la obligación' })
  }
})

// ─── PATCH /:id — cambiar quiénes y cuánto (solo el dueño) ───────────────────
router.patch('/:id', validate(editarSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { miembros, tipoGrupo: tipoNuevo } = req.body as z.infer<typeof editarSchema>
    const o = await cargarObligacion(String(req.params.id))
    if (!o || o.ownerId !== userId) { res.status(404).json({ error: 'No encontrada' }); return }
    const tipoGrupo = tipoNuevo ?? o.tipoGrupo
    const error = await validarMiembros(userId, miembros, tipoGrupo)
    if (error) { res.status(400).json({ error }); return }

    const antes = new Set(o.members.map(m => m.userId))
    await prisma.$transaction([
      prisma.sharedObligation.update({ where: { id: o.id }, data: { tipoGrupo } }),
      prisma.sharedObligationMember.deleteMany({ where: { obligationId: o.id, userId: { notIn: miembros.map(m => m.userId) } } }),
      ...miembros.map(m => prisma.sharedObligationMember.upsert({
        where: { obligationId_userId: { obligationId: o.id, userId: m.userId } },
        create: { obligationId: o.id, userId: m.userId, porcentaje: m.porcentaje },
        update: { porcentaje: m.porcentaje },
      })),
    ])
    const nueva = (await cargarObligacion(o.id))!
    const c = await cuotaActual(nueva)
    const yo = primerNombre(o.owner.nombre)
    for (const m of miembros) {
      if (m.userId === userId) continue
      avisar(m.userId, {
        title: antes.has(m.userId) ? `${yo} cambió el reparto de "${c.nombre}"` : `${yo} compartió "${c.nombre}" contigo`,
        body: `Ahora te toca el ${m.porcentaje}%: ${fmt((c.cuota * m.porcentaje) / 100)}.`,
        url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida',
      }).catch(() => {})
    }
    res.json({ obligacion: await serializarObligacion(nueva, userId) })
  } catch (error) {
    console.error('[SharedObligations:update]', error)
    res.status(500).json({ error: 'No se pudo cambiar el reparto' })
  }
})

// ─── DELETE /:id — el dueño deja de compartirla; un miembro se sale ──────────
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const o = await cargarObligacion(String(req.params.id))
    if (!o || !o.members.some(m => m.userId === userId)) { res.status(404).json({ error: 'No encontrada' }); return }
    const c = await cuotaActual(o)
    const nombre = primerNombre(o.members.find(m => m.userId === userId)!.user.nombre)

    if (o.ownerId === userId) {
      await prisma.$transaction([
        prisma.sharedObligation.delete({ where: { id: o.id } }),
        // Las deudas compartidas de antes guardaban esto en la deuda misma
        ...(o.debtId ? [prisma.debt.update({ where: { id: o.debtId }, data: { esCompartida: false, connectionId: null, montoParticipanteA: null, montoParticipanteB: null } })] : []),
      ])
      for (const m of o.members) {
        if (m.userId === userId) continue
        avisar(m.userId, { title: `${nombre} dejó de compartir "${c.nombre}"`, body: 'Ya no te toca ninguna parte.', url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida' }).catch(() => {})
      }
    } else {
      // Su porcentaje vuelve al dueño
      const mio = o.members.find(m => m.userId === userId)!
      const dueno = o.members.find(m => m.userId === o.ownerId)
      await prisma.$transaction([
        prisma.sharedObligationMember.delete({ where: { id: mio.id } }),
        ...(dueno ? [prisma.sharedObligationMember.update({ where: { id: dueno.id }, data: { porcentaje: Number(dueno.porcentaje) + Number(mio.porcentaje) } })] : []),
      ])
      if (o.members.length <= 2) await prisma.sharedObligation.delete({ where: { id: o.id } })
      avisar(o.ownerId, { title: `${nombre} salió de "${c.nombre}"`, body: `Su ${Number(mio.porcentaje)}% vuelve a quedar a tu cargo. Puedes repartirlo de nuevo en Social.`, url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida' }).catch(() => {})
    }
    res.json({ ok: true })
  } catch (error) {
    console.error('[SharedObligations:delete]', error)
    res.status(500).json({ error: 'No se pudo quitar' })
  }
})

// ─── POST /:id/pagar — "Ya le pasé mi parte" (un miembro que no es el dueño) ─
router.post('/:id/pagar', validate(pagarSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { monto: montoPedido, nota } = req.body as z.infer<typeof pagarSchema>
    const o = await cargarObligacion(String(req.params.id))
    if (!o || !o.members.some(m => m.userId === userId)) { res.status(404).json({ error: 'No encontrada' }); return }
    if (o.ownerId === userId) { res.status(400).json({ error: 'Tu parte la pones cuando le pagas al banco' }); return }

    const estado = await serializarObligacion(o, userId)
    if (estado.miFalta <= 0) { res.status(400).json({ error: 'Ya pasaste tu parte de este periodo' }); return }
    const monto = Math.min(montoPedido ?? estado.miFalta, estado.miFalta)

    const roles = await rolesConDueno(o.ownerId, [userId])
    const esPareja = roles.get(userId) === 'PARTNER'
    const yo = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true, cashBalance: true } })
    const nombre = primerNombre(yo?.nombre ?? '')

    if (esPareja) {
      // Con la pareja se confirma solo y la plata pasa de una billetera a la otra
      if (Number(yo?.cashBalance ?? 0) < monto) { res.status(400).json({ error: 'No tienes saldo suficiente', disponible: Number(yo?.cashBalance ?? 0) }); return }
      await prisma.$transaction([
        prisma.sharedObligationPago.create({ data: { obligationId: o.id, userId, periodo: estado.periodo, monto, nota, status: 'CONFIRMADO', confirmedAt: new Date() } }),
        prisma.user.update({ where: { id: userId }, data: planPocketDeduction('libre', monto) }),
        prisma.user.update({ where: { id: o.ownerId }, data: planPocketCredit('libre', monto) }),
      ])
      avisar(o.ownerId, { title: `${nombre} te pasó ${fmt(monto)}`, body: `Es su parte de "${estado.nombre}". Ya está en tu saldo.`, url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida' }).catch(() => {})
    } else {
      await prisma.sharedObligationPago.create({ data: { obligationId: o.id, userId, periodo: estado.periodo, monto, nota, status: 'PENDIENTE' } })
      avisar(o.ownerId, { title: `${nombre} dice que te pasó ${fmt(monto)}`, body: `Es su parte de "${estado.nombre}". Confírmalo en Social cuando te llegue.`, url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida' }).catch(() => {})
    }
    const nueva = (await cargarObligacion(o.id))!
    res.json({ obligacion: await serializarObligacion(nueva, userId), confirmado: esPareja })
  } catch (error) {
    console.error('[SharedObligations:pagar]', error)
    res.status(500).json({ error: 'No se pudo registrar tu parte' })
  }
})

// ─── POST /pagos/:pagoId/responder — el dueño confirma o rechaza ─────────────
router.post('/pagos/:pagoId/responder', validate(responderSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { aceptar } = req.body as z.infer<typeof responderSchema>
    const pago = await prisma.sharedObligationPago.findFirst({
      where: { id: String(req.params.pagoId), status: 'PENDIENTE', obligation: { ownerId: userId } },
      include: { user: { select: { cashBalance: true } } },
    })
    if (!pago) { res.status(404).json({ error: 'Abono no encontrado o ya procesado' }); return }
    const monto = Number(pago.monto)
    const o = (await cargarObligacion(pago.obligationId))!
    const c = await cuotaActual(o)

    if (aceptar) {
      if (Number(pago.user.cashBalance) < monto) { res.status(400).json({ error: 'Esa persona ya no tiene saldo suficiente en Kiri' }); return }
      await prisma.$transaction([
        prisma.sharedObligationPago.update({ where: { id: pago.id }, data: { status: 'CONFIRMADO', confirmedAt: new Date() } }),
        prisma.user.update({ where: { id: pago.userId }, data: planPocketDeduction('libre', monto) }),
        prisma.user.update({ where: { id: userId }, data: planPocketCredit('libre', monto) }),
      ])
    } else {
      await prisma.sharedObligationPago.update({ where: { id: pago.id }, data: { status: 'RECHAZADO' } })
    }
    const dueno = primerNombre(o.owner.nombre)
    avisar(pago.userId, {
      title: aceptar ? `${dueno} confirmó tu parte de ${fmt(monto)}` : `${dueno} no recibió tu parte de ${fmt(monto)}`,
      body: aceptar ? `"${c.nombre}" queda al día de tu lado.` : `Revisa con ${dueno} y vuelve a registrarla en Social cuando se la pases.`,
      url: URL_SOCIAL, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida',
    }).catch(() => {})
    const nueva = (await cargarObligacion(o.id))!
    res.json({ obligacion: await serializarObligacion(nueva, userId) })
  } catch (error) {
    console.error('[SharedObligations:responder]', error)
    res.status(500).json({ error: 'No se pudo responder' })
  }
})

export default router
