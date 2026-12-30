/**
 * Plata que llega y es de alguien que le debía al usuario.
 *
 * Con el nombre que trae la transferencia se busca entre las personas a las que
 * les prestó: las de "Me deben" (no usan Kiri) y las de Social. Es solo la
 * propuesta: el usuario confirma, y ahí se le baja a lo que esa persona debe y
 * la plata entra a la billetera. No es un ingreso nuevo.
 *
 * También recuerda: si la vez pasada dijo que "CARLOS A RUIZ" era "El flaco",
 * la próxima se sugiere solo. Y si ese pago ya lo había anotado a mano, lo dice
 * para no contarlo dos veces.
 */
import type { Loan, Prisma } from '@prisma/client'
import { prisma } from '../../config/database.js'
import { normalizarTexto } from '../categorias.js'
import { avisar } from '../push.js'
import { emitToUser, SOCKET_EVENTS } from '../socket.js'
import { planPocketCredit, planPocketDeduction } from '../wallet.js'
import { comercioDesconocido } from './comercios.js'

const DIA = 864e5
/** Un abono anotado a mano unos días antes o después es el mismo pago */
const DIAS_YA_ANOTADO = 5

export interface Deudor {
  /** "social:<userId>" o "externo:<nombre>" */
  clave: string
  persona: string
  origen: 'social' | 'externo'
  /** Todo lo que debe, sumando sus préstamos */
  saldo: number
  /** Lo que debe en cada préstamo, para reconocer un pago exacto */
  saldos: number[]
}
interface AbonoPrevio { id: string; clave: string; persona: string; monto: number; fecha: Date }
export interface ContextoPrestamos { deudores: Deudor[]; previos: AbonoPrevio[]; aprendido: Map<string, string> }

const r2 = (n: number) => Math.round(n * 100) / 100
const plano = (t: string) => normalizarTexto(t).replace(/[^a-z0-9*]+/g, ' ').trim()
const claveExterna = (persona: string) => `externo:${plano(persona)}`
const claveSocial = (userId: string) => `social:${userId}`

// ─── El nombre ──────────────────────────────────────────────────────────────

/** Lo que acompaña al nombre al anotarlo ("Carlos, mi primo", "Doña Rosa de la tienda") */
const RELLENO = new Set(('mi mis el la los las lo de del y don dona sr sra senor senora primo prima tio tia hermano hermana amigo amiga vecino vecina novio novia esposo esposa mama papa '
  + 'cunado cunada suegro suegra jefe jefa companero companera trabajo oficina tienda casa barrio universidad colegio socio socia gym cc nit cel').split(' '))

/** Las palabras de un nombre. Un "***" al final dice que venía recortado. */
function partes(nombre: string, persona = false): { t: string; corta: boolean }[] {
  return plano(nombre).split(' ').map(p => ({ t: p.replace(/\*/g, ''), corta: p.includes('*') }))
    .filter(p => p.t.length >= 3 && !/\d/.test(p.t) && !(persona && RELLENO.has(p.t)))
}
/** "ALF***" es Alfredo, "Caro" es Carolina */
const misma = (a: { t: string; corta: boolean }, b: { t: string; corta: boolean }) =>
  a.t === b.t || (a.t.length >= 3 && b.t.length >= 3 && (a.t.startsWith(b.t) || b.t.startsWith(a.t)) && (a.corta || b.corta || Math.min(a.t.length, b.t.length) >= 4))

/** 0 = no es esa persona · 1 = solo coincide el nombre · 2 o más = nombre y apellido */
export function parecido(persona: string, quienEnvia: string): number {
  const p = partes(persona, true), q = partes(quienEnvia)
  if (!p.length || !q.length) return 0
  const libres = [...q]
  const coinciden = p.map(x => { const i = libres.findIndex(y => misma(x, y)); if (i < 0) return false; libres.splice(i, 1); return true })
  const n = coinciden.filter(Boolean).length
  if (!n) return 0
  // "Juan Carlos Pérez" no es "Juan Carlos Gómez": tiene que estar el apellido, o el nombre corto completo
  if (n === Math.min(p.length, q.length)) {
    // Con un solo nombre anotado ("Laura") tiene que ser un nombre, no el segundo apellido de otro
    return p.length === 1 && q.findIndex(y => misma(p[0], y)) > 1 ? 0 : n
  }
  return n >= 2 && coinciden[0] && coinciden[p.length - 1] ? n : 0
}

// ─── ¿Quién pagó? ───────────────────────────────────────────────────────────

export interface MovParaPrestamo { tipo: string; comercio: string; monto: number; fecha: Date; texto: string }
export interface PagoDePrestamo {
  clave: string
  persona: string
  /** Ese pago ya lo había anotado: solo hay que quitar el movimiento */
  yaAnotadoId: string | null
}

/** De quién llegó. Si el nombre no salió claro, se busca a cada persona (nombre y apellido) en la alerta */
const nombreEnTexto = (persona: string, texto: string) => {
  const p = partes(persona, true)
  const t = ` ${plano(texto)} `
  return p.length >= 2 && p.every(x => t.includes(` ${x.t} `)) ? p.length : 0
}

export function elegirDeudor(m: MovParaPrestamo, c: ContextoPrestamos): PagoDePrestamo | null {
  if (m.tipo !== 'ingreso' || /\b(?:nomina|salario|sueldo)\b/.test(plano(m.texto))) return null
  const sinNombre = comercioDesconocido(m.comercio)
  const antes = sinNombre ? undefined : c.aprendido.get(plano(m.comercio))
  const puntaje = (clave: string, persona: string) => clave === antes ? 100 : sinNombre ? nombreEnTexto(persona, m.texto) : parecido(persona, m.comercio)

  // ¿Ya lo anotó a mano? Misma persona, mismo monto y pocos días
  const ya = c.previos.filter(a => Math.abs(a.monto - m.monto) < 1 && Math.abs(a.fecha.getTime() - m.fecha.getTime()) <= DIAS_YA_ANOTADO * DIA)
    .map(a => ({ a, n: puntaje(a.clave, a.persona) })).filter(x => x.n > 0).sort((x, y) => y.n - x.n)[0]
  if (ya) return { clave: ya.a.clave, persona: ya.a.persona, yaAnotadoId: ya.a.id }

  const posibles = c.deudores.map(d => ({ d, n: puntaje(d.clave, d.persona), exacto: [d.saldo, ...d.saldos].some(s => Math.abs(s - m.monto) < 1) })).filter(x => x.n > 0)
  if (!posibles.length) return null
  const mejor = Math.max(...posibles.map(x => x.n))
  let finalistas = posibles.filter(x => x.n === mejor)
  // Dos "Laura": la que debe justo eso
  if (finalistas.length > 1 && finalistas.some(x => x.exacto)) finalistas = finalistas.filter(x => x.exacto)
  // La misma persona anotada en los dos lados no es duda; dos personas distintas sí
  if (finalistas.length > 1 && new Set(finalistas.map(x => plano(x.d.persona))).size > 1) return null
  return { clave: finalistas[0].d.clave, persona: finalistas[0].d.persona, yaAnotadoId: null }
}

// ─── Lo que le deben ────────────────────────────────────────────────────────

export async function contextoPrestamos(userId: string): Promise<ContextoPrestamos> {
  const desde = new Date(Date.now() - 60 * DIA)
  const [externos, sociales, abonosExt, abonosSoc, resueltos] = await Promise.all([
    prisma.externalLoan.findMany({ where: { userId, estado: 'activo' }, select: { persona: true, saldoPendiente: true } }),
    prisma.loan.findMany({ where: { lenderId: userId, status: 'ACTIVE' }, select: { borrowerId: true, remainingAmount: true, borrower: { select: { nombre: true } } } }),
    prisma.externalLoanPayment.findMany({ where: { loan: { userId }, entraABilletera: true, createdAt: { gte: desde } }, select: { id: true, monto: true, createdAt: true, loan: { select: { persona: true } } } }),
    prisma.loanPayment.findMany({ where: { loan: { lenderId: userId }, status: 'CONFIRMED', createdAt: { gte: desde } }, select: { id: true, monto: true, createdAt: true, loan: { select: { borrowerId: true, borrower: { select: { nombre: true } } } } } }),
    prisma.movimientoBanco.findMany({ where: { userId, tipo: 'ingreso', estado: 'registrado', registroId: { not: null } }, orderBy: { resueltoEn: 'desc' }, take: 300, select: { comercio: true, registroId: true } }),
  ])

  const mapa = new Map<string, Deudor>()
  const sumar = (clave: string, persona: string, origen: Deudor['origen'], saldo: number) => {
    if (saldo <= 0) return
    const d = mapa.get(clave)
    if (d) { d.saldo = r2(d.saldo + saldo); d.saldos.push(saldo) } else mapa.set(clave, { clave, persona, origen, saldo, saldos: [saldo] })
  }
  for (const l of sociales) sumar(claveSocial(l.borrowerId), l.borrower.nombre, 'social', Number(l.remainingAmount))
  for (const l of externos) sumar(claveExterna(l.persona), l.persona, 'externo', Number(l.saldoPendiente))

  const enlazados = new Set(resueltos.map(m => m.registroId!))
  const previos: AbonoPrevio[] = [
    ...abonosExt.map(a => ({ id: a.id, clave: claveExterna(a.loan.persona), persona: a.loan.persona, monto: Number(a.monto), fecha: a.createdAt })),
    ...abonosSoc.map(a => ({ id: a.id, clave: claveSocial(a.loan.borrowerId), persona: a.loan.borrower.nombre, monto: Number(a.monto), fecha: a.createdAt })),
  ]
  // El nombre que trajo el banco → la persona que el usuario eligió esa vez
  const aprendido = new Map<string, string>()
  if (resueltos.length) {
    const ids = [...enlazados]
    const [ext, soc] = await Promise.all([
      prisma.externalLoanPayment.findMany({ where: { id: { in: ids } }, select: { id: true, loan: { select: { persona: true } } } }),
      prisma.loanPayment.findMany({ where: { id: { in: ids } }, select: { id: true, loan: { select: { borrowerId: true } } } }),
    ])
    const claveDe = new Map([...ext.map(a => [a.id, claveExterna(a.loan.persona)] as const), ...soc.map(a => [a.id, claveSocial(a.loan.borrowerId)] as const)])
    for (const m of resueltos) {
      const clave = claveDe.get(m.registroId!), nombre = plano(m.comercio)
      if (clave && !comercioDesconocido(m.comercio) && !aprendido.has(nombre)) aprendido.set(nombre, clave)
    }
  }
  return { deudores: [...mapa.values()].sort((a, b) => b.saldo - a.saldo), previos: previos.filter(p => !enlazados.has(p.id)), aprendido }
}

// ─── Anotar el pago ─────────────────────────────────────────────────────────

export class ErrorAbono extends Error { constructor(message: string, readonly status: number) { super(message) } }

const fmt = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`

/**
 * Baja lo que debe esa persona, préstamo por préstamo (primero el que cuadra
 * exacto y luego el más viejo), y mete la plata a la billetera. Si mandó más de
 * lo que debía, lo que sobra queda como ingreso extra.
 */
export async function abonarDesdeMovimiento(userId: string, movId: string, clave: string, fecha: Date): Promise<{ abonado: number; sobra: number; restante: number; persona: string }> {
  const social = clave.startsWith('social:') ? clave.slice(7) : null
  const avisos: (() => void)[] = []
  const r = await prisma.$transaction(async tx => {
    const mov = await tx.movimientoBanco.findFirst({ where: { id: movId, userId, tipo: 'ingreso' } })
    // Se aparta primero: dos toques seguidos no abonan dos veces
    const tomado = mov ? await tx.movimientoBanco.updateMany({ where: { id: mov.id, estado: 'pendiente' }, data: { estado: 'registrado', resueltoEn: new Date(), noTraspaso: true } }) : { count: 0 }
    if (!mov || !tomado.count) throw new ErrorAbono('Movimiento no encontrado', 404)
    let queda = Number(mov.monto), restante = 0, primero: string | null = null, persona = ''
    const cuadra = (s: number) => Number(Math.abs(s - Number(mov.monto)) < 1)

    if (social) {
      const loans = (await tx.loan.findMany({ where: { lenderId: userId, borrowerId: social, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, include: { borrower: { select: { nombre: true } }, lender: { select: { nombre: true } } } }))
        .sort((a, b) => cuadra(Number(b.remainingAmount)) - cuadra(Number(a.remainingAmount)))
      if (!loans.length) throw new ErrorAbono('Préstamo activo no encontrado', 404)
      persona = loans[0].borrower.nombre
      for (const l of loans) {
        const saldo = Number(l.remainingAmount), monto = r2(Math.min(queda, saldo))
        if (monto <= 0) { restante += saldo; continue }
        const id = await abonarSocial(tx, l, monto, fecha)
        primero ??= id; queda = r2(queda - monto); restante = r2(restante + saldo - monto)
        avisos.push(() => emitToUser(social, SOCKET_EVENTS.LOAN_PAYMENT_CONFIRMED, { paymentId: id, loanId: l.id, monto, remainingAmount: r2(saldo - monto), loanStatus: saldo - monto <= 0 ? 'PAID' : 'ACTIVE' }))
      }
      const quien = loans[0].lender.nombre.split(' ')[0], total = r2(Number(mov.monto) - queda), falta = restante
      avisos.push(() => { avisar(social, {
        title: `${quien} recibió tu pago de ${fmt(total)}`, body: falta > 0 ? `Ahora le debes ${fmt(falta)}.` : 'Quedaste a paz y salvo.',
        url: '/social?tab=loans', tag: `loan-recibido-${movId}`, tipo: 'prestamo',
      }).catch(() => {}) })
    } else {
      const loans = (await tx.externalLoan.findMany({ where: { userId, estado: 'activo' }, orderBy: { createdAt: 'asc' } }))
        .filter(l => claveExterna(l.persona) === clave).sort((a, b) => cuadra(Number(b.saldoPendiente)) - cuadra(Number(a.saldoPendiente)))
      if (!loans.length) throw new ErrorAbono('Préstamo activo no encontrado', 404)
      persona = loans[0].persona
      for (const l of loans) {
        const saldo = Number(l.saldoPendiente), monto = r2(Math.min(queda, saldo))
        if (monto <= 0) { restante += saldo; continue }
        const nuevo = r2(saldo - monto)
        const p = await tx.externalLoanPayment.create({ data: { loanId: l.id, monto, entraABilletera: true, createdAt: fecha } })
        const n = await tx.externalLoan.updateMany({ where: { id: l.id, saldoPendiente: l.saldoPendiente }, data: { saldoPendiente: nuevo, ...(nuevo <= 0 ? { estado: 'pagado', cerradoEn: new Date() } : {}) } })
        if (!n.count) throw new ErrorAbono('Ese préstamo acaba de cambiar. Intenta otra vez.', 409)
        primero ??= p.id; queda = r2(queda - monto); restante = r2(restante + nuevo)
      }
    }
    const abonado = r2(Number(mov.monto) - queda)
    if (queda > 0) await tx.incomeRecord.create({ data: { userId, monto: queda, tipo: 'extra', descripcion: persona, aLibre: queda, createdAt: fecha } })
    await tx.user.update({ where: { id: userId }, data: planPocketCredit('libre', Number(mov.monto)) })
    await tx.movimientoBanco.update({ where: { id: mov.id }, data: { registroId: primero } })
    return { abonado, sobra: queda, restante, persona }
  })
  avisos.forEach(f => f())
  return r
}

/** Si esa persona ya había registrado el abono, se confirma ese (y sale de su billetera, como siempre); si no, se crea sin tocarle la billetera */
async function abonarSocial(tx: Prisma.TransactionClient, l: Loan, monto: number, fecha: Date): Promise<string> {
  const nuevo = r2(Number(l.remainingAmount) - monto)
  const n = await tx.loan.updateMany({ where: { id: l.id, status: 'ACTIVE', remainingAmount: l.remainingAmount }, data: { remainingAmount: nuevo, status: nuevo <= 0 ? 'PAID' : 'ACTIVE' } })
  if (!n.count) throw new ErrorAbono('Ese préstamo acaba de cambiar. Intenta otra vez.', 409)
  const suyo = await tx.loanPayment.findFirst({ where: { loanId: l.id, status: 'PENDING_CONFIRMATION', monto }, orderBy: { createdAt: 'asc' } })
  if (!suyo) return (await tx.loanPayment.create({ data: { loanId: l.id, userId: l.borrowerId, monto, status: 'CONFIRMED', nota: 'Recibido por transferencia', createdAt: fecha } })).id
  await tx.loanPayment.update({ where: { id: suyo.id }, data: { status: 'CONFIRMED' } })
  const deudor = await tx.user.findUnique({ where: { id: l.borrowerId }, select: { cashBalance: true } })
  if (Number(deudor?.cashBalance ?? 0) >= monto) await tx.user.update({ where: { id: l.borrowerId }, data: planPocketDeduction('libre', monto) })
  return suyo.id
}

/** El pago ya estaba anotado: el movimiento queda resuelto sin mover plata */
export async function enlazarAbono(userId: string, movId: string, abonoId: string): Promise<boolean> {
  const existe = await prisma.externalLoanPayment.count({ where: { id: abonoId, loan: { userId } } })
    || await prisma.loanPayment.count({ where: { id: abonoId, status: 'CONFIRMED', loan: { lenderId: userId } } })
  if (!existe) return false
  const r = await prisma.movimientoBanco.updateMany({ where: { id: movId, userId, estado: 'pendiente' }, data: { estado: 'registrado', registroId: abonoId, resueltoEn: new Date(), noTraspaso: true } })
  return r.count > 0
}
