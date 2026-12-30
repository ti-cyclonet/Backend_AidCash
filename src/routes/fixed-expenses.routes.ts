import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { nombreRequerido, fechaDeCorte } from '../lib/validacion.js'
import { checkLimit } from '../middleware/limit-enforcement.js'
import { recordMissionAction, recordOnboardingAction } from '../lib/missions.js'
import { revertirAbono, sinFallar } from '../lib/economia.js'
import { getNextPeriodo, getMontoPorPeriodo, parseDiasPago } from '../lib/period.js'
import { buildInstallmentRevertOps, descuentoDeTarjeta } from '../lib/installments.js'
import { fixedPeriodo, fixedProximos, payFixedExpenseServer, fixedPeriodosRevisables, calcularAtrasosFijo, cuotaDelFijo, PeriodoFijoInvalidoError } from '../lib/fixed-expense-payments.js'
import { cargarPagosFijos, serializarFijo, serializarUnFijo } from '../lib/fixed-view.js'
import { ORIGEN_PLAN } from '../lib/plan-obligacion.js'
import { alEditar, leerCuotas, pagosDelUsuario, soltarCuota, type Calendario } from '../lib/cuota-periodo.js'
import { inicioRevision } from '../lib/debt-calc.js'
import { moverAportes } from '../lib/shared-obligations.js'
import { CambioSimultaneoError, sinRepetir } from '../lib/cambio-simultaneo.js'
import { liberarMovimientos } from '../lib/movimientos-correo/traspasos.js'
import type { Prisma } from '@prisma/client'

const router = Router()
router.use(authMiddleware)

// ─── Schemas ──────────────────────────────────────────────────────────────────

const createSchema = z.object({
  nombre: nombreRequerido,
  monto: z.number().min(0),
  fechaCorte: fechaDeCorte,
  categoria: z.enum(['vivienda', 'servicios', 'internet', 'transporte', 'educacion', 'salud', 'suscripciones', 'otro']).optional(),
  frecuencia: z.enum(['mensual', 'quincenal', 'semanal', 'anual']).optional(),
  metodoPago: z.string().max(60).optional(),
  renovacionAuto: z.boolean().optional(),
  pagoAutomatico: z.boolean().optional(),
  // Si el usuario confirma que la cuota de ESTE periodo ya la pagó (por fuera
  // de Kiri, antes de registrar el gasto), sembramos un FixedExpensePayment
  // marcador — mismo patrón que en debts.routes.ts POST /debts.
  yaPagoEstePeriodo: z.boolean().optional(),
  // Tercera opción del mismo prompt: la obligación es NUEVA y su primer cobro
  // real es el próximo periodo (ej. "día de pago: 4" creada el día 15) — no
  // pagada, no vencida, simplemente no aplica todavía. Mutuamente excluyente
  // con yaPagoEstePeriodo (ver handler).
  nuevaProximoPeriodo: z.boolean().optional(),
  // Antes faltaba acá — el formulario de creación ya deja elegir tarjeta,
  // pero el schema la descartaba silenciosamente y el gasto nacía sin vínculo.
  tarjetaVinculadaId: z.string().nullable().optional(),
  budgetCategoryId: z.string().uuid().nullable().optional(),
})

const updateSchema = z.object({
  nombre: nombreRequerido.optional(),
  monto: z.number().min(0).optional(),
  fechaCorte: fechaDeCorte.optional(),
  categoria: z.enum(['vivienda', 'servicios', 'internet', 'transporte', 'educacion', 'salud', 'suscripciones', 'otro']).optional(),
  frecuencia: z.enum(['mensual', 'quincenal', 'semanal', 'anual']).optional(),
  metodoPago: z.string().max(60).nullable().optional(),
  renovacionAuto: z.boolean().optional(),
  tarjetaVinculadaId: z.string().nullable().optional(),
  pagoAutomatico: z.boolean().optional(),
  budgetCategoryId: z.string().uuid().nullable().optional(),
  // Respuesta a "¿ya pagaste la cuota de este periodo?" al editar — mismo
  // significado que en PATCH /debts/:id.
  yaPagoEstePeriodo: z.boolean().optional(),
  nuevaProximoPeriodo: z.boolean().optional(),
}).strict()

const undoPaySchema = z.object({
  alcance: z.enum(['ultimo', 'todo']).default('todo'),
  periodo: z.enum(['actual', 'siguiente']).default('actual'),
}).default({})

// ─── GET /fixed-expenses ──────────────────────────────────────────────────────

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    const fixedExpenses = await prisma.fixedExpense.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })

    const pagos = await cargarPagosFijos(fixedExpenses)
    // Un plan de Kiri que ya terminó solo se ve mientras tenga algo de este periodo o por pagar
    res.json({ fixedExpenses: fixedExpenses.map(f => serializarFijo(f, pagos.get(f.id) ?? [])).filter(f => f.origen !== ORIGEN_PLAN || f.monto > 0 || f.montoPagadoEstePeriodo || f.montoAtrasado > 0) })
  } catch (error) {
    console.error('[GetFixed]', error)
    res.status(500).json({ error: 'Error al obtener gastos fijos' })
  }
})

// ─── POST /fixed-expenses ─────────────────────────────────────────────────────

router.post('/', validate(createSchema), checkLimit('nGastosFijos'), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { nombre, monto, fechaCorte, categoria, frecuencia, metodoPago, renovacionAuto, pagoAutomatico, yaPagoEstePeriodo, nuevaProximoPeriodo, tarjetaVinculadaId, budgetCategoryId } = req.body
    const frecuenciaFinal = frecuencia ?? 'mensual'

    const expenseData = {
      userId, nombre, monto, fechaCorte,
      categoria: categoria ?? 'otro',
      frecuencia: frecuenciaFinal,
      metodoPago: metodoPago ?? null,
      renovacionAuto: renovacionAuto ?? false,
      pagoAutomatico: pagoAutomatico ?? false,
      tarjetaVinculadaId: tarjetaVinculadaId || null,
      budgetCategoryId: budgetCategoryId || null,
      // "Es una obligación nueva, inicia el próximo periodo" — no pagada, no
      // vencida: se guarda el periodo desde el que sí aplica y el pago/vencido
      // de HOY se ignora hasta llegar ahí (ver GET/PATCH más abajo). Mutuamente
      // excluyente con yaPagoEstePeriodo (no tendría sentido marcar ambas).
      activoDesdePeriodo: (nuevaProximoPeriodo && !yaPagoEstePeriodo)
        ? getNextPeriodo(frecuenciaFinal, parseDiasPago(fechaCorte))
        : null,
    }

    // Si ya pagó la cuota de este periodo, sembrar el pago marcador junto con
    // la creación — sin esto, el gasto nace "vencido" con un día que en
    // realidad ya está resuelto.
    const expense = yaPagoEstePeriodo
      ? await prisma.$transaction(async tx => {
          const created = await tx.fixedExpense.create({ data: expenseData })
          await tx.fixedExpensePayment.create({
            data: {
              fixedExpenseId: created.id,
              montoPagado: cuotaDelFijo(created, fixedPeriodo(created)),
              periodo: fixedPeriodo(created),
              esMarcador: true,
            },
          })
          return created
        })
      : await prisma.fixedExpense.create({ data: expenseData })

    await recordOnboardingAction(userId, 'registrar_obligacion')

    res.status(201).json({ fixedExpense: await serializarUnFijo(expense.id) })
  } catch (error) {
    console.error('[CreateFixed]', error)
    res.status(500).json({ error: 'Error al crear gasto fijo' })
  }
})

// ─── PATCH /fixed-expenses/:id ────────────────────────────────────────────────

router.patch('/:id', validate(updateSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const existing = await prisma.fixedExpense.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Gasto fijo no encontrado' })
      return
    }

    const { yaPagoEstePeriodo, nuevaProximoPeriodo, ...fields } = req.body as z.infer<typeof updateSchema>
    const data: Prisma.FixedExpenseUncheckedUpdateInput = { ...fields }

    // ── Editar no cambia lo que ya pasó (ver lib/cuota-periodo.ts) ──
    const now = new Date()
    const pagos = (await cargarPagosFijos([existing])).get(id) ?? []
    const antes: Calendario = { frecuencia: existing.frecuencia, dias: existing.fechaCorte }
    const despues: Calendario = { frecuencia: fields.frecuencia ?? existing.frecuencia, dias: fields.fechaCorte ?? existing.fechaCorte }
    const periodo = fixedPeriodo({ frecuencia: despues.frecuencia, fechaCorte: despues.dias }, now)
    const cambio = alEditar({
      antes, despues, now, pagos,
      periodoDe: (c, d) => fixedPeriodo({ frecuencia: c.frecuencia, fechaCorte: c.dias }, d),
      desde: inicioRevision(existing, now),
      pasados: fixedPeriodosRevisables(existing, now),
      previas: leerCuotas(existing.cuotasPorPeriodo),
      activoDesdePeriodo: existing.activoDesdePeriodo,
      cuotaAntes: p => cuotaDelFijo(existing, p),
      cuotaDespues: p => cuotaDelFijo({ monto: fields.monto ?? existing.monto, frecuencia: despues.frecuencia, fechaCorte: despues.dias }, p),
    })
    data.activoDesdePeriodo = cambio.activoDesdePeriodo
    if (nuevaProximoPeriodo !== undefined || yaPagoEstePeriodo) {
      data.activoDesdePeriodo = nuevaProximoPeriodo && !yaPagoEstePeriodo ? getNextPeriodo(despues.frecuencia, parseDiasPago(despues.dias), now) : null
      if (cambio.cuotas[periodo] === 0) delete cambio.cuotas[periodo]
    }
    data.cuotasPorPeriodo = cambio.cuotas

    await prisma.$transaction(async tx => {
      await tx.fixedExpense.update({ where: { id }, data })
      for (const m of cambio.mover) await tx.fixedExpensePayment.update({ where: { id: pagos[m.indice].id }, data: { periodo: m.periodo } })
      await moverAportes(tx, { fixedExpenseId: id }, cambio.destinos)
    })

    if (yaPagoEstePeriodo) {
      const vista = await serializarUnFijo(id)
      if (!vista.pagadoEstePeriodo) await prisma.fixedExpensePayment.create({ data: { fixedExpenseId: id, montoPagado: vista.faltaEstePeriodo, periodo, esMarcador: true } })
    }

    if (fields.categoria) {
      await recordMissionAction(userId, 'categorizar')
    }

    res.json({ fixedExpense: await serializarUnFijo(id) })
  } catch (error) {
    console.error('[UpdateFixed]', error)
    res.status(500).json({ error: 'Error al actualizar gasto fijo' })
  }
})

// ─── PATCH /fixed-expenses/:id/pay — Pagar con lógica de tarjeta vinculada ────
// Si el gasto fijo tiene una tarjeta vinculada:
//   → Suma el monto al saldo_principal de esa tarjeta (como si compraras con TC)
//   → NO descuenta del cashBalance (la tarjeta "paga" por ti)
// Si NO tiene tarjeta:
//   → Proceso normal de pago (descuenta del cashBalance)

const payFixedSchema = z.object({
  monto: z.number().min(0.01).optional(),
  // 'actual' | 'siguiente' (adelantar) | periodo de una cuota atrasada, ej. "2026-08"
  periodo: z.string().min(1).optional(),
  // "Con este valor quedó pagada la cuota del periodo"
  cuotaCompleta: z.boolean().optional(),
}).strict()

const marcarPagadoSchema = z.object({ periodo: z.string().min(1) })

router.patch('/:id/pay', validate(payFixedSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const result = await payFixedExpenseServer(userId, id, req.body.monto, req.body.periodo ?? 'actual', !!req.body.cuotaCompleta)
    if (!result) {
      res.status(404).json({ error: 'Gasto fijo no encontrado' })
      return
    }

    res.json(result)
  } catch (error) {
    if (error instanceof CambioSimultaneoError) { res.status(409).json({ error: error.message }); return }
    if (error instanceof PeriodoFijoInvalidoError) {
      res.status(400).json({ error: error.message })
      return
    }
    console.error('[PayFixed]', error)
    res.status(500).json({ error: 'Error al registrar pago' })
  }
})

// ─── POST /fixed-expenses/:id/marcar-pagado ───────────────────────────────────
// "Esa cuota atrasada ya la había pagado por fuera de Kiri" — marcador que no
// toca la billetera (mismo que en POST /debts/:id/marcar-pagado).

router.post('/:id/marcar-pagado', validate(marcarPagadoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string
    const { periodo } = req.body as z.infer<typeof marcarPagadoSchema>
    const fe = await prisma.fixedExpense.findFirst({ where: { id, userId } })
    if (!fe) {
      res.status(404).json({ error: 'Gasto fijo no encontrado' })
      return
    }
    if (!fixedPeriodosRevisables(fe).includes(periodo)) {
      res.status(400).json({ error: 'Solo se pueden marcar cuotas de periodos ya cerrados' })
      return
    }
    const pagos = await prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: id, periodo } })
    const atraso = calcularAtrasosFijo(fe, pagos).find(a => a.periodo === periodo)
    if (!atraso) {
      res.status(400).json({ error: 'Esa cuota no está atrasada' })
      return
    }
    await prisma.fixedExpensePayment.create({ data: { fixedExpenseId: id, montoPagado: atraso.falta, periodo, esMarcador: true } })
    res.json({ ok: true })
  } catch (error) {
    console.error('[MarcarPagadoFixed]', error)
    res.status(500).json({ error: 'Error al marcar la cuota' })
  }
})

// ─── POST /fixed-expenses/:id/undo-pay ────────────────────────────────────────
// Revierte el pago de un gasto fijo. Devuelve el monto al cashBalance.
// Usa $transaction para garantizar consistencia atómica.

router.post('/:id/undo-pay', validate(undoPaySchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const existing = await prisma.fixedExpense.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Gasto fijo no encontrado' })
      return
    }

    // Solo se puede deshacer un pago dentro del periodo actual — un pago de un
    // periodo ya cerrado no se puede tocar (no hay columna mutable que "recuerde"
    // otra cosa).
    const periodos = req.body.periodo === 'siguiente' ? fixedProximos(existing) : [fixedPeriodo(existing)]
    const payments = await prisma.fixedExpensePayment.findMany({ where: { fixedExpenseId: id, periodo: { in: periodos } }, orderBy: { createdAt: 'desc' } })
    if (payments.length === 0) {
      res.status(400).json({ error: 'Este gasto no tiene pagos registrados' })
      return
    }

    // 'ultimo' deshace solo el pago más reciente del periodo (ej. un abono
    // extra) y deja el resto — ver misma lógica en POST /debts/:id/undo-pay.
    const alcance: 'ultimo' | 'todo' = req.body.alcance
    const aDeshacer = alcance === 'ultimo' ? pagosDelUsuario(payments)[0] : payments
    const idsDeshacer = new Set(aDeshacer.map(p => p.id))
    const restantes = payments.filter(p => !idsDeshacer.has(p.id))

    // Cada pago dice por sí mismo si salió en efectivo o de una tarjeta
    // (tarjetaVinculada permanente o un pay-with-card puntual) — ya no hace
    // falta adivinar por el vínculo del gasto fijo, que solo cubría un caso.
    // Los marcadores ("ya lo había pagado por fuera") no devuelven nada:
    // nunca salió plata de la billetera por ellos. Los que se hicieron con una
    // tarjeta que ya se eliminó, tampoco.
    const cashPayments = aDeshacer.filter(p => !p.tarjetaId && !p.esMarcador && !p.tarjetaBorrada)
    const cardPayments = aDeshacer.filter(p => p.tarjetaId)
    const montoDevolver = cashPayments.reduce((s, p) => s + Number(p.montoPagado), 0)

    // Dos tipos de pago con tarjeta muy distintos acá: el vínculo PERMANENTE
    // (tarjetaVinculadaId, ej. Netflix siempre con esta TC) suma directo al
    // saldo sin crear un plan de cuotas — se revierte con un decrement simple.
    // El pay-with-card puntual SÍ crea un DebtCardInstallment con su propio
    // montoAbonado — ese necesita buildInstallmentRevertOps para no perder de
    // vista lo que ya se le hubiera abonado a ese plan específico.
    const linkedCardPayments = cardPayments.filter(p => !p.installmentId)
    const installmentIds = [...new Set(cardPayments.filter(p => p.installmentId).map(p => p.installmentId!))]

    const montoPorTarjetaVinculada = new Map<string, number>()
    for (const p of linkedCardPayments) {
      montoPorTarjetaVinculada.set(p.tarjetaId!, (montoPorTarjetaVinculada.get(p.tarjetaId!) ?? 0) + Number(p.montoPagado))
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [
      prisma.fixedExpensePayment.deleteMany({ where: { id: { in: [...idsDeshacer] } } }),
      prisma.fixedExpense.update({ where: { id, updatedAt: existing.updatedAt }, data: { cuotasPorPeriodo: periodos.reduce((c, p) => soltarCuota(c, p, restantes), leerCuotas(existing.cuotasPorPeriodo)) } }),
    ]
    if (montoDevolver > 0) {
      ops.push(prisma.user.update({
        where: { id: userId },
        data: {
          cashBalance: { increment: montoDevolver },
          walletObligaciones: { increment: montoDevolver },
        },
      }))
    }
    const saldos = new Map((await prisma.debt.findMany({ where: { id: { in: [...montoPorTarjetaVinculada.keys()] } }, select: { id: true, saldoRestante: true } })).map(t => [t.id, Number(t.saldoRestante)]))
    for (const [tarjetaId, monto] of montoPorTarjetaVinculada) {
      ops.push(prisma.debt.update({ where: { id: tarjetaId }, data: descuentoDeTarjeta(saldos.get(tarjetaId) ?? monto, monto) }))
    }
    ops.push(...(await buildInstallmentRevertOps(userId, installmentIds)))

    await sinRepetir(prisma.$transaction(ops))
    await liberarMovimientos(userId, [...idsDeshacer])
    // Pagos deshechos el mismo día: se devuelven sus monedas del árbol
    for (const p of aDeshacer) {
      await sinFallar('reverso de pago', () => revertirAbono(userId, 'pago', p.id))
      if (p.installmentId) await sinFallar('reverso de pago con tarjeta', () => revertirAbono(userId, 'pago', p.installmentId!))
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { cashBalance: true, walletAhorro: true, walletObligaciones: true, walletLibre: true, walletEndeudamiento: true },
    })

    res.json({
      fixedExpense: await serializarUnFijo(id),
      montoDevuelto: montoDevolver,
      pagosDeshechos: aDeshacer.length,
      revertidoDeTarjeta: cardPayments.length > 0
        ? [...new Set(cardPayments.map(p => p.tarjetaId!))].map(tarjetaId => ({ tarjetaId }))
        : null,
      wallet: {
        cashBalance: Number(user?.cashBalance ?? 0),
        ahorro: Number(user?.walletAhorro ?? 0),
        obligaciones: Number(user?.walletObligaciones ?? 0),
        libre: Number(user?.walletLibre ?? 0),
        endeudamiento: Number(user?.walletEndeudamiento ?? 0),
      },
    })
  } catch (error) {
    if (error instanceof CambioSimultaneoError) { res.status(409).json({ error: error.message }); return }
    console.error('[UndoPayFixed]', error)
    res.status(500).json({ error: 'Error al deshacer pago de gasto fijo' })
  }
})

// ─── DELETE /fixed-expenses/:id ───────────────────────────────────────────────

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const existing = await prisma.fixedExpense.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Gasto fijo no encontrado' })
      return
    }

    await prisma.fixedExpense.delete({ where: { id } })
    res.json({ message: 'Gasto fijo eliminado' })
  } catch (error) {
    console.error('[DeleteFixed]', error)
    res.status(500).json({ error: 'Error al eliminar gasto fijo' })
  }
})

export default router
