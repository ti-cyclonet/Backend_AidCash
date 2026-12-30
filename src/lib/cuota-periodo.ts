/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — ¿Quedó resuelta la cuota de un periodo?
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * La regla de deudas, gastos fijos, tarjetas, avisos y pago automático:
 *
 *  1. "Pagado" es solo la plata que de verdad se pagó. Decir "ya la pagué" (un
 *     pago marcador) deja el periodo resuelto, pero nunca cuenta como abono:
 *     antes guardaba el valor de la cuota de ese momento y al subir la cuota
 *     aparecía "Abonado $400.000 de $1.400.000" sin haber abonado nada.
 *  2. Editar no cambia lo que ya pasó: un periodo pagado sigue pagado con la
 *     cuota que tenía, y uno que quedó debiendo debe lo que debía entonces. La
 *     cuota o las fechas nuevas aplican desde el primer periodo sin pagar.
 *     Para eso la obligación recuerda la cuota de esos periodos (cuotasPorPeriodo).
 */
import { mesDeCobroAnual, parseDiasPago, periodoSiguienteDe, periodosAnteriores } from './period.js'

const r2 = (n: number) => Math.round(n * 100) / 100
const CENTAVO = 0.009

// ─── Estado de un periodo ─────────────────────────────────────────────────────

export interface PagoRegistrado { periodo: string; montoPagado: unknown; esMarcador?: boolean }

export interface EstadoPeriodo {
  /** Plata que de verdad se pagó (efectivo o tarjeta) */
  pagado: number
  /** El usuario dijo que ese periodo ya estaba pagado */
  marcado: boolean
  resuelto: boolean
  falta: number
}

export function estadoDelPeriodo(pagos: PagoRegistrado[], periodo: string, cuota: number): EstadoPeriodo {
  const propios = pagos.filter(p => p.periodo === periodo)
  const marcado = propios.some(p => p.esMarcador)
  const pagado = r2(propios.filter(p => !p.esMarcador).reduce((s, p) => s + Number(p.montoPagado), 0))
  const falta = marcado ? 0 : Math.max(0, r2(cuota - pagado))
  return { pagado, marcado, resuelto: falta <= CENTAVO, falta: falta <= CENTAVO ? 0 : falta }
}

/** El marcador de "con este valor quedó pagada" se guarda justo 1 ms antes que su pago; cualquier otro, a 2 ms o más. */
const PAREJA_MS = 1

/**
 * Los pagos del periodo como los hizo el usuario, del más reciente al más
 * antiguo. "Con este valor quedó pagada la cuota" guarda el pago y su marcador:
 * es un solo pago, y se deshacen juntos.
 */
export function pagosDelUsuario<T extends { createdAt: Date; esMarcador: boolean }>(pagos: T[]): T[][] {
  const orden = [...pagos].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const usados = new Set<T>()
  return orden.flatMap(p => {
    if (usados.has(p)) return []
    const marcador = p.esMarcador ? undefined : orden.find(m => m.esMarcador && !usados.has(m)
      && p.createdAt.getTime() - m.createdAt.getTime() >= 0 && p.createdAt.getTime() - m.createdAt.getTime() <= PAREJA_MS)
    if (marcador) usados.add(marcador)
    return [marcador ? [p, marcador] : [p]]
  })
}

// ─── Cuotas que ya no cambian ─────────────────────────────────────────────────

export type CuotasPorPeriodo = Record<string, number>

export function leerCuotas(json: unknown): CuotasPorPeriodo {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return {}
  return Object.fromEntries(Object.entries(json).filter(([, v]) => typeof v === 'number')) as CuotasPorPeriodo
}

export function cuotaGuardada(item: { cuotasPorPeriodo?: unknown }, periodo: string): number | null {
  return leerCuotas(item.cuotasPorPeriodo)[periodo] ?? null
}

export interface Obligacion {
  /** Periodos cerrados que se revisan por atrasos */
  pasados: string[]
  actual: string
  siguiente: string
  cuotaDe: (periodo: string) => number
  pagos: PagoRegistrado[]
}

/** Antes de cambiar la cuota: los periodos cerrados y los que ya se pagaron se quedan con la suya. */
export function guardarCuotas(previas: CuotasPorPeriodo, o: Obligacion): CuotasPorPeriodo {
  const out: CuotasPorPeriodo = {}
  for (const p of o.pasados) out[p] = previas[p] ?? o.cuotaDe(p)
  for (const p of [o.actual, o.siguiente]) {
    const e = estadoDelPeriodo(o.pagos, p, o.cuotaDe(p))
    if (e.resuelto && e.pagado > 0 && !e.marcado) out[p] = o.cuotaDe(p)
  }
  // Los que ya habían quedado cubiertos al cambiar de fechas (ver cambiarCalendario)
  for (const [p, cuota] of Object.entries(previas)) if (cuota === 0 && p >= o.actual) out[p] = 0
  return out
}

/** Al deshacer un pago: si el periodo volvió a quedar pendiente, vuelve a valer la cuota vigente. */
export function soltarCuota(cuotas: CuotasPorPeriodo, periodo: string, pagos: PagoRegistrado[]): CuotasPorPeriodo {
  if (cuotas[periodo] === undefined || estadoDelPeriodo(pagos, periodo, cuotas[periodo]).resuelto) return cuotas
  // Lo que ese pago cubría hacia adelante (cuotas en 0) también se vuelve a cobrar
  return Object.fromEntries(Object.entries(cuotas).filter(([p, cuota]) => p !== periodo && !(cuota === 0 && p > periodo)))
}

// ─── Cambio de frecuencia o de días de cobro ──────────────────────────────────

export interface Calendario { frecuencia: string; dias: string }

const enElMes = (y: number, m: number, dia: number) => new Date(y, m, Math.min(dia, new Date(y, m + 1, 0).getDate()))

/** Los dos días de una quincenal (con uno solo, el otro es el del calendario: 1 o 16). */
function diasQuincena(dias: string): [number, number] {
  const d = parseDiasPago(dias).sort((a, b) => a - b)
  if (d.length >= 2) return [d[0], d[1]]
  return [d[0] <= 15 ? d[0] : 1, d[0] > 15 ? d[0] : 16]
}

/** Día en que se cobra la cuota de un periodo. */
export function fechaDeCobro(c: Calendario, periodo: string): Date {
  const m = /^(\d{4})-(\d{2})(?:-Q([12]))?$/.exec(periodo)
  if (m) {
    const [y, mes] = [Number(m[1]), Number(m[2]) - 1]
    const [d1, d2] = m[3] ? diasQuincena(c.dias) : [Math.min(31, ...parseDiasPago(c.dias)), 0]
    return enElMes(y, mes, m[3] === '2' ? d2 : d1)
  }
  const semana = /^(\d{4})-W(\d{2})$/.exec(periodo)
  if (semana) {
    const enero4 = new Date(Number(semana[1]), 0, 4)
    return new Date(enero4.getFullYear(), 0, 4 - ((enero4.getDay() || 7) - 1) + (Number(semana[2]) - 1) * 7)
  }
  // Anual: en el mes de su fecha si la tiene ("2027-01-01"); si solo se sabe el día, al cierre del año
  return enElMes(Number(periodo), mesDeCobroAnual(c.frecuencia, c.dias) ?? 11, Math.min(31, ...parseDiasPago(c.dias)))
}

/** ¿Los periodos se siguen llamando igual? (mover el día de una mensual no los cambia) */
export function mismoCalendario(a: Calendario, b: Calendario): boolean {
  if (a.frecuencia !== b.frecuencia) return false
  return a.frecuencia !== 'quincenal' || diasQuincena(a.dias).join() === diasQuincena(b.dias).join()
}

const LARGO: Record<string, number> = { semanal: 7, quincenal: 15, mensual: 30, anual: 365 }

export interface CambioDeCalendario {
  cuotas: CuotasPorPeriodo
  /** Pagos que pasan a otro periodo, por posición en la lista recibida */
  mover: { indice: number; periodo: string }[]
  /** A qué periodo nuevo pasa cada uno de los que tenía */
  destinos: Record<string, string>
  activoDesdePeriodo: string | null
}

/**
 * Pasar una obligación a otras fechas sin reescribir lo que pasó: un periodo
 * nuevo está resuelto si lo estaba el que se cobraba ese mismo día. Así, con
 * diciembre pagado, pasar a quincenal no vuelve a cobrar la quincena del 30, no
 * inventa cuotas atrasadas, y lo que sí se debía se sigue debiendo.
 *
 * Con la misma frecuencia (una quincenal que cambia de días) cada quincena
 * sigue siendo la misma: solo cambia cuándo empieza.
 */
export function cambiarCalendario(o: {
  antes: Calendario; despues: Calendario
  periodoDe: (c: Calendario, d: Date) => string
  /** Desde cuándo existe (o hasta dónde se revisa) */
  desde: Date
  now: Date
  /** Periodos cerrados que se revisaban por atrasos */
  pasados: string[]
  activoDesdePeriodo: string | null
  cuotaAntes: (periodo: string) => number
  cuotaDespues: (periodo: string) => number
  pagos: PagoRegistrado[]
}): CambioDeCalendario {
  const { antes, despues, now, pasados } = o
  const viejo = (d: Date) => o.periodoDe(antes, d), nuevo = (d: Date) => o.periodoDe(despues, d)
  const actualV = viejo(now), siguienteV = periodoSiguienteDe(viejo, now), actualN = nuevo(now)
  const mismaFrecuencia = antes.frecuencia === despues.frecuencia

  // ── Cómo estaba ──
  // Una cuota adelantada puede estar más allá de la siguiente (después de pasar de mensual a quincenal)
  const adelantados = o.pagos.map(p => p.periodo).filter(p => p > siguienteV).sort()
  const conocidos = [...new Set([...pasados, actualV, siguienteV, ...adelantados])]
  const estadoViejo = new Map(conocidos.map(p => [p, estadoDelPeriodo(o.pagos, p, o.cuotaAntes(p))]))
  const resueltoViejo = (p: string) => {
    if (o.activoDesdePeriodo && p < o.activoDesdePeriodo) return true
    // Los anteriores a la obligación no deben nada
    return estadoViejo.get(p)?.resuelto ?? p < actualV
  }

  // ── A qué periodo nuevo pasa cada uno ──
  const nuevosPasados = periodosAnteriores(nuevo, o.desde, now)
  const destino = (p: string): string => {
    if (mismaFrecuencia) return p
    if (antes.frecuencia === 'mensual' && despues.frecuencia === 'quincenal') return `${p}-Q1`
    if (antes.frecuencia === 'anual' && p > actualV) return p + ({ mensual: '-01', quincenal: '-01-Q1', semanal: '-W01' }[despues.frecuencia] ?? '')
    return nuevo(fechaDeCobro(antes, p))
  }
  // De quincenas a meses: el mes está resuelto solo si lo están todas sus quincenas
  const junta = (LARGO[despues.frecuencia] ?? 30) > (LARGO[antes.frecuencia] ?? 30)
  const seCobraba = (n: string) => {
    const viejos = junta ? conocidos.filter(p => destino(p) === n) : []
    return viejos.length ? viejos : [mismaFrecuencia ? n : viejo(fechaDeCobro(despues, n))]
  }
  const destinos: Record<string, string> = {}
  for (const p of conocidos) {
    const a = destino(p)
    if (mismaFrecuencia) destinos[p] = p
    else if (p === actualV) destinos[p] = a < actualN || antes.frecuencia === 'anual' || (resueltoViejo(actualV) && seCobraba(actualN).every(resueltoViejo)) ? actualN : a
    else if (p >= siguienteV) destinos[p] = a > actualN || junta ? a : periodoSiguienteDe(nuevo, now)
    else destinos[p] = a >= actualN ? a : nuevosPasados.includes(a) ? a : nuevosPasados[0] ?? a
  }
  // La cuota en curso que no estaba pagada sigue siendo la cuota en curso
  const sigueDebiendo = !mismaFrecuencia && !resueltoViejo(actualV) ? destinos[actualV] : null
  const resueltoNuevo = (n: string) => n !== sigueDebiendo && seCobraba(n).every(resueltoViejo)

  const mover: CambioDeCalendario['mover'] = []
  const pagos = o.pagos.map(p => ({ ...p }))
  o.pagos.forEach((p, indice) => {
    const a = destinos[p.periodo]
    // Una quincena marcada como pagada no resuelve el mes completo
    if (!a || a === p.periodo || (p.esMarcador && !resueltoNuevo(a))) return
    pagos[indice].periodo = a
    mover.push({ indice, periodo: a })
  })

  // ── Los periodos cerrados deben lo que debían, ni más ni menos ──
  const cuotas: CuotasPorPeriodo = {}
  const pagadoEn = (n: string) => estadoDelPeriodo(pagos, n, 0).pagado
  for (const n of nuevosPasados) {
    const debia = conocidos.filter(p => destinos[p] === n && !resueltoViejo(p)).reduce((s, p) => s + (estadoViejo.get(p)?.falta ?? 0), 0)
    cuotas[n] = r2(pagadoEn(n) + debia)
  }

  // ── Lo ya pagado sigue pagado; lo demás empieza en el primer periodo sin resolver ──
  const futuros: string[] = [actualN]
  const dia = new Date(now)
  for (let i = 0; i < 400 && futuros.length < 60; i++) {
    dia.setDate(dia.getDate() + 1)
    const p = nuevo(dia)
    if (!futuros.includes(p)) futuros.push(p)
  }
  let k = futuros.findIndex(n => !resueltoNuevo(n))
  if (k < 0) k = futuros.length - 1
  const cubiertos = futuros.slice(0, k)
  const conPagos = (n: string) => pagos.some(p => p.periodo === n)
  const debe = Object.entries(cuotas).some(([n, cuota]) => cuota - pagadoEn(n) > CENTAVO)
  // Sin pagos ni deudas de por medio basta con decir desde cuándo se cobra
  if (cubiertos.length > 0 && !debe && !cubiertos.some(conPagos)) return { cuotas, mover, destinos, activoDesdePeriodo: futuros[k] }
  for (const n of cubiertos) {
    const e = estadoDelPeriodo(pagos, n, o.cuotaDespues(n))
    if (!conPagos(n)) cuotas[n] = 0
    else if (e.pagado > 0 && !e.marcado) cuotas[n] = Math.min(e.pagado, o.cuotaDespues(n))
  }
  return { cuotas, mover, destinos, activoDesdePeriodo: null }
}

// ─── Editar una obligación ────────────────────────────────────────────────────

/** Lo que hay que recordar de una obligación antes de guardar una edición. */
export function alEditar(o: {
  antes: Calendario; despues: Calendario
  periodoDe: (c: Calendario, d: Date) => string
  desde: Date; now: Date
  pasados: string[]
  previas: CuotasPorPeriodo
  activoDesdePeriodo: string | null
  cuotaAntes: (periodo: string) => number
  cuotaDespues: (periodo: string) => number
  pagos: PagoRegistrado[]
}): CambioDeCalendario {
  if (!mismoCalendario(o.antes, o.despues)) return cambiarCalendario(o)
  const periodoDe = (d: Date) => o.periodoDe(o.antes, d)
  const actual = periodoDe(o.now)
  return {
    cuotas: guardarCuotas(o.previas, { pasados: o.pasados, actual, siguiente: periodoSiguienteDe(periodoDe, o.now), cuotaDe: o.cuotaAntes, pagos: o.pagos }),
    mover: [], destinos: {}, activoDesdePeriodo: o.activoDesdePeriodo,
  }
}
