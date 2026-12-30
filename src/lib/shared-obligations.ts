/**
 * Kiri Finance — Obligaciones compartidas (Social > Obligaciones)
 *
 * Una deuda o un gasto fijo de un dueño (quien le paga al banco o al
 * arrendador) se reparte en porcentajes entre amigos, en familia o en pareja
 * (ver lib/grupos.ts). En cada
 * periodo de la obligación, a cada miembro le toca su % de la cuota; los
 * demás le pasan su parte al dueño (SharedObligationPago, con el mismo string
 * de periodo que usan DebtPayment / FixedExpensePayment).
 */
import type { TipoGrupo } from '@prisma/client'
import { prisma } from '../config/database.js'
import { validarGrupo } from './grupos.js'
import { cargarContextoDeudas, serializarDeuda } from './debt-view.js'
import { cargarPagosFijos, serializarFijo } from './fixed-view.js'
import { parseDiasPago } from './period.js'
import type { Prisma } from '@prisma/client'

export const INCLUDE_OBLIGACION = {
  owner: { select: { id: true, nombre: true, avatarUrl: true } },
  debt: true,
  fixedExpense: true,
  members: { include: { user: { select: { id: true, nombre: true, avatarUrl: true } } }, orderBy: { createdAt: 'asc' as const } },
  pagos: { include: { user: { select: { id: true, nombre: true } } }, orderBy: { createdAt: 'desc' as const } },
}

type ObligacionCompleta = NonNullable<Awaited<ReturnType<typeof cargarObligacion>>>

export function cargarObligacion(id: string) {
  return prisma.sharedObligation.findUnique({ where: { id }, include: INCLUDE_OBLIGACION })
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Día en que se paga la obligación dentro de su periodo ("2026-12" o
 * "2026-12-Q2") → "YYYY-MM-DD". Semanal/anual o sin día → null.
 */
export function fechaDelPeriodo(periodo: string, dias: number[]): string | null {
  const m = /^(\d{4})-(\d{2})(?:-Q([12]))?$/.exec(periodo)
  if (!m || dias.length === 0) return null
  const y = Number(m[1]), mes = Number(m[2])
  const orden = [...dias].sort((a, b) => a - b)
  const dia = m[3] === '2' ? (orden[1] ?? orden[0]) : orden[0]
  const ultimo = new Date(y, mes, 0).getDate()
  return `${y}-${pad(mes)}-${pad(Math.min(dia, ultimo))}`
}

/** Lo que hay que pagar en el periodo actual, cuándo, y si el dueño ya lo pagó: igual que en Obligaciones. */
export async function cuotaActual(o: Pick<ObligacionCompleta, 'debt' | 'fixedExpense'>) {
  if (o.debt) {
    const d = o.debt
    const v = serializarDeuda(d, await cargarContextoDeudas([d]))
    return {
      tipo: 'deuda' as const, nombre: d.nombre, periodo: v.periodoActual,
      cuota: d.estado === 'saldada' && !v.montoPagadoEstePeriodo ? 0 : v.cuotaPeriodo,
      pagada: d.estado === 'saldada' || v.pagadoEstePeriodo,
      frecuencia: d.frecuenciaPago === 'quincenal' ? 'quincenal' : 'mensual',
      fecha: fechaDelPeriodo(v.periodoActual, parseDiasPago(d.diasPago)),
      saldo: v.saldoRestante as number | null, total: v.montoTotal as number | null,
    }
  }
  const f = o.fixedExpense!
  const v = serializarFijo(f, (await cargarPagosFijos([f])).get(f.id) ?? [])
  return {
    tipo: 'gasto_fijo' as const, nombre: f.nombre, periodo: v.periodoActual,
    cuota: v.cuotaPeriodo, pagada: v.pagadoEstePeriodo,
    frecuencia: f.frecuencia,
    fecha: fechaDelPeriodo(v.periodoActual, parseDiasPago(f.fechaCorte)),
    saldo: null as number | null, total: null as number | null,
  }
}

/** Al cambiar las fechas de una obligación compartida, lo que cada uno ya aportó pasa a la cuota nueva. */
export async function moverAportes(tx: Prisma.TransactionClient, de: { debtId: string } | { fixedExpenseId: string }, destinos: Record<string, string>) {
  const pagos = Object.keys(destinos).length === 0 ? [] : await tx.sharedObligationPago.findMany({ where: { obligation: de, periodo: { in: Object.keys(destinos) } }, select: { id: true, periodo: true } })
  for (const p of pagos) if (destinos[p.periodo] !== p.periodo) await tx.sharedObligationPago.update({ where: { id: p.id }, data: { periodo: destinos[p.periodo] } })
}

const redondear = (n: number) => Math.round(n)

/** Estado completo de la obligación visto por `userId`. */
export async function serializarObligacion(o: ObligacionCompleta, userId: string) {
  const c = await cuotaActual(o)
  // ¿El dueño ya le pagó al banco este periodo?
  const itemPagado = c.pagada

  const delPeriodo = o.pagos.filter(p => p.periodo === c.periodo)
  const miembros = o.members.map(m => {
    const pct = Number(m.porcentaje)
    const parte = redondear((c.cuota * pct) / 100)
    const esDueno = m.userId === o.ownerId
    const pagado = delPeriodo.filter(p => p.userId === m.userId && p.status === 'CONFIRMADO').reduce((a, p) => a + Number(p.monto), 0)
    const porConfirmar = delPeriodo.filter(p => p.userId === m.userId && p.status === 'PENDIENTE').reduce((a, p) => a + Number(p.monto), 0)
    return {
      userId: m.userId, nombre: m.user.nombre, avatarUrl: m.user.avatarUrl,
      porcentaje: pct, parte, esDueno,
      // El dueño pone su parte cuando le paga al banco
      pagado: esDueno ? (itemPagado ? parte : 0) : redondear(pagado),
      porConfirmar: esDueno ? 0 : redondear(porConfirmar),
      falta: esDueno ? (itemPagado ? 0 : parte) : Math.max(0, parte - redondear(pagado) - redondear(porConfirmar)),
    }
  })
  const yo = miembros.find(m => m.userId === userId)
  const roles = await rolesConDueno(o.ownerId, o.members.map(m => m.userId))
  const otros = o.members.filter(m => m.userId !== o.ownerId)
  const esPareja = otros.length === 1 && roles.get(otros[0].userId) === 'PARTNER'

  return {
    id: o.id,
    tipo: c.tipo,
    itemId: o.debtId ?? o.fixedExpenseId,
    nombre: c.nombre,
    dueno: o.owner,
    soyDueno: o.ownerId === userId,
    rol: esPareja ? 'PARTNER' : 'FAMILY',
    tipoGrupo: o.tipoGrupo,
    // Con la pareja del dueño los abonos se confirman solos
    meConfirmaSolo: o.ownerId !== userId && roles.get(userId) === 'PARTNER',
    periodo: c.periodo,
    frecuencia: c.frecuencia,
    fechaVence: c.fecha,
    cuota: redondear(c.cuota),
    saldo: c.saldo,
    total: c.total,
    itemPagado,
    miembros,
    miParte: yo?.parte ?? 0,
    miFalta: yo?.falta ?? 0,
    miPorConfirmar: yo?.porConfirmar ?? 0,
    // Los abonos que el dueño tiene que confirmar
    porConfirmar: o.ownerId === userId
      ? o.pagos.filter(p => p.status === 'PENDIENTE').map(p => ({ id: p.id, userId: p.userId, nombre: p.user.nombre, monto: Number(p.monto), periodo: p.periodo, nota: p.nota, createdAt: p.createdAt }))
      : [],
    createdAt: o.createdAt,
  }
}

/** Rol de la conexión (aceptada) entre el dueño y cada persona. */
export async function rolesConDueno(ownerId: string, userIds: string[]): Promise<Map<string, string>> {
  const otros = userIds.filter(id => id !== ownerId)
  const conns = otros.length === 0 ? [] : await prisma.connection.findMany({
    where: {
      status: 'ACCEPTED',
      OR: [
        { requesterId: ownerId, addresseeId: { in: otros } },
        { addresseeId: ownerId, requesterId: { in: otros } },
      ],
    },
    select: { requesterId: true, addresseeId: true, role: true },
  })
  const m = new Map<string, string>()
  for (const c of conns) m.set(c.requesterId === ownerId ? c.addresseeId : c.requesterId, c.role)
  return m
}

/**
 * Reglas del reparto: el dueño siempre está; los demás caben en el tipo de
 * grupo escogido (amigos / familia / pareja); los porcentajes suman 100.
 */
export async function validarMiembros(ownerId: string, miembros: { userId: string; porcentaje: number }[], tipo: TipoGrupo): Promise<string | null> {
  const ids = miembros.map(m => m.userId)
  if (new Set(ids).size !== ids.length) return 'Hay una persona repetida'
  if (!ids.includes(ownerId)) return 'Tú también tienes que estar en el reparto'
  if (ids.length < 2) return 'Escoge al menos una persona con quien compartirla'
  if (ids.length > 8) return 'Máximo 8 personas'
  const suma = miembros.reduce((a, m) => a + m.porcentaje, 0)
  if (Math.abs(suma - 100) > 0.05) return 'Los porcentajes tienen que sumar 100%'
  if (miembros.some(m => m.porcentaje < 0)) return 'Porcentaje inválido'
  return validarGrupo(ownerId, tipo, ids)
}
