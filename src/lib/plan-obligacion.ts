/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — El plan de Kiri como gasto fijo de la persona
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Al suscribirse, su plan queda en Obligaciones con el día en que se paga y lo
 * que se paga ese día (el primer mes puede tener precio de bienvenida). Lo anota
 * el servidor, no la app, para que esté aunque la persona no la abra:
 *
 *  - Web (contrato y factura en FactoNet): se paga el 1 del mes siguiente. Nace
 *    PENDIENTE; la factura emitida corrige valor y fecha, y al confirmarse el
 *    pago la cuota queda resuelta.
 *  - Tienda del celular: ya se cobró, así que este mes nace pagado, y el próximo
 *    pago es el día en que renueva. Cada renovación deja su mes pagado.
 *
 * Es UN gasto fijo por persona (origen = 'plan_kiri'): cambiar de plan lo
 * actualiza sin tocar lo que ya se pagó. Kiri nunca descuenta la billetera por
 * su cuenta al confirmar una factura: solo marca la cuota como pagada.
 */
import type { FixedExpense, Prisma } from '@prisma/client'
import { prisma } from '../config/database.js'
import { env } from '../config/env.js'
import { estadoDelPeriodo, fechaDeCobro, leerCuotas, type CuotasPorPeriodo } from './cuota-periodo.js'
import { cuotaDelFijo, fixedPeriodo, fixedPeriodosRevisables, fixedProximos } from './fixed-expense-payments.js'
import { cargarPagosFijos } from './fixed-view.js'
import { NOMBRE_PLAN, resolverPlan, tierDeNombre, type Tier } from './planes.js'

export const ORIGEN_PLAN = 'plan_kiri'
/** Authoriza pone el vencimiento de la factura 7 días después del día de pago (los días de gracia). */
const DIAS_GRACIA = 7
/** Si el catálogo de Authoriza no responde (seeds/kiri-plan-matrix.ts) */
const PRECIO_LISTA: Record<Tier, { mes: number; anio: number }> = { FREE: { mes: 6900, anio: 69000 }, PLUS: { mes: 14900, anio: 139000 }, PRO: { mes: 24900, anio: 229000 } }

/** Precio mensual y anual del plan según el catálogo de Authoriza. */
export async function preciosDelPlan(tier: Tier): Promise<{ mes: number; anio: number }> {
  try {
    const r = await fetch(`${env.AUTHORIZA_API_URL}/api/packages/landing?application=Kiri`, { signal: AbortSignal.timeout(5000) })
    const lista = r.ok ? await r.json() as { name?: string; displayName?: string; price?: number; annualPrice?: number }[] : []
    const p = Array.isArray(lista) ? lista.find(x => Number(x.price) > 0 && tierDeNombre(x.name || x.displayName) === tier) : null
    if (p) return { mes: Number(p.price), anio: Number(p.annualPrice) || PRECIO_LISTA[tier].anio }
  } catch { /* se usa la lista */ }
  return PRECIO_LISTA[tier]
}

/** Día en que se paga la primera factura de un contrato que empieza hoy: el 1 del mes siguiente. */
export const primerDiaDePago = (now = new Date()) => new Date(now.getFullYear(), now.getMonth() + 1, 1)

/** Día de pago de una factura: su vencimiento menos los días de gracia. */
export function diaDePagoDeFactura(vence: string | null | undefined, now = new Date()): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(vence ?? '')
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - DIAS_GRACIA) : primerDiaDePago(now)
}

/**
 * Lo que valdrá la primera factura mensual: Authoriza cobra los días del mes desde
 * que empieza el contrato y le resta el descuento de bienvenida (invoice-generator.service.ts).
 * Es un estimado: la factura emitida manda.
 */
export function valorPrimeraFactura(mensual: number, descuentoPct: number, now = new Date()): number {
  const dias = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  return Math.round(mensual * (dias - now.getDate() + 1) / dias * (1 - descuentoPct / 100))
}

export interface PlanPorPagar {
  tier: Tier
  anual?: boolean
  /** Lo que vale siempre (sin el precio de bienvenida); sin él se conserva el que tenía */
  monto?: number
  /** Día en que se paga esta cuota */
  fecha: Date
  /** Lo que se paga ese día, si es distinto (primer mes, descuento por invitar) */
  esteCobro?: number
  /** Ya se cobró: la cuota de esa fecha nace pagada y se vuelve a pagar el día `diaSiguiente` */
  pagado?: boolean
  diaSiguiente?: number
  /** No tocar nada si ya está anotado este mismo plan */
  soloSiFalta?: boolean
}

const iso = (f: Date) => `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`

const buscar = async (tx: Prisma.TransactionClient, userId: string): Promise<FixedExpense | null> =>
  await tx.fixedExpense.findFirst({ where: { userId, origen: ORIGEN_PLAN }, orderBy: { createdAt: 'desc' } })

/** Anota o actualiza el gasto fijo del plan. Una sola fila aunque lleguen dos avisos a la vez. */
export async function anotarPlan(userId: string, p: PlanPorPagar, now = new Date()): Promise<string> {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'plan-kiri:' + userId}))`
    const antes = await buscar(tx, userId)
    const nombre = `Kiri Finance ${NOMBRE_PLAN[p.tier]}`
    const vigente = !!antes && Number(antes.monto) > 0
    if (p.soloSiFalta && vigente && antes.nombre === nombre) return antes.id

    const frecuencia = (p.anual ?? (vigente && antes.frecuencia === 'anual')) ? 'anual' : 'mensual'
    const monto = p.monto ?? (vigente ? Number(antes.monto) : p.esteCobro ?? 0)
    // Una anual guarda la fecha completa: se cobra un solo mes del año
    const fechaCorte = frecuencia === 'anual' ? iso(p.fecha) : String(p.diaSiguiente ?? p.fecha.getDate())
    const horario = { frecuencia, fechaCorte }
    const actual = fixedPeriodo(horario, now), periodo = fixedPeriodo(horario, p.fecha)
    const sigue = vigente && antes.frecuencia === frecuencia

    // Lo de antes de este cobro se queda con el valor que tenía
    const cuotas: CuotasPorPeriodo = sigue ? { ...leerCuotas(antes.cuotasPorPeriodo) } : {}
    if (sigue) for (const x of [...fixedPeriodosRevisables(antes, now), actual]) if (x < periodo && cuotas[x] === undefined) cuotas[x] = cuotaDelFijo(antes, x)
    delete cuotas[periodo]
    if (p.esteCobro !== undefined && p.esteCobro !== monto) cuotas[periodo] = p.esteCobro

    const desdeAntes = sigue ? antes.activoDesdePeriodo : undefined
    const activoDesdePeriodo = sigue ? (desdeAntes && desdeAntes > periodo ? periodo : desdeAntes ?? null) : periodo
    const data = { nombre, monto, frecuencia, fechaCorte, activoDesdePeriodo, cuotasPorPeriodo: cuotas }
    const fijo = antes
      ? await tx.fixedExpense.update({ where: { id: antes.id }, data })
      : await tx.fixedExpense.create({ data: { ...data, userId, origen: ORIGEN_PLAN, categoria: 'suscripciones', renovacionAuto: true } })

    if (p.pagado) {
      const pagos = await tx.fixedExpensePayment.findMany({ where: { fixedExpenseId: fijo.id, periodo } })
      const cuota = cuotaDelFijo(fijo, periodo)
      const puesto = pagos.reduce((s, x) => s + Number(x.montoPagado), 0)
      if (!pagos.some(x => x.esMarcador) && puesto < cuota) await tx.fixedExpensePayment.create({ data: { fixedExpenseId: fijo.id, periodo, montoPagado: cuota - puesto, esMarcador: true } })
    }
    return fijo.id
  })
}

/** Terminó la suscripción: no se vuelve a cobrar. Se borra, o queda en $0 si tiene pagos que son historia de la billetera. */
export async function terminarPlan(userId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'plan-kiri:' + userId}))`
    const fijo = await buscar(tx, userId)
    if (!fijo || Number(fijo.monto) === 0) return
    if (!(await tx.fixedExpensePayment.count({ where: { fixedExpenseId: fijo.id, esMarcador: false } }))) { await tx.fixedExpense.delete({ where: { id: fijo.id } }); return }
    const actual = fixedPeriodo(fijo, now)
    const cuotas = Object.fromEntries(Object.entries(leerCuotas(fijo.cuotasPorPeriodo)).filter(([p]) => p < actual))
    for (const p of fixedPeriodosRevisables(fijo, now)) cuotas[p] ??= cuotaDelFijo(fijo, p)
    await tx.fixedExpense.update({ where: { id: fijo.id }, data: { monto: 0, pagoAutomatico: false, cuotasPorPeriodo: cuotas } })
  })
}

/** El próximo cobro del plan, como se ve en Obligaciones (null si no tiene). */
export async function proximoCobroDelPlan(userId: string): Promise<{ monto: number; fecha: string; despues: number; anual: boolean; parcial: boolean } | null> {
  const fijo = await buscar(prisma, userId)
  if (!fijo || Number(fijo.monto) === 0) return null
  const pagos = (await cargarPagosFijos([fijo])).get(fijo.id) ?? []
  // El primer periodo que falta por pagar, desde que empieza
  for (const periodo of [fixedPeriodo(fijo), ...fixedProximos(fijo)]) {
    if (fijo.activoDesdePeriodo && periodo < fijo.activoDesdePeriodo) continue
    const { falta } = estadoDelPeriodo(pagos, periodo, cuotaDelFijo(fijo, periodo))
    if (falta > 0) return { monto: falta, despues: Number(fijo.monto), anual: fijo.frecuencia === 'anual',
      // La primera factura web cobra solo lo que queda del mes en que se suscribió
      parcial: fijo.frecuencia !== 'anual' && falta < Number(fijo.monto) && periodo === fijo.activoDesdePeriodo,
      fecha: iso(fechaDeCobro({ frecuencia: fijo.frecuencia, dias: fijo.fechaCorte }, periodo)) }
  }
  return null
}

/** Cron: quita de Obligaciones los planes de quien ya no tiene plan ni debe una factura (contrato cancelado). */
export async function quitarPlanesTerminados(now = new Date(), soloUsuarios?: string[]): Promise<number> {
  const fijos = await prisma.fixedExpense.findMany({
    where: { origen: ORIGEN_PLAN, monto: { gt: 0 }, updatedAt: { lt: new Date(now.getTime() - 3 * 86_400_000) }, ...(soloUsuarios ? { userId: { in: soloUsuarios } } : {}) },
    select: { userId: true, user: { select: { facturaPendiente: true } } },
  })
  let n = 0
  for (const f of fijos) {
    if (f.user.facturaPendiente) continue
    const plan = await resolverPlan(f.userId)
    if (plan.acceso === 'pago' || plan.fuente === 'sin_conexion') continue
    await terminarPlan(f.userId, now); n++
  }
  return n
}
