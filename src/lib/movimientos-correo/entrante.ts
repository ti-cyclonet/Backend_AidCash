/**
 * Correo que llega a <codigo>@<dominio> (las alertas del banco que el usuario
 * reenvía). Pasos:
 *
 * 1. ¿De quién es la dirección? (User.correoMovimientos)
 * 2. ¿Es la confirmación del reenvío de Gmail? → se guarda el enlace y se le
 *    avisa al usuario para que lo apruebe con un toque.
 * 3. Seguridad: el remitente tiene que ser un banco conocido (bancos.ts) y el
 *    correo traer una firma DKIM válida de ese mismo dominio. La firma DKIM
 *    sobrevive al reenvío automático, así que se puede comprobar aquí. Sin eso
 *    cualquiera podría meterle movimientos falsos escribiéndole a su dirección.
 *    También vale un reenvío a mano desde el correo de su propia cuenta (firmado).
 * 4. Se lee el movimiento (patrones y, si no, Gemini) y queda pendiente de
 *    confirmar, con una notificación: "¿Registramos $45.000 en Éxito?". Ahí mismo
 *    se decide qué es (comercios.ts): nombre, categoría y si es gasto hormiga.
 */
import { createHash, randomBytes } from 'crypto'
import { simpleParser } from 'mailparser'
import { dkimVerify } from 'mailauth/lib/dkim/verify.js'
import { prisma } from '../../config/database.js'
import { env } from '../../config/env.js'
import { sendPushToUser } from '../push.js'
import { normalizarTexto } from '../categorias.js'
import { bancoPorDominio, dominioDe, firmaAlineada } from './bancos.js'
import { leerAlerta, leerConIA, type MovimientoLeido } from './leer.js'
import { clasificarGasto, comercioDesconocido, nombreBonito, type Clasificacion } from './comercios.js'

export type ResultadoCorreo =
  | 'sin_destinatario' | 'usuario_desconocido' | 'confirmacion_gmail'
  | 'remitente_no_valido' | 'firma_no_valida' | 'no_es_movimiento' | 'duplicado' | 'creado'

// ─── La dirección de cada usuario ───────────────────────────────────────────

const ALFABETO = 'abcdefghijkmnpqrstuvwxyz23456789' // sin 0/o/1/l para dictarla sin errores

export function nuevoCodigo(): string {
  const b = randomBytes(10)
  let c = ''
  for (let i = 0; i < 10; i++) c += ALFABETO[b[i] % ALFABETO.length]
  return `k${c}`
}

export const direccionDe = (codigo: string) => `${codigo}@${env.CORREO_MOVIMIENTOS_DOMINIO}`

/** La dirección del usuario; se crea la primera vez que la pide */
export async function asegurarDireccion(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { correoMovimientos: true } })
  if (u?.correoMovimientos) return u.correoMovimientos
  return cambiarDireccion(userId)
}

/** Dirección nueva (por si la anterior se filtró): la vieja deja de recibir */
export async function cambiarDireccion(userId: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const codigo = nuevoCodigo()
    try {
      await prisma.user.update({ where: { id: userId }, data: { correoMovimientos: codigo, correoMovimientosDesde: null, reenvioGmailUrl: null } })
      return codigo
    } catch { /* choque de código (casi imposible): otro intento */ }
  }
  throw new Error('No se pudo crear la dirección')
}

// ─── Procesar un correo ─────────────────────────────────────────────────────

export interface CorreoEntrante {
  /** Correo completo (RFC 822) tal como llegó */
  crudo: string | Buffer
  /** Destinatarios del sobre (SES los manda aparte); si faltan se usan To/Cc */
  destinatarios?: string[]
  /** Solo pruebas locales (nunca en producción): no exigir la firma DKIM */
  sinFirma?: boolean
  /** Pruebas: DNS de mentira para las llaves DKIM */
  resolver?: (nombre: string, tipo: string) => Promise<unknown>
}

const huellaDe = (banco: string, m: MovimientoLeido) => createHash('sha256')
  .update([banco, m.tipo, m.monto.toFixed(2), m.ultimos4 ?? '', m.fecha.toISOString().slice(0, 16), normalizarTexto(m.comercio)].join('|'))
  .digest('hex').slice(0, 40)

const fmt = (n: number) => '$' + Math.round(n).toLocaleString('es-CO')

/** El código de Kiri dentro de las direcciones a las que llegó */
function codigoDeDestinatarios(lista: string[]): string | null {
  const dominio = env.CORREO_MOVIMIENTOS_DOMINIO.toLowerCase()
  for (const d of lista) {
    const m = d.toLowerCase().match(/([a-z0-9._+-]+)@([a-z0-9.-]+)/)
    if (m && m[2] === dominio) return m[1].split('+')[0]
  }
  return null
}

/**
 * Qué es un movimiento ya leído. Si los patrones no hallaron el comercio, se le
 * pregunta a Gemini con el texto de la alerta antes de rendirse.
 */
async function identificar(userId: string, mov: Pick<MovimientoLeido, 'tipo' | 'monto' | 'comercio'>, texto: string, fecha: Date, conIA = true): Promise<{ comercio: string; clasificacion: Clasificacion; resuelto: boolean }> {
  let comercio = mov.comercio
  if (comercioDesconocido(comercio) && conIA) {
    const ia = await leerConIA(texto, fecha)
    if (ia && !comercioDesconocido(ia.comercio)) comercio = ia.comercio
  }
  const clasificacion: Clasificacion = mov.tipo === 'gasto'
    ? await clasificarGasto(userId, comercio, mov.monto, { conIA })
    : { nombre: comercioDesconocido(comercio) ? '' : nombreBonito(comercio), rubro: null, budgetCategoryId: null, esHormiga: false }
  return { comercio, clasificacion, resuelto: conIA || (mov.tipo === 'gasto' ? !!clasificacion.rubro : !!clasificacion.nombre) }
}

/** Con cuántos movimientos viejos se le pregunta a la IA cada vez que se abre la lista */
const MAX_IA_POR_CARGA = 8

/**
 * Movimientos pendientes que llegaron antes de saber identificar comercios
 * (salían solo como "Gasto"): se vuelven a leer del texto guardado.
 */
export async function clasificarPendientes(userId: string): Promise<void> {
  const viejos = await prisma.movimientoBanco.findMany({ where: { userId, estado: 'pendiente', clasificado: false }, orderBy: { fecha: 'desc' }, take: 100 })
  if (!viejos.length) return
  const procesar = async (m: typeof viejos[number], conIA: boolean) => {
    const tipo = m.tipo as MovimientoLeido['tipo']
    const releido = leerAlerta(m.textoOriginal, m.fecha)
    const comercio = comercioDesconocido(m.comercio) && releido?.tipo === tipo ? releido.comercio : m.comercio
    const r = await identificar(userId, { tipo, monto: Number(m.monto), comercio }, m.textoOriginal, m.fecha, conIA)
    if (!r.resuelto) return false
    await prisma.movimientoBanco.updateMany({
      where: { id: m.id, estado: 'pendiente' },
      data: { comercio: r.comercio, nombreSugerido: r.clasificacion.nombre || null, rubro: r.clasificacion.rubro, budgetCategoryId: r.clasificacion.budgetCategoryId ?? m.budgetCategoryId, esHormiga: r.clasificacion.esHormiga, clasificado: true },
    })
    return true
  }
  const listos = await Promise.all(viejos.map(m => procesar(m, false).catch(() => false)))
  await Promise.all(viejos.filter((_, i) => !listos[i]).slice(0, MAX_IA_POR_CARGA).map(m => procesar(m, true).catch(() => false)))
}

export async function procesarCorreo(correo: CorreoEntrante): Promise<{ resultado: ResultadoCorreo; movimientoId?: string }> {
  const parsed = await simpleParser(correo.crudo)
  const direcciones = (x: typeof parsed.to) => (Array.isArray(x) ? x : x ? [x] : []).flatMap(a => a.value.map(v => v.address ?? ''))
  const destinatarios = correo.destinatarios?.length ? correo.destinatarios : [...direcciones(parsed.to), ...direcciones(parsed.cc)]
  const codigo = codigoDeDestinatarios(destinatarios)
  if (!codigo) return { resultado: 'sin_destinatario' }

  const user = await prisma.user.findUnique({ where: { correoMovimientos: codigo }, select: { id: true, correo: true, correoMovimientosDesde: true } })
  if (!user) return { resultado: 'usuario_desconocido' }

  const de = parsed.from?.value?.[0]?.address?.toLowerCase() ?? ''
  const dominio = dominioDe(de)
  const asunto = parsed.subject ?? ''
  const texto = (parsed.text || (typeof parsed.html === 'string' ? parsed.html.replace(/<[^>]+>/g, ' ') : '')).replace(/\s+/g, ' ').trim()

  // Firmas DKIM válidas del correo (dominios que lo respaldan)
  const firmas = await dkimVerify(Buffer.isBuffer(correo.crudo) ? correo.crudo : Buffer.from(correo.crudo), correo.resolver ? { resolver: correo.resolver as never } : undefined)
    .then(r => r.results.filter(x => x.status?.result === 'pass').map(x => x.signingDomain.toLowerCase()))
    .catch(() => [] as string[])
  const sinFirma = !!correo.sinFirma && env.NODE_ENV !== 'production'
  const firmadoPor = (d: string) => sinFirma || firmas.some(f => firmaAlineada(f, d))

  // 2. Confirmación del reenvío de Gmail: se le pasa el enlace al usuario
  if (de === 'forwarding-noreply@google.com' && firmadoPor('google.com')) {
    const enlace = (parsed.text ?? '').match(/https:\/\/mail(?:-settings)?\.google\.com\/mail\/[^\s"<>)]+/)?.[0] ?? null
    await prisma.user.update({ where: { id: user.id }, data: { reenvioGmailUrl: enlace } })
    sendPushToUser(user.id, {
      title: 'Aprueba el reenvío en Gmail',
      body: 'Gmail pide confirmar que las alertas de tu banco lleguen a Kiri. Toca para aprobarlo.',
      tag: 'reenvio-gmail', url: '/movimientos',
    }).catch(() => {})
    return { resultado: 'confirmacion_gmail' }
  }

  // 3. Seguridad: un banco conocido con su firma, o el propio usuario reenviando a mano
  const banco = bancoPorDominio(dominio)
  const reenvioPropio = !!user.correo && de === user.correo.toLowerCase() && firmadoPor(dominio)
  if (!banco && !reenvioPropio) {
    console.warn(`[MovimientosCorreo] remitente no reconocido: ${dominio || '(sin remitente)'}`)
    return { resultado: 'remitente_no_valido' }
  }
  if (banco && !firmadoPor(dominio)) {
    console.warn(`[MovimientosCorreo] ${dominio} sin firma DKIM válida (firmas: ${firmas.join(', ') || 'ninguna'})`)
    return { resultado: 'firma_no_valida' }
  }
  // Reenviado a mano: el banco es el del correo original que va adentro
  const bancoNombre = banco?.nombre
    ?? bancoPorDominio(dominioDe(texto.match(/(?:de|from):\s*[^<\n]*<?([^\s>]+@[^\s>]+)>?/i)?.[1] ?? ''))?.nombre
    ?? 'Tu banco'

  // 4. Leer el movimiento
  const fechaCorreo = parsed.date ?? new Date()
  const cuerpo = `${asunto}. ${texto}`.slice(0, 4000)
  let mov = leerAlerta(cuerpo, fechaCorreo)
  const lectura = mov ? 'patron' : 'ia'
  if (!mov) mov = await leerConIA(cuerpo, fechaCorreo)
  if (!mov) return { resultado: 'no_es_movimiento' }

  // Ya llegan correos del banco: el reenvío quedó funcionando
  if (!user.correoMovimientosDesde) await prisma.user.update({ where: { id: user.id }, data: { correoMovimientosDesde: new Date(), reenvioGmailUrl: null } })

  const huella = huellaDe(bancoNombre, mov)
  const ya = await prisma.movimientoBanco.findUnique({ where: { userId_huella: { userId: user.id, huella } }, select: { id: true } })
  if (ya) return { resultado: 'duplicado', movimientoId: ya.id }

  const { comercio, clasificacion: c } = await identificar(user.id, mov, cuerpo, fechaCorreo)
  const categoria = c.budgetCategoryId ? await prisma.budgetCategory.findUnique({ where: { id: c.budgetCategoryId }, select: { nombre: true } }) : null
  const creado = await prisma.movimientoBanco.create({
    data: {
      userId: user.id, tipo: mov.tipo, monto: mov.monto, comercio, banco: bancoNombre,
      ultimos4: mov.ultimos4, medio: mov.medio, fecha: mov.fecha, lectura, textoOriginal: cuerpo.slice(0, 1500),
      huella, budgetCategoryId: c.budgetCategoryId, nombreSugerido: c.nombre || null, rubro: c.rubro, esHormiga: c.esHormiga, clasificado: true,
    },
  })

  sendPushToUser(user.id, {
    title: mov.tipo === 'ingreso' ? '¿Te llegó esta plata?' : c.nombre ? '¿Lo registramos como gasto?' : '¿En qué fue este gasto?',
    body: mov.tipo === 'ingreso'
      ? `${fmt(mov.monto)}${c.nombre ? ` de ${c.nombre}` : ''}. Toca para registrarlo como ingreso.`
      : c.nombre ? `${fmt(mov.monto)} · ${c.nombre}${categoria ? ` · ${categoria.nombre}` : ''}`
      : `${fmt(mov.monto)} con ${bancoNombre}. Ponle nombre y regístralo.`,
    tag: `movimiento-${creado.id}`, url: '/movimientos',
  }).catch(() => {})

  return { resultado: 'creado', movimientoId: creado.id }
}
