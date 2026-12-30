import { Router, Request, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { generarJSON, iaConfigurada, IAError, MENSAJE_IA, type TurnoIA } from '../lib/ai/gemini.js'
import { construirContexto, contextoComoTexto } from '../lib/ai/contexto.js'
import { ESQUEMA_ACCION, REGLAS_ACCIONES, normalizarAcciones } from '../lib/ai/acciones.js'
import { MANUAL_KIRI } from '../lib/ai/conocimiento.js'
import { ESQUEMA_SIMULACION, REGLAS_SIMULACION, normalizarSimulacion } from '../lib/ai/simulacion.js'
import { prisma } from '../config/database.js'
import { resolverPlan, mejoraPara, ILIMITADO, type PlanResuelto } from '../lib/planes.js'
import { periodoIA } from '../middleware/limit-enforcement.js'
import { bonosIA } from '../lib/referidos.js'
import { idiomaDe, normalizarIdioma } from '../lib/i18n.js'
import { registrarEvento } from '../lib/plan-eventos.js'

/** Instrucción de idioma para la IA (la app en inglés → todo en inglés). */
async function enIdioma(req: Request, sistema: string): Promise<string> {
  const idioma = req.headers['x-kiri-idioma'] ? normalizarIdioma(req.headers['x-kiri-idioma']) : await idiomaDe(req.user!.userId)
  if (idioma !== 'en') return sistema
  return `${sistema}\n\nIDIOMA: el usuario usa Kiri en INGLÉS. Responde SIEMPRE en inglés natural: la respuesta, el resumen, las sugerencias y los nombres de cada acción (ej. "Lunch", "Salary"). Los nombres de la app en inglés: Billetera=Wallet, Presupuesto=Budget, Proyecciones=Projections, Obligaciones=Obligations, Me deben=Owed to me, Bolsillos=Pockets, Gasto hormiga=Small expense, Árbol Kiri=Kiri Tree, Misiones=Missions, Gestión=Manage, Mi plan=My plan. Los ids y los tipos de acción se dejan igual.`
}

// ─── Cuotas mensuales de IA por plan ──────────────────────────────────────────
// Cada uso cuesta en Google: BÁSICO 30 mensajes / 20 dictados / 10 escaneos al
// mes (0 en la versión limitada, salvo los ganados invitando), PLUS 150/100/30, PRO 500/300/100 (lib/planes.ts). Solo cuenta lo que
// la IA sí respondió.

type TipoIA = 'coach' | 'dictado' | 'escaneo'
const VARIABLE_IA: Record<TipoIA, string> = { coach: 'iaMensajesMes', dictado: 'iaDictadosMes', escaneo: 'iaEscaneosMes' }
const NOMBRE_IA: Record<TipoIA, string> = { coach: 'mensajes con Kiri Coach', dictado: 'dictados por voz', escaneo: 'escaneos de recibos' }
const FUNCION_IA: Record<TipoIA, string> = { coach: 'Kiri Coach', dictado: 'Dictar por voz', escaneo: 'Escanear recibos' }

async function usoIA(userId: string, tipo: TipoIA, plan?: PlanResuelto) {
  const p = plan ?? await resolverPlan(userId)
  const delPlan = p.limites[VARIABLE_IA[tipo]]?.maxValue ?? 0
  const [r, bonos] = await Promise.all([
    prisma.aiUso.findUnique({ where: { userId_periodo_tipo: { userId, periodo: periodoIA(), tipo } } }),
    bonosIA(userId),
  ])
  // Usos extra ganados (invitar amigos) se suman al tope del plan este mes
  const extra = bonos[tipo]
  const limite = delPlan >= ILIMITADO ? delPlan : delPlan + extra
  const usados = r?.cantidad ?? 0
  return { usados, limite, extra, ilimitado: limite >= ILIMITADO, restantes: limite >= ILIMITADO ? null : Math.max(0, limite - usados), plan: p }
}

type UsoIA = Awaited<ReturnType<typeof usoIA>>

/** Revisa la cuota; si ya no queda, responde 429 con el mensaje para subir de plan (y devuelve null). */
async function hayCuota(req: Request, res: Response, tipo: TipoIA): Promise<UsoIA | null> {
  const u = await usoIA(req.user!.userId, tipo)
  if (u.plan.fuente === 'sin_conexion' || u.ilimitado || u.usados < u.limite) return u
  const mejora = mejoraPara(VARIABLE_IA[tipo], u.plan)
  if (u.limite <= 0) {
    registrarEvento(req.user!.userId, 'limite', `funcion:ia_${tipo}`, undefined, u.plan.tier)
    res.status(403).json({
      error: 'FEATURE_BLOCKED', codigo: 'FUNCION', feature: 'aiCoach', tipo, plan: u.plan.planName, mejora,
      message: `${FUNCION_IA[tipo]} no está en la versión limitada.${mejora ? ` Con ${mejora.plan} tienes ${mejora.maxValue} ${NOMBRE_IA[tipo]} al mes.` : ''}`,
    })
    return null
  }
  registrarEvento(req.user!.userId, 'limite', `ia:${tipo}`, undefined, u.plan.tier)
  res.status(429).json({
    error: `Usaste tus ${u.limite} ${NOMBRE_IA[tipo]} de este mes en ${u.plan.planName}.${mejora ? ` Con ${mejora.plan} tienes ${mejora.maxValue} al mes.` : ' Se renuevan el primer día del próximo mes.'}`,
    codigo: 'CUOTA_IA', tipo, usados: u.usados, limite: u.limite, plan: u.plan.planName, mejora,
  })
  return null
}

/** Cuenta un uso que la IA sí respondió. El límite ya se conoce desde hayCuota (no se vuelve a consultar). */
async function sumarUso(userId: string, tipo: TipoIA, u: UsoIA) {
  const periodo = periodoIA()
  const r = await prisma.aiUso.upsert({
    where: { userId_periodo_tipo: { userId, periodo, tipo } },
    create: { userId, periodo, tipo, cantidad: 1 },
    update: { cantidad: { increment: 1 } },
  })
  return { usados: r.cantidad, limite: u.limite, restantes: u.ilimitado ? null : Math.max(0, u.limite - r.cantidad) }
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Coach, dictado por voz y escáner de recibos (IA)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Los tres reciben el contexto financiero REAL del usuario (lib/ai/contexto.ts)
 * y devuelven "acciones" (lib/ai/acciones.ts) que el frontend muestra para que
 * el usuario revise y confirme — la IA nunca guarda nada por su cuenta.
 */
const router = Router()
router.use(authMiddleware)

// Protege la cuota de Google AI: por usuario, no por IP
const limiteIA = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 40,
  keyGenerator: (req) => (req as Request).user?.userId ?? 'anon',
  message: { error: 'Estás usando mucho a Kiri Coach. Espera unos minutos e intenta de nuevo.', codigo: 'limite' },
})

const RUTAS = ['/jardin', '/gestion', '/gestion?tab=presupuesto', '/obligaciones', '/balance', '/ahorro', '/social', '/misiones', '/perfil']

function responderError(res: Response, error: unknown, donde: string) {
  if (error instanceof IAError) {
    console.warn(`[IA ${donde}] ${error.codigo}: ${error.message.slice(0, 160)}`)
    res.status(error.codigo === 'limite' ? 429 : 503).json({ error: MENSAJE_IA[error.codigo], codigo: error.codigo })
    return
  }
  console.error(`[IA ${donde}]`, error)
  res.status(500).json({ error: 'Algo falló con Kiri Coach. Intenta de nuevo.', codigo: 'error' })
}

const PERSONALIDAD = `Eres Kiri, el coach financiero de Kiri Finance y el mayor experto en esta app.
Hablas español de Colombia, tuteas, eres cálido, claro y motivador (celebra los avances reales),
pero directo cuando algo va mal. Tus números salen SOLO de los datos del usuario que tienes abajo:
nunca inventes cifras, estadísticas ni "estudios"; si algo es estimado, dilo ("aprox."). Solo hablas
de funciones que existen en el manual; si te preguntan por algo que Kiri no hace, dilo con honestidad.`

// ─── GET /ai/estado — ¿la IA está activa? ─────────────────────────────────────

router.get('/estado', (_req: Request, res: Response) => {
  res.json({ activa: iaConfigurada() })
})

// ─── GET /ai/uso — cuánto lleva este mes de cada cuota ────────────────────────

router.get('/uso', async (req: Request, res: Response): Promise<void> => {
  try {
    const plan = await resolverPlan(req.user!.userId)
    const [coach, dictado, escaneo] = await Promise.all((['coach', 'dictado', 'escaneo'] as TipoIA[]).map(t => usoIA(req.user!.userId, t, plan)))
    const sinPlan = ({ plan: _p, ...r }: Awaited<ReturnType<typeof usoIA>>) => r
    res.json({ periodo: periodoIA(), plan: plan.planName, tier: plan.tier, coach: sinPlan(coach), dictado: sinPlan(dictado), escaneo: sinPlan(escaneo) })
  } catch (error) {
    console.error('[IA uso]', error)
    res.status(500).json({ error: 'No se pudo cargar el uso de la IA' })
  }
})

// ─── POST /ai/coach — chat ────────────────────────────────────────────────────

const coachSchema = z.object({
  mensaje: z.string().trim().min(1).max(2000),
  historial: z.array(z.object({ rol: z.enum(['usuario', 'coach']), texto: z.string().max(4000) })).max(20).optional(),
  pantalla: z.string().max(80).optional(),
}).strict()

const ESQUEMA_COACH = {
  type: 'OBJECT',
  properties: {
    respuesta: { type: 'STRING', description: 'Tu respuesta al usuario. Puedes usar **negritas** y listas con "- " o "1. ".' },
    acciones: { type: 'ARRAY', items: ESQUEMA_ACCION, description: 'Movimientos para registrar si el usuario lo pidió. [] si no.' },
    sugerencias: { type: 'ARRAY', items: { type: 'STRING' }, description: '2 o 3 preguntas cortas de seguimiento que el usuario podría tocar' },
    ir: {
      type: 'OBJECT', nullable: true,
      properties: { ruta: { type: 'STRING', enum: RUTAS }, etiqueta: { type: 'STRING' } },
      required: ['ruta', 'etiqueta'],
      description: 'Pantalla de Kiri a la que conviene ir (ej. para ver o hacer lo que explicaste). null si no aplica.',
    },
    simulacion: ESQUEMA_SIMULACION,
  },
  required: ['respuesta', 'acciones', 'sugerencias'],
}

router.post('/coach', limiteIA, validate(coachSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { mensaje, historial = [], pantalla } = req.body as z.infer<typeof coachSchema>
    // La cuota y los datos del usuario se consultan a la vez
    const [cuota, ctx] = await Promise.all([hayCuota(req, res, 'coach'), construirContexto(req.user!.userId)])
    if (!cuota) return
    // Lo fijo va primero y lo del usuario al final: Gemini reutiliza (caché implícita) el
    // prefijo repetido entre pedidos y responde más rápido
    const sistema = `${PERSONALIDAD}

CÓMO RESPONDER:
- Respuestas cortas (máx. ~120 palabras) salvo que pida que le expliques la app, un módulo o una
  función: ahí explica paso a paso y con detalle (dónde está el botón, qué hace, qué pasa después).
- Si pregunta por sus finanzas, analiza con sus datos: compara meses del historial, categorías que
  se pasan, deudas más caras, pagos pendientes, y da UNA acción concreta con su impacto.
- Si pregunta por un movimiento ("¿por qué bajó mi saldo?", "¿qué fue ese pago?"), búscalo en los
  últimos movimientos y explícalo.
- Si pide registrar, crear, pagar, ahorrar o prestar algo: propón las "acciones" y di algo como
  "Te dejé listo el registro abajo: revísalo y confírmalo". NUNCA digas que ya quedó guardado.
  Si falta un dato imprescindible (ej. la cuota de una deuda), pregúntalo en la respuesta.
- "ir": sugiere la pantalla adecuada cuando ayude (ej. al explicar el presupuesto → /gestion?tab=presupuesto).
- Cierra, cuando tenga sentido, con una pregunta que invite a actuar.

${REGLAS_ACCIONES}

${REGLAS_SIMULACION}

═══ MANUAL DE LA APP ═══
${MANUAL_KIRI}

═══ DATOS REALES DEL USUARIO ═══
${contextoComoTexto(ctx)}${pantalla ? `\n\nEl usuario está ahora en la pantalla: ${pantalla}` : ''}`

    const turnos: TurnoIA[] = [
      ...historial.slice(-10).map(h => ({ role: (h.rol === 'coach' ? 'model' : 'user') as 'user' | 'model', parts: [{ text: h.texto }] })),
      { role: 'user', parts: [{ text: mensaje }] },
    ]
    const out = await generarJSON<{ respuesta?: string; acciones?: unknown; sugerencias?: unknown; ir?: { ruta?: string; etiqueta?: string } | null; simulacion?: unknown }>({
      sistema: await enIdioma(req, sistema), turnos, esquema: ESQUEMA_COACH, temperatura: 0.5, modo: 'rapido',
    })
    const uso = await sumarUso(req.user!.userId, 'coach', cuota)
    res.json({
      uso,
      respuesta: String(out.respuesta ?? '').trim() || 'No te entendí bien, ¿me lo cuentas de otra forma?',
      acciones: normalizarAcciones(out.acciones, ctx),
      sugerencias: Array.isArray(out.sugerencias) ? out.sugerencias.filter((s): s is string => typeof s === 'string').slice(0, 3) : [],
      ir: out.ir?.ruta && RUTAS.includes(out.ir.ruta) ? { ruta: out.ir.ruta, etiqueta: String(out.ir.etiqueta ?? 'Ir') } : null,
      // Escenario de ahorro o de compra a cuotas: el frontend calcula las cifras
      simulacion: normalizarSimulacion(out.simulacion),    })
  } catch (error) {
    responderError(res, error, 'coach')
  }
})

// ─── POST /ai/dictado — lo que el usuario dijo por voz ────────────────────────

// Texto (reconocimiento de voz del navegador) o el audio grabado: en la app de
// iPhone el reconocimiento del navegador no funciona y la IA escucha el audio.
const dictadoSchema = z.object({
  transcripcion: z.string().trim().min(1).max(3000).optional(),
  audio: z.object({
    data: z.string().min(100).max(6_000_000),
    mimeType: z.enum(['audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/x-m4a']),
  }).strict().optional(),
}).strict().refine(b => !!b.transcripcion || !!b.audio, { message: 'Falta lo que dijiste' })

const ESQUEMA_EXTRACCION = {
  type: 'OBJECT',
  properties: {
    // Nada se guarda hasta que el usuario confirma: antes decía "¡Listo! Ya registré…"
    transcripcion: { type: 'STRING', description: 'Lo que dijo el usuario, palabra por palabra y bien escrito (montos en números: "18 mil" → "18.000")' },
    resumen: { type: 'STRING', description: 'Qué entendiste y a dónde va cada cosa, en 1-3 frases cálidas. Todavía NO está guardado: el usuario lo revisa y confirma, así que di "te preparé" o "revisa y confirma", nunca "ya registré" ni "listo, guardado"' },
    acciones: { type: 'ARRAY', items: ESQUEMA_ACCION },
    confianza: { type: 'STRING', enum: ['alta', 'media', 'baja'] },
  },
  required: ['transcripcion', 'resumen', 'acciones', 'confianza'],
}

router.post('/dictado', limiteIA, validate(dictadoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { transcripcion, audio } = req.body as z.infer<typeof dictadoSchema>
    const [cuota, ctx] = await Promise.all([hayCuota(req, res, 'dictado'), construirContexto(req.user!.userId)])
    if (!cuota) return
    const sistema = `${PERSONALIDAD}

El usuario dictó por voz lo que hizo con su plata. Conviértelo en acciones para registrar en Kiri.
${audio ? `Te llega el AUDIO de lo que dijo (español de Colombia). Escúchalo completo y escribe en
"transcripcion" lo que dijo. Entiende la jerga: "luca"/"lucas" = mil pesos, "palo"/"palos" =
millón, "una barra" = mil, "medio palo" = 500.000.` : `El texto viene de reconocimiento de voz: puede tener errores ("mil" mal escrito, nombres raros);
interpreta con sentido común. Jerga: "luca" = mil pesos, "palo" = millón.`} Relaciona lo que dice con SUS datos: si nombra una obligación,
bolsillo, categoría o persona que existe, usa ese id.

${REGLAS_ACCIONES}

═══ DATOS REALES DEL USUARIO ═══
${contextoComoTexto(ctx)}`
    const out = await generarJSON<{ transcripcion?: string; resumen?: string; acciones?: unknown; confianza?: string }>({
      sistema: await enIdioma(req, sistema), turnos: [{ role: 'user', parts: audio
        ? [{ inlineData: { mimeType: audio.mimeType, data: audio.data } }, { text: 'Este es el audio de mi dictado.' }]
        : [{ text: `Dictado: "${transcripcion}"` }] }], esquema: ESQUEMA_EXTRACCION, temperatura: 0.2, modo: 'rapido',
    })
    const uso = await sumarUso(req.user!.userId, 'dictado', cuota)
    res.json({
      uso,
      transcripcion: String(out.transcripcion ?? transcripcion ?? '').trim(),
      resumen: String(out.resumen ?? ''),
      acciones: normalizarAcciones(out.acciones, ctx),
      confianza: ['alta', 'media', 'baja'].includes(String(out.confianza)) ? out.confianza : 'media',
    })
  } catch (error) {
    responderError(res, error, 'dictado')
  }
})

// ─── POST /ai/recibo — foto de un recibo o factura ────────────────────────────

const reciboSchema = z.object({
  imageBase64: z.string().min(100).max(9_000_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']),
}).strict()

const ESQUEMA_RECIBO = {
  type: 'OBJECT',
  properties: {
    esRecibo: { type: 'BOOLEAN', description: 'false si la imagen no es un recibo, factura, comprobante o extracto' },
    establecimiento: { type: 'STRING', description: 'Comercio o entidad. Vacío si no se lee.' },
    fecha: { type: 'STRING', nullable: true, description: 'YYYY-MM-DD si se lee' },
    total: { type: 'NUMBER', description: 'Total pagado en pesos (entero). 0 si no se lee.' },
    items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { descripcion: { type: 'STRING' }, monto: { type: 'NUMBER' } }, required: ['descripcion', 'monto'] } },
    nombreClaro: { type: 'BOOLEAN', description: 'true si se entiende qué se compró o pagó (comercio o concepto)' },
    confianza: { type: 'STRING', enum: ['alta', 'media', 'baja'] },
    acciones: { type: 'ARRAY', items: ESQUEMA_ACCION },
  },
  required: ['esRecibo', 'establecimiento', 'total', 'items', 'nombreClaro', 'confianza', 'acciones'],
}

router.post('/recibo', limiteIA, validate(reciboSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { imageBase64, mimeType } = req.body as z.infer<typeof reciboSchema>
    const [cuota, ctx] = await Promise.all([hayCuota(req, res, 'escaneo'), construirContexto(req.user!.userId)])
    if (!cuota) return
    const sistema = `Eres el lector de recibos de Kiri Finance (Colombia, pesos COP).
Lee la imagen y extrae comercio, fecha, total e ítems. En Colombia el punto separa miles
("$12.500" = 12500) y la coma los decimales; el total suele ser el valor más grande al final
("TOTAL", "VALOR A PAGAR", "TOTAL A PAGAR"). Ignora propinas sugeridas no pagadas.
Si el recibo muestra que se pagó con una de las tarjetas de crédito del usuario (franquicia o banco
que coincide con una sola), pon tarjetaId; si dice débito, efectivo, PSE o no es claro, null.

Luego propone UNA acción para registrar el total (o [] si no hay total):
- Factura de un servicio o pago recurrente que coincide con un GASTO FIJO o DEUDA del usuario
  (luz, agua, gas, internet, celular, arriendo, extracto de su tarjeta, cuota) → pago_obligacion
  con ese id.
- Compra normal → gasto, con la categoría que mejor encaje y esHormiga si es pequeña/cotidiana.
- Si se lee el valor pero NO se entiende a qué corresponde → sin_destino (nombreClaro=false).
Si la imagen no es un recibo (esRecibo=false), acciones = [].

${REGLAS_ACCIONES}

═══ DATOS REALES DEL USUARIO ═══
${contextoComoTexto(ctx)}`
    const out = await generarJSON<{ esRecibo?: boolean; establecimiento?: string; fecha?: string | null; total?: number; items?: { descripcion?: string; monto?: number }[]; nombreClaro?: boolean; confianza?: string; acciones?: unknown }>({
      sistema: await enIdioma(req, sistema),
      turnos: [{ role: 'user', parts: [{ inlineData: { mimeType, data: imageBase64 } }, { text: 'Lee este recibo.' }] }],
      esquema: ESQUEMA_RECIBO, temperatura: 0.1, timeoutMs: 45000, modo: 'preciso',
    })
    const total = Math.round(Math.abs(Number(out.total) || 0))
    let acciones = normalizarAcciones(out.acciones, ctx)
    // Leyó el valor pero no propuso nada: que el usuario elija el destino
    if (out.esRecibo !== false && total > 0 && acciones.length === 0) {
      acciones = normalizarAcciones([{ tipo: 'sin_destino', nombre: out.nombreClaro ? out.establecimiento : '', monto: total }], ctx)
    }
    const uso = await sumarUso(req.user!.userId, 'escaneo', cuota)
    res.json({
      uso,
      esRecibo: out.esRecibo !== false,
      establecimiento: String(out.establecimiento ?? '').trim(),
      fecha: typeof out.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(out.fecha) ? out.fecha : null,
      total,
      items: (out.items ?? [])
        .map(i => ({ descripcion: String(i.descripcion ?? '').trim(), monto: Math.round(Math.abs(Number(i.monto) || 0)) }))
        .filter(i => i.descripcion && i.monto > 0)
        .slice(0, 40),
      nombreClaro: out.nombreClaro !== false,
      confianza: ['alta', 'media', 'baja'].includes(String(out.confianza)) ? out.confianza : 'media',
      acciones,
    })
  } catch (error) {
    responderError(res, error, 'recibo')
  }
})

export default router
