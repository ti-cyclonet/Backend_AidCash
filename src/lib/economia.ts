/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Economía del Árbol 3D (monedas, tienda y cofres)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * El juego premia lo que el usuario hace con su plata (balance 2026-12-21: antes
 * se ganaba muy poco y casi todo quedaba lejos; ahora alguien constante junta
 * unas 1.000 monedas al mes y lo más caro cuesta uno o dos meses):
 *  - Ahorrar: +15 monedas (máx. 2 al día). Quedar al día con TODAS las
 *    obligaciones del periodo de cobro: +50, una vez por periodo (pagar una
 *    cuota suelta no da monedas). Si ese ahorro o pago se elimina el mismo
 *    día, las monedas se revierten.
 *  - Saldar una deuda: +100 y un cofre común, una sola vez por deuda.
 *  - Semana del plan lograda: +30 (lib/plan-semanal.ts).
 *  - Misiones: cada una da sus monedas al reclamarla, y hacer todas las del día
 *    da un extra (lib/missions.ts, MONEDAS_MISION).
 *  - Un amigo invitado que ya usa Kiri: +250 y un cofre raro (lib/referidos.ts).
 *  - Subir de nivel: un cofre raro por nivel (desde el nivel que tenía al
 *    estrenar la economía: no hay cofres retroactivos).
 *  - Regar, sacudir y cosechar dan XP (lib/jardin-juego.ts); monedas solo si son
 *    la misión del día.
 *  - Pasarse a un plan PAGO da un bono de bienvenida, UNA sola vez por plan
 *    (2026-12): KIRI BÁSICO 150 monedas; KIRI PLUS 300 y un aspecto del árbol;
 *    KIRI PRO 400 y Don Gnomo. Las pruebas y los meses ganados con invitados no lo dan.
 *  - Las monedas solo se ganan usando Kiri (los paquetes quedan listos pero ocultos):
 *    la idea es premiar buenos hábitos, no gastar más.
 *  - Los cofres se compran con monedas y se pueden regalar a un amigo de Social.
 *  - Cada día hay una oferta: un artículo que el usuario no tiene con 30 % de descuento.
 *  - Habitantes: personajes de la isla que reaccionan a sus finanzas; se pueden
 *    tener varios a la vez. Cuestan según lo que hacen (el chanchito es el más
 *    barato y Don Gnomo el más caro) y NUNCA salen en cofres. Quien ya tenía el
 *    chanchito cuando venía incluido lo conserva.
 *  - Aspectos de los habitantes (2026-12-21): ropa para Don Gnomo y el chanchito y
 *    casas para los pájaros. Solo se compran si ya se tiene ese habitante, y no
 *    salen en cofres ni en la oferta del día. El policía y el banquero son los más
 *    caros porque además hacen algo propio en la isla.
 *
 * Todo vive aquí: precios, inventario, lo equipado y el sorteo de los cofres.
 * El cliente solo anima. Cada abono queda en CoinLedger con su motivo y su
 * referencia (índice único), así nada se abona dos veces.
 */
import { createHash, randomInt, randomUUID } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../config/database.js'
import { mover } from './monedas.js'
import { MONEDAS_DIA_COMPLETO, MONEDAS_MISION, todayPeriodo, recordSemanalAction } from './missions.js'
import { xpDelArbol } from './jardin-juego.js'
import { resolverPlan } from './planes.js'
import { getPeriodo } from './period.js'
import { pendientes } from './pendientes.js'
import { otorgarInsignia } from './insignias.js'

// ─── Catálogo (los precios viven en el servidor) ─────────────────────────────

/* Lo que tiene que ver con plata (billetes, monedas, mini banco, cartera, reja dorada) es lo más caro */
export const CATALOGO = {
  especie: { kiri: 0, pino: 700, bonsai: 900, palmera: 1100, cerezo: 1400 },
  color: { auto: 0, esmeralda: 200, menta: 200, bosque: 200, otono: 250, coral: 250, turquesa: 300, sakura: 300, lavanda: 300, morado: 300, noche: 350, carmesi: 350, blanco: 400, atardecer: 500, dorado: 900, aurora: 0, diamante: 0 },
  hormiguero: { arena: 0, arcilla: 150, piedra: 200, musgo: 250, hongo: 600, banco: 1500 },
  cerca: { blanca: 0, madera: 200, bambu: 300, puas: 350, piedra: 450, seto: 500, reja: 600, dorada: 1600 },
  regadera: { azul: 0, vaso: 150, balde: 200, pistola: 500, dorada: 1000, cartera: 1600 },
  frutos: { auto: 0, patilla: 250, calabaza: 250, llanta: 250, balon: 300, dulces: 350, estrella: 350, navidad: 400, moneda: 1300, billete: 1700 },
  /* por lo que hace cada uno en la isla (2026-12): el chanchito es el más barato y Don Gnomo el más caro */
  habitante: { chanchito: 300, pajaros: 750, gnomo: 1200 },
  /* ropa y casas de los habitantes: el policía y el banquero valen más porque hacen algo propio en la isla */
  aspectoGnomo: { clasico: 0, granjero: 400, gnoma: 500, policia: 1000, banquero: 1400 },
  aspectoChanchito: { rosa: 0, mono: 250, heroe: 500, ejecutivo: 800, oro: 1300 },
  aspectoPajaros: { clasica: 0, flores: 300, faro: 500, castillo: 750, banco: 1200 },
} as const
export type TipoCosmetico = keyof typeof CATALOGO

/**
 * Exclusivos de los planes pagos (2026-11): no se compran con monedas ni salen
 * en cofres; vienen con el plan mientras se tenga (también en la prueba). Si el
 * plan termina, la isla vuelve a lo de siempre y el artículo queda bloqueado.
 */
export const EXCLUSIVOS: Partial<Record<TipoCosmetico, Record<string, 'PLUS' | 'PRO'>>> = {
  color: { aurora: 'PLUS', diamante: 'PRO' },
}
const exclusivoDe = (tipo: TipoCosmetico, clave: string) => EXCLUSIVOS[tipo]?.[clave] ?? null
const NIVEL_TIER: Record<string, number> = { FREE: 0, PLUS: 1, PRO: 2 }
export const TIPOS = Object.keys(CATALOGO) as TipoCosmetico[]
/** Los "aspectos" que puede soltar un cofre raro o legendario (los colores van aparte). Los habitantes no salen en cofres. */
const TIPOS_ASPECTO: TipoCosmetico[] = ['especie', 'hormiguero', 'cerca', 'regadera', 'frutos']
/** Aspectos que solo sirven si se tiene ese habitante. */
export const ASPECTO_DE: Partial<Record<TipoCosmetico, { habitante: string; nombre: string }>> = {
  aspectoGnomo: { habitante: 'gnomo', nombre: 'Don Gnomo' },
  aspectoChanchito: { habitante: 'chanchito', nombre: 'el Chanchito' },
  aspectoPajaros: { habitante: 'pajaros', nombre: 'la Casita de pájaros' },
}
/** Los habitantes no ocupan un espacio único: se pueden tener varios en la isla a la vez. */
type Ranura = Exclude<TipoCosmetico, 'habitante'>
const RANURAS = TIPOS.filter((t): t is Ranura => t !== 'habitante')

export type Equipado = Record<Ranura, string> & { habitantes: string[] }
export const EQUIPADO_INICIAL: Equipado = { especie: 'kiri', color: 'auto', hormiguero: 'arena', cerca: 'blanca', regadera: 'azul', frutos: 'auto', aspectoGnomo: 'clasico', aspectoChanchito: 'rosa', aspectoPajaros: 'clasica', habitantes: [] }
/** El chanchito venía incluido hasta esta fecha: quien ya tenía cuenta lo conserva. */
const CHANCHITO_INCLUIDO_HASTA = new Date('2026-12-20T05:00:00.000Z')

/** Bono de bienvenida al pasarse a un plan pago: una sola vez por plan (FREE = KIRI BÁSICO pagado). */
export const BONO_PLAN: Record<string, number> = { FREE: 150, PLUS: 300, PRO: 400 }
/** Lo que trae además el bono: PLUS un aspecto del árbol (especie al azar que no tenga), PRO a Don Gnomo. */
export const REGALO_PLAN: Record<string, string> = { PLUS: 'Un aspecto del árbol', PRO: 'Don Gnomo' }
const DESCUENTO_OFERTA = 0.3

export const ABONOS = {
  ahorro: { monedas: 15, maxDia: 2 },
  // Pagar TODAS las obligaciones del periodo de cobro: una vez por periodo (ya no se paga por cada cuota)
  obligaciones: { monedas: 50 },
  deuda: { monedas: 100 },
  // Plan semanal: semana lograda (lib/plan-semanal.ts)
  semana: { monedas: 30, xp: 20, rachaCofre: 4 },
  // Invita y gana: por cada amigo que ya usa Kiri (lib/referidos.ts)
  amigo: { monedas: 250 },
} as const

type TipoCofre = 'comun' | 'raro' | 'legendario'
/* Todos se compran con monedas (y se pueden regalar); el raro y el legendario valen más.
   2026-12: el común da solo monedas; el raro puede traer un accesorio o un color; el
   legendario, más monedas y más probabilidad de aspecto, accesorio o color (puede no tocar).
   El promedio de monedas devuelve parte del precio (87 % el común, que solo trae monedas; 64 %
   el raro y 63 % el legendario, que además pueden traer algo). Nunca debe llegar al precio:
   si no, comprar cofres sería una fábrica de monedas. */
export const COFRES: Record<TipoCofre, { monedas: [number, number]; aspecto: number; color: number; precio: number }> = {
  comun: { monedas: [80, 180], aspecto: 0, color: 0, precio: 150 },
  raro: { monedas: [200, 500], aspecto: 0.3, color: 0.3, precio: 550 },
  legendario: { monedas: [550, 1200], aspecto: 0.55, color: 0.45, precio: 1400 },
}
export const esTipoCofre = (v: unknown): v is TipoCofre => v === 'comun' || v === 'raro' || v === 'legendario'

/**
 * Paquetes de monedas. Se abonan SOLO cuando la tienda confirma el pago (webhook de
 * RevenueCat, routes/pagos.routes.ts). El ID de producto en las tiendas es "kiri_" + id.
 * La primera compra de cada usuario trae el doble de monedas.
 */
export const PAQUETES = [
  { id: 'monedas_250', monedas: 250, precioCop: 2500, bono: 0 },
  { id: 'monedas_600', monedas: 600, precioCop: 4900, bono: 20 },
  { id: 'monedas_1300', monedas: 1300, precioCop: 9900, bono: 30 },
  { id: 'monedas_2800', monedas: 2800, precioCop: 19900, bono: 40 },
]

/** Mismos umbrales de XP que GARDEN_LEVELS en el frontend. */
const NIVELES_XP = [0, 850, 1850, 4350, 8350, 14350]
export const nivelDeXp = (xp: number) => NIVELES_XP.filter(u => xp >= u).length

export class EconomiaError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'EconomiaError' }
}

const precio = (tipo: TipoCosmetico, clave: string): number | undefined => (CATALOGO[tipo] as Record<string, number>)[clave]

// ─── Abonos y reversos ───────────────────────────────────────────────────────

/** Cuántos abonos de ese motivo van hoy, sin contar los revertidos. */
async function abonosDeHoy(userId: string, motivo: 'ahorro') {
  const fecha = todayPeriodo()
  const [hechos, revertidos] = await Promise.all([
    prisma.coinLedger.count({ where: { userId, motivo, fecha } }),
    prisma.coinLedger.count({ where: { userId, motivo: 'reverso', fecha, refId: { startsWith: `${motivo}:` } } }),
  ])
  return hechos - revertidos
}

async function abonarConTope(userId: string, motivo: 'ahorro', refId: string) {
  const regla = ABONOS[motivo]
  if (await abonosDeHoy(userId, motivo) >= regla.maxDia) return 0
  return (await mover(userId, motivo, refId, regla.monedas)) ?? 0
}

/** Registrar un ahorro (bolsillo, ahorro libre, fondo de emergencia o aporte compartido aprobado). */
export const abonarAhorro = (userId: string, refId: string) => abonarConTope(userId, 'ahorro', refId)
/**
 * Obligaciones del periodo: se revisa después de cada pago (cuota de deuda o
 * gasto fijo, manual o automático). Cuando ya no queda ninguna pendiente en el
 * periodo de cobro del usuario, gana sus monedas, una sola vez por periodo.
 * Si deshace un pago el mismo día y vuelve a quedar algo pendiente, se le
 * quitan (y las recupera al volver a ponerse al día).
 */
async function obligacionesAlDia(userId: string) {
  const [debts, fes] = await Promise.all([
    prisma.debt.findMany({ where: { userId, estado: 'activa' } }),
    prisma.fixedExpense.findMany({ where: { userId } }),
  ])
  if (debts.length + fes.length === 0) return false
  return [...(await pendientes(debts, fes)).values()].every(p => p.falta <= 0)
}

async function periodoDeCobro(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { frecuenciaIngreso: true, diasPago: true } })
  return getPeriodo(u?.frecuenciaIngreso === 'quincenal' ? 'quincenal' : 'mensual', u?.diasPago ?? [])
}

/** Abono vigente del periodo (el último que no se revirtió) y cuántas veces se revirtió. */
async function abonoDelPeriodo(userId: string, periodo: string) {
  const filas = await prisma.coinLedger.findMany({
    where: { userId, OR: [{ motivo: 'obligaciones', refId: { startsWith: periodo } }, { motivo: 'reverso', refId: { startsWith: `obligaciones:${periodo}` } }] },
    select: { motivo: true, refId: true, fecha: true },
  })
  const revertidos = new Set(filas.filter(f => f.motivo === 'reverso').map(f => f.refId.slice('obligaciones:'.length)))
  const vigente = filas.find(f => f.motivo === 'obligaciones' && !revertidos.has(f.refId)) ?? null
  return { vigente, veces: revertidos.size }
}

export async function abonarPago(userId: string, _refId?: string) {
  if (!(await obligacionesAlDia(userId))) return 0
  await otorgarInsignia(userId, 'todo_al_dia')
  const periodo = await periodoDeCobro(userId)
  const { vigente, veces } = await abonoDelPeriodo(userId, periodo)
  if (vigente) return 0
  return (await mover(userId, 'obligaciones', veces ? `${periodo}#${veces}` : periodo, ABONOS.obligaciones.monedas, 'Obligaciones del periodo al día')) ?? 0
}

async function revertirAbonoObligaciones(userId: string) {
  const periodo = await periodoDeCobro(userId)
  const { vigente } = await abonoDelPeriodo(userId, periodo)
  if (!vigente || vigente.fecha !== todayPeriodo()) return 0
  if (await obligacionesAlDia(userId)) return 0
  return (await mover(userId, 'reverso', `obligaciones:${vigente.refId}`, -ABONOS.obligaciones.monedas, 'Pago deshecho')) ?? 0
}

/** Si ese ahorro o pago se eliminó el mismo día que se abonó, se devuelven sus monedas. */
export async function revertirAbono(userId: string, motivo: 'ahorro' | 'pago', refId: string) {
  if (motivo === 'pago') return revertirAbonoObligaciones(userId)
  const fila = await prisma.coinLedger.findUnique({ where: { userId_motivo_refId: { userId, motivo, refId } } })
  if (!fila || fila.fecha !== todayPeriodo()) return 0
  return (await mover(userId, 'reverso', `${motivo}:${refId}`, -fila.delta, 'Movimiento eliminado')) ?? 0
}

/** Deuda saldada por completo: monedas y un cofre común, una sola vez por deuda. */
export async function premiarDeudaSaldada(userId: string, debtId: string) {
  const monedas = (await mover(userId, 'deuda', debtId, ABONOS.deuda.monedas)) ?? 0
  await prisma.userChest.createMany({ data: [{ userId, tipo: 'comun', origen: 'deuda', refId: debtId }], skipDuplicates: true })
  await otorgarInsignia(userId, 'deuda_saldada')
  return monedas
}

/**
 * Semana del plan cumplida (gastó lo planeado o menos): monedas y XP para el
 * árbol, una sola vez por semana (refId = "periodo#semana"). Cada 4 semanas
 * logradas seguidas llega además un cofre común.
 */
export async function premiarSemanaLograda(userId: string, refId: string, racha: number) {
  const monedas = (await mover(userId, 'semana', refId, ABONOS.semana.monedas, 'Semana del plan lograda')) ?? 0
  if (monedas > 0) {
    await prisma.user.update({ where: { id: userId }, data: { xpFromJardin: { increment: ABONOS.semana.xp } } })
    if (racha >= ABONOS.semana.rachaCofre) await otorgarInsignia(userId, 'plan_4_semanas')
    if (racha > 0 && racha % ABONOS.semana.rachaCofre === 0) {
      await prisma.userChest.createMany({ data: [{ userId, tipo: 'comun', origen: 'semanas', refId }], skipDuplicates: true })
    }
    await revisarNivel(userId)
  }
  return monedas
}

/** Un amigo invitado ya usa Kiri: monedas y un cofre raro, una sola vez por amigo. */
export async function premiarAmigoActivo(userId: string, amigoId: string) {
  const monedas = (await mover(userId, 'amigo', amigoId, ABONOS.amigo.monedas, 'Amigo invitado')) ?? 0
  await prisma.userChest.createMany({ data: [{ userId, tipo: 'raro', origen: 'invitado', refId: amigoId }], skipDuplicates: true })
  return monedas
}

/** Ejecuta un abono sin que un fallo de la economía rompa el ahorro o el pago real. */
export async function sinFallar(etiqueta: string, fn: () => Promise<unknown>) {
  try { await fn() } catch (e) { console.error(`[Economia] ${etiqueta}:`, (e as Error).message) }
}

// ─── Nivel → cofre raro ──────────────────────────────────────────────────────

/** Crea un cofre raro por cada nivel nuevo desde el último premiado. */
export async function revisarNivel(userId: string) {
  const [u, xp] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { jardinNivelPremiado: true } }),
    xpDelArbol(userId),
  ])
  if (!u) return
  const nivel = nivelDeXp(xp)
  // Primera vez: se empieza a contar desde el nivel actual (sin cofres retroactivos)
  if (u.jardinNivelPremiado === null) {
    await prisma.user.update({ where: { id: userId }, data: { jardinNivelPremiado: nivel } })
    return
  }
  if (nivel >= 5) await otorgarInsignia(userId, 'arbol_grande')
  if (nivel <= u.jardinNivelPremiado) return
  for (let n = u.jardinNivelPremiado + 1; n <= nivel; n++) {
    await prisma.userChest.createMany({ data: [{ userId, tipo: 'raro', origen: 'nivel', refId: String(n) }], skipDuplicates: true })
  }
  await prisma.user.update({ where: { id: userId }, data: { jardinNivelPremiado: nivel } })
}

// ─── Inventario, tienda y equipar ────────────────────────────────────────────

async function inventario(userId: string) {
  const [filas, plan, u] = await Promise.all([
    prisma.userCosmetic.findMany({ where: { userId }, select: { tipo: true, clave: true } }),
    resolverPlan(userId).catch(() => null),
    prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }),
  ])
  const tiene = new Set(filas.map(f => `${f.tipo}:${f.clave}`))
  if (u && u.createdAt < CHANCHITO_INCLUIDO_HASTA) tiene.add('habitante:chanchito')
  const nivel = NIVEL_TIER[plan?.tier ?? 'FREE'] ?? 0
  const posee = (tipo: TipoCosmetico, clave: string) => {
    const ex = exclusivoDe(tipo, clave)
    if (ex) return nivel >= NIVEL_TIER[ex]
    return precio(tipo, clave) === 0 || tiene.has(`${tipo}:${clave}`)
  }
  return { posee }
}

function sinExclusivosPerdidos(e: Equipado, posee: (t: TipoCosmetico, c: string) => boolean): Equipado {
  for (const t of RANURAS) if (exclusivoDe(t, e[t]) && !posee(t, e[t])) e[t] = EQUIPADO_INICIAL[t]
  // Un habitante que no tiene no se ve en la isla
  e.habitantes = e.habitantes.filter(h => posee('habitante', h))
  return e
}

function leerEquipado(json: Prisma.JsonValue | null): Equipado {
  const e: Equipado = { ...EQUIPADO_INICIAL, habitantes: [...EQUIPADO_INICIAL.habitantes] }
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const o = json as Record<string, unknown>
    for (const t of RANURAS) {
      const v = o[t]
      if (typeof v === 'string' && precio(t, v) !== undefined) e[t] = v
    }
    if (Array.isArray(o.habitantes)) e.habitantes = [...new Set(o.habitantes.filter((h): h is string => typeof h === 'string' && precio('habitante', h) !== undefined))]
    else e.habitantes = ['chanchito']
  } else e.habitantes = ['chanchito']
  // Sin nada guardado aún: el chanchito sale si lo tiene (cuentas de antes); sinExclusivosPerdidos lo quita si no
  return e
}

/**
 * Oferta del día: un artículo que no tiene, con descuento. Se elige sobre el catálogo
 * COMPLETO (no sobre lo que le falta): así comprar otra cosa no la cambia; solo pasa
 * al siguiente artículo si compra justo el de la oferta.
 */
function ofertaDelDia(userId: string, posee: (t: TipoCosmetico, c: string) => boolean, fecha = todayPeriodo()) {
  const todos = TIPOS.filter(t => !ASPECTO_DE[t]).flatMap(t => Object.entries(CATALOGO[t]).filter(([, p]) => p > 0).map(([clave, p]) => ({ tipo: t, clave, precioNormal: p as number })))
  const n = parseInt(createHash('sha256').update(`${userId}:${fecha}`).digest('hex').slice(0, 8), 16)
  for (let i = 0; i < todos.length; i++) {
    const o = todos[(n + i) % todos.length]
    if (!posee(o.tipo, o.clave)) return { ...o, precio: Math.round(o.precioNormal * (1 - DESCUENTO_OFERTA) / 10) * 10, fecha }
  }
  return null
}

/**
 * Bono de bienvenida del plan: al pasarse a KIRI PLUS o PRO PAGO (contrato o
 * tienda del celular) llega una vez por plan (refId "bono:PLUS"). Las pruebas,
 * los meses ganados con invitados y las caídas de Authoriza no cuentan.
 */
async function abonarBonoPlan(userId: string) {
  const plan = await resolverPlan(userId).catch(() => null)
  // Plan pagado de verdad: el contrato "KIRI FREE" base que crea Authoriza no cuenta (sí el Básico facturado)
  const pago = !!plan && plan.acceso === 'pago' && (plan.fuente === 'tienda' || (plan.fuente === 'contrato' && (plan.tier !== 'FREE' || plan.isBillable)))
  const monedas = pago ? BONO_PLAN[plan!.tier] ?? 0 : 0
  if (!monedas) return { tier: plan?.tier ?? 'FREE', monedas: 0, abonadas: 0 }
  const abonadas = (await mover(userId, 'plan', `bono:${plan!.tier}`, monedas, `Bono de bienvenida ${plan!.planName}`)) ?? 0
  // Lo que trae además el plan, junto con el bono (una sola vez): PRO a Don Gnomo, PLUS una especie de árbol
  if (abonadas > 0) await sinFallar('regalo del plan', () => regaloDelPlan(userId, plan!.tier))
  return { tier: plan!.tier, monedas, abonadas }
}

/**
 * Lo que recibió al activar su plan, para la bienvenida: entrega el bono si aún
 * no llegó y, si la tienda del jardín se adelantó, lo lee del libro de monedas.
 */
export async function regaloDeBienvenida(userId: string): Promise<{ monedas: number; especie: string | null; gnomo: boolean } | null> {
  const { tier } = await abonarBonoPlan(userId)
  const bono = await prisma.coinLedger.findFirst({
    where: { userId, motivo: 'plan', refId: `bono:${tier}`, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, select: { delta: true },
  })
  if (!bono) return null
  const especie = tier === 'PLUS' ? await prisma.userCosmetic.findFirst({ where: { userId, tipo: 'especie', origen: 'plan' }, orderBy: { createdAt: 'desc' }, select: { clave: true } }) : null
  return { monedas: bono.delta, especie: especie?.clave ?? null, gnomo: tier === 'PRO' }
}

export async function regaloDelPlan(userId: string, tier: string) {
  if (tier === 'PRO') {
    await prisma.userCosmetic.createMany({ data: [{ userId, tipo: 'habitante', clave: 'gnomo', origen: 'plan' }], skipDuplicates: true })
    // Sale de una vez en la isla
    const [{ posee }, u] = await Promise.all([inventario(userId), prisma.user.findUnique({ where: { id: userId }, select: { jardinEquipado: true } })])
    const e = sinExclusivosPerdidos(leerEquipado(u?.jardinEquipado ?? null), posee)
    if (!e.habitantes.includes('gnomo')) await prisma.user.update({ where: { id: userId }, data: { jardinEquipado: { ...e, habitantes: [...e.habitantes, 'gnomo'] } } })
  } else if (tier === 'PLUS') {
    const { posee } = await inventario(userId)
    const especies = Object.keys(CATALOGO.especie).filter(k => !posee('especie', k))
    if (especies.length) await prisma.userCosmetic.createMany({ data: [{ userId, tipo: 'especie', clave: especies[randomInt(0, especies.length)], origen: 'plan' }], skipDuplicates: true })
  }
}

/**
 * Cofre del suscriptor: con KIRI PLUS llega un cofre raro cada mes a tu isla y
 * con KIRI PRO uno legendario (refId = "2026-12", así llega uno por mes). Vale
 * también en la prueba y en los meses ganados: así se siente lo que trae el plan.
 */
export const COFRE_MENSUAL: Record<'PLUS' | 'PRO', TipoCofre> = { PLUS: 'raro', PRO: 'legendario' }
export async function darCofreMensual(userId: string): Promise<TipoCofre | null> {
  const plan = await resolverPlan(userId).catch(() => null)
  if (!plan?.features.cofreMensual || plan.tier === 'FREE') return null
  const tipo = COFRE_MENSUAL[plan.tier]
  const r = await prisma.userChest.createMany({ data: [{ userId, tipo, origen: 'suscriptor', refId: todayPeriodo().slice(0, 7) }], skipDuplicates: true })
  if (r.count === 0) return null
  await sinFallar('aviso cofre mensual', async () => {
    const { avisar } = await import('./push.js')
    await avisar(userId, { title: `Llegó tu cofre ${NOMBRE_COFRE[tipo]} del mes`, body: `Es de ${plan.planName}. Ábrelo en tu isla del Jardín.`, tag: 'cofre-mensual', url: '/jardin', tipo: 'cofre-mensual' })
  })
  return tipo
}

/** Todo lo que necesita la tienda: saldo, catálogo con precios, inventario, equipado y cofres. */
export async function estadoTienda(userId: string) {
  // El regalo del plan pregunta a Authoriza: si tarda, la tienda no lo espera (el abono
  // sigue en segundo plano y se ve en la próxima carga; mover() no lo duplica)
  const sinEsperar = { tier: 'FREE', monedas: 0, abonadas: 0 }
  const regalo = abonarBonoPlan(userId).catch(() => sinEsperar)
  const cofreMes = darCofreMensual(userId).catch(() => null)
  const [, regaloPlan] = await Promise.all([
    revisarNivel(userId),
    Promise.race([regalo, new Promise<typeof sinEsperar>(r => setTimeout(() => r(sinEsperar), 1500))]),
    Promise.race([cofreMes, new Promise(r => setTimeout(r, 1500))]),
  ])
  const [u, { posee }, cofres, ahorrosHoy, obligPeriodo] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { monedas: true, jardinEquipado: true } }),
    inventario(userId),
    prisma.userChest.findMany({ where: { userId, estado: 'pendiente' }, orderBy: { createdAt: 'asc' }, select: { id: true, tipo: true, origen: true, regalador: { select: { primerNombre: true, nombre: true } } } }),
    abonosDeHoy(userId, 'ahorro'),
    periodoDeCobro(userId).then(p => abonoDelPeriodo(userId, p)),
  ])
  if (!u) throw new EconomiaError(404, 'Usuario no encontrado.')
  const catalogo = Object.fromEntries(TIPOS.map(t => [t, Object.entries(CATALOGO[t]).map(([clave, p]) => ({ clave, precio: p, incluido: p === 0 && !exclusivoDe(t, clave), tiene: posee(t, clave), exclusivo: exclusivoDe(t, clave) }))]))
  return {
    monedas: u.monedas,
    oferta: ofertaDelDia(userId, posee),
    // Bono único al pasarse a un plan pago (bonoPlan = lo que da cada plan)
    plan: { tier: regaloPlan.tier, bono: regaloPlan.monedas, regaloRecibido: regaloPlan.abonadas, bonoPlan: BONO_PLAN, regaloPlan: REGALO_PLAN },
    // Un exclusivo de un plan que ya no tiene no se ve: la isla vuelve a lo de siempre
    equipado: sinExclusivosPerdidos(leerEquipado(u.jardinEquipado), posee),
    catalogo,
    cofres: cofres.map(({ regalador, ...c }) => ({ ...c, de: regalador ? (regalador.primerNombre || regalador.nombre.split(' ')[0]) : null })),
    cofresInfo: Object.entries(COFRES).map(([tipo, c]) => ({
      tipo, monedasMin: c.monedas[0], monedasMax: c.monedas[1], probAspecto: c.aspecto, probColor: c.color, precio: c.precio,
      origen: tipo === 'comun' ? 'deuda' : tipo === 'raro' ? 'nivel' : 'compra',
    })),
    // Por ahora no se venden monedas: los paquetes no se muestran
    paquetes: [] as (typeof PAQUETES[number] & { producto: string; disponible: boolean })[],
    primeraCompraDoble: !(await yaComproMonedas(userId)),
    abonos: {
      ahorro: { monedas: ABONOS.ahorro.monedas, maxDia: ABONOS.ahorro.maxDia, hoy: ahorrosHoy },
      obligaciones: { monedas: ABONOS.obligaciones.monedas, ganadasEstePeriodo: !!obligPeriodo.vigente },
      deuda: { monedas: ABONOS.deuda.monedas },
      semana: { monedas: ABONOS.semana.monedas },
      amigo: { monedas: ABONOS.amigo.monedas },
      // Lo que dan las misiones, de la que menos a la que más
      misiones: {
        diaria: [Math.min(...monedasDiarias()), Math.max(...monedasDiarias())], diaCompleto: MONEDAS_DIA_COMPLETO,
        semanal: MONEDAS_MISION.nueva_conexion, primerosPasos: MONEDAS_MISION.registrar_ahorro,
      },
    },
  }
}

const monedasDiarias = () => (['gasto_hormiga', 'pagar_obligacion', 'categorizar', 'regar_arbol', 'sacudir_50', 'regar_amigo'] as const).map(k => MONEDAS_MISION[k])

function validar(tipo: string, clave: string): { tipo: TipoCosmetico; precio: number } {
  if (!TIPOS.includes(tipo as TipoCosmetico)) throw new EconomiaError(400, 'Ese artículo no existe.')
  const p = precio(tipo as TipoCosmetico, clave)
  if (p === undefined) throw new EconomiaError(400, 'Ese artículo no existe.')
  return { tipo: tipo as TipoCosmetico, precio: p }
}

export async function equipar(userId: string, tipoIn: string, clave: string) {
  const { tipo } = validar(tipoIn, clave)
  const [{ posee }, u] = await Promise.all([inventario(userId), prisma.user.findUnique({ where: { id: userId }, select: { jardinEquipado: true } })])
  if (!posee(tipo, clave)) {
    const ex = exclusivoDe(tipo, clave)
    throw new EconomiaError(403, ex ? `Es exclusivo de KIRI ${ex}: viene con el plan.` : 'Aún no tienes ese artículo.')
  }
  const equipado = sinExclusivosPerdidos(leerEquipado(u?.jardinEquipado ?? null), posee)
  // Un habitante se pone o se quita de la isla; el resto reemplaza lo que había en su espacio
  if (tipo === 'habitante') equipado.habitantes = equipado.habitantes.includes(clave) ? equipado.habitantes.filter(h => h !== clave) : [...equipado.habitantes, clave]
  else equipado[tipo] = clave
  await prisma.user.update({ where: { id: userId }, data: { jardinEquipado: equipado } })
  return equipado
}

/** Compra con monedas: descuenta, desbloquea y lo deja equipado, todo en una transacción. */
export async function comprar(userId: string, tipoIn: string, clave: string) {
  const { tipo, precio: normal } = validar(tipoIn, clave)
  // Precio 0 = incluido, o exclusivo de un plan (equipar revisa que lo tenga)
  if (normal === 0) return equipar(userId, tipo, clave)
  const { posee } = await inventario(userId)
  if (posee(tipo, clave)) throw new EconomiaError(409, 'Ya tienes ese artículo.')
  const de = ASPECTO_DE[tipo]
  if (de && !posee('habitante', de.habitante)) throw new EconomiaError(403, `Primero necesitas a ${de.nombre} en tu isla.`)
  // La oferta del día se cobra con su descuento (el precio siempre lo decide el servidor)
  const oferta = ofertaDelDia(userId, posee)
  const p = oferta && oferta.tipo === tipo && oferta.clave === clave ? oferta.precio : normal
  await prisma.$transaction(async tx => {
    const cobro = await tx.user.updateMany({ where: { id: userId, monedas: { gte: p } }, data: { monedas: { decrement: p } } })
    if (cobro.count === 0) throw new EconomiaError(402, 'No te alcanzan las monedas.')
    await tx.userCosmetic.create({ data: { userId, tipo, clave, origen: 'compra' } })
    await tx.coinLedger.create({ data: { userId, motivo: 'compra', refId: `${tipo}:${clave}`, delta: -p, fecha: todayPeriodo(), detalle: 'Tienda' } })
  })
  return equipar(userId, tipo, clave)
}

const NOMBRE_COFRE: Record<TipoCofre, string> = { comun: 'común', raro: 'raro', legendario: 'legendario' }

/** Comprar un cofre con monedas (nunca con dinero real). */
export async function comprarCofre(userId: string, tipo: TipoCofre) {
  const p = COFRES[tipo].precio, id = randomUUID()
  await prisma.$transaction(async tx => {
    const cobro = await tx.user.updateMany({ where: { id: userId, monedas: { gte: p } }, data: { monedas: { decrement: p } } })
    if (cobro.count === 0) throw new EconomiaError(402, 'No te alcanzan las monedas.')
    await tx.userChest.create({ data: { id, userId, tipo, origen: 'compra', refId: id } })
    await tx.coinLedger.create({ data: { userId, motivo: 'compra', refId: `cofre:${id}`, delta: -p, fecha: todayPeriodo(), detalle: `Cofre ${NOMBRE_COFRE[tipo]}` } })
  })
  return { id, tipo }
}
export const comprarCofreLegendario = (userId: string) => comprarCofre(userId, 'legendario')

/** ¿Son amigos (conexión aceptada en Social)? */
async function sonAmigos(a: string, b: string) {
  return !!(await prisma.connection.findFirst({ where: { status: 'ACCEPTED', OR: [{ requesterId: a, addresseeId: b }, { requesterId: b, addresseeId: a }] }, select: { id: true } }))
}

/**
 * Regalar un cofre a un amigo de Social: se cobra al que regala y el cofre le
 * llega al amigo (lo abre él, el servidor sortea su premio). Solo entre conexiones aceptadas.
 */
export async function regalarCofre(userId: string, amigoId: string, tipo: TipoCofre) {
  if (amigoId === userId) throw new EconomiaError(400, 'No te puedes regalar un cofre a ti mismo.')
  if (!(await sonAmigos(userId, amigoId))) throw new EconomiaError(403, 'Solo puedes regalar cofres a tus conexiones de Social.')
  const [yo, amigo] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { primerNombre: true, nombre: true } }),
    prisma.user.findUnique({ where: { id: amigoId }, select: { primerNombre: true, nombre: true } }),
  ])
  if (!yo || !amigo) throw new EconomiaError(404, 'No encontramos a esa persona.')
  const p = COFRES[tipo].precio, id = randomUUID(), nombreAmigo = amigo.primerNombre || amigo.nombre.split(' ')[0]
  await prisma.$transaction(async tx => {
    const cobro = await tx.user.updateMany({ where: { id: userId, monedas: { gte: p } }, data: { monedas: { decrement: p } } })
    if (cobro.count === 0) throw new EconomiaError(402, 'No te alcanzan las monedas.')
    await tx.userChest.create({ data: { id, userId: amigoId, tipo, origen: 'regalo', refId: id, regaladoPor: userId } })
    await tx.coinLedger.create({ data: { userId, motivo: 'regalo', refId: `cofre:${id}`, delta: -p, fecha: todayPeriodo(), detalle: `Cofre ${NOMBRE_COFRE[tipo]} para ${nombreAmigo}` } })
  })
  const de = yo.primerNombre || yo.nombre.split(' ')[0]
  await recordSemanalAction(userId, 'regalar_cofre')
  await otorgarInsignia(userId, 'primer_regalo')
  await sinFallar('aviso regalo', async () => {
    const { avisar } = await import('./push.js')
    await avisar(amigoId, { title: `${de} te regaló un cofre ${NOMBRE_COFRE[tipo]}`, body: 'Ábrelo en tu jardín para ver qué te tocó.', tag: 'cofre-regalo', url: '/jardin', tipo: 'cofre-regalo' })
  })
  return { id, tipo, para: nombreAmigo }
}

/**
 * Cofres que recibió (regalados o ganados) y aún no abre, con su origen y quién
 * se los regaló. Lo usa el aviso de cofre nuevo (sale el cofre con su animación).
 * Los que compró no cuentan: esos ya los vio al comprarlos. Es una consulta
 * liviana: no pasa por estadoTienda, que abona el bono del plan y revisa el nivel.
 */
export async function cofresRecibidosPendientes(userId: string) {
  const cofres = await prisma.userChest.findMany({
    where: { userId, estado: 'pendiente', origen: { not: 'compra' } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, tipo: true, origen: true, createdAt: true, regalador: { select: { primerNombre: true, nombre: true } } },
  })
  return cofres.map(({ regalador, ...c }) => ({ ...c, de: regalador ? (regalador.primerNombre || regalador.nombre.split(' ')[0]) : null }))
}

// ─── Paquetes comprados en la tienda (App Store / Google Play) ─────────────────

export const productoDePaquete = (id: string) => `kiri_${id}`
export const paqueteDeProducto = (productId: string) => PAQUETES.find(p => productoDePaquete(p.id) === productId) ?? null

/** ¿Ya compró monedas alguna vez? (la primera compra trae el doble) */
async function yaComproMonedas(userId: string) {
  return (await prisma.coinLedger.count({ where: { userId, motivo: 'paquete' } })) > 0
}

/** Abona un paquete pagado. Idempotente por transacción: la tienda puede avisar dos veces. */
export async function acreditarPaquete(userId: string, productId: string, transaccionId: string) {
  const p = paqueteDeProducto(productId)
  if (!p) return { monedas: 0, motivo: 'producto desconocido' }
  const doble = !(await yaComproMonedas(userId))
  const monedas = p.monedas * (doble ? 2 : 1)
  const abonadas = await mover(userId, 'paquete', transaccionId, monedas, `Paquete ${p.monedas}${doble ? ' (primera compra x2)' : ''}`)
  return { monedas: abonadas ?? 0, doble }
}

/** Reembolso de un paquete: se descuentan las monedas que dio (sin bajar de 0). */
export async function revertirPaquete(userId: string, transaccionId: string) {
  const fila = await prisma.coinLedger.findUnique({ where: { userId_motivo_refId: { userId, motivo: 'paquete', refId: transaccionId } } })
  if (!fila) return 0
  return (await mover(userId, 'reverso', `paquete:${transaccionId}`, -fila.delta, 'Reembolso de la tienda')) ?? 0
}

// ─── Abrir un cofre: el servidor sortea el premio ────────────────────────────

const azar = () => randomInt(0, 1_000_000) / 1_000_000

export async function abrirCofre(userId: string, cofreId: string) {
  const cofre = await prisma.userChest.findFirst({ where: { id: cofreId, userId } })
  if (!cofre) throw new EconomiaError(404, 'Cofre no encontrado.')
  if (cofre.estado !== 'pendiente') throw new EconomiaError(409, 'Ese cofre ya se abrió.')
  const regla = COFRES[cofre.tipo as TipoCofre]
  if (!regla) throw new EconomiaError(400, 'Cofre inválido.')

  const { posee } = await inventario(userId)
  const monedas = randomInt(regla.monedas[0], regla.monedas[1] + 1)
  let articulo: { tipo: TipoCosmetico; clave: string } | null = null
  // Aspecto (especie o accesorio) que no tenga; el común nunca da aspectos
  if (regla.aspecto > 0 && azar() < regla.aspecto) {
    const pool = TIPOS_ASPECTO.flatMap(t => Object.keys(CATALOGO[t]).filter(k => !posee(t, k) && !exclusivoDe(t, k)).map(clave => ({ tipo: t, clave })))
    if (pool.length) articulo = pool[randomInt(0, pool.length)]
  }
  if (!articulo && regla.color > 0 && azar() < regla.color) {
    const pool = Object.keys(CATALOGO.color).filter(k => !posee('color', k) && !exclusivoDe('color', k)).map(clave => ({ tipo: 'color' as const, clave }))
    if (pool.length) articulo = pool[randomInt(0, pool.length)]
  }

  const premio = { monedas, articulo }
  await prisma.$transaction(async tx => {
    const marca = await tx.userChest.updateMany({ where: { id: cofreId, userId, estado: 'pendiente' }, data: { estado: 'abierto', abiertoAt: new Date(), premio } })
    if (marca.count === 0) throw new EconomiaError(409, 'Ese cofre ya se abrió.')
    if (articulo) await tx.userCosmetic.createMany({ data: [{ userId, tipo: articulo.tipo, clave: articulo.clave, origen: 'cofre' }], skipDuplicates: true })
    await mover(userId, 'cofre', cofreId, monedas, `Cofre ${cofre.tipo}`, tx)
  })
  return { tipo: cofre.tipo, ...premio }
}
