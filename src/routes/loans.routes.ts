import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { validarGrupo } from '../lib/grupos.js'
import { prisma } from '../config/database.js'
// Mover plata entre usuarios toca cashBalance Y el bolsillo libre por el mismo
// monto — antes solo cashBalance, y la suma de bolsillos dejaba de cuadrar.
import { planPocketCredit, planPocketDeduction } from '../lib/wallet.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { emitToUser, SOCKET_EVENTS } from '../lib/socket.js'
import { pushLoanPayment, pushLoanRequested, pushLoanApproved, pushLoanRejected, pushLoanCancelled, pushLoanPaymentStatus, avisar } from '../lib/push.js'
import { checkLimit, requireFeature } from '../middleware/limit-enforcement.js'
import { requireConnection } from '../lib/connections.js'
import { planDeCuotas } from '../lib/loan-cuotas.js'

const router = Router()
router.use(authMiddleware)


// ─── Schemas ──────────────────────────────────────────────────────────────────

const fechaISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')

const requestLoanSchema = z.object({
  lenderId:    z.string().min(1),
  amount:      z.number().min(0.01),
  descripcion: z.string().optional(),
  dueDate:     z.string().optional(),
  // Cuándo se compromete a pagar (YYYY-MM-DD) — dispara recordatorios
  fechaCompromiso: fechaISO.nullable().optional(),
  // A cuotas: fechaCompromiso es la primera; las demás cada quincena o mes
  cuotas: z.number().int().min(1).max(48).optional(),
  frecuenciaCuotas: z.enum(['quincenal', 'mensual']).optional(),
  // Préstamo grupal: el mismo id en la solicitud a cada prestamista (solo familia/pareja)
  grupoId: z.string().uuid().optional(),
  // Préstamo entre varios: entre amigos (cualquiera) o en familia
  grupoTipo: z.enum(['AMIGOS', 'FAMILIA']).optional(),
})

const fechaSchema = z.object({
  fechaCompromiso: fechaISO.nullable(),
  cuotas: z.number().int().min(1).max(48).optional(),
  frecuenciaCuotas: z.enum(['quincenal', 'mensual']).optional(),
})

/** "2026-10-15" → Date a medianoche UTC (columna DATE). */
const aFecha = (f: string | null | undefined) => (f ? new Date(`${f}T00:00:00.000Z`) : null)

/** Días entre hoy (local) y una fecha DATE (medianoche UTC). */
function diasHasta(fecha: Date | null): number | null {
  if (!fecha) return null
  const objetivo = new Date(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate())
  const hoy = new Date()
  const base = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())
  return Math.round((objetivo.getTime() - base.getTime()) / 86_400_000)
}

const fmtFecha = (d: Date) => d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', timeZone: 'UTC' })

const respondLoanSchema = z.object({
  loanId: z.string().min(1),
})

const paymentSchema = z.object({
  loanId: z.string().min(1),
  monto:  z.number().min(0.01),
  nota:   z.string().optional(),
})

const confirmPaymentSchema = z.object({
  paymentId: z.string().min(1),
})


// ─── GET /loans ───────────────────────────────────────────────────────────────
// Devuelve préstamos donde el usuario es prestamista o prestatario
// Auto-elimina préstamos pagados con más de 3 días (limpieza lazy)

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId

    // Auto-cleanup: eliminar préstamos pagados hace más de 3 días
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    await prisma.loan.deleteMany({
      where: {
        status: 'PAID',
        updatedAt: { lt: threeDaysAgo },
        OR: [{ lenderId: userId }, { borrowerId: userId }],
      },
    })

    const loans = await prisma.loan.findMany({
      where: { OR: [{ lenderId: userId }, { borrowerId: userId }] },
      include: {
        lender:   { select: { id: true, nombre: true, correo: true } },
        borrower: { select: { id: true, nombre: true, correo: true } },
        payments: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { createdAt: 'desc' },
    })

    res.json({
      loans: loans.map(l => ({
        ...l,
        amount:          Number(l.amount),
        remainingAmount: Number(l.remainingAmount),
        // tasaInteres/montoOriginal son Decimal — Prisma los serializa como
        // STRING en JSON. Sin convertir, la UI de "el prestamista te ofrece
        // X% de interés" (borrower-confirm) heredaría el mismo bug de
        // concatenación de texto que ya se corrigió en /reports/balance.
        tasaInteres:     l.tasaInteres != null ? Number(l.tasaInteres) : null,
        montoOriginal:   l.montoOriginal != null ? Number(l.montoOriginal) : null,
        payments: l.payments.map(p => ({ ...p, monto: Number(p.monto) })),
        fechaCompromiso: l.fechaCompromiso ? l.fechaCompromiso.toISOString().slice(0, 10) : null,
        ...(() => {
          // A cuotas: los días y el aviso van por la PRÓXIMA cuota, no por la primera
          const plan = planDeCuotas(l)
          const fecha = plan.proxima?.fecha ?? l.fechaCompromiso
          return {
            cuotas: plan.cuotas,
            frecuenciaCuotas: plan.frecuencia,
            baseCuotas: l.baseCuotas != null ? Number(l.baseCuotas) : null,
            cuotasPagadas: plan.pagadas,
            proximaCuota: plan.proxima ? { numero: plan.proxima.numero, fecha: plan.proxima.fecha ? plan.proxima.fecha.toISOString().slice(0, 10) : null, monto: Math.round(plan.proxima.monto) } : null,
            diasParaCompromiso: diasHasta(fecha),
          }
        })(),
        sinDesembolso: l.sinDesembolso,
        grupoId: l.grupoId,
        grupoTipo: l.grupoTipo,
        creadoPorId: l.creadoPorId,
      })),
    })
  } catch (error) {
    console.error('[GetLoans]', error)
    res.status(500).json({ error: 'Error al obtener préstamos' })
  }
})

// ─── PATCH /loans/:id/fecha — cambiar la fecha en que se paga ─────────────────
// Cualquiera de los dos (quien presta o quien debe) puede moverla; al otro le
// llega el aviso (campana + celular) para que quede enterado del nuevo plazo.

router.patch('/:id/fecha', validate(fechaSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { fechaCompromiso, cuotas, frecuenciaCuotas } = req.body as z.infer<typeof fechaSchema>
    const loan = await prisma.loan.findFirst({
      where: { id: String(req.params.id), OR: [{ lenderId: userId }, { borrowerId: userId }], status: { in: ['PENDING_APPROVAL', 'PENDING_BORROWER_CONFIRMATION', 'ACTIVE'] } },
      include: { lender: { select: { nombre: true } }, borrower: { select: { nombre: true } } },
    })
    if (!loan) { res.status(404).json({ error: 'Préstamo no encontrado' }); return }

    const nueva = aFecha(fechaCompromiso)
    // Cambiar el plan de cuotas reparte lo que falta HOY entre las cuotas nuevas
    const cambiaPlan = cuotas !== undefined || frecuenciaCuotas !== undefined || !nueva
    const nCuotas = nueva ? (cuotas ?? loan.cuotas) : 1
    const freq = frecuenciaCuotas ?? (loan.frecuenciaCuotas === 'quincenal' ? 'quincenal' : 'mensual')
    const base = cambiaPlan ? loan.remainingAmount : loan.baseCuotas
    await prisma.loan.update({
      where: { id: loan.id },
      data: {
        fechaCompromiso: nueva, dueDate: fechaCompromiso,
        ...(cambiaPlan ? { cuotas: nCuotas, frecuenciaCuotas: freq, baseCuotas: loan.remainingAmount } : {}),
      },
    })
    const plan = planDeCuotas({ ...loan, fechaCompromiso: nueva, cuotas: nCuotas, frecuenciaCuotas: freq, baseCuotas: base })

    const soyLender = loan.lenderId === userId
    const otroId = soyLender ? loan.borrowerId : loan.lenderId
    const yo = (soyLender ? loan.lender.nombre : loan.borrower.nombre).split(' ')[0]
    const monto = `$${Math.round(Number(loan.remainingAmount)).toLocaleString('es-CO')}`
    await avisar(otroId, {
      title: 'Cambió la fecha de un préstamo',
      body: !nueva
        ? `${yo} quitó la fecha del préstamo de ${monto}.`
        : plan.cuotas > 1
          ? `${yo} lo dejó en ${plan.cuotas} cuotas ${plan.frecuencia === 'quincenal' ? 'quincenales' : 'mensuales'} de $${plan.montoCuota.toLocaleString('es-CO')}, desde el ${fmtFecha(nueva)}.`
          : `${yo} movió la fecha del préstamo de ${monto} para el ${fmtFecha(nueva)}.`,
      tag: `loan-fecha-${loan.id}`,
      tipo: 'prestamo-fecha',
      url: '/social',
    }).catch(() => {})

    res.json({ fechaCompromiso, diasParaCompromiso: diasHasta(plan.proxima?.fecha ?? nueva), cuotas: plan.cuotas, frecuenciaCuotas: plan.frecuencia })
  } catch (error) {
    console.error('[LoanFecha]', error)
    res.status(500).json({ error: 'Error al cambiar la fecha' })
  }
})

// ─── POST /loans/:id/ajustar — subir o bajar lo que se debe ──────────────────
// "Me prestó más y es la misma deuda": se suma al préstamo activo en vez de
// crear otro. Quien prestó puede subirlo o bajarlo (corrección o perdón de una
// parte); quien debe solo puede subirlo — para bajarlo registra un abono, que
// el otro confirma. `enMiSaldo`: la plata nueva salió/entró de MI saldo en
// Kiri (cada uno solo mueve su propia billetera, nunca la del otro).

const ajustarSchema = z.object({
  tipo: z.enum(['aumentar', 'disminuir']),
  monto: z.number().min(0.01),
  nota: z.string().max(200).optional(),
  enMiSaldo: z.boolean().optional(),
})

router.post('/:id/ajustar', validate(ajustarSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { tipo, monto, nota, enMiSaldo } = req.body as z.infer<typeof ajustarSchema>
    const loan = await prisma.loan.findFirst({
      where: { id: String(req.params.id), OR: [{ lenderId: userId }, { borrowerId: userId }], status: 'ACTIVE' },
      include: { lender: { select: { nombre: true } }, borrower: { select: { nombre: true } } },
    })
    if (!loan) { res.status(404).json({ error: 'Préstamo activo no encontrado' }); return }

    const soyLender = loan.lenderId === userId
    if (tipo === 'disminuir' && !soyLender) {
      res.status(403).json({ error: 'Para bajar lo que debes, registra un abono y quien te prestó lo confirma' })
      return
    }
    const pendiente = Number(loan.remainingAmount)
    if (tipo === 'disminuir' && monto > pendiente) {
      res.status(400).json({ error: `No puedes bajar más de lo que falta (${Math.round(pendiente).toLocaleString('es-CO')})` })
      return
    }
    // Solo quien prestó saca plata al aumentar; solo quien debe la recibe
    const mueveSaldo = tipo === 'aumentar' && !!enMiSaldo
    if (mueveSaldo && soyLender) {
      const yo = await prisma.user.findUnique({ where: { id: userId }, select: { cashBalance: true } })
      if (Number(yo?.cashBalance ?? 0) < monto) {
        res.status(400).json({ error: 'No tienes saldo suficiente en Kiri para prestar ese valor', disponible: Number(yo?.cashBalance ?? 0) })
        return
      }
    }

    const signo = tipo === 'aumentar' ? 1 : -1
    const nuevoPendiente = Math.max(0, pendiente + signo * monto)
    const nuevoTotal = Math.max(0, Number(loan.amount) + signo * monto)
    const nuevoOriginal = loan.montoOriginal != null ? Math.max(0, Number(loan.montoOriginal) + signo * monto) : null
    const [updated] = await prisma.$transaction([
      prisma.loan.update({
        where: { id: loan.id },
        data: {
          amount: nuevoTotal,
          remainingAmount: nuevoPendiente,
          // Si tenía plan de cuotas, lo nuevo (o lo perdonado) entra en el mismo plan
          ...(loan.baseCuotas != null ? { baseCuotas: Math.max(0, Number(loan.baseCuotas) + signo * monto) } : {}),
          ...(nuevoOriginal != null ? { montoOriginal: nuevoOriginal } : {}),
          status: nuevoPendiente <= 0 ? 'PAID' : 'ACTIVE',
        },
      }),
      ...(mueveSaldo
        ? [prisma.user.update({ where: { id: userId }, data: soyLender ? planPocketDeduction('libre', monto) : planPocketCredit('libre', monto) })]
        : []),
    ])

    const otroId = soyLender ? loan.borrowerId : loan.lenderId
    const yo = (soyLender ? loan.lender.nombre : loan.borrower.nombre).split(' ')[0]
    const fmt = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`
    emitToUser(otroId, SOCKET_EVENTS.LOAN_APPROVED, { loanId: loan.id, ajuste: tipo, monto })
    avisar(otroId, {
      title: tipo === 'aumentar' ? `${yo} sumó ${fmt(monto)} al préstamo` : `${yo} bajó ${fmt(monto)} del préstamo`,
      body: `${nota?.trim() ? `"${nota.trim()}". ` : ''}Ahora ${nuevoPendiente > 0 ? `faltan ${fmt(nuevoPendiente)}` : 'quedó saldado'}.`,
      url: '/social?tab=loans',
      tag: `loan-ajuste-${loan.id}`,
      tipo: 'prestamo',
    }).catch(() => {})

    res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) } })
  } catch (error) {
    console.error('[LoanAjustar]', error)
    res.status(500).json({ error: 'Error al ajustar el préstamo' })
  }
})

// ─── POST /loans/request ──────────────────────────────────────────────────────
// Borrower solicita préstamo a Lender

router.post('/request', validate(requestLoanSchema), requireFeature('p2pLoans'), checkLimit('nPrestamos'), async (req: Request, res: Response): Promise<void> => {
  try {
    const borrowerId = req.user!.userId
    const { lenderId, amount, descripcion, fechaCompromiso, cuotas, frecuenciaCuotas, grupoId } = req.body as z.infer<typeof requestLoanSchema>
    // Pedirle a varias personas a la vez: entre amigos entra cualquiera de
    // tus conexiones; en familia, solo familia y pareja.
    const grupoTipo = grupoId ? (req.body as z.infer<typeof requestLoanSchema>).grupoTipo ?? 'FAMILIA' : null
    if (grupoTipo) {
      const errorGrupo = await validarGrupo(borrowerId, grupoTipo, [lenderId])
      if (errorGrupo) { res.status(400).json({ error: errorGrupo }); return }
    }
    const dueDate = fechaCompromiso ?? (req.body as { dueDate?: string }).dueDate

    if (borrowerId === lenderId) {
      res.status(400).json({ error: 'No puedes solicitarte un préstamo a ti mismo' })
      return
    }

    const connected = await requireConnection(borrowerId, lenderId)
    if (!connected) {
      res.status(403).json({ error: 'Solo puedes solicitar préstamos a usuarios conectados' })
      return
    }

    const borrower = await prisma.user.findUnique({
      where: { id: borrowerId },
      select: { nombre: true, correo: true },
    })

    const loan = await prisma.loan.create({
      data: {
        lenderId,
        borrowerId,
        amount,
        remainingAmount: amount,
        descripcion,
        dueDate,
        fechaCompromiso: aFecha(fechaCompromiso ?? (dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : null)),
        cuotas: cuotas ?? 1,
        frecuenciaCuotas: frecuenciaCuotas ?? 'mensual',
        grupoId: grupoId ?? null,
        grupoTipo,
        status: 'PENDING_APPROVAL',
      },
    })

    // Notificar al prestamista
    emitToUser(lenderId, SOCKET_EVENTS.LOAN_REQUESTED, {
      loanId:    loan.id,
      amount,
      descripcion,
      dueDate,
      borrower: { id: borrowerId, ...borrower },
    })
    pushLoanRequested(lenderId, borrower?.nombre ?? 'Alguien', amount)

    res.status(201).json({ loan: { ...loan, amount: Number(loan.amount), remainingAmount: Number(loan.remainingAmount) } })
  } catch (error) {
    console.error('[RequestLoan]', error)
    res.status(500).json({ error: 'Error al solicitar préstamo' })
  }
})

// ─── POST /loans/existente — registrar un préstamo que YA existía ─────────────
// Caso: "le presté a mi pareja hace meses" o "mi hermano me prestó y ya lo
// gasté". No es plata nueva: al confirmarlo la otra persona, NO se mueve nada
// de ninguna billetera. Queda el saldo pendiente para llevar juntos los abonos
// (que sí mueven plata, porque son pagos nuevos).
//   - Si lo registra quien debe  → PENDING_APPROVAL (confirma quien prestó)
//   - Si lo registra quien prestó → PENDING_BORROWER_CONFIRMATION (confirma quien debe)

const existenteSchema = z.object({
  otroId: z.string().min(1),
  rol: z.enum(['yo_preste', 'me_prestaron']),
  monto: z.number().min(1),
  // Lo que falta por pagar hoy (si ya hubo abonos antes de registrarlo)
  pendiente: z.number().min(1),
  descripcion: z.string().max(200).optional(),
  fechaCompromiso: fechaISO.nullable().optional(),
  cuotas: z.number().int().min(1).max(48).optional(),
  frecuenciaCuotas: z.enum(['quincenal', 'mensual']).optional(),
}).strict()

router.post('/existente', validate(existenteSchema), requireFeature('p2pLoans'), checkLimit('nPrestamos'), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { otroId, rol, monto, pendiente, descripcion, fechaCompromiso, cuotas, frecuenciaCuotas } = req.body as z.infer<typeof existenteSchema>

    if (otroId === userId) { res.status(400).json({ error: 'No puedes registrar un préstamo contigo mismo' }); return }
    if (pendiente > monto) { res.status(400).json({ error: 'Lo que falta por pagar no puede ser mayor que lo que se prestó' }); return }
    if (!(await requireConnection(userId, otroId))) {
      res.status(403).json({ error: 'Solo puedes registrar préstamos con personas conectadas' })
      return
    }

    const yoPreste = rol === 'yo_preste'
    const loan = await prisma.loan.create({
      data: {
        lenderId: yoPreste ? userId : otroId,
        borrowerId: yoPreste ? otroId : userId,
        amount: monto,
        remainingAmount: pendiente,
        montoOriginal: monto,
        tasaInteres: 0,
        descripcion: descripcion?.trim() || null,
        fechaCompromiso: aFecha(fechaCompromiso),
        // Las cuotas reparten lo que falta (no lo que ya se abonó antes de Kiri)
        cuotas: cuotas ?? 1,
        frecuenciaCuotas: frecuenciaCuotas ?? 'mensual',
        baseCuotas: pendiente,
        status: yoPreste ? 'PENDING_BORROWER_CONFIRMATION' : 'PENDING_APPROVAL',
        sinDesembolso: true,
        creadoPorId: userId,
      },
    })

    const yo = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
    const quien = yo?.nombre.split(' ')[0] ?? 'Alguien'
    const fmt = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`
    emitToUser(otroId, SOCKET_EVENTS.LOAN_REQUESTED, { loanId: loan.id, amount: monto, existente: true, borrower: { id: userId, nombre: yo?.nombre } })
    avisar(otroId, {
      title: yoPreste ? `${quien} registró que te prestó ${fmt(monto)}` : `${quien} registró que le prestaste ${fmt(monto)}`,
      body: `Es un préstamo que ya tenían (no mueve plata). Falta ${fmt(pendiente)}. Confírmalo en Social para llevar juntos el control.`,
      url: '/social?tab=loans',
      tag: `loan-existente-${loan.id}`,
      tipo: 'prestamo',
    }).catch(() => {})

    res.status(201).json({ loan: { ...loan, amount: Number(loan.amount), remainingAmount: Number(loan.remainingAmount) } })
  } catch (error) {
    console.error('[LoanExistente]', error)
    res.status(500).json({ error: 'Error al registrar el préstamo' })
  }
})

// ─── POST /loans/approve ──────────────────────────────────────────────────────
// Lender aprueba la solicitud

// ─── POST /loans/approve — Lender aprueba CON interés (negociación) ────────────
// El lender selecciona una tasa de interés (0%, 5%, 10%, etc.)
// Se calcula el nuevo remainingAmount = amount + (amount * tasa / 100)
// El préstamo pasa a PENDING_BORROWER_CONFIRMATION
// Se emite evento socket al borrower con la contraoferta

const approveWithInterestSchema = z.object({
  loanId: z.string().min(1),
  tasaInteres: z.number().min(0).max(100).optional(),
})

router.post('/approve', validate(approveWithInterestSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const lenderId = req.user!.userId
    const { loanId, tasaInteres = 0 } = req.body as { loanId: string; tasaInteres?: number }

    const loan = await prisma.loan.findFirst({
      where: { id: loanId, lenderId, status: 'PENDING_APPROVAL' },
      include: { borrower: { select: { id: true, nombre: true } } },
    })
    if (!loan) {
      res.status(404).json({ error: 'Préstamo no encontrado o ya procesado' })
      return
    }

    const lender = await prisma.user.findUnique({ where: { id: lenderId }, select: { cashBalance: true, nombre: true } })

    // Préstamo que ya existía: confirmar el registro, sin intereses nuevos ni
    // mover plata (esa plata se entregó hace tiempo).
    if (loan.sinDesembolso) {
      const updated = await prisma.loan.update({ where: { id: loanId }, data: { status: 'ACTIVE', activadoEn: new Date() } })
      emitToUser(loan.borrowerId, SOCKET_EVENTS.LOAN_APPROVED, { loanId, amount: Number(loan.amount), existente: true, requiresConfirmation: false })
      avisar(loan.borrowerId, {
        title: `${lender?.nombre.split(' ')[0]?? 'Tu contacto'} confirmó el préstamo`,
        body: `Ya llevan juntos el control: faltan $${Math.round(Number(loan.remainingAmount)).toLocaleString('es-CO')}.`,
        url: '/social?tab=loans', tipo: 'prestamo',
      }).catch(() => {})
      res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) }, requiresConfirmation: false, existente: true })
      return
    }

    const lenderBalance = Number(lender?.cashBalance ?? 0)
    const montoOriginal = Number(loan.amount)

    if (lenderBalance < montoOriginal) {
      res.status(400).json({ error: 'No tienes saldo suficiente', disponible: lenderBalance, requerido: montoOriginal })
      return
    }

    // Calcular monto con interés
    const interes = Math.round(montoOriginal * (tasaInteres / 100))
    const montoConInteres = montoOriginal + interes

    if (tasaInteres > 0) {
      // ═══ CON INTERÉS: Pasa a estado intermedio para que el borrower confirme ═══
      const updated = await prisma.loan.update({
        where: { id: loanId },
        data: {
          status: 'PENDING_BORROWER_CONFIRMATION',
          remainingAmount: montoConInteres,
          amount: montoConInteres,
        },
      })

      // Guardar campos de interés con raw query
      try {
        await prisma.$executeRaw`UPDATE loans SET tasa_interes = ${tasaInteres}, monto_original = ${montoOriginal} WHERE id = ${loanId}`
      } catch { /* silent */ }

      // Notificar al borrower con la contraoferta
      emitToUser(loan.borrowerId, SOCKET_EVENTS.LOAN_APPROVED, {
        loanId,
        amount: montoConInteres,
        montoOriginal,
        tasaInteres,
        interes,
        requiresConfirmation: true,
        lenderName: lender?.nombre,
      })
      pushLoanApproved(loan.borrowerId, lender?.nombre ?? 'Alguien', true)

      res.json({
        loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) },
        requiresConfirmation: true,
        tasaInteres,
        interes,
        montoConInteres,
      })
    } else {
      // ═══ SIN INTERÉS: Aprobación directa (flujo original) ═══
      const [updated] = await prisma.$transaction([
        prisma.loan.update({
          where: { id: loanId },
          data: { status: 'ACTIVE', activadoEn: new Date() },
        }),
        prisma.user.update({
          where: { id: lenderId },
          data: planPocketDeduction('libre', montoOriginal),
        }),
        prisma.user.update({
          where: { id: loan.borrowerId },
          data: planPocketCredit('libre', montoOriginal),
        }),
      ])

      // Guardar campos de interés con raw query (workaround si prisma client no está regenerado)
      try {
        await prisma.$executeRaw`UPDATE loans SET tasa_interes = 0, monto_original = ${montoOriginal} WHERE id = ${loanId}`
      } catch { /* silent — columnas pueden no existir */ }

      emitToUser(loan.borrowerId, SOCKET_EVENTS.LOAN_APPROVED, {
        loanId, amount: montoOriginal, tasaInteres: 0, requiresConfirmation: false,
      })
      pushLoanApproved(loan.borrowerId, lender?.nombre ?? 'Alguien', false)

      res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) }, requiresConfirmation: false })
    }
  } catch (error) {
    console.error('[ApproveLoan]', error)
    res.status(500).json({ error: 'Error al aprobar préstamo' })
  }
})

// ─── POST /loans/borrower-confirm — Borrower acepta la contraoferta con interés ─

const borrowerConfirmSchema = z.object({
  loanId: z.string().min(1),
  accept: z.boolean(),
})

router.post('/borrower-confirm', validate(borrowerConfirmSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const borrowerId = req.user!.userId
    const { loanId, accept } = req.body as { loanId: string; accept: boolean }

    const loan = await prisma.loan.findFirst({
      where: { id: loanId, borrowerId, status: 'PENDING_BORROWER_CONFIRMATION' },
    })
    if (!loan) {
      res.status(404).json({ error: 'Préstamo no encontrado o ya procesado' })
      return
    }

    const borrower = await prisma.user.findUnique({ where: { id: borrowerId }, select: { nombre: true } })

    // Préstamo que ya existía (lo registró quien prestó): confirmar o no, sin mover plata
    if (loan.sinDesembolso) {
      const updated = await prisma.loan.update({ where: { id: loanId }, data: { status: accept ? 'ACTIVE' : 'REJECTED', ...(accept ? { activadoEn: new Date() } : {}) } })
      const quien = borrower?.nombre.split(' ')[0] ?? 'Tu contacto'
      emitToUser(loan.lenderId, accept ? SOCKET_EVENTS.LOAN_APPROVED : SOCKET_EVENTS.LOAN_REJECTED, { loanId, existente: true, borrowerAccepted: accept })
      avisar(loan.lenderId, {
        title: accept ? `${quien} confirmó el préstamo` : `${quien} dice que ese préstamo no es así`,
        body: accept
          ? `Ya llevan juntos el control: faltan $${Math.round(Number(loan.remainingAmount)).toLocaleString('es-CO')}.`
          : 'Hablen y vuelvan a registrarlo con los valores correctos.',
        url: '/social?tab=loans', tipo: 'prestamo',
      }).catch(() => {})
      res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) }, accepted: accept, existente: true })
      return
    }

    if (accept) {
      // Borrower acepta → Activar préstamo, descontar del lender y entregar el
      // principal (monto original, sin interés) al borrower
      const disbursed = Number(loan.montoOriginal ?? loan.amount)

      const lender = await prisma.user.findUnique({ where: { id: loan.lenderId }, select: { cashBalance: true } })
      if (Number(lender?.cashBalance ?? 0) < disbursed) {
        res.status(400).json({ error: 'El prestamista ya no tiene saldo suficiente para desembolsar este préstamo' })
        return
      }

      const [updated] = await prisma.$transaction([
        prisma.loan.update({ where: { id: loanId }, data: { status: 'ACTIVE', activadoEn: new Date() } }),
        prisma.user.update({
          where: { id: loan.lenderId },
          data: planPocketDeduction('libre', disbursed),
        }),
        prisma.user.update({
          where: { id: borrowerId },
          data: planPocketCredit('libre', disbursed),
        }),
      ])

      emitToUser(loan.lenderId, SOCKET_EVENTS.LOAN_APPROVED, {
        loanId, borrowerAccepted: true, amount: Number(updated.amount),
      })
      pushLoanApproved(loan.lenderId, borrower?.nombre ?? 'Alguien', false)

      res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) }, accepted: true })
    } else {
      // Borrower rechaza → Volver a PENDING_APPROVAL (sin interés)
      const updated = await prisma.loan.update({
        where: { id: loanId },
        data: {
          status: 'REJECTED',
          tasaInteres: null,
          amount: loan.montoOriginal ?? loan.amount,
          remainingAmount: loan.montoOriginal ?? loan.amount,
        },
      })

      emitToUser(loan.lenderId, SOCKET_EVENTS.LOAN_REJECTED, { loanId, borrowerRejected: true })
      pushLoanRejected(loan.lenderId, borrower?.nombre ?? 'Alguien')

      res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) }, accepted: false })
    }
  } catch (error) {
    console.error('[BorrowerConfirm]', error)
    res.status(500).json({ error: 'Error al confirmar préstamo' })
  }
})

// ─── POST /loans/reject ───────────────────────────────────────────────────────

router.post('/reject', validate(respondLoanSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const lenderId = req.user!.userId
    const { loanId } = req.body as { loanId: string }

    const loan = await prisma.loan.findFirst({
      where: { id: loanId, lenderId, status: 'PENDING_APPROVAL' },
    })
    if (!loan) {
      res.status(404).json({ error: 'Préstamo no encontrado o ya procesado' })
      return
    }

    const updated = await prisma.loan.update({
      where: { id: loanId },
      data: { status: 'REJECTED' },
    })

    const lender = await prisma.user.findUnique({ where: { id: lenderId }, select: { nombre: true } })
    emitToUser(loan.borrowerId, SOCKET_EVENTS.LOAN_REJECTED, { loanId })
    pushLoanRejected(loan.borrowerId, lender?.nombre ?? 'Alguien')

    res.json({ loan: { ...updated, amount: Number(updated.amount), remainingAmount: Number(updated.remainingAmount) } })
  } catch (error) {
    console.error('[RejectLoan]', error)
    res.status(500).json({ error: 'Error al rechazar préstamo' })
  }
})

// ─── POST /loans/:id/recordar — quien prestó le recuerda el pago (1 vez al día) ─

router.post('/:id/recordar', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const loan = await prisma.loan.findFirst({
      where: { id: String(req.params.id), lenderId: userId, status: 'ACTIVE' },
      include: { lender: { select: { nombre: true } } },
    })
    if (!loan) { res.status(404).json({ error: 'Préstamo activo no encontrado' }); return }
    const tipo = `recordar-prestamo-${loan.id}`
    const reciente = await prisma.notification.findFirst({
      where: { userId: loan.borrowerId, event: SOCKET_EVENTS.AVISO, createdAt: { gte: new Date(Date.now() - 20 * 3600_000) }, data: { path: ['tipo'], equals: tipo } },
      select: { id: true },
    })
    if (reciente) { res.status(429).json({ error: 'Ya le recordaste hoy. Puedes volver a hacerlo mañana.' }); return }
    const falta = `$${Math.round(Number(loan.remainingAmount)).toLocaleString('es-CO')}`
    await avisar(loan.borrowerId, {
      title: `${loan.lender.nombre.split(' ')[0]} te recuerda un préstamo`,
      body: loan.descripcion ? `"${loan.descripcion}": faltan ${falta}.` : `Faltan ${falta}.`,
      url: `/social?tab=loans&id=${loan.id}`,
      tag: tipo,
      tipo,
    })
    res.json({ message: 'Recordatorio enviado' })
  } catch (error) {
    console.error('[LoanRecordar]', error)
    res.status(500).json({ error: 'Error al enviar el recordatorio' })
  }
})

// ─── POST /loans/cancel — Borrower cancela su propia solicitud pendiente ──────

router.post('/cancel', validate(respondLoanSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const { loanId } = req.body as { loanId: string }

    // Quien pidió cancela su solicitud; o quien registró un préstamo existente
    // lo retira mientras el otro no lo haya confirmado.
    const loan = await prisma.loan.findFirst({
      where: {
        id: loanId,
        OR: [
          { borrowerId: userId, status: 'PENDING_APPROVAL' },
          { creadoPorId: userId, sinDesembolso: true, status: { in: ['PENDING_APPROVAL', 'PENDING_BORROWER_CONFIRMATION'] } },
        ],
      },
    })
    if (!loan) {
      res.status(404).json({ error: 'Solicitud no encontrada o ya procesada' })
      return
    }

    const yo = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true } })
    const otroId = loan.lenderId === userId ? loan.borrowerId : loan.lenderId

    // Eliminar directamente (ya no tiene sentido mantenerla)
    await prisma.loan.delete({ where: { id: loanId } })

    emitToUser(otroId, SOCKET_EVENTS.LOAN_REJECTED, { loanId, cancelled: true })
    pushLoanCancelled(otroId, yo?.nombre ?? 'Alguien')

    res.json({ message: 'Solicitud cancelada' })
  } catch (error) {
    console.error('[CancelLoan]', error)
    res.status(500).json({ error: 'Error al cancelar solicitud' })
  }
})

// ─── POST /loans/payment ──────────────────────────────────────────────────────
// Borrower registra un abono
// Si la conexión es de tipo PARTNER, se auto-confirma (sin paso de pending)

router.post('/payment', validate(paymentSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const borrowerId = req.user!.userId
    const { loanId, monto, nota } = req.body as { loanId: string; monto: number; nota?: string }

    const loan = await prisma.loan.findFirst({
      where: { id: loanId, borrowerId, status: 'ACTIVE' },
      include: { lender: { select: { id: true, nombre: true } } },
    })
    if (!loan) {
      res.status(404).json({ error: 'Préstamo activo no encontrado' })
      return
    }

    if (monto > Number(loan.remainingAmount)) {
      res.status(400).json({ error: `El abono (${monto}) supera el saldo pendiente (${loan.remainingAmount})` })
      return
    }

    // Verificar si son PARTNER — auto-confirmar si lo son
    const partnerConnection = await prisma.connection.findFirst({
      where: {
        status: 'ACCEPTED',
        role: 'PARTNER',
        OR: [
          { requesterId: borrowerId, addresseeId: loan.lenderId },
          { requesterId: loan.lenderId, addresseeId: borrowerId },
        ],
      },
    })

    const isPartner = !!partnerConnection

    const borrower = await prisma.user.findUnique({
      where: { id: borrowerId },
      select: { nombre: true },
    })

    if (isPartner) {
      // Auto-confirmar: crear pago + descontar del remaining + mover el dinero
      // real entre las billeteras de borrower y lender, todo en una transacción
      const borrowerUser = await prisma.user.findUnique({ where: { id: borrowerId }, select: { cashBalance: true } })
      if (Number(borrowerUser?.cashBalance ?? 0) < monto) {
        res.status(400).json({ error: 'No tienes saldo suficiente para registrar este abono', disponible: Number(borrowerUser?.cashBalance ?? 0), requerido: monto })
        return
      }

      const newRemaining = Number(loan.remainingAmount) - monto
      const newLoanStatus = newRemaining <= 0 ? 'PAID' : 'ACTIVE'

      const [payment, updatedLoan] = await prisma.$transaction([
        prisma.loanPayment.create({
          data: { loanId, userId: borrowerId, monto, nota, status: 'CONFIRMED' },
        }),
        prisma.loan.update({
          where: { id: loanId },
          data: { remainingAmount: Math.max(0, newRemaining), status: newLoanStatus },
        }),
        prisma.user.update({
          where: { id: borrowerId },
          data: planPocketDeduction('libre', monto),
        }),
        prisma.user.update({
          where: { id: loan.lenderId },
          data: planPocketCredit('libre', monto),
        }),
      ])

      // Notificar al prestamista (ya confirmado)
      emitToUser(loan.lenderId, SOCKET_EVENTS.LOAN_PAYMENT_CONFIRMED, {
        paymentId: payment.id,
        loanId,
        monto,
        remainingAmount: Number(updatedLoan.remainingAmount),
        loanStatus: newLoanStatus,
        autoConfirmed: true,
        borrower: { id: borrowerId, nombre: borrower?.nombre },
      })
      pushLoanPayment(loan.lenderId, borrower?.nombre ?? 'Alguien', monto)

      res.status(201).json({
        payment: { ...payment, monto: Number(payment.monto) },
        autoConfirmed: true,
        loan: { ...updatedLoan, amount: Number(updatedLoan.amount), remainingAmount: Number(updatedLoan.remainingAmount) },
      })
    } else {
      // Flujo normal: queda en PENDING_CONFIRMATION
      const payment = await prisma.loanPayment.create({
        data: { loanId, userId: borrowerId, monto, nota, status: 'PENDING_CONFIRMATION' },
      })

      emitToUser(loan.lenderId, SOCKET_EVENTS.LOAN_PAYMENT, {
        paymentId: payment.id,
        loanId,
        monto,
        nota,
        borrower: { id: borrowerId, nombre: borrower?.nombre },
        remainingAmount: Number(loan.remainingAmount),
      })

      // Push notification al prestamista
      pushLoanPayment(loan.lenderId, borrower?.nombre ?? 'Alguien', monto)

      res.status(201).json({ payment: { ...payment, monto: Number(payment.monto) }, autoConfirmed: false })
    }
  } catch (error) {
    console.error('[LoanPayment]', error)
    res.status(500).json({ error: 'Error al registrar abono' })
  }
})

// ─── POST /loans/payment/confirm ─────────────────────────────────────────────
// Lender confirma el abono → se descuenta del remainingAmount

router.post('/payment/confirm', validate(confirmPaymentSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const lenderId = req.user!.userId
    const { paymentId } = req.body as { paymentId: string }

    const payment = await prisma.loanPayment.findFirst({
      where: { id: paymentId, status: 'PENDING_CONFIRMATION' },
      include: {
        loan: true,
      },
    })
    if (!payment) {
      res.status(404).json({ error: 'Pago no encontrado o ya procesado' })
      return
    }
    if (payment.loan.lenderId !== lenderId) {
      res.status(403).json({ error: 'No autorizado' })
      return
    }

    const borrowerUser = await prisma.user.findUnique({ where: { id: payment.userId }, select: { cashBalance: true } })
    if (Number(borrowerUser?.cashBalance ?? 0) < Number(payment.monto)) {
      res.status(400).json({ error: 'El prestatario ya no tiene saldo suficiente para confirmar este abono' })
      return
    }

    const newRemaining = Number(payment.loan.remainingAmount) - Number(payment.monto)
    const newLoanStatus = newRemaining <= 0 ? 'PAID' : 'ACTIVE'

    const [confirmedPayment, updatedLoan] = await prisma.$transaction([
      prisma.loanPayment.update({
        where: { id: paymentId },
        data: { status: 'CONFIRMED' },
      }),
      prisma.loan.update({
        where: { id: payment.loanId },
        data: {
          remainingAmount: Math.max(0, newRemaining),
          status: newLoanStatus,
        },
      }),
      prisma.user.update({
        where: { id: payment.userId },
        data: planPocketDeduction('libre', Number(payment.monto)),
      }),
      prisma.user.update({
        where: { id: lenderId },
        data: planPocketCredit('libre', Number(payment.monto)),
      }),
    ])

    emitToUser(payment.userId, SOCKET_EVENTS.LOAN_PAYMENT_CONFIRMED, {
      paymentId,
      loanId:          payment.loanId,
      monto:           Number(payment.monto),
      remainingAmount: Number(updatedLoan.remainingAmount),
      loanStatus:      newLoanStatus,
    })
    pushLoanPaymentStatus(payment.userId, 'confirmado', Number(payment.monto))

    res.json({
      payment:         { ...confirmedPayment, monto: Number(confirmedPayment.monto) },
      loan:            { ...updatedLoan, amount: Number(updatedLoan.amount), remainingAmount: Number(updatedLoan.remainingAmount) },
    })
  } catch (error) {
    console.error('[ConfirmPayment]', error)
    res.status(500).json({ error: 'Error al confirmar pago' })
  }
})

// ─── POST /loans/payment/reject ───────────────────────────────────────────────
// Lender rechaza el abono (ej: no llegó el dinero)

router.post('/payment/reject', validate(confirmPaymentSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const lenderId = req.user!.userId
    const { paymentId } = req.body as { paymentId: string }

    const payment = await prisma.loanPayment.findFirst({
      where: { id: paymentId, status: 'PENDING_CONFIRMATION' },
      include: { loan: true },
    })
    if (!payment || payment.loan.lenderId !== lenderId) {
      res.status(404).json({ error: 'Pago no encontrado o no autorizado' })
      return
    }

    const rejected = await prisma.loanPayment.update({
      where: { id: paymentId },
      data: { status: 'REJECTED' },
    })

    emitToUser(payment.userId, SOCKET_EVENTS.LOAN_PAYMENT_REJECTED, {
      paymentId,
      loanId: payment.loanId,
    })
    pushLoanPaymentStatus(payment.userId, 'rechazado', Number(rejected.monto))

    res.json({ payment: { ...rejected, monto: Number(rejected.monto) } })
  } catch (error) {
    console.error('[RejectPayment]', error)
    res.status(500).json({ error: 'Error al rechazar pago' })
  }
})

export default router
