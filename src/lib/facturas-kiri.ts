/**
 * Facturas del plan de Kiri para la vista previa de Mi plan. Las facturas viven
 * en Authoriza (las emite y FactoNet las cobra); aquí solo se leen las de los
 * contratos de Kiri de la cuenta, con el total ya calculado allá, y se suma el
 * enlace a FactoNet para ver el detalle completo o pagar.
 */
import { env } from '../config/env.js'
import { prisma } from '../config/database.js'
import { authorizaInternalHeaders } from './legal.js'

export type EstadoFactura = 'por_pagar' | 'vence_hoy' | 'vencida' | 'suspendida' | 'en_revision' | 'pagada'

export interface FacturaKiri {
  id: number
  codigo: string
  estado: EstadoFactura
  emitida: string | null
  vence: string | null
  pagada: string | null
  periodo: { desde: string | null; hasta: string | null }
  concepto: string | null
  plan: { nombre: string | null; modo: string | null } | null
  /** Valor del plan del periodo antes de descuentos (null si no se puede saber) */
  precioPlan: number | null
  /** Lo que se descontó del plan (precio de bienvenida, meses gratis, descuentos por amigos) */
  descuento: number
  subtotal: number
  cargos: { codigo: string; nombre: string; valor: number; resta: boolean; porcentaje: number | null }[]
  complementos: { nombre: string; valor: number }[]
  total: number
  tipoDocumento: 'factura' | 'cuenta_cobro'
  resolucion: { numero: string; fecha: string | null; desde: number | null; hasta: number | null; prefijo: string | null } | null
  notaIva: string | null
  urlFactonet: string
}

const ESTADOS: Record<string, EstadoFactura> = {
  Unconfirmed: 'por_pagar',
  Issued: 'por_pagar',
  Notification1: 'vence_hoy',
  'In arrears': 'vencida',
  Notification2: 'vencida',
  Suspended: 'suspendida',
  'Payment Reported': 'en_revision',
  Paid: 'pagada',
}

const NOMBRES_CARGO: Record<string, string> = {
  iva: 'IVA',
  late_fee_penalty: 'Recargo por mora',
  retefuente: 'Retención en la fuente',
  reteica: 'Retención de ICA',
  reteiva: 'Retención de IVA',
}

function nombreCargo(codigo: string): string {
  const c = codigo.toLowerCase()
  if (NOMBRES_CARGO[c]) return NOMBRES_CARGO[c]
  const t = codigo.replace(/[_-]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

const MESES_DEL_MODO: Record<string, number> = { MONTHLY: 1, SEMIANNUAL: 6, ANNUAL: 12, monthly: 1, semiannual: 6, annual: 12 }

function fecha(d: unknown): string | null {
  if (!d) return null
  const s = String(d)
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

/** Meses que cubre la factura: por el periodo si lo trae, si no por el modo del contrato */
function mesesCubiertos(desde: string | null, hasta: string | null, modo: string | null): number {
  if (desde && hasta) {
    const a = new Date(desde + 'T12:00:00Z'), b = new Date(hasta + 'T12:00:00Z')
    const dias = Math.round((b.getTime() - a.getTime()) / 86400000) + 1
    if (dias > 0) return Math.max(1, Math.round(dias / 30.4))
  }
  return (modo && MESES_DEL_MODO[modo]) || 1
}

export function factonetBase(): string {
  return env.FACTONET_URL.replace(/\/+$/, '')
}

export function mapearFactura(f: any): FacturaKiri {
  const base = factonetBase()
  const estado = ESTADOS[f.status] ?? 'por_pagar'
  const desde = fecha(f.periodStart), hasta = fecha(f.periodEnd)
  const modo = f.plan?.mode ?? null
  const complementos = (f.addons || []).map((a: any) => ({ nombre: String(a.label || 'Complemento'), valor: Number(a.amount) || 0 }))
  const totalComplementos = complementos.reduce((s: number, c: { valor: number }) => s + c.valor, 0)
  const subtotal = Math.round((Number(f.value) || 0) * 100) / 100
  const valorPlan = Math.max(0, subtotal - totalComplementos)
  // Precio del plan del periodo (el contrato guarda el valor anual). Solo para
  // facturas del plan: un cobro con concepto propio no se compara.
  const anual = Number(f.plan?.annualValue) || 0
  const precioPlan = !f.concept && anual > 0 ? Math.round((anual / 12) * mesesCubiertos(desde, hasta, modo)) : null
  const descuento = precioPlan != null && precioPlan - valorPlan >= 1 ? Math.round(precioPlan - valorPlan) : 0
  const codigo = String(f.code)
  const abierta = estado !== 'pagada' && estado !== 'en_revision'
  return {
    id: Number(f.id),
    codigo,
    estado,
    emitida: fecha(f.issueDate),
    vence: fecha(f.expirationDate),
    pagada: fecha(f.paymentDate),
    periodo: { desde, hasta },
    concepto: f.concept ?? null,
    plan: f.plan ? { nombre: f.plan.name ?? null, modo } : null,
    precioPlan: descuento > 0 ? precioPlan : null,
    descuento,
    subtotal,
    cargos: (f.charges || [])
      .filter((c: any) => Number(c.amount))
      .map((c: any) => ({ codigo: String(c.code), nombre: nombreCargo(String(c.code)), valor: Math.abs(Number(c.amount)), resta: c.operation === 'subtract', porcentaje: c.percentage ?? null })),
    complementos,
    total: Math.round((Number(f.total) || 0) * 100) / 100,
    tipoDocumento: f.documentKind === 'factura' ? 'factura' : 'cuenta_cobro',
    resolucion: f.resolution?.number ? { numero: String(f.resolution.number), fecha: fecha(f.resolution.date), desde: f.resolution.from ?? null, hasta: f.resolution.to ?? null, prefijo: f.resolution.prefix ?? null } : null,
    notaIva: f.taxTreatment === 'EXCLUIDO' ? (f.taxNote || 'Servicio excluido de IVA.') : null,
    urlFactonet: abierta ? `${base}/invoices?pagar=${encodeURIComponent(codigo)}` : `${base}/invoices`,
  }
}

/**
 * Id de la cuenta en Authoriza (tenant) de un usuario de Kiri, por su correo.
 * null = Authoriza no respondió; { tenantId: null } = no tiene cuenta allá.
 */
export async function cuentaAuthoriza(userId: string): Promise<{ tenantId: string | null; correo: string | null } | null> {
  try {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { correo: true } })
    if (!u) return { tenantId: null, correo: null }
    const check = await fetch(`${env.AUTHORIZA_API_URL}/api/auth/check-email`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.correo }),
      signal: AbortSignal.timeout(6000),
    })
    if (!check.ok) return null
    const cd = await check.json() as { exists?: boolean; userId?: string }
    return { tenantId: cd.exists && cd.userId ? cd.userId : null, correo: u.correo }
  } catch {
    return null
  }
}

/** Facturas de Kiri de una cuenta de Authoriza. null = Authoriza no respondió */
export async function facturasDeTenant(tenantId: string, limite = 24): Promise<FacturaKiri[] | null> {
  try {
    const r = await fetch(`${env.AUTHORIZA_API_URL}/api/invoices/tenant/${encodeURIComponent(tenantId)}/application/Kiri?limit=${limite}`, {
      headers: authorizaInternalHeaders(), signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) return null
    const data = await r.json()
    return Array.isArray(data) ? data.map(mapearFactura) : []
  } catch {
    return null
  }
}
