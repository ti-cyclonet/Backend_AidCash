/**
 * Lee una alerta del banco ("Compraste $45.000 en EXITO con tu T.Cred *1234,
 * el 08/12/2026 a las 14:32") y saca el movimiento: gasto o ingreso, monto,
 * comercio, últimos 4 dígitos, medio y fecha.
 *
 * Primero con patrones (rápido, gratis y sin mandar el texto a nadie). Si no
 * se entiende, entrante.ts le pregunta a Gemini con leerConIA().
 */
import { generarJSON, iaConfigurada } from '../ai/gemini.js'

export type TipoMovimiento = 'gasto' | 'ingreso'
export type MedioMovimiento = 'tarjeta_credito' | 'debito' | 'cuenta'

export interface MovimientoLeido {
  tipo: TipoMovimiento
  monto: number
  comercio: string
  ultimos4: string | null
  medio: MedioMovimiento | null
  fecha: Date
}

/** "45.000" · "45.000,00" · "45,000.00" · "1.234.567" → número */
export function leerMonto(txt: string): number | null {
  const limpio = txt.replace(/\s/g, '')
  if (!/\d/.test(limpio)) return null
  const ultPunto = limpio.lastIndexOf('.'), ultComa = limpio.lastIndexOf(',')
  let entero = limpio, decimales = ''
  if (ultPunto >= 0 && ultComa >= 0) {
    // Los dos: el último es el decimal
    const sep = ultPunto > ultComa ? '.' : ','
    const i = limpio.lastIndexOf(sep)
    entero = limpio.slice(0, i); decimales = limpio.slice(i + 1)
  } else {
    const sep = ultPunto >= 0 ? '.' : ultComa >= 0 ? ',' : ''
    if (sep) {
      const partes = limpio.split(sep)
      const cola = partes[partes.length - 1]
      // Un solo separador seguido de 1 o 2 dígitos = decimales; si no, miles
      if (partes.length === 2 && cola.length <= 2) { entero = partes[0]; decimales = cola }
    }
  }
  const n = Number(entero.replace(/[.,]/g, '') + (decimales ? '.' + decimales : ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

const sinTildes = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '')

// Lo que NO es un movimiento: códigos, inicios de sesión, cambios de clave, publicidad
const NO_ES_MOVIMIENTO = /(codigo|clave dinamica|clave temporal|otp|inicio de sesion|iniciaste sesion|ingreso a (tu|la) (app|banca)|cambio de (clave|contrasena)|actualizaste tus datos|extracto|certificado|te invitamos|promocion|oferta)/i
// Dicen sin duda que entró plata ("Si recibiste este correo por error" no cuenta)
const INGRESO_SEGURO = /(recibiste(?! (?:este|un|el) (?:correo|mensaje|email))|te (?:llego|llegaron|enviaron|transfirieron|consignaron|abonaron|pagaron)|abono a (?:tu|su) cuenta|pago de nomina|reembolso|reversion|transferencia recibida|entrada de dinero)/i
// También salen en los pies de página ("seguro de depósitos Fogafín"): valen si van antes que el gasto
const INGRESO_POSIBLE = /(abonamos|abono|consignacion|deposito|nomina|devolucion)/i
const ES_GASTO = /(compraste|compra|consumo|pagaste|pago|transferiste|transferencia|enviaste|retiraste|retiro|avance|debito|cargo|cobro)/i

const MONTO = /(?:\$|cop|col\$|usd|us\$)\s?([\d][\d.,]*)/i

// Fecha "08/12/2026" (o 08-12-26) y hora "14:32"
function leerFecha(texto: string, porDefecto: Date): Date {
  // También "2026/12/20" (Davivienda): se voltea a día/mes/año
  const alReves = texto.match(/\b(20\d{2})[/-](\d{1,2})[/-](\d{1,2})\b/)
  const f = alReves ? [alReves[0], alReves[3], alReves[2], alReves[1]] : texto.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/)
  const h = texto.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?/i)
  if (!f) return porDefecto
  let anio = Number(f[3]); if (anio < 100) anio += 2000
  const dia = Number(f[1]), mes = Number(f[2]) - 1
  let hora = h ? Number(h[1]) : 12
  const min = h ? Number(h[2]) : 0
  if (h?.[3] && /p/i.test(h[3]) && hora < 12) hora += 12
  if (h?.[3] && /a/i.test(h[3]) && hora === 12) hora = 0
  const d = new Date(anio, mes, dia, hora, min)
  // Fechas absurdas (o del futuro lejano): se usa la del correo
  if (isNaN(d.getTime()) || mes > 11 || dia > 31 || Math.abs(d.getTime() - porDefecto.getTime()) > 45 * 864e5) return porDefecto
  return d
}

function limpiarComercio(c: string): string {
  return c.replace(/\s+/g, ' ').replace(/^[*.,;:\-\s"'(]+|[*.,;:\-\s"'(]+$/g, '').trim().slice(0, 80)
}

const LETRAS = String.raw`[A-Za-z0-9ÁÉÍÓÚÑÜáéíóúñü&'’*#./_@()+ -]`
/** Dónde termina el nombre del comercio */
const CORTE = String.raw`(?=\s+(?:con\s+(?:tu|su|la|el|una?|t\.?\s?c|t\.?\s?d|tarjeta|cargo|cuenta|clave)|desde|el\s+(?:d[ií]a\s+)?\d|el\s+(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)|a\s+las?\s+\d|por\s+(?:\$|cop|valor|un|compra|concepto|\d)|tu|t\.?\s?cred|t\.?\s?deb|cuenta|en\s+(?:tu|su|la|el)|hoy|hora|fecha|valor|monto|aprobad[ao]|fue|ha sido)(?![a-záéíóúñ])|\s+\d{1,4}[:/]\d{1,2}(?!\d)|\.(?:\s|$)|[,;\n]|$)`
/** Lo que parece un comercio pero es parte de la frase */
const NO_ES_COMERCIO = /^(?:tu|su|sus|tus|nuestr[ao]s?|cualquier|caso|l[ií]nea|internet|pesos|colombia|d[oó]lares|efectivo|cuotas?|(?:las?|los|el)(?:\s+\d|$)|trav[eé]s|partir|nombre|cuenta|tarjeta|un[ao]?|este|esta|que|(?:la|el|las|los)\s+(?:cuenta|tarjeta|comercio|establecimiento|app|aplicaci[oó]n|sucursal|fecha|d[ií]a|ciudad|cajero|banco|l[ií]nea|n[uú]mero|transacci[oó]n|correo))(?![a-záéíóúñ])/i
const vale = (c: string) => c.length >= 2 && /[a-zá-ú]/i.test(c) && !NO_ES_COMERCIO.test(c)

// "Lugar de Transacción: FRISBY BQUILLA Hora: …", "Comercio FRISBY Valor…"
const FIN_CAMPO = String.raw`(?=\s+(?:fecha|hora|valor|monto|total|tarjeta|cuenta|ciudad|saldo|n[uú]mero|no\.|cuotas?|clase|tipo|medio|producto|estado|referencia|autorizaci[oó]n|canal|descripci[oó]n|concepto|motivo|banco|aprobad[ao]|si|para|con (?:tu|su))(?![a-záéíóúñ])|\s*\$|\.(?:\s|$)|[;,|]|$)`
const CAMPOS = [
  new RegExp(String.raw`(?:nombre del (?:comercio|establecimiento)|comercio|establecimiento(?: comercial)?|lugar de (?:la )?(?:transacci[oó]n|compra)|punto de venta)\s*:?\s+(${LETRAS}{2,70}?)` + FIN_CAMPO, 'gi'),
  new RegExp(String.raw`(?:lugar|tienda|destinatario|beneficiario|destino|descripci[oó]n|detalle|concepto|realizad[oa] en)\s*:\s*(${LETRAS}{2,70}?)` + FIN_CAMPO, 'gi'),
]

// "en EXITO CALLE 80 con tu…", "a JUAN PEREZ desde…", "de NOMINA EMPRESA S.A.S"
function leerComercio(texto: string, tipo: TipoMovimiento): string | null {
  const buscar = (donde: string, patrones: RegExp[]) => {
    for (const p of patrones) for (const m of donde.matchAll(p)) {
      const c = limpiarComercio(m[1])
      if (vale(c)) return c
    }
    return null
  }
  const tras_ = (palabra: string) => new RegExp(String.raw`\b${palabra}\s+(${LETRAS}{2,60}?)` + CORTE, 'gi')
  const patrones = (tipo === 'gasto' ? ['en', 'a'] : ['de', 'por']).map(tras_)
  // Primero justo después del monto (antes suele estar el saludo) y si no,
  // cerca de él: más lejos ya es el pie de página del correo
  const i = Math.max(0, texto.search(MONTO))
  return buscar(texto, CAMPOS)
    ?? buscar(texto.slice(i, i + 160), patrones)
    ?? buscar(texto.slice(Math.max(0, i - 160), i + 60), patrones)
}

/**
 * Lee una alerta con patrones. Devuelve null si no parece un movimiento o si
 * no se pudo entender (entonces se intenta con IA).
 */
export function leerAlerta(textoCrudo: string, fechaCorreo: Date = new Date()): MovimientoLeido | null {
  const texto = textoCrudo.replace(/\s+/g, ' ').replace(/\bE\.\s?D\.\s?S\.?(?=\s)/g, 'EDS').trim()
  const plano = sinTildes(texto)
  if (!texto || NO_ES_MOVIMIENTO.test(plano) && !MONTO.test(texto)) return null
  const mMonto = texto.match(MONTO)
  const monto = mMonto ? leerMonto(mMonto[1]) : null
  if (!monto) return null

  const iGasto = plano.search(ES_GASTO), iPosible = plano.search(INGRESO_POSIBLE)
  const tipo: TipoMovimiento | null = INGRESO_SEGURO.test(plano) || (iPosible >= 0 && (iGasto < 0 || iPosible < iGasto)) ? 'ingreso' : iGasto >= 0 ? 'gasto' : null
  if (!tipo) return null

  const ult = texto.match(/(?:\*|terminad[ao] en\s*|finalizad[ao] en\s*|no\.?\s*|x{2,})(\d{4})\b/i)
  const medio: MedioMovimiento | null = /(t\.?\s?cred|tarjeta de credito|tc\b|credito)/i.test(plano) ? 'tarjeta_credito'
    : /(t\.?\s?deb|tarjeta debito|tarjeta de debito|debito)/i.test(plano) ? 'debito'
    : /(cuenta|ahorros|corriente)/i.test(plano) ? 'cuenta' : null

  return {
    tipo,
    monto,
    comercio: leerComercio(texto, tipo) ?? (tipo === 'ingreso' ? 'Ingreso' : 'Gasto'),
    ultimos4: ult ? ult[1] : null,
    medio,
    fecha: leerFecha(texto, fechaCorreo),
  }
}

const ESQUEMA = {
  type: 'OBJECT',
  properties: {
    esMovimiento: { type: 'BOOLEAN' },
    tipo: { type: 'STRING', enum: ['gasto', 'ingreso'] },
    monto: { type: 'NUMBER' },
    comercio: { type: 'STRING' },
    ultimos4: { type: 'STRING', nullable: true },
    medio: { type: 'STRING', enum: ['tarjeta_credito', 'debito', 'cuenta'], nullable: true },
  },
  required: ['esMovimiento'],
}

/** Plan B con Gemini cuando los patrones no entienden la alerta */
export async function leerConIA(texto: string, fechaCorreo: Date): Promise<MovimientoLeido | null> {
  if (!iaConfigurada()) return null
  try {
    const r = await generarJSON<{ esMovimiento: boolean; tipo?: TipoMovimiento; monto?: number; comercio?: string; ultimos4?: string | null; medio?: MedioMovimiento | null }>({
      sistema: 'Lees alertas de bancos colombianos (compras, pagos, transferencias, retiros, consignaciones). '
        + 'Si el texto NO informa un movimiento de plata ya hecho (códigos, inicios de sesión, publicidad, extractos), esMovimiento=false. '
        + 'tipo: gasto si salió plata, ingreso si entró. monto en pesos, sin separadores. comercio: dónde se compró, a quién se le envió o de quién llegó, corto y como lo diría una persona. '
        + 'Si es una compra busca bien el nombre del comercio (puede venir como lugar, establecimiento o descripción); si no aparece, deja comercio vacío. '
        + 'ultimos4: los 4 dígitos de la tarjeta o cuenta si aparecen.',
      turnos: [{ role: 'user', parts: [{ text: texto.slice(0, 3000) }] }],
      esquema: ESQUEMA,
      temperatura: 0,
      timeoutMs: 20000,
    })
    if (!r.esMovimiento || !r.tipo || !(Number(r.monto) > 0)) return null
    return {
      tipo: r.tipo,
      monto: Math.round(Number(r.monto) * 100) / 100,
      comercio: limpiarComercio(r.comercio || (r.tipo === 'ingreso' ? 'Ingreso' : 'Gasto')),
      ultimos4: r.ultimos4 && /^\d{4}$/.test(r.ultimos4) ? r.ultimos4 : null,
      medio: r.medio ?? null,
      fecha: leerFecha(texto, fechaCorreo),
    }
  } catch (e) {
    console.warn('[MovimientosCorreo] IA no pudo leer la alerta:', (e as Error).message)
    return null
  }
}
