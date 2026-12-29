/**
 * De quién viene un correo reenviado y si se puede confiar en él.
 *
 * "Redirigir a" (Outlook) deja al banco como remitente, pero a veces cambia el
 * mensaje y rompe su firma DKIM: ahí se acepta si Microsoft o Google certifican
 * (cadena ARC) que la firma del banco era válida cuando ellos lo recibieron.
 *
 * "Reenviar a" llega desde el correo del usuario. Vale si es el de su cuenta o
 * uno que ya dijo que es suyo; si es otro, se le pregunta una vez.
 */
import { arc } from 'mailauth/lib/arc/index.js'
import { Prisma } from '@prisma/client'
import { prisma } from '../../config/database.js'
import { avisar } from '../push.js'
import { normalizarTexto } from '../categorias.js'
import { BANCOS_CORREO, bancoPorDominio, dominioDe, firmaAlineada, type BancoCorreo } from './bancos.js'

/** Quienes certifican lo que recibieron: los correos que la gente usa */
const CERTIFICAN = ['microsoft.com', 'outlook.com', 'google.com']
const deConfianza = (d: string) => CERTIFICAN.some(b => d === b || d.endsWith('.' + b))

type Eslabon = Record<string, { original?: unknown; parsed?: Record<string, { value?: string }> } | undefined>

/** ¿Un proveedor de confianza recibió este correo con la firma válida de `dominio`? */
export async function certificadoPorArc(datos: Parameters<typeof arc>[0] | undefined, dominio: string, resolver?: unknown): Promise<boolean> {
  const cadena = (datos as { chain?: Eslabon[] | false } | undefined)?.chain
  if (!datos || !cadena || !cadena.length) return false
  const r = await arc(datos, resolver ? { resolver: resolver as never } : undefined).catch(() => null)
  if (r?.status?.result !== 'pass') return false
  // Toda la cadena tiene que ser de confianza: un eslabón ajeno podría inventar el primero
  if (!cadena.every(e => deConfianza((e['arc-seal']?.parsed?.d?.value ?? '').toLowerCase()))) return false
  const primero = String(cadena[0]['arc-authentication-results']?.original ?? '').toLowerCase()
  return [...primero.matchAll(/\bdkim=pass\b[^;]*?\bheader\.d=([a-z0-9.-]+)/g)].some(m => firmaAlineada(m[1], dominio))
}

/** El banco que mandó la alerta reenviada: la primera dirección de un banco conocido que aparezca citada */
export function bancoCitado(texto: string): BancoCorreo | null {
  for (const m of texto.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
    const b = bancoPorDominio(dominioDe(m[0]))
    if (b) return b
  }
  return null
}

/** Sin dirección citada: el banco que se nombra en el texto ("Bancolombia: Compraste…") */
export function bancoNombrado(texto: string): BancoCorreo | null {
  const t = ` ${normalizarTexto(texto).replace(/[^a-z0-9]+/g, ' ')} `
  return BANCOS_CORREO.filter(b => b.nombre.length >= 5).map(b => ({ b, i: t.indexOf(` ${normalizarTexto(b.nombre)} `) })).filter(x => x.i >= 0).sort((x, y) => x.i - y.i)[0]?.b ?? null
}

// ─── Lo último que llegó y no sirvió ────────────────────────────────────────

export interface UltimoCorreo { resultado: 'remitente_no_valido' | 'firma_no_valida' | 'no_es_movimiento'; de: string; firmado: boolean; cuando: string }

export const guardarUltimo = (userId: string, u: Omit<UltimoCorreo, 'cuando'>) =>
  prisma.user.update({ where: { id: userId }, data: { correoUltimo: { ...u, de: u.de.slice(0, 160), cuando: new Date().toISOString() } as unknown as Prisma.InputJsonValue } }).then(() => {}, () => {})

// ─── "¿Este correo es tuyo?" ────────────────────────────────────────────────

export const POR_APROBAR = 'por_aprobar'
/** Tope de movimientos en espera por usuario, por si alguien escribe sin parar */
export const MAX_POR_APROBAR = 30

export async function preguntarRemitente(userId: string, de: string): Promise<void> {
  await avisar(userId, {
    title: '¿Este correo es tuyo?', body: `Nos llegó una alerta de tu banco desde ${de}. Entra y dinos si es tuyo.`,
    tag: 'correo-reenvio', tipo: 'correo-reenvio', url: '/movimientos', actions: [{ action: 'open', title: 'Ver' }, { action: 'dismiss', title: 'Después' }],
  })
}

/** Correos que esperan respuesta, con cuántos movimientos trae cada uno */
export async function remitentesPorAprobar(userId: string): Promise<{ correo: string; movimientos: number }[]> {
  const g = await prisma.movimientoBanco.groupBy({ by: ['remitente'], where: { userId, estado: POR_APROBAR, remitente: { not: null } }, _count: true })
  return g.map(x => ({ correo: x.remitente!, movimientos: x._count }))
}

/** Responde la pregunta. false = nunca llegó nada (firmado) de ese correo */
export async function responderRemitente(userId: string, correo: string, esMio: boolean): Promise<boolean> {
  const de = correo.trim().toLowerCase()
  const [u, esperan] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { correosReenvio: true, correoUltimo: true } }),
    prisma.movimientoBanco.count({ where: { userId, estado: POR_APROBAR, remitente: de } }),
  ])
  const ultimo = u.correoUltimo as unknown as UltimoCorreo | null
  const elUltimo = ultimo?.de === de && ultimo.firmado && ultimo.resultado === 'remitente_no_valido'
  if (!esperan && !elUltimo) return false
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: {
      ...(esMio && !u.correosReenvio.includes(de) ? { correosReenvio: { push: de } } : {}),
      ...(esMio && esperan ? { correoMovimientosDesde: new Date() } : {}),
      ...(elUltimo ? { correoUltimo: Prisma.DbNull } : {}),
    } }),
    prisma.movimientoBanco.updateMany({
      where: { userId, estado: POR_APROBAR, remitente: de },
      data: esMio ? { estado: 'pendiente', clasificado: false } : { estado: 'rechazado', resueltoEn: new Date() },
    }),
  ])
  return true
}
