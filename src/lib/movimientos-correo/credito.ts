/**
 * Movimientos a crédito: compras con tarjeta, Addi, Sistecrédito, RappiCard…
 *
 * Una compra a crédito no sale de la billetera: se le suma a esa tarjeta o
 * crédito. Aquí se decide, con la alerta del banco, si fue a crédito, si fue
 * un avance (entra plata y queda la deuda) o si fue el PAGO de la tarjeta, y a
 * cuál de los créditos que el usuario tiene en Kiri corresponde. Es solo la
 * propuesta: en la app puede cambiarla antes de registrar.
 */
import { prisma } from '../../config/database.js'
import { normalizarTexto } from '../categorias.js'
import { esLineaCredito } from '../debt-calc.js'
import { montosDeSueldo, type PerfilIngreso } from '../ingresos.js'
import { BANCOS_CORREO } from './bancos.js'
import type { MedioMovimiento, TipoMovimiento } from './leer.js'

export type Operacion = 'compra' | 'avance' | 'pago_credito'

const plano = (t: string) => normalizarTexto(t).replace(/[^a-z0-9$*.,:]+/g, ' ').replace(/\s+/g, ' ').trim()
const palabras = (t: string) => normalizarTexto(t).replace(/[^a-z0-9]+/g, ' ').trim()

const PRODUCTO = String.raw`(?:tarjeta(?! (?:de )?debito)(?: de credito)?|t\.? ?cred(?:ito)?|tc|credito|prestamo)`
/** "Pago de tu tarjeta…", "recibimos tu abono por $X a tu crédito". "Con tu tarjeta" es una compra. */
const PAGO_DE_CREDITO = new RegExp(String.raw`\b(?:pago|pagaste|abono|abonaste|cuota)(?: (?:por|de|recibido|exitoso|realizado|un|valor))*(?: (?:\$|cop|col\$)? ?[\d.,]*\d)?(?: (?:a|al|de|del|la|el|tu|su|cuota))* ${PRODUCTO}\b`)
/** En las entidades que solo dan crédito, "recibimos tu pago" es la cuota */
const PAGO_A_ENTIDAD = /\b(?:recibimos (?:tu|su) (?:pago|abono)|pagaste (?:tu|la|una) cuota|(?:tu|su) (?:pago|abono) (?:de|por|fue|ha sido|quedo)|pago de (?:tu |la |su )?cuota|(?:pago|abono) (?:recibido|exitoso|aprobado|confirmado))\b/
const AVANCE = /\bavances?\b/
const RETIRO = /\b(?:retiraste|retiro)\b/

const entidadesCredito = BANCOS_CORREO.filter(b => b.soloCredito)
/** El comercio ES la entidad de crédito ("ADDI", "PAGO SISTECREDITO SAS"): le está pagando la cuota.
 *  "RAPPI" a secas no: es un domicilio, no el pago de la RappiCard */
const COMERCIO_CREDITO = new RegExp(String.raw`^(?:pagos? )?(?:a )?(?:${entidadesCredito.flatMap(b => b.alias ?? []).filter(a => a !== 'rappi').join('|')})(?: (?:colombia|col|sas|s a s|s a|cuota|pago|pagos))*$`)

export const esEntidadDeCredito = (banco: string) => entidadesCredito.some(b => b.nombre === banco)

/** ¿La alerta avisa que se PAGÓ una tarjeta o un crédito? (no que se compró con ella) */
export function esPagoDeCredito(texto: string, entidadCredito = false): boolean {
  const t = plano(texto)
  return PAGO_DE_CREDITO.test(t) || (entidadCredito && PAGO_A_ENTIDAD.test(t))
}

/** Qué se hizo, para saber cómo se registra. Solo aplica a gastos. */
export function operacionDe(m: { tipo: TipoMovimiento; medio: MedioMovimiento | null; comercio: string; banco: string; texto: string }): Operacion | null {
  if (m.tipo !== 'gasto') return null
  const entidad = esEntidadDeCredito(m.banco)
  if (esPagoDeCredito(m.texto, entidad)) return 'pago_credito'
  if (!entidad && m.medio !== 'tarjeta_credito' && COMERCIO_CREDITO.test(palabras(m.comercio))) return 'pago_credito'
  const t = plano(m.texto)
  // "Compraste en DROGUERIA AVANCE" no es un avance
  const iAvance = t.search(AVANCE), iCompra = t.search(/\bcompr(?:a|aste)\b/)
  if (iAvance >= 0 && m.medio !== 'debito' && (iCompra < 0 || iCompra > iAvance)) return 'avance'
  // Sacar plata del cajero con la tarjeta de crédito también es un avance
  if (m.medio === 'tarjeta_credito' && !entidad && RETIRO.test(t) && iCompra < 0) return 'avance'
  return 'compra'
}

/** "a 12 cuotas", "en 3 cuotas", "cuotas: 6" → 12, 3, 6; null si no lo dice */
export function cuotasDe(texto: string): number | null {
  const t = plano(texto)
  const m = t.match(/\b(?:a|en|diferid[oa] a|diferid[oa] en) (\d{1,2}) cuotas?\b/) ?? t.match(/\b(?:numero de )?cuotas ?: ?(\d{1,2})\b/)
  const n = m ? Number(m[1]) : 0
  return n >= 1 && n <= 48 ? n : null
}

// ─── ¿A cuál de sus créditos? ───────────────────────────────────────────────

export interface CreditoUsuario { id: string; nombre: string; acreedor: string; tipoDeuda: string; banco: string | null }

/** Misma regla que isCreditCard() en el frontend (lib/debt-utils.ts) */
const esLinea = (c: CreditoUsuario) => esLineaCredito(c.tipoDeuda) || /tarjeta|\btc\b|visa|mastercard|amex/.test(palabras(c.nombre))

const tieneAlias = (t: string, alias: string) => new RegExp(`\\b${alias}\\b`).test(t)
/** Entidades (ids de BANCOS_CORREO) que se nombran en un texto */
function entidadesEn(texto: string): Set<string> {
  const t = palabras(texto)
  return new Set(BANCOS_CORREO.filter(b => (b.alias ?? [palabras(b.nombre)]).some(a => tieneAlias(t, a))).map(b => b.id))
}

export interface MovParaCredito { banco: string; ultimos4: string | null; comercio: string; medio: string | null; operacion: Operacion | null; texto: string }

export const claveTarjeta = (banco: string, ultimos4: string | null) => `${banco}|${ultimos4 ?? ''}`

/**
 * El crédito al que va el movimiento, o null si no se puede saber (dos
 * tarjetas del mismo banco, o una que no tiene en Kiri).
 */
export function elegirCredito(m: MovParaCredito, creditos: CreditoUsuario[], aprendido: Map<string, string>): string | null {
  const pago = m.operacion === 'pago_credito'
  const aCredito = pago || m.operacion === 'avance' || m.medio === 'tarjeta_credito'
  const vivos = new Set(creditos.map(c => c.id))
  // La misma tarjeta (banco y 4 dígitos) que la vez pasada cargó a un crédito
  const antes = m.ultimos4 || aCredito ? aprendido.get(claveTarjeta(m.banco, m.ultimos4)) : undefined
  if (antes && vivos.has(antes) && !pago) return antes
  if (!aCredito) return null

  let posibles = creditos.filter(c => m.operacion === 'avance' ? c.tipoDeuda === 'TARJETA_CREDITO' : esLinea(c))
  // El pago de "tu crédito" o "tu préstamo" puede ser de una deuda normal
  if (pago && !/tarjeta|t\.? ?cred\b|\btc\b/.test(plano(m.texto))) posibles = creditos
  if (!posibles.length) return null

  if (m.ultimos4) {
    const porNumero = posibles.filter(c => c.nombre.includes(m.ultimos4!))
    if (porNumero.length === 1) return porNumero[0].id
  }
  // Pagarle a Addi desde Bancolombia: manda la entidad del comercio, no el banco de la alerta
  const delComercio = pago ? entidadesEn(m.comercio) : new Set<string>()
  const buscadas = delComercio.size ? delComercio : entidadesEn(m.banco)
  const conEntidad = posibles.map(c => ({ c, e: entidadesEn(`${c.nombre} ${c.acreedor} ${c.banco ?? ''}`) }))
  const calzan = conEntidad.filter(x => [...x.e].some(e => buscadas.has(e)))
  if (calzan.length === 1) return calzan[0].c.id
  if (calzan.length > 1) {
    const activos = calzan.filter(x => esLinea(x.c))
    return activos.length === 1 ? activos[0].c.id : null
  }
  // Una sola línea sin banco reconocible ("Tarjeta", "Visa"): tiene que ser esa
  return conEntidad.length === 1 && conEntidad[0].e.size === 0 ? conEntidad[0].c.id : null
}

/** Los créditos activos del usuario y lo que ya enseñó al registrar otros movimientos */
export async function contextoCredito(userId: string): Promise<{ creditos: CreditoUsuario[]; aprendido: Map<string, string> }> {
  const [deudas, previos] = await Promise.all([
    prisma.debt.findMany({ where: { userId, estado: 'activa' }, select: { id: true, nombre: true, acreedor: true, tipoDeuda: true, bankEntity: { select: { nombre: true } } } }),
    prisma.movimientoBanco.findMany({
      where: { userId, tipo: 'gasto', estado: 'registrado', registroId: { not: null } },
      orderBy: { resueltoEn: 'desc' }, take: 300, select: { banco: true, ultimos4: true, registroId: true },
    }),
  ])
  const creditos = deudas.map(d => ({ id: d.id, nombre: d.nombre, acreedor: d.acreedor, tipoDeuda: d.tipoDeuda, banco: d.bankEntity?.nombre ?? null }))
  const aprendido = new Map<string, string>()
  if (creditos.length && previos.length) {
    const gastos = await prisma.impulseExpense.findMany({ where: { userId, id: { in: previos.map(p => p.registroId!) } }, select: { id: true, tarjetaId: true } })
    const tarjetaDe = new Map(gastos.map(g => [g.id, g.tarjetaId]))
    const vistos = new Set<string>()
    for (const p of previos) {
      const clave = claveTarjeta(p.banco, p.ultimos4)
      if (vistos.has(clave) || !tarjetaDe.has(p.registroId!)) continue
      vistos.add(clave) // manda la última vez, también si esa vez dijo "de mi plata"
      const t = tarjetaDe.get(p.registroId!)
      if (t) aprendido.set(clave, t)
    }
  }
  return { creditos, aprendido }
}

// ─── ¿Es la nómina? ─────────────────────────────────────────────────────────

/** Desde qué parte del sueldo base se sugiere: con los descuentos de ley llega cerca del 92% */
const CERCA_DEL_SUELDO = 0.85

/** Un ingreso que se acerca o pasa del sueldo base (o que el banco llama nómina): se sugiere como sueldo */
export function pareceNomina(monto: number, texto: string, perfil: PerfilIngreso): 'monto' | 'texto' | null {
  const t = plano(texto)
  if (/\b(?:nomina|salario|sueldo|quincena)\b/.test(t.slice(0, 500))) return 'texto'
  const sueldos = montosDeSueldo(perfil)
  return sueldos.length && monto >= Math.min(...sueldos) * CERCA_DEL_SUELDO ? 'monto' : null
}
