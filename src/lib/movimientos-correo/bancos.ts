/**
 * Bancos cuyas alertas Kiri acepta por correo reenviado.
 *
 * Solo se lee un correo si viene de uno de estos dominios Y trae una firma
 * DKIM válida de ese mismo dominio (ver entrante.ts): así nadie puede meterle
 * movimientos falsos a un usuario escribiéndole a su dirección de Kiri.
 *
 * Los dominios salen de las alertas públicas de cada banco; si un banco
 * cambia de dominio de envío, se agrega aquí. Cuando llega un correo de un
 * dominio que no está en la lista se registra en el log (para ir sumando).
 */
export interface BancoCorreo {
  id: string
  nombre: string
  /** Dominio de envío (vale también cualquier subdominio) */
  dominios: string[]
}

export const BANCOS_CORREO: BancoCorreo[] = [
  { id: 'bancolombia', nombre: 'Bancolombia', dominios: ['bancolombia.com.co', 'notificacionesbancolombia.com', 'bancolombia.com'] },
  { id: 'davivienda', nombre: 'Davivienda', dominios: ['davivienda.com', 'davivienda.com.co'] },
  { id: 'bbva', nombre: 'BBVA', dominios: ['bbva.com.co', 'bbva.com'] },
  { id: 'bogota', nombre: 'Banco de Bogotá', dominios: ['bancodebogota.com.co', 'bancodebogota.com'] },
  { id: 'occidente', nombre: 'Banco de Occidente', dominios: ['bancodeoccidente.com.co'] },
  { id: 'popular', nombre: 'Banco Popular', dominios: ['bancopopular.com.co'] },
  { id: 'avvillas', nombre: 'Banco AV Villas', dominios: ['avvillas.com.co'] },
  { id: 'colpatria', nombre: 'Scotiabank Colpatria', dominios: ['scotiabankcolpatria.com', 'colpatria.com'] },
  { id: 'itau', nombre: 'Itaú', dominios: ['itau.co', 'itau.com.co'] },
  { id: 'cajasocial', nombre: 'Banco Caja Social', dominios: ['bancocajasocial.com'] },
  { id: 'falabella', nombre: 'Banco Falabella', dominios: ['bancofalabella.com.co'] },
  { id: 'nu', nombre: 'Nu', dominios: ['nu.com.co', 'nubank.com.br', 'nu.com.mx'] },
  { id: 'lulo', nombre: 'Lulo Bank', dominios: ['lulobank.com'] },
  { id: 'nequi', nombre: 'Nequi', dominios: ['nequi.com.co'] },
  { id: 'daviplata', nombre: 'DaviPlata', dominios: ['daviplata.com'] },
  { id: 'rappipay', nombre: 'RappiPay', dominios: ['rappipay.co', 'rappipay.com'] },
  { id: 'serfinanza', nombre: 'Banco Serfinanza', dominios: ['bancoserfinanza.com'] },
  { id: 'agrario', nombre: 'Banco Agrario', dominios: ['bancoagrario.gov.co'] },
  { id: 'gnb', nombre: 'Banco GNB Sudameris', dominios: ['gnbsudameris.com.co'] },
  { id: 'pichincha', nombre: 'Banco Pichincha', dominios: ['bancopichincha.com.co'] },
]

const terminaEn = (dominio: string, base: string) => dominio === base || dominio.endsWith('.' + base)

/** Dominio de una dirección ("Alertas <a@b.com>" → "b.com"), en minúsculas */
export function dominioDe(direccion: string): string {
  const m = direccion.toLowerCase().match(/@([a-z0-9.-]+)/)
  return m ? m[1].replace(/\.$/, '') : ''
}

export function bancoPorDominio(dominio: string): BancoCorreo | null {
  const d = dominio.toLowerCase()
  return BANCOS_CORREO.find(b => b.dominios.some(base => terminaEn(d, base))) ?? null
}

/** ¿La firma DKIM de `firmante` respalda un correo de `dominio`? (mismo dominio o padre/hijo) */
export function firmaAlineada(firmante: string, dominio: string): boolean {
  const f = firmante.toLowerCase(), d = dominio.toLowerCase()
  return terminaEn(d, f) || terminaEn(f, d)
}
