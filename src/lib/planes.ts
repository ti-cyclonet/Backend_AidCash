/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Planes (BÁSICO, PLUS, PRO) y el plan efectivo de cada usuario
 *
 * Desde 2026-12-10 no hay plan gratis: KIRI FREE pasó a ser KIRI BÁSICO, un
 * plan pago y económico. En el código su clave sigue siendo 'FREE' (es el
 * nivel de funciones de entrada; renombrarla tocaría cada límite). Toda cuenta
 * prueba el Básico 30 días (quien llega invitada además recibe el árbol
 * Cerezo, lib/referidos.ts); al terminar, sin un plan pago, sigue usando
 * Kiri en la VERSIÓN LIMITADA (2026-12-30, ver VERSION_LIMITADA y `acceso`).
 * No es un plan ni se ofrece: es lo que queda si no elige ninguno.
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * La fuente de verdad de lo que incluye cada paquete es Authoriza
 * (Backend_Authoriza/src/seeds/kiri-plan-matrix.ts). Esta es la COPIA que usa
 * Kiri para:
 *   - el plan prestado del programa de invitados (prueba de 14 días para todos y 30 del invitado, meses ganados),
 *   - cuando Authoriza no responde (se usa lo último conocido o FREE),
 *   - completar variables que un paquete viejo aún no tenga.
 * Si cambias un valor en Authoriza, cámbialo aquí también.
 *
 * Antes los límites solo se aplicaban a tokens emitidos por Authoriza (con
 * tenantId): quien entraba por el login de Kiri no tenía NINGÚN límite. Ahora
 * todo pasa por resolverPlan(), que busca el contrato por correo.
 */
import { prisma } from '../config/database.js'
import { env } from '../config/env.js'
import { tieneAccesoCompleto } from './acceso-completo.js'

export type Tier = 'FREE' | 'PLUS' | 'PRO'
export const ILIMITADO = 999999
const U = ILIMITADO

interface VarDef { displayName: string; tipo: 'feature' | 'quantity'; valores: Record<Tier, number> }

export const MATRIZ: Record<string, VarDef> = {
  budgetManagement: { displayName: 'Gestión de presupuesto', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  impulseExpenses: { displayName: 'Registro de gastos del día a día', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  debtsTracking: { displayName: 'Control de deudas', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  fixedExpenses: { displayName: 'Gastos fijos', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  savingsPockets: { displayName: 'Bolsillos de ahorro', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  emergencyFund: { displayName: 'Fondo de emergencia', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  extraIncomes: { displayName: 'Ingresos extras', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  gamification: { displayName: 'Árbol Kiri, misiones y racha', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  basicReports: { displayName: 'Balance e historial', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  // Cuánto puede gastar cada semana hasta su próximo cobro (solo falta en la versión limitada)
  weeklyPlan: { displayName: 'Plan de gasto por semanas', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  aiCoach: { displayName: 'Kiri Coach con IA', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  socialConnections: { displayName: 'Conexiones sociales', tipo: 'feature', valores: { FREE: 1, PLUS: 1, PRO: 1 } },
  advancedReports: { displayName: 'Reportes en PDF', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  // Colores exclusivos del árbol: Aurora con PLUS, también Diamante con PRO (lib/economia.ts EXCLUSIVOS)
  jardinExclusivo: { displayName: 'Color exclusivo para tu Árbol Kiri', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  // Kiri Coach te escribe el lunes cómo te fue la semana (cron/resumen-coach.ts)
  resumenSemanalCoach: { displayName: 'Kiri Coach te escribe cada semana', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  // Cofre del suscriptor: uno cada mes en tu isla (raro en PLUS, legendario en PRO)
  cofreMensual: { displayName: 'Cofre mensual del suscriptor', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  debtStrategies: { displayName: 'Estrategias de deuda (Bola de nieve / Avalancha)', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  p2pLoans: { displayName: 'Préstamos entre usuarios', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  sharedDebts: { displayName: 'Deudas compartidas', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  sharedPockets: { displayName: 'Bolsillos compartidos', tipo: 'feature', valores: { FREE: 0, PLUS: 1, PRO: 1 } },
  householdBudget: { displayName: 'Presupuesto compartido del hogar', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  openBanking: { displayName: 'Movimientos del banco anotados solos (alertas por correo)', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  receiptItems: { displayName: 'Escáner: separar recibos por productos', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  savedScenarios: { displayName: 'Escenarios guardados en Proyecciones', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  exclusiveBadges: { displayName: 'Insignias exclusivas', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  prioritySupport: { displayName: 'Soporte prioritario', tipo: 'feature', valores: { FREE: 0, PLUS: 0, PRO: 1 } },
  nCategorias: { displayName: 'categorías de presupuesto', tipo: 'quantity', valores: { FREE: 5, PLUS: 20, PRO: U } },
  // En FREE no se limita lo que debes pagar (2026-11): el plan semanal necesita todas tus obligaciones
  nDeudas: { displayName: 'deudas', tipo: 'quantity', valores: { FREE: U, PLUS: U, PRO: U } },
  nGastosFijos: { displayName: 'gastos fijos', tipo: 'quantity', valores: { FREE: U, PLUS: U, PRO: U } },
  nBolsillos: { displayName: 'bolsillos de ahorro', tipo: 'quantity', valores: { FREE: 3, PLUS: 10, PRO: U } },
  nMeDeben: { displayName: 'registros de "Me deben"', tipo: 'quantity', valores: { FREE: 1, PLUS: U, PRO: U } },
  nIngresosExtra: { displayName: 'ingresos extra', tipo: 'quantity', valores: { FREE: 2, PLUS: U, PRO: U } },
  nConexiones: { displayName: 'conexiones en Social', tipo: 'quantity', valores: { FREE: 5, PLUS: 20, PRO: U } },
  nBolsillosCompartidos: { displayName: 'bolsillos compartidos', tipo: 'quantity', valores: { FREE: 0, PLUS: 3, PRO: U } },
  nPrestamos: { displayName: 'préstamos entre usuarios', tipo: 'quantity', valores: { FREE: 0, PLUS: U, PRO: U } },
  mesesProyeccion: { displayName: 'meses de proyección', tipo: 'quantity', valores: { FREE: 0, PLUS: 24, PRO: 24 } },
  mesesHistorial: { displayName: 'meses de historial en Balance', tipo: 'quantity', valores: { FREE: 3, PLUS: 24, PRO: U } },
  iaMensajesMes: { displayName: 'mensajes con Kiri Coach al mes', tipo: 'quantity', valores: { FREE: 30, PLUS: 150, PRO: 500 } },
  iaDictadosMes: { displayName: 'dictados por voz al mes', tipo: 'quantity', valores: { FREE: 20, PLUS: 100, PRO: 300 } },
  iaEscaneosMes: { displayName: 'escaneos de recibos al mes', tipo: 'quantity', valores: { FREE: 10, PLUS: 30, PRO: 100 } },
  // Capullos que salvan la racha si un día no entras (lib/capullos.ts)
  capullosSemana: { displayName: 'capullos por semana para salvar tu racha', tipo: 'quantity', valores: { FREE: 0, PLUS: 1, PRO: 2 } },
}

export const NOMBRE_PLAN: Record<Tier, string> = { FREE: 'KIRI BÁSICO', PLUS: 'KIRI PLUS', PRO: 'KIRI PRO' }

// ─── Prueba gratis y precios de bienvenida (2026-12-10) ──────────────────────
/** Días de prueba del Básico al crear la cuenta (o al entrar tras la actualización) */
export const PRUEBA_BASICO_DIAS = 30
/** Cuentas creadas antes de esto ven la ventana "Kiri se actualizó" */
export const LANZAMIENTO_BASICO = new Date('2026-12-09T05:00:00.000Z')
/**
 * Precio del primer mes la PRIMERA vez que alguien se suscribe (cualquier plan,
 * pago mensual). Precio normal: Básico 6.900, PLUS 14.900, PRO 24.900.
 * Desde 2026-12-11: Básico 3.900 (casi la mitad), PLUS 30% menos, PRO 10% menos.
 */
export const PRECIO_PRIMER_MES: Record<Tier, number> = { FREE: 3900, PLUS: 10400, PRO: 22400 }

/**
 * Qué puede hacer la persona en la app:
 * - 'pago': tiene un plan pago (contrato facturable, PLUS/PRO dado por CycloNet,
 *   compra en la tienda, días ganados de PLUS/PRO) o es cuenta de QA.
 * - 'prueba': está en sus días gratis del Básico.
 * - 'limitado': terminó su prueba y no tiene plan → versión limitada: registra
 *   todo a mano y ve lo que ya tenía, sin IA ni plan semanal y con topes bajos.
 * - 'libre': Authoriza no respondió y no se sabe: no se bloquea a nadie.
 */
export type Acceso = 'pago' | 'prueba' | 'limitado' | 'libre'

/**
 * Topes de la versión limitada; lo que no está aquí queda como en el Básico
 * (deudas, gastos fijos y gastos sin límite, árbol, misiones, racha). Solo
 * frenan al CREAR: lo que ya tenía de más lo sigue viendo y usando. Los usos de
 * IA ganados invitando amigos se respetan (se suman al tope de 0).
 */
export const VERSION_LIMITADA: Record<string, number> = {
  aiCoach: 0, weeklyPlan: 0,
  nCategorias: 2, nBolsillos: 1, nMeDeben: 0, nIngresosExtra: 1, nConexiones: 2,
  mesesHistorial: 1, iaMensajesMes: 0, iaDictadosMes: 0, iaEscaneosMes: 0,
}
export const NOMBRE_LIMITADA = 'Versión limitada'
const ORDEN: Tier[] = ['FREE', 'PLUS', 'PRO']

/** 'prueba' = plan prestado por el programa de invitados (prueba del invitado o meses ganados; no hay prueba al registrarse solo ni PLUS por la pareja) */
export type FuentePlan = 'contrato' | 'gratis' | 'prueba' | 'acceso' | 'sin_conexion' | 'tienda'

export interface PlanResuelto {
  tier: Tier
  planName: string
  fuente: FuentePlan
  features: Record<string, boolean>
  limites: Record<string, { displayName: string; maxValue: number }>
  contractId?: string
  isBillable?: boolean
  /** Hasta cuándo dura el plan prestado (prueba del invitado o meses ganados), si aplica */
  pruebaHasta?: string | null
  /** Con plan prestado encima de uno pago: el plan que de verdad paga */
  tierContrato?: Tier
  /** Si puede usar la app (ver Acceso) */
  acceso: Acceso
  /** Hasta cuándo va su prueba del Básico (o los días de Básico ganados invitando) */
  pruebaBasicoHasta?: string | null
}

/** "KIRI PRO", "CYCLON PLUS" (paquete maestro = PRO), "KIRI PLUS", resto (KIRI BÁSICO, KIRI FREE) = 'FREE' */
export function tierDeNombre(nombre: string | null | undefined): Tier {
  const n = (nombre ?? '').toUpperCase()
  if (n.includes('PRO') || n.includes('CYCLON')) return 'PRO'
  if (n.includes('PLUS')) return 'PLUS'
  return 'FREE'
}

function planDeMatriz(tier: Tier): Pick<PlanResuelto, 'features' | 'limites'> {
  const features: PlanResuelto['features'] = {}
  const limites: PlanResuelto['limites'] = {}
  for (const [k, v] of Object.entries(MATRIZ)) {
    if (v.tipo === 'feature') features[k] = v.valores[tier] === 1
    else limites[k] = { displayName: v.displayName, maxValue: v.valores[tier] }
  }
  return { features, limites }
}

/** Valor de una variable en un plan (según la matriz de Kiri). */
export function valorEnPlan(tier: Tier, variable: string): number {
  return MATRIZ[variable]?.valores[tier] ?? 0
}

/** El siguiente plan que mejora esta variable, para el mensaje "Con PLUS tienes 20". */
export function mejoraPara(variable: string, plan: { tier: Tier; acceso?: Acceso }): { plan: string; tier: Tier; maxValue: number } | null {
  const v = MATRIZ[variable]
  if (!v) return null
  const actual = plan.tier
  // Desde la versión limitada, el Básico ya puede ser la mejora
  if (plan.acceso === 'limitado' && v.valores.FREE > (VERSION_LIMITADA[variable] ?? v.valores.FREE)) return { plan: NOMBRE_PLAN.FREE, tier: 'FREE', maxValue: v.valores.FREE }
  for (const t of ORDEN.slice(ORDEN.indexOf(actual) + 1)) {
    if (v.valores[t] > v.valores[actual]) return { plan: NOMBRE_PLAN[t], tier: t, maxValue: v.valores[t] }
  }
  return null
}

// ─── Contrato en Authoriza (por correo), con caché ───────────────────────────

interface InfoContrato { packageName: string; contractId?: string; isBillable?: boolean; variables: { variableName: string; maxValue: number; limitType?: string; displayName: string }[] }
const cacheContrato = new Map<string, { data: InfoContrato | null; expira: number; guardado: number }>()
const TTL = 5 * 60 * 1000
const TTL_RESPALDO = 24 * 60 * 60 * 1000

async function contratoKiri(correo: string): Promise<{ data: InfoContrato | null; ok: boolean }> {
  const c = cacheContrato.get(correo)
  if (c && c.expira > Date.now()) return { data: c.data, ok: true }
  try {
    const check = await fetch(`${env.AUTHORIZA_API_URL}/api/auth/check-email`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: correo }),
      signal: AbortSignal.timeout(3500),
    })
    if (!check.ok) throw new Error(`check-email ${check.status}`)
    const cd = await check.json() as { exists?: boolean; userId?: string }
    let data: InfoContrato | null = null
    if (cd.exists && cd.userId) {
      const r = await fetch(`${env.AUTHORIZA_API_URL}/api/contracts/tenant/${cd.userId}/limits?application=Kiri`, { signal: AbortSignal.timeout(3500) })
      if (r.ok) {
        const d = await r.json() as { packageName: string; contractId?: string; isBillable?: boolean; limits: { variableName: string; maxValue: number; limitType?: string; displayName: string; targetApplication: string }[] }
        data = { packageName: d.packageName, contractId: d.contractId, isBillable: d.isBillable, variables: (d.limits ?? []).filter(l => l.targetApplication?.toLowerCase() === 'kiri') }
      } else if (r.status !== 404) throw new Error(`limits ${r.status}`)
    }
    cacheContrato.set(correo, { data, expira: Date.now() + TTL, guardado: Date.now() })
    return { data, ok: true }
  } catch {
    // Authoriza caído: lo último conocido (hasta 24 h) o "sin conexión"
    if (c && Date.now() - c.guardado < TTL_RESPALDO) return { data: c.data, ok: true }
    return { data: null, ok: false }
  }
}

// ─── Plan efectivo ───────────────────────────────────────────────────────────

const cachePlan = new Map<string, { plan: PlanResuelto; expira: number }>()

/** Olvida el plan calculado (tras activar un contrato, empezar una prueba…) */
export function invalidarPlan(userId?: string, correo?: string) {
  if (userId) cachePlan.delete(userId)
  if (correo) cacheContrato.delete(correo)
}

async function planPropio(user: { id: string; correo: string; pruebaPlusHasta: Date | null }): Promise<PlanResuelto> {
  if (tieneAccesoCompleto(user.correo)) {
    return { tier: 'PRO', planName: 'KIRI PRO (Test)', fuente: 'acceso', ...planDeMatriz('PRO'), isBillable: false, acceso: 'pago' }
  }
  const { data, ok } = await contratoKiri(user.correo)
  const tier = data ? tierDeNombre(data.packageName) : 'FREE'
  const base = planDeMatriz(tier)
  // Lo que diga el paquete en Authoriza manda sobre la matriz local
  for (const v of data?.variables ?? []) {
    const def = MATRIZ[v.variableName]
    const esFeature = def ? def.tipo === 'feature' : v.limitType === 'feature'
    if (esFeature) base.features[v.variableName] = Number(v.maxValue) === 1
    else base.limites[v.variableName] = { displayName: v.displayName || def?.displayName || v.variableName, maxValue: Number(v.maxValue) }
  }
  // Paga si su contrato se factura (incluido el Básico) o si CycloNet le dio
  // PLUS/PRO sin facturar (cuentas internas). El contrato "KIRI FREE" que
  // Authoriza crea al registrarse NO cuenta: es solo la cuenta base.
  const paga = !!data && (data.isBillable === true || tier !== 'FREE')
  return {
    tier, ...base,
    // El contrato base "KIRI FREE" se muestra como el plan de hoy: KIRI BÁSICO
    planName: data?.packageName && paga ? data.packageName : NOMBRE_PLAN.FREE,
    fuente: !ok ? 'sin_conexion' : data ? 'contrato' : 'gratis',
    contractId: data?.contractId, isBillable: data?.isBillable ?? false,
    acceso: !ok ? 'libre' : paga ? 'pago' : 'limitado',
  }
}

/** Pareja (conexión PARTNER aceptada) del usuario, si tiene. */
async function parejaDe(userId: string) {
  const conn = await prisma.connection.findFirst({
    where: { status: 'ACCEPTED', role: 'PARTNER', OR: [{ requesterId: userId }, { addresseeId: userId }] },
    include: { requester: { select: { id: true, nombre: true } }, addressee: { select: { id: true, nombre: true } } },
  })
  if (!conn) return null
  return conn.requesterId === userId ? conn.addressee : conn.requester
}

export async function resolverPlan(userId: string): Promise<PlanResuelto> {
  const c = cachePlan.get(userId)
  if (c && c.expira > Date.now()) return c.plan

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, correo: true, isActive: true, pruebaPlusHasta: true, pruebaProHasta: true, pruebaBasicoHasta: true, planTienda: true, planTiendaHasta: true } })
  if (!user) return { tier: 'FREE', planName: NOMBRE_PLAN.FREE, fuente: 'gratis', ...planDeMatriz('FREE'), acceso: 'limitado' }

  let plan = await planPropio(user)

  // Plan prestado por el programa de invitados: PRO (meses ganados con 10 o 25
  // amigos) o PLUS (14 días de bienvenida, 30 del invitado, o un mes ganado en FREE).
  // Solo SUBE el plan: nunca baja uno pago (un PLUS que paga con meses de PRO
  // ganados usa PRO mientras duren). No hay PLUS gratis por la pareja.
  const ahora = new Date()
  const prestado: { tier: Tier; hasta: Date } | null =
    user.pruebaProHasta && user.pruebaProHasta > ahora ? { tier: 'PRO', hasta: user.pruebaProHasta }
      : user.pruebaPlusHasta && user.pruebaPlusHasta > ahora ? { tier: 'PLUS', hasta: user.pruebaPlusHasta }
        : null
  if (prestado && ORDEN.indexOf(prestado.tier) > ORDEN.indexOf(plan.tier)) {
    // Sin Authoriza el plan prestado igual vale (vive en Kiri). Se conserva
    // `sin_conexion` para que los límites sigan sin bloquear a nadie (un PRO
    // que paga no queda recortado por una caída de Authoriza).
    plan = {
      ...plan, tier: prestado.tier, ...planDeMatriz(prestado.tier), planName: NOMBRE_PLAN[prestado.tier],
      fuente: plan.fuente === 'sin_conexion' ? 'sin_conexion' : 'prueba',
      pruebaHasta: prestado.hasta.toISOString(),
      // Lo que paga (si paga): Mi plan muestra "PRO ganado · tu plan es PLUS"
      tierContrato: plan.fuente === 'contrato' && plan.acceso === 'pago' ? plan.tier : undefined,
      // Días de PLUS/PRO que ya tenía (prueba vieja o meses ganados): se respetan
      acceso: plan.acceso === 'libre' ? 'libre' : 'pago',
    }
  }

  // Suscripción comprada en la app (App Store / Google Play): vale mientras esté vigente y solo sube el plan
  // (BASICO = el Básico comprado en la tienda: no sube funciones, pero paga)
  const tierTienda: Tier | null = user.planTienda === 'PRO' || user.planTienda === 'PLUS' ? user.planTienda as Tier : user.planTienda === 'BASICO' ? 'FREE' : null
  if (tierTienda && user.planTiendaHasta && user.planTiendaHasta > ahora && (ORDEN.indexOf(tierTienda) > ORDEN.indexOf(plan.tier) || plan.acceso !== 'pago')) {
    const sube = ORDEN.indexOf(tierTienda) >= ORDEN.indexOf(plan.tier)
    plan = sube
      ? { ...plan, tier: tierTienda, ...planDeMatriz(tierTienda), planName: NOMBRE_PLAN[tierTienda], fuente: 'tienda', pruebaHasta: user.planTiendaHasta.toISOString(), acceso: 'pago' }
      : { ...plan, acceso: 'pago' }
  }

  // Sin plan pago: la prueba del Básico. La primera vez que se resuelve el plan
  // de una cuenta activa (nueva, o que ya existía antes de la actualización)
  // empieza su prueba de 30 días.
  if (plan.acceso === 'limitado' || plan.acceso === 'libre') {
    let hasta = user.pruebaBasicoHasta
    if (!hasta && user.isActive) hasta = await empezarPruebaBasico(user)
    if (hasta) {
      plan = { ...plan, pruebaBasicoHasta: hasta.toISOString() }
      if (hasta > ahora) plan.acceso = 'prueba'
    }
  } else if (user.pruebaBasicoHasta) plan = { ...plan, pruebaBasicoHasta: user.pruebaBasicoHasta.toISOString() }

  if (plan.acceso === 'limitado') plan = recortar(plan)

  cachePlan.set(userId, { plan, expira: Date.now() + 60 * 1000 })
  return plan
}

/** Baja el plan a los topes de la versión limitada. */
function recortar(plan: PlanResuelto): PlanResuelto {
  const features = { ...plan.features }, limites = { ...plan.limites }
  for (const [k, tope] of Object.entries(VERSION_LIMITADA)) {
    if (MATRIZ[k]?.tipo === 'feature') features[k] = false
    else limites[k] = { displayName: limites[k]?.displayName ?? MATRIZ[k]?.displayName ?? k, maxValue: Math.min(limites[k]?.maxValue ?? tope, tope) }
  }
  return { ...plan, planName: NOMBRE_LIMITADA, features, limites }
}

/**
 * Empieza la prueba del Básico (una sola vez por persona: ReferidoPremio
 * "prueba_basico"). Devuelve hasta cuándo va, o null si ya la tuvo.
 */
async function empezarPruebaBasico(user: { id: string }): Promise<Date | null> {
  const dias = PRUEBA_BASICO_DIAS
  const hasta = new Date(Date.now() + dias * 86_400_000)
  try {
    await prisma.referidoPremio.create({ data: { userId: user.id, clave: 'prueba_basico', premio: `${dias} días de KIRI BÁSICO gratis`, detalle: { dias } } })
  } catch (e) {
    if ((e as { code?: string }).code !== 'P2002') throw e
    // Otra petición la empezó al mismo tiempo: usar su fecha
    const u = await prisma.user.findUnique({ where: { id: user.id }, select: { pruebaBasicoHasta: true } })
    return u?.pruebaBasicoHasta ?? null
  }
  await prisma.user.update({ where: { id: user.id }, data: { pruebaBasicoHasta: hasta } })
  return hasta
}

/** Suma días de Básico gratis (premios de Invita y gana a quien no paga). */
export async function alargarPruebaBasico(userId: string, dias: number): Promise<Date> {
  // Si su prueba aún no empezó, primero sus 30 días; el premio se suma después
  const antes = await prisma.user.findUnique({ where: { id: userId }, select: { pruebaBasicoHasta: true } })
  if (!antes?.pruebaBasicoHasta) { invalidarPlan(userId); await resolverPlan(userId) }
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { pruebaBasicoHasta: true } })
  const desde = u?.pruebaBasicoHasta && u.pruebaBasicoHasta > new Date() ? u.pruebaBasicoHasta : new Date()
  const hasta = new Date(desde.getTime() + dias * 86_400_000)
  await prisma.user.update({ where: { id: userId }, data: { pruebaBasicoHasta: hasta } })
  invalidarPlan(userId)
  return hasta
}

/** Olvida el plan guardado en memoria (después de una compra en la tienda). */
export const olvidarPlan = (userId: string) => { cachePlan.delete(userId) }

/**
 * El presupuesto del hogar es de PRO, pero lo usan los dos de la pareja:
 * basta con que uno de los dos lo tenga.
 */
export async function hogarHabilitado(userId: string): Promise<boolean> {
  const propio = await resolverPlan(userId)
  if (propio.features.householdBudget || propio.fuente === 'sin_conexion') return true
  const pareja = await parejaDe(userId)
  if (!pareja) return false
  return (await resolverPlan(pareja.id)).features.householdBudget === true
}

/** Primer día del mes local de hace (meses-1) meses — inicio del historial permitido. */
export function inicioHistorial(meses: number, now: Date = new Date()): Date | null {
  if (meses >= ILIMITADO) return null
  return new Date(now.getFullYear(), now.getMonth() - Math.max(0, meses - 1), 1)
}

// ─── Precio de bienvenida ────────────────────────────────────────────────────
// Antes (hasta 2026-12-09) solo el invitado tenía descuento en su primer mes
// (30% PLUS / 10% PRO). Ahora TODOS tienen precio de bienvenida la primera vez
// que se suscriben (PRECIO_PRIMER_MES), pagando mensual; se aplica en la
// primera factura (Authoriza) o como oferta de bienvenida en la tienda.

/** Precios del primer mes si aún no ha pagado nunca (null si ya pagó o ya lo usó). */
export async function precioPrimerMesDisponible(userId: string): Promise<typeof PRECIO_PRIMER_MES | null> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { descuentoReferidoUsado: true, primerPagoEn: true } })
  return u && !u.descuentoReferidoUsado && !u.primerPagoEn ? PRECIO_PRIMER_MES : null
}

/** % de descuento de la primera factura para que el primer mes quede en su precio de bienvenida. */
export function pctPrimerMes(tier: Tier, precioMensual: number): number {
  const p = PRECIO_PRIMER_MES[tier]
  if (!(precioMensual > p)) return 0
  return Math.round((1 - p / precioMensual) * 10000) / 100
}

// ─── Insignias exclusivas de KIRI PRO ────────────────────────────────────────
export const INSIGNIAS_PRO = ['pro_jardin_dorado', 'pro_hogar_equipo', 'pro_estratega'] as const

/** Da una insignia PRO si el plan la incluye (idempotente, nunca falla). */
export async function otorgarInsigniaPro(userId: string, badgeId: typeof INSIGNIAS_PRO[number]): Promise<void> {
  try {
    const plan = await resolverPlan(userId)
    if (!plan.features.exclusiveBadges) return
    await prisma.userBadge.upsert({ where: { userId_badgeId: { userId, badgeId } }, create: { userId, badgeId }, update: {} })
  } catch { /* no bloquear */ }
}
