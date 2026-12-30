/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — "Kiri Coach te escribe": el resumen de tu semana
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Cada lunes (cron/resumen-coach.ts) Kiri Coach le escribe a quien tiene
 * KIRI PLUS o PRO cómo le fue la semana pasada: cuánto gastó, ahorró y pagó,
 * comparado con la semana anterior, y un consejo concreto. Queda en la campana,
 * llega al celular y el Inicio lo muestra hasta que se cierra.
 *
 * No gasta los mensajes del usuario con Kiri Coach. Si la IA no responde se
 * arma un resumen con los mismos números (nunca se queda sin mensaje).
 * Uno por semana: ResumenCoach es único por (usuario, semana).
 */
import { prisma } from '../config/database.js'
import { generarJSON, iaConfigurada } from './ai/gemini.js'
import { resolverPlan } from './planes.js'
import { avisar } from './push.js'
import { weekPeriodo } from './missions.js'

const DIA = 86_400_000

/** Lunes 00:00 (hora local del servidor, Bogotá) de la semana de `d`. */
function lunesDe(d: Date): Date {
  const l = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  l.setDate(l.getDate() - ((l.getDay() + 6) % 7))
  return l
}

export interface DatosSemana {
  semana: string
  desde: string
  hasta: string
  gastado: number
  compras: number
  hormiga: number
  gastadoAnterior: number
  ingresos: number
  ahorrado: number
  pagos: number
  pagosCuantos: number
  categoriaTop: { nombre: string; monto: number } | null
  racha: number
}

const n = (v: unknown) => Number(v ?? 0) || 0

/** Los números de la semana que terminó (lunes a domingo) antes de `hoy`. */
export async function datosSemanaPasada(userId: string, hoy: Date = new Date()): Promise<DatosSemana> {
  const fin = lunesDe(hoy)
  const inicio = new Date(fin.getTime() - 7 * DIA)
  const inicioAnterior = new Date(inicio.getTime() - 7 * DIA)
  const rango = { gte: inicio, lt: fin }

  const [gastos, anterior, ingresos, ahorro, pagosDeuda, pagosFijos, user] = await Promise.all([
    prisma.impulseExpense.findMany({ where: { userId, createdAt: rango }, select: { monto: true, esHormiga: true, categoria: true, budgetCategory: { select: { nombre: true } } } }),
    prisma.impulseExpense.aggregate({ where: { userId, createdAt: { gte: inicioAnterior, lt: inicio } }, _sum: { monto: true } }),
    prisma.incomeRecord.aggregate({ where: { userId, createdAt: rango, tipo: { in: ['salario', 'extra'] } }, _sum: { monto: true } }),
    prisma.savingsHistory.aggregate({ where: { userId, createdAt: rango, tipo: 'ahorro' }, _sum: { monto: true } }),
    prisma.debtPayment.aggregate({ where: { debt: { userId }, createdAt: rango, esMarcador: false }, _sum: { montoPagado: true }, _count: true }),
    prisma.fixedExpensePayment.aggregate({ where: { fixedExpense: { userId }, createdAt: rango, esMarcador: false }, _sum: { montoPagado: true }, _count: true }),
    prisma.user.findUnique({ where: { id: userId }, select: { streakActual: true } }),
  ])

  const porCategoria = new Map<string, number>()
  for (const g of gastos) {
    const nombre = g.budgetCategory?.nombre ?? g.categoria ?? 'otro'
    porCategoria.set(nombre, (porCategoria.get(nombre) ?? 0) + n(g.monto))
  }
  const top = [...porCategoria.entries()].sort((a, b) => b[1] - a[1])[0]
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  return {
    semana: weekPeriodo(inicio),
    desde: fmt(inicio),
    hasta: fmt(new Date(fin.getTime() - DIA)),
    gastado: gastos.reduce((s, g) => s + n(g.monto), 0),
    compras: gastos.length,
    hormiga: gastos.filter(g => g.esHormiga).reduce((s, g) => s + n(g.monto), 0),
    gastadoAnterior: n(anterior._sum.monto),
    ingresos: n(ingresos._sum.monto),
    ahorrado: n(ahorro._sum.monto),
    pagos: n(pagosDeuda._sum.montoPagado) + n(pagosFijos._sum.montoPagado),
    pagosCuantos: pagosDeuda._count + pagosFijos._count,
    categoriaTop: top ? { nombre: top[0], monto: top[1] } : null,
    racha: user?.streakActual ?? 0,
  }
}

const pesos = (v: number) => `$${Math.round(v).toLocaleString('es-CO')}`

/** Resumen sin IA, con los mismos números (respaldo). */
function resumenFijo(d: DatosSemana, nombre: string, en: boolean): { titulo: string; mensaje: string; consejo: string } {
  if (en) {
    const cambio = d.gastadoAnterior > 0 ? Math.round(((d.gastado - d.gastadoAnterior) / d.gastadoAnterior) * 100) : null
    return {
      titulo: d.compras === 0 ? `${nombre}, a quiet week` : `${nombre}, here's your week`,
      mensaje: d.compras === 0
        ? 'You logged no expenses last week. If you did spend, log it so Kiri can help you plan.'
        : `You spent ${pesos(d.gastado)} in ${d.compras} purchases${cambio !== null ? ` (${cambio <= 0 ? `${Math.abs(cambio)}% less` : `${cambio}% more`} than the week before)` : ''}, saved ${pesos(d.ahorrado)} and paid ${pesos(d.pagos)} in obligations.`,
      consejo: d.hormiga > 0 ? `Your small daily expenses were ${pesos(d.hormiga)}. Cutting them in half this week frees up ${pesos(d.hormiga / 2)}.` : 'Set aside something for savings this week, even a little: your tree will thank you.',
    }
  }
  const cambio = d.gastadoAnterior > 0 ? Math.round(((d.gastado - d.gastadoAnterior) / d.gastadoAnterior) * 100) : null
  return {
    titulo: d.compras === 0 ? `${nombre}, una semana tranquila` : `${nombre}, así te fue la semana`,
    mensaje: d.compras === 0
      ? 'La semana pasada no registraste gastos. Si gastaste algo, anótalo para que Kiri te ayude a planear.'
      : `Gastaste ${pesos(d.gastado)} en ${d.compras} compras${cambio !== null ? ` (${cambio <= 0 ? `${Math.abs(cambio)}% menos` : `${cambio}% más`} que la semana anterior)` : ''}, ahorraste ${pesos(d.ahorrado)} y pagaste ${pesos(d.pagos)} en obligaciones.`,
    consejo: d.hormiga > 0 ? `Tus gastos hormiga fueron ${pesos(d.hormiga)}. Si esta semana los bajas a la mitad, te quedan ${pesos(d.hormiga / 2)} libres.` : 'Esta semana aparta algo para tu ahorro, aunque sea poquito: tu árbol lo va a notar.',
  }
}

/** Los datos con nombres que no se presten a confusión */
function datosParaIA(d: DatosSemana) {
  const { racha, ...resto } = d
  return { ...resto, rachaDias: racha, moneda: 'COP' }
}

async function redactar(d: DatosSemana, nombre: string, en: boolean) {
  if (!iaConfigurada()) return resumenFijo(d, nombre, en)
  try {
    const r = await generarJSON<{ titulo: string; mensaje: string; consejo: string }>({
      sistema: [
        'Eres Kiri Coach, el coach de finanzas personales de la app Kiri (Colombia, pesos COP).',
        `Escribe ${en ? 'EN INGLÉS' : 'en español de Colombia, cercano y de tú'} el resumen de la semana pasada del usuario.`,
        'titulo: máximo 8 palabras, con su nombre. mensaje: máximo 2 frases con los números más importantes (usa formato $12.345).',
        'consejo: 1 frase con UNA acción concreta para esta semana, basada en los datos. Celebra lo bueno sin exagerar.',
        'No inventes cifras: usa solo las que te doy. rachaDias son DÍAS seguidos entrando a Kiri (no semanas). Sin emojis.',
        'Ortografía correcta, con todas las tildes (así, cuánto, días).',
      ].join('\n'),
      turnos: [{ role: 'user', parts: [{ text: JSON.stringify({ nombre, ...datosParaIA(d) }) }] }],
      esquema: {
        type: 'OBJECT',
        properties: { titulo: { type: 'STRING' }, mensaje: { type: 'STRING' }, consejo: { type: 'STRING' } },
        required: ['titulo', 'mensaje', 'consejo'],
      },
      temperatura: 0.6,
      timeoutMs: 20000,
    })
    if (r.titulo?.trim() && r.mensaje?.trim()) return { titulo: r.titulo.trim().slice(0, 120), mensaje: r.mensaje.trim().slice(0, 600), consejo: (r.consejo ?? '').trim().slice(0, 300) }
  } catch (e) {
    console.warn('[ResumenCoach] IA no respondió, se usa el resumen fijo:', (e as Error).message)
  }
  return resumenFijo(d, nombre, en)
}

/** ¿Este usuario recibe el resumen? (KIRI PLUS o PRO, incluida la prueba) */
export async function recibeResumen(userId: string): Promise<boolean> {
  const plan = await resolverPlan(userId).catch(() => null)
  return !!plan?.features.resumenSemanalCoach
}

/**
 * Crea el resumen de la semana pasada si aún no existe. `avisarle` = mandarlo a
 * la campana y al celular (el cron sí; al abrir el Inicio no hace falta).
 */
export async function crearResumen(userId: string, opts: { avisarle?: boolean; hoy?: Date } = {}) {
  const hoy = opts.hoy ?? new Date()
  const semana = weekPeriodo(new Date(lunesDe(hoy).getTime() - 7 * DIA))
  const existe = await prisma.resumenCoach.findUnique({ where: { userId_semana: { userId, semana } } })
  if (existe) return existe
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { nombre: true, primerNombre: true, idioma: true } })
  if (!u) return null
  const nombre = u.primerNombre || u.nombre.split(' ')[0]
  const datos = await datosSemanaPasada(userId, hoy)
  const texto = await redactar(datos, nombre, u.idioma === 'en')
  let fila
  try {
    fila = await prisma.resumenCoach.create({ data: { userId, semana, ...texto, datos: datos as unknown as object } })
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return prisma.resumenCoach.findUnique({ where: { userId_semana: { userId, semana } } })
    throw e
  }
  if (opts.avisarle) {
    await avisar(userId, { title: `Kiri Coach: ${texto.titulo}`, body: texto.mensaje, tag: 'resumen-coach', url: '/dashboard', tipo: 'resumen-coach' }).catch(() => {})
  }
  return fila
}

/** El resumen que muestra el Inicio: el de la semana pasada, si no lo ha cerrado. */
export async function resumenParaInicio(userId: string) {
  const hoy = new Date()
  const semana = weekPeriodo(new Date(lunesDe(hoy).getTime() - 7 * DIA))
  const fila = await prisma.resumenCoach.findUnique({ where: { userId_semana: { userId, semana } } })
  if (fila) return fila.vistoEn ? null : fila
  // Aún no existe (no estaba activo el lunes o se acaba de suscribir): se arma en segundo plano
  if (await recibeResumen(userId)) crearResumen(userId).catch(e => console.error('[ResumenCoach]', e))
  return null
}

/** Cron de los lunes: a quienes usaron Kiri en las últimas 2 semanas y tienen el plan. */
export async function enviarResumenesSemanales(): Promise<number> {
  const desde = new Date(Date.now() - 14 * DIA)
  const usuarios = await prisma.user.findMany({ where: { isActive: true, streakUltimoCheck: { gte: desde } }, select: { id: true } })
  let enviados = 0
  for (const u of usuarios) {
    try {
      if (!(await recibeResumen(u.id))) continue
      const r = await crearResumen(u.id, { avisarle: true })
      if (r) enviados++
    } catch (e) {
      console.error('[ResumenCoach] usuario', u.id, e)
    }
  }
  return enviados
}

/** 1.º de cada mes: el balance del mes que terminó ya se puede descargar en PDF. */
export async function avisarBalanceDelMes(): Promise<number> {
  const desde = new Date(Date.now() - 30 * DIA)
  const usuarios = await prisma.user.findMany({ where: { isActive: true, streakUltimoCheck: { gte: desde } }, select: { id: true, idioma: true } })
  const hoy = new Date()
  const mes = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)
  const clave = `${mes.getFullYear()}-${String(mes.getMonth() + 1).padStart(2, '0')}`
  let enviados = 0
  for (const u of usuarios) {
    const plan = await resolverPlan(u.id).catch(() => null)
    if (!plan?.features.advancedReports) continue
    const nombreMes = mes.toLocaleDateString(u.idioma === 'en' ? 'en-US' : 'es-CO', { month: 'long' })
    await avisar(u.id, u.idioma === 'en'
      ? { title: `Your ${nombreMes} balance is ready`, body: 'Download it as a PDF: what came in, what went out and 3 things to know.', tag: 'balance-mes', url: `/balance/historial?pdf=${clave}`, tipo: 'balance-mes' }
      : { title: `Tu balance de ${nombreMes} está listo`, body: 'Descárgalo en PDF: lo que entró, lo que salió y 3 cosas para saber.', tag: 'balance-mes', url: `/balance/historial?pdf=${clave}`, tipo: 'balance-mes' },
    ).catch(() => {})
    enviados++
  }
  return enviados
}
