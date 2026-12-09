/**
 * Compras con la tienda del celular (App Store / Google Play) en Authoriza.
 *
 * El webhook de RevenueCat (routes/pagos.routes.ts) activa el plan en Kiri y,
 * además, le manda cada aviso de la suscripción a Authoriza para que allá
 * quede el control de lo que paga cada cliente sin importar dónde lo pagó
 * (POST /api/store-purchases/events). Esas compras NO son facturas de CycloNet:
 * Apple o Google venden, facturan y le pagan a CycloNet su parte.
 *
 * Solo van los planes: las monedas ya no se venden con dinero (se ganan en el
 * jardín), así que un aviso de un paquete de monedas no se manda.
 *
 * Si Authoriza no responde, el aviso queda en SincroTienda y se reintenta cada
 * hora (cron/plan-semanal.ts); nunca se pierde ni se registra dos veces
 * (Authoriza es idempotente por id de transacción).
 *
 * Kiri también las lee de Authoriza para mostrarlas en Mi plan → Tus facturas.
 */
import { env } from '../config/env.js'
import { prisma } from '../config/database.js'
import { authorizaInternalHeaders } from './legal.js'
import { cuentaAuthoriza } from './facturas-kiri.js'
import { paqueteDeProducto } from './economia.js'
import { Prisma } from '@prisma/client'

/** Lo que manda RevenueCat en cada aviso (los campos que se usan) */
export interface EventoRC {
  type?: string; app_user_id?: string; aliases?: string[]; product_id?: string; new_product_id?: string
  transaction_id?: string; original_transaction_id?: string; expiration_at_ms?: number | null; purchased_at_ms?: number | null
  cancel_reason?: string; environment?: string; store?: string; period_type?: string
  price?: number | null; price_in_purchased_currency?: number | null; currency?: string | null
  takehome_percentage?: number | null; country_code?: string | null
}

const PLANES: Record<string, string> = { kiri_basico_mensual: 'KIRI BÁSICO', kiri_plus_mensual: 'KIRI PLUS', kiri_pro_mensual: 'KIRI PRO' }

/** Eventos que le interesan a Authoriza (cobros y cambios de estado de un cobro) */
const EVENTOS = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE', 'CANCELLATION', 'UNCANCELLATION', 'EXPIRATION', 'REFUND_REVERSED'])

/** El aviso de RevenueCat como lo espera Authoriza */
export function eventoParaAuthoriza(ev: EventoRC) {
  const productId = ev.product_id ?? null
  return {
    type: String(ev.type ?? '').toUpperCase(),
    store: ev.store ?? null,
    environment: ev.environment ?? null,
    productId,
    kind: 'subscription' as const,
    description: productId ? PLANES[productId] ?? productId : null,
    periodType: ev.period_type ?? null,
    transactionId: ev.transaction_id ?? null,
    originalTransactionId: ev.original_transaction_id ?? null,
    // RevenueCat manda el precio en dólares en "price" y en la moneda del cliente en "price_in_purchased_currency"
    price: ev.price_in_purchased_currency ?? null,
    currency: ev.currency ?? null,
    priceUsd: ev.price ?? null,
    takehomeRate: ev.takehome_percentage ?? null,
    countryCode: ev.country_code ?? null,
    purchasedAt: ev.purchased_at_ms ? new Date(ev.purchased_at_ms).toISOString() : null,
    expiresAt: ev.expiration_at_ms ? new Date(ev.expiration_at_ms).toISOString() : null,
    cancelReason: ev.cancel_reason ?? null,
  }
}

type EventoAuthoriza = ReturnType<typeof eventoParaAuthoriza>

/** true = Authoriza lo registró (o no aplica); false = hay que reintentar */
async function enviar(userId: string, evento: EventoAuthoriza): Promise<true | string> {
  const cuenta = await cuentaAuthoriza(userId)
  if (!cuenta) return 'Authoriza no respondió'
  // Sin cuenta en Authoriza no hay a quién asignarla (no debería pasar: el registro de Kiri la crea)
  if (!cuenta.tenantId) return true
  try {
    const r = await fetch(`${env.AUTHORIZA_API_URL}/api/store-purchases/events`, {
      method: 'POST',
      headers: authorizaInternalHeaders(),
      body: JSON.stringify({ tenantId: cuenta.tenantId, email: cuenta.correo, application: 'Kiri', event: evento }),
      signal: AbortSignal.timeout(8000),
    })
    if (r.ok) return true
    // Un 400 no se arregla reintentando (datos incompletos del aviso)
    if (r.status === 400) { console.warn(`[Tienda] Authoriza rechazó el aviso ${evento.type} de ${userId}: ${await r.text().catch(() => '')}`); return true }
    return `HTTP ${r.status}`
  } catch (e) {
    return (e as Error).message || 'error de red'
  }
}

/** Registra en Authoriza un aviso de la tienda; si no se puede, queda pendiente. Nunca lanza. */
export async function registrarCompraTienda(userId: string, ev: EventoRC): Promise<'registrada' | 'pendiente' | 'omitida'> {
  if (!ev.type || !EVENTOS.has(ev.type)) return 'omitida'
  // Monedas: ya no se venden con dinero; si llegara un aviso viejo, no es de Authoriza
  if (ev.product_id && paqueteDeProducto(ev.product_id)) return 'omitida'
  const evento = eventoParaAuthoriza(ev)
  const r = await enviar(userId, evento)
  if (r === true) return 'registrada'
  await prisma.sincroTienda.create({ data: { userId, evento: evento as unknown as Prisma.InputJsonValue, ultimoError: r.slice(0, 300) } }).catch(e => console.error('[Tienda] no se pudo guardar el pendiente:', e))
  return 'pendiente'
}

/** Reintenta los avisos pendientes, del más antiguo al más nuevo (soloUsuarios: pruebas). */
export async function reintentarComprasTienda(soloUsuarios?: string[]): Promise<{ registradas: number; pendientes: number }> {
  const filas = await prisma.sincroTienda.findMany({
    where: soloUsuarios ? { userId: { in: soloUsuarios } } : {},
    orderBy: { createdAt: 'asc' },
    take: 200,
  })
  let registradas = 0
  for (const f of filas) {
    const r = await enviar(f.userId, f.evento as unknown as EventoAuthoriza)
    if (r === true) {
      await prisma.sincroTienda.delete({ where: { id: f.id } }).catch(() => {})
      registradas++
    } else {
      await prisma.sincroTienda.update({ where: { id: f.id }, data: { intentos: { increment: 1 }, ultimoError: r.slice(0, 300) } }).catch(() => {})
      // Authoriza sigue caído: no tiene caso seguir con el resto en esta vuelta
      if (r === 'Authoriza no respondió') break
    }
  }
  return { registradas, pendientes: filas.length - registradas }
}

export interface PagoTienda {
  id: string
  tienda: 'app_store' | 'play_store' | 'otra'
  prueba: boolean
  descripcion: string
  evento: 'compra' | 'renovacion'
  precioBienvenida: boolean
  valor: number | null
  moneda: string | null
  fecha: string
  hasta: string | null
  estado: 'pagado' | 'reembolsado'
  renovacion: 'activa' | 'cancelada' | 'vencida' | 'renovada' | null
}

const RENOVACION: Record<string, PagoTienda['renovacion']> = { active: 'activa', cancelled: 'cancelada', expired: 'vencida', renewed: 'renovada' }

export function mapearPagoTienda(p: any): PagoTienda {
  return {
    id: String(p.id),
    tienda: p.store === 'APP_STORE' ? 'app_store' : p.store === 'PLAY_STORE' ? 'play_store' : 'otra',
    prueba: p.environment !== 'PRODUCTION',
    descripcion: p.description || p.productId,
    evento: p.eventType === 'RENEWAL' ? 'renovacion' : 'compra',
    precioBienvenida: p.periodType === 'INTRO',
    valor: p.price != null ? Number(p.price) : null,
    moneda: p.currency ?? null,
    fecha: new Date(p.purchasedAt).toISOString(),
    hasta: p.expiresAt ? new Date(p.expiresAt).toISOString() : null,
    estado: p.status === 'refunded' ? 'reembolsado' : 'pagado',
    renovacion: p.renewal ? RENOVACION[p.renewal] ?? null : null,
  }
}

/** Pagos con la tienda de una cuenta de Authoriza. null = Authoriza no respondió */
export async function pagosTiendaDeTenant(tenantId: string, limite = 24): Promise<PagoTienda[] | null> {
  try {
    const r = await fetch(`${env.AUTHORIZA_API_URL}/api/store-purchases/tenant/${encodeURIComponent(tenantId)}?application=Kiri&limit=${limite}`, {
      headers: authorizaInternalHeaders(), signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) return null
    const data = await r.json()
    // Solo los planes (las monedas ya no se venden con dinero)
    return Array.isArray(data) ? data.filter(p => p.kind !== 'consumable').map(mapearPagoTienda) : []
  } catch {
    return null
  }
}
