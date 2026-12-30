/**
 * Versiones vigentes de los documentos legales de Kiri (el texto está en
 * Frontend_AidCash/src/lib/legal/kiri-legal.ts: mantener las versiones iguales).
 *
 * La prueba legal de cada aceptación (versión, fecha, IP y navegador) la guarda
 * Authoriza en user_consents; Kiri guarda en el usuario qué versión aceptó
 * para saber a quién pedirle aceptar de nuevo cuando cambie el texto.
 */
import type { Request } from 'express'

export const LEGAL_VERSIONS = {
  terms: 'kiri-terminos-2026-12-30',
  habeasData: 'kiri-datos-2026-09-30',
} as const

export interface ConsentBody {
  acceptTerms?: boolean
  acceptHabeasData?: boolean
  termsVersion?: string
  habeasDataVersion?: string
}

/**
 * ¿La versión sirve hoy? La vigente, o una más nueva del mismo documento: la app
 * y el servidor se publican por separado, y si la app sale primero ya muestra el
 * texto nuevo (rechazarlo dejaba a todos sin poder registrarse). Una anterior no
 * sirve. Las versiones terminan en su fecha (kiri-terminos-AAAA-MM-DD); se
 * rechaza una fecha futura para que nadie quede "al día" con textos que no existen.
 */
function versionSirve(version: string | null | undefined, vigente: string): version is string {
  if (!version) return false
  if (version === vigente) return true
  const familia = vigente.slice(0, -10)
  const fecha = version.slice(familia.length)
  if (!version.startsWith(familia) || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false
  const dia = Date.parse(`${fecha}T00:00:00Z`)
  if (Number.isNaN(dia) || new Date(dia).toISOString().slice(0, 10) !== fecha) return false
  return fecha > vigente.slice(-10) && dia <= Date.now()
}

/** true si aceptó ambos documentos en sus versiones vigentes (o más nuevas). */
export function aceptaVersionesVigentes(body: ConsentBody | undefined): boolean {
  return body?.acceptTerms === true && body?.acceptHabeasData === true
    && versionSirve(body.termsVersion, LEGAL_VERSIONS.terms) && versionSirve(body.habeasDataVersion, LEGAL_VERSIONS.habeasData)
}

export function consentimientoPendiente(user: { terminosVersion: string | null; datosVersion: string | null }): boolean {
  return !versionSirve(user.terminosVersion, LEGAL_VERSIONS.terms) || !versionSirve(user.datosVersion, LEGAL_VERSIONS.habeasData)
}

/** Las versiones que la persona vio y aceptó; si la app no las envía, las vigentes. */
function versionesAceptadas(body: ConsentBody | undefined): { terms: string; habeasData: string } {
  return aceptaVersionesVigentes(body)
    ? { terms: body!.termsVersion!, habeasData: body!.habeasDataVersion! }
    : { ...LEGAL_VERSIONS }
}

/** Campos que se envían a Authoriza: versiones + IP/navegador reales del usuario. */
export function consentPayload(req: Request) {
  const forwarded = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim()
  const versiones = versionesAceptadas(req.body)
  return {
    acceptTerms: true,
    acceptHabeasData: true,
    termsVersion: versiones.terms,
    habeasDataVersion: versiones.habeasData,
    consentMeta: {
      ipAddress: forwarded || req.ip || null,
      userAgent: (req.headers['user-agent'] as string | undefined)?.slice(0, 500) || null,
    },
  }
}

/** Datos locales para marcar la aceptación en el usuario de Kiri. */
export function consentLocalData(body?: ConsentBody) {
  const versiones = versionesAceptadas(body)
  return { terminosVersion: versiones.terms, datosVersion: versiones.habeasData, consentimientoAt: new Date() }
}

/** Cabeceras para llamar a Authoriza como servicio (la IP del usuario viaja en consentMeta). */
export function authorizaInternalHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', 'x-internal-key': process.env.INTERNAL_API_KEY || '' }
}
