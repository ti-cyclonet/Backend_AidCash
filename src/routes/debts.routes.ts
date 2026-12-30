import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { nombreRequerido, diasDelMes, fechaDelMovimiento, fechaParaGuardar } from '../lib/validacion.js'
import { checkLimit, respuestaFuncion } from '../middleware/limit-enforcement.js'
import { resolverPlan } from '../lib/planes.js'
import { recordOnboardingAction, recordMissionAction } from '../lib/missions.js'
import { abonarPago, premiarDeudaSaldada, revertirAbono, sinFallar } from '../lib/economia.js'
import { getPeriodo, getNextPeriodo, parseDiasPago } from '../lib/period.js'
import { reverseCardPaymentAllocations, buildInstallmentRevertOps } from '../lib/installments.js'
import { debtPeriodo, debtProximos, calcularAtrasos, inicioRevision, periodosRevisables, esLineaCredito } from '../lib/debt-calc.js'
import { alEditar, estadoDelPeriodo, leerCuotas, pagosDelUsuario, soltarCuota, type Calendario } from '../lib/cuota-periodo.js'
import { payDebtServer, PeriodoInvalidoError, PagoExcedeSaldoError } from '../lib/debt-payments.js'
import { payFixedExpenseServer, PeriodoFijoInvalidoError } from '../lib/fixed-expense-payments.js'
import { TarjetaInvalidaError, TarjetaNoEncontradaError } from '../lib/tarjeta-pago.js'
import { moverAportes } from '../lib/shared-obligations.js'
import { CambioSimultaneoError, sinRepetir } from '../lib/cambio-simultaneo.js'
import { liberarMovimientos } from '../lib/movimientos-correo/traspasos.js'
import { cargarContextoDeudas, cuotaDeLaDeuda, serializarDeuda, serializarUnaDeuda, avisoDeCupo } from '../lib/debt-view.js'
import type { Prisma } from '@prisma/client'

const router = Router()
router.use(authMiddleware)

// ─── Schemas ──────────────────────────────────────────────────────────────────

const createDebtSchema = z.object({
  nombre: nombreRequerido,
  // En una tarjeta o crédito de compras pueden ser 0 (cupo sin usar); en un
  // préstamo deben ser mayores que 0 (ver superRefine al final).
  montoTotal: z.number().min(0),
  saldoRestante: z.number().min(0).optional(),
  cuotaPeriodo: z.number().min(0),
  cupoTotal: z.number().min(0).nullable().optional(),
  acreedor: z.string().trim().max(120).default(''),
  frecuenciaPago: z.enum(['mensual', 'quincenal']).default('mensual'),
  diasPago: diasDelMes.default('1'), // "15" o "15,30"
  tasaInteres: z.number().min(0).max(999, 'La tasa de interés no puede pasar de 999%').optional(),
  prioridad: z.enum(['alta', 'media', 'baja']).default('media'),
  bankEntityId: z.string().uuid().nullable().optional(),
  tipoDeuda: z.enum(['PRESTAMO', 'TARJETA_CREDITO', 'CREDITO_COMPRAS']).default('PRESTAMO'),
  // Si el usuario confirma que la cuota de ESTE periodo ya la pagó (por fuera
  // de Kiri, antes de registrar la deuda), sembramos un DebtPayment marcador
  // para que no salga "vencida" con una fecha que ya está resuelta — ver
  // handler de POST / más abajo.
  yaPagoEstePeriodo: z.boolean().optional(),
  // Tercera opción del mismo prompt (ver fixed-expenses.routes.ts): la deuda
  // es NUEVA y su primer cobro real es el próximo periodo — no pagada, no
  // vencida. Mutuamente excluyente con yaPagoEstePeriodo.
  nuevaProximoPeriodo: z.boolean().optional(),
  budgetCategoryId: z.string().uuid().nullable().optional(),
  // Deuda compartida (Social > Deudas, solo pareja/familia) — validados abajo
  // en el handler: si esCompartida es true, connectionId y los dos montos son
  // requeridos y deben sumar exactamente montoTotal.
  esCompartida: z.boolean().optional(),
  connectionId: z.string().uuid().optional(),
  montoParticipanteA: z.number().min(0).optional(),
  montoParticipanteB: z.number().min(0).optional(),
}).superRefine((d, ctx) => {
  if (esLineaCredito(d.tipoDeuda)) return
  if (!(d.montoTotal > 0)) ctx.addIssue({ code: 'custom', path: ['montoTotal'], message: 'El monto de la deuda debe ser mayor que 0' })
  if (!(d.cuotaPeriodo > 0)) ctx.addIssue({ code: 'custom', path: ['cuotaPeriodo'], message: 'La cuota debe ser mayor que 0' })
})

const updateDebtSchema = z.object({
  nombre: nombreRequerido.optional(),
  montoTotal: z.number().min(0).optional(),
  saldoRestante: z.number().min(0).optional(),
  cuotaPeriodo: z.number().min(0).optional(),
  acreedor: z.string().trim().max(120).optional(),
  frecuenciaPago: z.enum(['mensual', 'quincenal']).optional(),
  diasPago: diasDelMes.optional(),
  tasaInteres: z.number().min(0).max(999, 'La tasa de interés no puede pasar de 999%').nullable().optional(),
  prioridad: z.enum(['alta', 'media', 'baja']).optional(),
  estado: z.enum(['activa', 'saldada', 'vencida']).optional(),
  // Reclasificar (ej. una "Nu" que quedó como préstamo) y el cupo de una línea de crédito
  tipoDeuda: z.enum(['PRESTAMO', 'TARJETA_CREDITO', 'CREDITO_COMPRAS']).optional(),
  cupoTotal: z.number().min(0).nullable().optional(),
  pagoAutomatico: z.boolean().optional(),
  budgetCategoryId: z.string().uuid().nullable().optional(),
  // Respuesta a "¿ya pagaste la cuota de este periodo?" — el formulario de
  // edición la pregunta cuando, con los datos editados, la deuda quedaría
  // vencida este periodo (ej. se movió el día de pago a uno que ya pasó). Sin
  // esto, editar el día de una deuda "nueva, inicia el próximo mes" o de una
  // ya pagada por fuera la dejaba marcada vencida sin forma de corregirlo.
  // `nuevaProximoPeriodo: false` explícito significa "sí está vencida".
  yaPagoEstePeriodo: z.boolean().optional(),
  nuevaProximoPeriodo: z.boolean().optional(),
  // "Solo este mes": la cuota del periodo ACTUAL cambia a este valor y el
  // siguiente vuelve sola a `cuotaPeriodo`. Antes esa opción del formulario
  // no enviaba nada y el cambio se perdía en silencio.
  // null = quitar el ajuste y volver a la cuota normal
  cuotaSoloEstePeriodo: z.number().min(0.01).nullable().optional(),
}).strict()

const undoPaySchema = z.object({
  // 'ultimo' = solo el pago más reciente del periodo (ej. un abono extra);
  // 'todo' = todos los pagos del periodo (comportamiento de siempre).
  alcance: z.enum(['ultimo', 'todo']).default('todo'),
  // 'siguiente' = deshacer lo adelantado a la próxima cuota.
  periodo: z.enum(['actual', 'siguiente']).default('actual'),
}).default({})

const payDebtSchema = z.object({
  monto: z.number().min(0.01).optional(), // Si no se envía, usa la cuota (o lo que falte de ella)
  // 'actual' | 'siguiente' (adelantar la próxima cuota) | periodo de una cuota atrasada, ej. "2026-08"
  periodo: z.string().min(1).optional(),
  // Saldo que quedó según el banco (opcional) — ver OpcionesPago en lib/debt-payments.ts
  saldoReal: z.number().min(0).optional(),
  // "Con este valor quedó pagada la cuota del periodo"
  cuotaCompleta: z.boolean().optional(),
  // Cuándo se pagó, si se registra después (movimientos del banco)
  fecha: fechaDelMovimiento,
})

const marcarPagadoSchema = z.object({
  periodo: z.string().min(1),
})

// ─── GET /debts ───────────────────────────────────────────────────────────────

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const estado = (req.query.estado as string) || 'activa'

    // Las saldadas solo se listan los primeros 7 días después de terminarlas: la
    // fila (y sus pagos en Balance) se conserva, pero sale de "Deudas saldadas".
    const SALDADA_VISIBLE_DIAS = 7
    const debts = await prisma.debt.findMany({
      where: { userId, estado, ...(estado === 'saldada' ? { updatedAt: { gte: new Date(Date.now() - SALDADA_VISIBLE_DIAS * 86_400_000) } } : {}) },
      orderBy: { createdAt: 'desc' },
    })

    const ctx = await cargarContextoDeudas(debts)

    // Nombre del participante B para las deudas compartidas — normalmente muy
    // pocas por usuario, se resuelve en una sola query aparte en vez de un
    // include general en el findMany de arriba (que no lo necesita casi nunca).
    const compartidaIds = debts.filter(d => d.esCompartida && d.connectionId).map(d => d.connectionId as string)
    const connections = compartidaIds.length > 0
      ? await prisma.connection.findMany({
          where: { id: { in: compartidaIds } },
          include: { requester: { select: { nombre: true } }, addressee: { select: { nombre: true } } },
        })
      : []
    const peerNameByConnection = new Map<string, string>()
    for (const c of connections) {
      // El dueño de la deuda (userId) es siempre requester o addressee — el
      // "participante B" es la otra persona de esa misma conexión.
      const peerName = c.requesterId === userId ? c.addressee.nombre : c.requester.nombre
      peerNameByConnection.set(c.id, peerName)
    }

    res.json({
      debts: debts.map(d => serializarDeuda(d, ctx, {
        nombreParticipanteB: d.connectionId ? peerNameByConnection.get(d.connectionId) ?? null : null,
      })),
    })
  } catch (error) {
    console.error('[GetDebts]', error)
    res.status(500).json({ error: 'Error al obtener deudas' })
  }
})

// ─── GET /debts/shared — Deudas compartidas visibles en Social > Deudas ───────
// Visible para AMBOS lados de la conexión: el dueño (userId) y su pareja/
// familiar — es solo informativa, ninguno de los dos paga desde acá.

router.get('/shared', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    const debts = await prisma.debt.findMany({
      where: {
        esCompartida: true,
        OR: [
          { userId },
          { connection: { OR: [{ requesterId: userId }, { addresseeId: userId }] } },
        ],
      },
      include: {
        user: { select: { nombre: true } },
        connection: {
          select: {
            role: true,
            requesterId: true,
            addresseeId: true,
            requester: { select: { nombre: true } },
            addressee: { select: { nombre: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    res.json({
      debts: debts.filter(d => d.connection).map(d => {
        const conn = d.connection!
        const isOwner = d.userId === userId
        const otherName = conn.requesterId === d.userId ? conn.addressee.nombre : conn.requester.nombre
        return {
          id: d.id,
          nombre: d.nombre,
          montoTotal: Number(d.montoTotal),
          // Lo que falta y la cuota — una deuda antigua se registra con lo que
          // ya habían pagado, así los dos ven el avance real
          saldoRestante: Number(d.saldoRestante),
          cuotaPeriodo: Number(d.cuotaPeriodo),
          frecuenciaPago: d.frecuenciaPago,
          diasPago: d.diasPago,
          tipoDeuda: d.tipoDeuda,
          tasaInteres: d.tasaInteres ? Number(d.tasaInteres) : null,
          estado: d.estado,
          connectionRole: conn.role,
          isOwner,
          ownerName: d.user.nombre,
          peerName: otherName,
          // Monto de cada uno, siempre relativo a quién es dueño de la deuda —
          // montoParticipanteA es el del dueño, montoParticipanteB el del peer.
          ownerShare: Number(d.montoParticipanteA ?? 0),
          peerShare: Number(d.montoParticipanteB ?? 0),
          myShare: isOwner ? Number(d.montoParticipanteA ?? 0) : Number(d.montoParticipanteB ?? 0),
          createdAt: d.createdAt,
        }
      }),
    })
  } catch (error) {
    console.error('[GetSharedDebts]', error)
    res.status(500).json({ error: 'Error al obtener deudas compartidas' })
  }
})

// ─── POST /debts ──────────────────────────────────────────────────────────────

router.post('/', validate(createDebtSchema), checkLimit('nDeudas'), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { nombre, montoTotal, saldoRestante, cuotaPeriodo, cupoTotal, acreedor, frecuenciaPago, diasPago, tasaInteres, prioridad, bankEntityId, tipoDeuda, yaPagoEstePeriodo, nuevaProximoPeriodo, budgetCategoryId, esCompartida, connectionId, montoParticipanteA, montoParticipanteB } = req.body
    const frecuenciaFinal = frecuenciaPago || 'mensual'

    // Deuda compartida — la deuda sigue siendo 100% de `userId` (mismos pagos
    // de siempre); connectionId + los dos montos son solo informativos para
    // mostrar "compartida con X" en Obligaciones y en Social > Deudas.
    let compartidaData: {
      esCompartida: boolean
      connectionId: string | null
      montoParticipanteA: number | null
      montoParticipanteB: number | null
    } = { esCompartida: false, connectionId: null, montoParticipanteA: null, montoParticipanteB: null }

    if (esCompartida) {
      const plan = await resolverPlan(req.user!.userId)
      if (!plan.features.sharedDebts && plan.fuente !== 'sin_conexion') {
        res.status(403).json(respuestaFuncion(plan, 'sharedDebts'))
        return
      }
      if (!connectionId || montoParticipanteA == null || montoParticipanteB == null) {
        res.status(400).json({ error: 'Falta la conexión o los montos de cada participante' })
        return
      }
      const conn = await prisma.connection.findFirst({
        where: {
          id: connectionId,
          status: 'ACCEPTED',
          role: { in: ['PARTNER', 'FAMILY'] },
          OR: [{ requesterId: userId }, { addresseeId: userId }],
        },
      })
      if (!conn) {
        res.status(400).json({ error: 'La conexión debe ser una pareja o familiar aceptado' })
        return
      }
      if (Math.abs(montoParticipanteA + montoParticipanteB - montoTotal) > 0.01) {
        res.status(400).json({ error: 'La suma de los dos montos debe ser igual al monto total' })
        return
      }
      compartidaData = { esCompartida: true, connectionId, montoParticipanteA, montoParticipanteB }
    }

    const debtData = {
      userId,
      nombre,
      tipoDeuda: tipoDeuda || 'PRESTAMO',
      montoTotal,
      // Si el usuario ingresó un saldo actual diferente (ya venía pagando), usarlo
      saldoRestante: saldoRestante ?? montoTotal,
      montoInicial: montoTotal,
      cuotaPeriodo,
      cupoTotal: esLineaCredito(tipoDeuda) && cupoTotal ? cupoTotal : null,
      acreedor: acreedor || '',
      frecuenciaPago: frecuenciaFinal,
      diasPago: diasPago || '1',
      tasaInteres: tasaInteres ?? null,
      tasaInteresAplicada: tasaInteres ?? null,
      prioridad: prioridad || 'media',
      estado: 'activa' as const,
      fechaInicio: new Date(),
      bankEntityId: bankEntityId || null,
      budgetCategoryId: budgetCategoryId || null,
      // "Es una obligación nueva, inicia el próximo periodo" — ver misma nota
      // en fixed-expenses.routes.ts. Mutuamente excluyente con yaPagoEstePeriodo.
      activoDesdePeriodo: (nuevaProximoPeriodo && !yaPagoEstePeriodo)
        ? getNextPeriodo(frecuenciaFinal, parseDiasPago(diasPago || '1'))
        : null,
      ...compartidaData,
    }

    // Si el usuario confirma que la cuota de este periodo ya está pagada (la
    // pagó antes de registrar la deuda en Kiri), sembramos un DebtPayment
    // marcador junto con la deuda para que el periodo actual no salga
    // "vencido" — sin tocar el saldo (no es un pago real ocurriendo ahora,
    // el `saldoRestante` de arriba ya refleja lo que el usuario debe hoy) ni
    // descontar de la billetera (a diferencia de POST /:id/pay).
    const debt = yaPagoEstePeriodo
      ? await prisma.$transaction(async tx => {
          const created = await tx.debt.create({ data: debtData })
          await tx.debtPayment.create({
            data: {
              debtId: created.id,
              montoPagado: cuotaPeriodo,
              abonoCapital: 0,
              pagoInteres: 0,
              saldoAnterior: created.saldoRestante,
              saldoPosterior: created.saldoRestante,
              periodo: debtPeriodo(created),
              esMarcador: true,
            },
          })
          return created
        })
      : await prisma.debt.create({ data: debtData })

    await recordOnboardingAction(userId, 'registrar_obligacion')

    // Misma forma que GET /debts (cupo, disponible, cuota exigible, marcador…)
    res.status(201).json({ debt: await serializarUnaDeuda(debt.id) })
  } catch (error) {
    console.error('[CreateDebt]', error)
    res.status(500).json({ error: 'Error al crear deuda' })
  }
})

// ─── POST /debts/:id/pay ──────────────────────────────────────────────────────
// Registra un pago de cuota con cálculo de amortización.
// Si la deuda tiene tasa de interés, divide el pago en interés + abono a capital.
// Solo el abono a capital reduce el saldoRestante.
// Registra el historial en debt_payments.

router.post('/:id/pay', validate(payDebtSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const result = await payDebtServer(userId, id, req.body.monto, req.body.periodo ?? 'actual', {
      saldoReal: req.body.saldoReal,
      cuotaCompleta: req.body.cuotaCompleta,
      fecha: req.body.fecha ? fechaParaGuardar(req.body.fecha) : undefined,
    })
    if (!result) {
      res.status(404).json({ error: 'Deuda activa no encontrada' })
      return
    }

    res.json(result)
  } catch (error) {
    if (error instanceof CambioSimultaneoError) { res.status(409).json({ error: error.message }); return }
    if (error instanceof PeriodoInvalidoError) {
      res.status(400).json({ error: error.message })
      return
    }
    if (error instanceof PagoExcedeSaldoError) {
      res.status(400).json({ error: error.message, codigo: 'PAGO_EXCEDE_SALDO', maximo: error.maximo })
      return
    }
    console.error('[PayDebt]', error)
    res.status(500).json({ error: 'Error al registrar pago' })
  }
})

// ─── POST /debts/:id/marcar-pagado ────────────────────────────────────────────
// "Esa cuota atrasada ya la había pagado por fuera de Kiri": deja el periodo
// cubierto con un pago marcador (no toca saldo ni billetera) — mismo marcador
// que "ya la pagué" al crear/editar. Sin esto, una deuda registrada hace meses
// y pagada por fuera mostraría cuotas "atrasadas" que no existen.

router.post('/:id/marcar-pagado', validate(marcarPagadoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string
    const { periodo } = req.body as z.infer<typeof marcarPagadoSchema>

    const debt = await prisma.debt.findFirst({ where: { id, userId, estado: 'activa' } })
    if (!debt) {
      res.status(404).json({ error: 'Deuda activa no encontrada' })
      return
    }
    if (!periodosRevisables(debt).includes(periodo)) {
      res.status(400).json({ error: 'Solo se pueden marcar cuotas de periodos ya cerrados' })
      return
    }
    const pagos = await prisma.debtPayment.findMany({ where: { debtId: id, periodo } })
    const atraso = calcularAtrasos(debt, pagos).find(a => a.periodo === periodo)
    if (!atraso) {
      res.status(400).json({ error: 'Esa cuota no está atrasada' })
      return
    }

    await prisma.debtPayment.create({
      data: {
        debtId: id,
        montoPagado: atraso.falta,
        abonoCapital: 0,
        pagoInteres: 0,
        saldoAnterior: debt.saldoRestante,
        saldoPosterior: debt.saldoRestante,
        periodo,
        esMarcador: true,
      },
    })

    res.json({ debt: await serializarUnaDeuda(id) })
  } catch (error) {
    console.error('[MarcarPagadoDebt]', error)
    res.status(500).json({ error: 'Error al marcar la cuota' })
  }
})

// ─── POST /debts/:id/undo-pay ─────────────────────────────────────────────────
// Revierte un pago de cuota. Devuelve el monto al saldoRestante y al cashBalance.
// Usa $transaction para garantizar consistencia atómica.

router.post('/:id/undo-pay', validate(undoPaySchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string
    const alcance: 'ultimo' | 'todo' = req.body.alcance
    const destino: 'actual' | 'siguiente' = req.body.periodo

    // Buscar deuda del usuario
    const existing = await prisma.debt.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Deuda no encontrada' })
      return
    }

    // Solo se puede deshacer un pago que quede DENTRO del periodo actual de la
    // deuda — al no haber columnas mutables, el periodo es lo único que define
    // "el pago más reciente"; un pago de un periodo ya cerrado no se puede tocar.
    const periodos = destino === 'siguiente' ? debtProximos(existing) : [debtPeriodo(existing)]
    const payments = await prisma.debtPayment.findMany({
      where: { debtId: id, periodo: { in: periodos } },
      orderBy: { createdAt: 'desc' },
    })
    if (payments.length === 0) {
      res.status(404).json({ error: 'No hay pagos registrados para deshacer' })
      return
    }

    // 'ultimo' deshace solo el pago más reciente (ej. el abono extra que se
    // hizo después de pagar la cuota) y deja el resto intacto. Siempre el más
    // reciente y nunca uno del medio: cada pago guarda el saldo/interés que
    // había justo antes, así que solo se puede "rebobinar" desde el final.
    // (Con "quedó pagada la cuota", el pago y su marcador se van juntos.)
    const aDeshacer = alcance === 'ultimo' ? pagosDelUsuario(payments)[0] : payments
    const idsDeshacer = new Set(aDeshacer.map(p => p.id))
    const quedan = payments.filter(p => !idsDeshacer.has(p.id))
    const cuotas = periodos.reduce((c, p) => soltarCuota(c, p, quedan), leerCuotas(existing.cuotasPorPeriodo))

    // El saldoRestante solo se redujo por el capital (no por intereses), así que
    // debemos devolver solo el CAPITAL al saldo, no el monto total pagado —
    // esto aplica sin importar cómo se pagó (efectivo o tarjeta).
    const totalCapitalAbonado = aDeshacer.reduce((sum, p) => sum + Number(p.abonoCapital), 0)

    // Separar los pagos entre efectivo y tarjeta: solo los de efectivo
    // devuelven dinero a cashBalance — los de tarjeta nunca lo tocaron, así
    // que revertirlos significa restarle a LA TARJETA (no sumarle a la
    // billetera) y borrar el plan de cuotas que generaron. Los marcadores
    // ("ya la había pagado por fuera") tampoco devuelven nada: nunca salió
    // plata de la billetera por ellos — antes se trataban como efectivo y
    // deshacerlos le REGALABA al usuario el valor de la cuota.
    // Los que se hicieron con una tarjeta que ya se eliminó, tampoco.
    const cashPayments = aDeshacer.filter(p => !p.tarjetaId && !p.esMarcador && !p.tarjetaBorrada)
    const cardPayments = aDeshacer.filter(p => p.tarjetaId)
    const montoDevolver = cashPayments.reduce((sum, p) => sum + Number(p.montoPagado), 0)

    const installmentIds = new Set<string>()
    for (const p of cardPayments) {
      if (p.installmentId) installmentIds.add(p.installmentId)
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [
      prisma.debt.update({
        where: { id, updatedAt: existing.updatedAt },
        data: {
          saldoRestante: { increment: totalCapitalAbonado },
          estado: 'activa',
          cuotasPorPeriodo: cuotas,
        },
      }),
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
    // Los pagos de OTRA(s) tarjeta(s) que financiaron esta deuda se revierten
    // por completo: le devuelven a esa tarjeta lo que aún no se había pagado
    // de su plan y acreditan a la billetera lo que sí se había abonado ya
    // (ver buildInstallmentRevertOps).
    ops.push(...(await buildInstallmentRevertOps(userId, [...installmentIds])))
    // Si `existing` es la propia tarjeta, los pagos que se están
    // deshaciendo son pagos que ELLA MISMA repartió entre sus planes de cuotas
    // vigentes al registrarse — hay que devolverles ese montoAbonado antes de
    // borrar los DebtPayment (una vez borrados, la asignación se va en cascada
    // pero ya no se puede reconstruir cuánto corresponde a cada plan).
    if (esLineaCredito(existing.tipoDeuda)) {
      ops.push(...(await reverseCardPaymentAllocations(aDeshacer.map(p => p.id))))
    }
    ops.push(prisma.debtPayment.deleteMany({ where: { id: { in: aDeshacer.map(p => p.id) } } }))

    const results = await sinRepetir(prisma.$transaction(ops))
    const debt = results[0] as typeof existing
    await liberarMovimientos(userId, [...idsDeshacer])
    // Pagos deshechos el mismo día: se devuelven sus monedas del árbol
    for (const p of aDeshacer) {
      await sinFallar('reverso de pago', () => revertirAbono(userId, 'pago', p.id))
      if (p.installmentId) await sinFallar('reverso de pago con tarjeta', () => revertirAbono(userId, 'pago', p.installmentId!))
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        cashBalance: true,
        walletAhorro: true,
        walletObligaciones: true,
        walletLibre: true,
        walletEndeudamiento: true,
      },
    })

    // La respuesta sale del serializador común: si `existing` es una tarjeta,
    // deshacer un pago pudo revivir planes de cuotas ya saldados y su cuota
    // efectiva cambia; con alcance 'ultimo' pueden quedar pagos en el periodo.
    res.json({
      debt: await serializarUnaDeuda(debt.id),
      montoDevuelto: montoDevolver,
      pagosDeshechos: aDeshacer.length,
      // El frontend solo usa esto como señal de "refresca todo" (la tarjeta
      // que financió este pago quedó con su saldo/cuota desactualizados en su
      // propia card hasta el próximo fetch) — no necesita el detalle exacto.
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
    console.error('[UndoPayDebt]', error)
    res.status(500).json({ error: 'Error al deshacer pago de deuda' })
  }
})

// ─── PATCH /debts/:id ─────────────────────────────────────────────────────────

router.patch('/:id', validate(updateDebtSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const existing = await prisma.debt.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Deuda no encontrada' })
      return
    }

    const { yaPagoEstePeriodo, nuevaProximoPeriodo, cuotaSoloEstePeriodo, ...fields } = req.body as z.infer<typeof updateDebtSchema>

    const tipoFinal = fields.tipoDeuda ?? existing.tipoDeuda
    const esLinea = esLineaCredito(tipoFinal), eraLinea = esLineaCredito(existing.tipoDeuda)
    if (!esLinea && (fields.cuotaPeriodo ?? Number(existing.cuotaPeriodo)) <= 0) {
      res.status(400).json({ error: 'La cuota de un préstamo tiene que ser mayor que 0' })
      return
    }
    const data: Prisma.DebtUncheckedUpdateInput = { ...fields }

    // La tasa APLICADA (la que usan los pagos) sigue a la declarada solo si de
    // verdad cambió: guardar otro dato borraba la que se aprendió del banco.
    if (fields.tasaInteres !== undefined && fields.tasaInteres !== (existing.tasaInteres != null ? Number(existing.tasaInteres) : null)) {
      data.tasaInteresAplicada = fields.tasaInteres
    }

    // Un préstamo no tiene cupo; al pasar una línea de crédito a préstamo se borra
    if ('tipoDeuda' in fields && !esLinea) data.cupoTotal = null
    // Estado: una línea de crédito nunca queda saldada (su cupo sigue), y un préstamo lo está si no debe nada
    if (fields.estado === undefined && existing.estado !== 'vencida') {
      const saldo = fields.saldoRestante ?? Number(existing.saldoRestante)
      if (esLinea || (existing.estado === 'saldada' && saldo > 0)) data.estado = 'activa'
      else if (fields.saldoRestante !== undefined && saldo <= 0) data.estado = 'saldada'
    }

    // ── Editar no cambia lo que ya pasó (ver lib/cuota-periodo.ts) ──
    const now = new Date()
    const ctx = await cargarContextoDeudas([existing])
    const pagos = ctx.paymentsByDebt.get(id) ?? []
    const antes: Calendario = { frecuencia: existing.frecuenciaPago, dias: existing.diasPago }
    const despues: Calendario = { frecuencia: fields.frecuenciaPago ?? existing.frecuenciaPago, dias: fields.diasPago ?? existing.diasPago }
    const periodoAnterior = debtPeriodo(existing, now)
    const periodo = debtPeriodo({ frecuenciaPago: despues.frecuencia, diasPago: despues.dias }, now)
    const pasados = periodosRevisables(existing, now)
    // Una línea de crédito no arrastra cuotas atrasadas: al volverla préstamo, sus meses cerrados no deben nada
    const sinAtrasos = (p: string) => eraLinea && p < periodoAnterior
    const cambio = alEditar({
      antes, despues, now, pasados, pagos,
      periodoDe: (c, d) => debtPeriodo({ frecuenciaPago: c.frecuencia, diasPago: c.dias }, d),
      desde: inicioRevision(existing, now),
      previas: leerCuotas(existing.cuotasPorPeriodo),
      activoDesdePeriodo: existing.activoDesdePeriodo,
      cuotaAntes: p => sinAtrasos(p) ? estadoDelPeriodo(pagos, p, 0).pagado : cuotaDeLaDeuda(existing, ctx, p),
      cuotaDespues: () => fields.cuotaPeriodo ?? Number(existing.cuotaPeriodo),
    })
    data.activoDesdePeriodo = cambio.activoDesdePeriodo
    if (nuevaProximoPeriodo !== undefined || yaPagoEstePeriodo) {
      data.activoDesdePeriodo = nuevaProximoPeriodo && !yaPagoEstePeriodo ? getNextPeriodo(despues.frecuencia, parseDiasPago(despues.dias), now) : null
      if (cambio.cuotas[periodo] === 0) delete cambio.cuotas[periodo]
    }
    data.cuotasPorPeriodo = cambio.cuotas

    const normal = fields.cuotaPeriodo ?? Number(existing.cuotaPeriodo)
    if (cuotaSoloEstePeriodo && cuotaSoloEstePeriodo !== normal) {
      data.cuotaOverride = cuotaSoloEstePeriodo
      data.cuotaOverridePeriodo = periodo
    } else if (cuotaSoloEstePeriodo !== undefined || normal !== Number(existing.cuotaPeriodo)) {
      // Se quitó el ajuste, o cambió la cuota normal: cualquier ajuste "solo este periodo" queda sin efecto.
      data.cuotaOverride = null
      data.cuotaOverridePeriodo = null
    } else if (existing.cuotaOverridePeriodo === periodoAnterior && periodo !== periodoAnterior) {
      // El periodo en curso cambió de etiqueta: el ajuste lo acompaña, salvo que ahora se pague con otra frecuencia
      data.cuotaOverridePeriodo = antes.frecuencia === despues.frecuencia ? periodo : null
      if (antes.frecuencia !== despues.frecuencia) data.cuotaOverride = null
    }

    const debt = await prisma.$transaction(async tx => {
      const updated = await tx.debt.update({ where: { id }, data })
      for (const m of cambio.mover) await tx.debtPayment.update({ where: { id: pagos[m.indice].id }, data: { periodo: m.periodo } })
      // Lo que ya aportó cada uno en Social también pasa a la cuota nueva
      await moverAportes(tx, { debtId: id }, cambio.destinos)
      return updated
    })

    if (yaPagoEstePeriodo) {
      const vista = await serializarUnaDeuda(id)
      if (!vista.pagadoEstePeriodo || vista.sinCobro) {
        // Mismo marcador que POST / con yaPagoEstePeriodo: no toca saldo ni billetera.
        await prisma.debtPayment.create({
          data: { debtId: id, montoPagado: vista.faltaEstePeriodo, abonoCapital: 0, pagoInteres: 0, saldoAnterior: debt.saldoRestante, saldoPosterior: debt.saldoRestante, periodo, esMarcador: true },
        })
      }
    }

    res.json({ debt: await serializarUnaDeuda(debt.id) })
  } catch (error) {
    console.error('[UpdateDebt]', error)
    res.status(500).json({ error: 'Error al actualizar deuda' })
  }
})

// ─── POST /debts/:id/ajustar-saldo ("Actualizar saldo") ─────────────────────
// "Mi banco dice que debo $X": Kiri registra la diferencia con su saldo.
//   - Sube y el motivo es 'interes' (default): intereses, cuota de manejo,
//     seguros… quedan como interés de la tarjeta (y se aprende la tasa).
//   - Sube y el motivo es 'compras': compras que no se registraron; además se
//     crea el gasto (sin tocar la billetera: se pagó con crédito).
//   - Baja: 'correccion' (el banco dice menos de lo que Kiri tenía).

const ajustarSaldoSchema = z.object({
  saldoBanco: z.number().min(0),
  motivo: z.enum(['interes', 'compras']).default('interes'),
})

router.post('/:id/ajustar-saldo', validate(ajustarSaldoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string
    const { saldoBanco, motivo } = req.body as z.infer<typeof ajustarSaldoSchema>

    const debt = await prisma.debt.findFirst({ where: { id, userId, estado: 'activa' } })
    if (!debt) {
      res.status(404).json({ error: 'Deuda activa no encontrada' })
      return
    }
    const esLinea = esLineaCredito(debt.tipoDeuda)
    if (motivo === 'compras' && !esLinea) {
      res.status(400).json({ error: 'Solo una tarjeta o crédito de compras puede tener compras sin registrar' })
      return
    }

    const saldoAnterior = Number(debt.saldoRestante)
    const diferencia = Math.round((saldoBanco - saldoAnterior) * 100) / 100
    if (Math.abs(diferencia) < 1) {
      res.json({ debt: await serializarUnaDeuda(id), ajuste: null })
      return
    }
    const tipo = diferencia < 0 ? 'correccion' : motivo
    const periodo = debtPeriodo(debt)

    // Tasa observada: intereses del mes / saldo que venía (sin compras de este periodo)
    let tasaObservada: number | null = null
    if (tipo === 'interes' && saldoAnterior > 0) {
      const installments = esLinea ? await prisma.debtCardInstallment.findMany({ where: { tarjetaId: id } }) : []
      const compras = installments
        .filter(p => debtPeriodo(debt, p.createdAt) === periodo)
        .reduce((s, p) => s + Math.max(0, Number(p.cuotaMensual) * p.cuotasTotal - Number(p.montoAbonado)), 0)
      const base = saldoAnterior - compras
      if (base > 0) {
        const t = (diferencia / base) * 100
        const mensual = Math.round((debt.frecuenciaPago === 'quincenal' ? t * 2 : t) * 10000) / 10000
        if (mensual <= 15) tasaObservada = mensual
      }
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [
      prisma.debt.update({
        where: { id },
        data: {
          saldoRestante: saldoBanco,
          ...(tipo === 'compras' ? { saldoPrincipal: { increment: diferencia } } : {}),
          // Un préstamo que el banco muestra en $0 ya se terminó de pagar
          ...(!esLinea && saldoBanco <= 0 ? { estado: 'saldada' as const } : {}),
          ...(tasaObservada !== null ? { tasaInteresAplicada: tasaObservada } : {}),
        },
      }),
      prisma.debtAjuste.create({ data: { debtId: id, tipo, monto: diferencia, saldoAnterior, saldoPosterior: saldoBanco, periodo } }),
    ]
    if (tipo === 'compras') {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { frecuenciaIngreso: true, diasPago: true } })
      ops.push(prisma.impulseExpense.create({
        data: {
          userId, nombre: `Compras sin registrar · ${debt.nombre}`.slice(0, 120), monto: diferencia, categoria: 'otro',
          periodo: getPeriodo(user?.frecuenciaIngreso ?? 'mensual', user?.diasPago ?? []), esHormiga: false, tarjetaId: id,
        },
      }))
    }
    await prisma.$transaction(ops)

    const vista = await serializarUnaDeuda(id)
    res.json({ debt: vista, ajuste: { tipo, monto: diferencia, tasaObservadaMensual: tasaObservada }, avisoCupo: avisoDeCupo(vista) })
  } catch (error) {
    console.error('[AjustarSaldoDebt]', error)
    res.status(500).json({ error: 'Error al actualizar el saldo' })
  }
})

// ─── POST /debts/:id/ajustar-monto ("Me prestaron más" / "Bajó la deuda") ────
// La misma deuda crece (me prestaron otra parte) o baja (corrección, perdón de
// una parte): sube/baja el total y lo que falta por el mismo valor, sin tocar la
// billetera ni contar como pago. Queda en DebtAjuste ('ampliacion'/'reduccion').

const ajustarMontoSchema = z.object({
  tipo: z.enum(['aumentar', 'disminuir']),
  monto: z.number().min(0.01),
})

router.post('/:id/ajustar-monto', validate(ajustarMontoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string
    const { tipo, monto } = req.body as z.infer<typeof ajustarMontoSchema>

    const debt = await prisma.debt.findFirst({ where: { id, userId, estado: { in: ['activa', 'vencida'] } } })
    if (!debt) { res.status(404).json({ error: 'Deuda activa no encontrada' }); return }

    const saldoAnterior = Number(debt.saldoRestante ?? debt.montoTotal)
    if (tipo === 'disminuir' && monto > saldoAnterior) {
      res.status(400).json({ error: `No puedes bajar más de lo que falta (${Math.round(saldoAnterior).toLocaleString('es-CO')})` })
      return
    }
    const signo = tipo === 'aumentar' ? 1 : -1
    const saldoPosterior = Math.max(0, saldoAnterior + signo * monto)
    const montoTotal = Math.max(0, Number(debt.montoTotal) + signo * monto)

    await prisma.$transaction([
      prisma.debt.update({
        where: { id },
        data: {
          montoTotal,
          saldoRestante: saldoPosterior,
          ...(debt.saldoPrincipal != null ? { saldoPrincipal: Math.max(0, Number(debt.saldoPrincipal) + signo * monto) } : {}),
          ...(saldoPosterior <= 0 ? { estado: 'saldada' } : {}),
        },
      }),
      prisma.debtAjuste.create({
        data: { debtId: id, tipo: tipo === 'aumentar' ? 'ampliacion' : 'reduccion', monto: signo * monto, saldoAnterior, saldoPosterior, periodo: debtPeriodo(debt) },
      }),
    ])

    res.json({ debt: await serializarUnaDeuda(id) })
  } catch (error) {
    console.error('[AjustarMontoDebt]', error)
    res.status(500).json({ error: 'Error al ajustar la deuda' })
  }
})

// ─── DELETE /debts/:id ────────────────────────────────────────────────────────

router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const id = req.params.id as string

    const existing = await prisma.debt.findFirst({ where: { id, userId } })
    if (!existing) {
      res.status(404).json({ error: 'Deuda no encontrada' })
      return
    }

    // Si era una tarjeta, lo que se pagó con ella no salió de la billetera:
    // queda anotado para que deshacer o borrar ese pago no la infle.
    const conEsta = { where: { tarjetaId: id }, data: { tarjetaBorrada: true } }
    await prisma.$transaction([
      prisma.debtPayment.updateMany(conEsta),
      prisma.fixedExpensePayment.updateMany(conEsta),
      prisma.impulseExpense.updateMany(conEsta),
      prisma.debt.delete({ where: { id } }),
    ])
    res.json({ message: 'Deuda eliminada' })
  } catch (error) {
    console.error('[DeleteDebt]', error)
    res.status(500).json({ error: 'Error al eliminar deuda' })
  }
})

// ─── POST /debts/pay-with-card — Pagar obligación con tarjeta de crédito en cuotas ─
// Recibe: tarjetaId, monto, cuotas, sourceType (debt|fixed), sourceId
// Lógica:
//   1. Marca la obligación original como pagada (si es una deuda, con su
//      interés real de por medio — ver calcularPagoDeuda)
//   2. Suma el monto total al saldoRestante de la tarjeta
//   3. Crea un DebtCardInstallment de (monto / cuotas) por mes — la cuota
//      EFECTIVA de la tarjeta (ver cuotaEfectivaTarjeta) sube mientras el plan
//      esté vigente y baja sola cuando termina, sin mutar cuotaPeriodo directo

const payWithCardSchema = z.object({
  tarjetaId: z.string().uuid(),
  monto: z.number().min(0.01),
  cuotas: z.number().int().min(1).max(48),
  sourceType: z.enum(['debt', 'fixed']),
  sourceId: z.string().uuid(),
})

router.post('/pay-with-card', validate(payWithCardSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { tarjetaId, monto, cuotas, sourceType, sourceId } = req.body

    // El mismo pago de siempre (cuota, intereses, atrasos), solo que lo pone la tarjeta
    const r = sourceType === 'debt'
      ? await payDebtServer(userId, sourceId, monto, 'actual', { tarjeta: { id: tarjetaId, cuotas } })
      : await payFixedExpenseServer(userId, sourceId, monto, 'actual', false, { tarjeta: { id: tarjetaId, cuotas } })
    if (!r) {
      res.status(404).json({ error: sourceType === 'debt' ? 'Deuda no encontrada' : 'Gasto fijo no encontrado' })
      return
    }

    // Estado actualizado de la tarjeta (cuota exigible, cupo y disponible)
    const tarjetaActualizada = await serializarUnaDeuda(tarjetaId)

    res.json({
      success: true,
      tarjeta: tarjetaActualizada,
      avisoCupo: avisoDeCupo(tarjetaActualizada),
      cuotasAgregadas: cuotas,
      incrementoCuota: Math.round((monto / cuotas) * 100) / 100,
      montoTotalAgregado: monto,
    })
  } catch (error) {
    if (error instanceof CambioSimultaneoError) { res.status(409).json({ error: error.message }); return }
    if (error instanceof TarjetaNoEncontradaError) { res.status(404).json({ error: error.message }); return }
    if (error instanceof TarjetaInvalidaError || error instanceof PeriodoInvalidoError || error instanceof PeriodoFijoInvalidoError) { res.status(400).json({ error: error.message }); return }
    if (error instanceof PagoExcedeSaldoError) { res.status(400).json({ error: error.message, codigo: 'PAGO_EXCEDE_SALDO', maximo: error.maximo }); return }
    console.error('[PayWithCard]', error)
    res.status(500).json({ error: 'Error al pagar con tarjeta' })
  }
})

export default router
