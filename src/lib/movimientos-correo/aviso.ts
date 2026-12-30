/**
 * El aviso de cada movimiento que llega del banco: dice qué pasó y pregunta si
 * se registra. Va al celular y a la campana (avisar) y abre esa misma tarjeta.
 */
import { prisma } from '../../config/database.js'
import { avisar } from '../push.js'
import type { Operacion } from './credito.js'

export interface DatosAviso {
  tipo: 'gasto' | 'ingreso'
  monto: number
  banco: string
  /** Qué fue ("Éxito"); vacío si no se supo */
  nombre: string
  operacion: Operacion | null
  /** Su tarjeta o crédito en Kiri, si se reconoció */
  credito: string | null
  aCredito: boolean
  categoria: string | null
  nomina: boolean
  /** Quien lo mandó le debía plata: ya estaba anotado, o cuánto debe */
  prestamo?: { persona: string; yaAnotado: boolean } | null
  /** Es una transferencia entre sus cuentas */
  traspaso?: { de: string; a: string } | null
}

const fmt = (n: number) => '$' + Math.round(n).toLocaleString('es-CO')

export function textoAviso(d: DatosAviso): { title: string; body: string } {
  const plata = fmt(d.monto)
  if (d.traspaso) return { title: `Pasaste ${plata} de ${d.traspaso.de} a ${d.traspaso.a}`, body: '¿Es plata tuya? Confírmalo y no cuenta como gasto ni como ingreso.' }
  if (d.prestamo) return {
    title: `${d.prestamo.persona} te pagó ${plata}`,
    body: d.prestamo.yaAnotado ? 'Ya tenías anotado ese pago. Entra y confírmalo para no contarlo dos veces.' : '¿Es de lo que te debe? Entra y se lo descontamos.',
  }
  if (d.tipo === 'ingreso') return {
    title: d.nombre ? `Te llegaron ${plata} de ${d.nombre}` : `Te llegaron ${plata} a ${d.banco}`,
    body: d.nomina ? '¿Es tu sueldo? Entra y regístralo con un toque.' : '¿Lo registramos? Entra y confírmalo con un toque.',
  }
  if (d.operacion === 'avance') return { title: `Hiciste un avance de ${plata}`, body: d.credito ? `¿Lo registramos en ${d.credito}?` : 'Dinos con qué tarjeta fue y regístralo.' }
  if (d.operacion === 'pago_credito') return { title: `Pagaste ${plata} de ${d.credito ?? d.banco}`, body: '¿Registramos el pago? Así baja lo que debes.' }
  if (!d.nombre) return { title: `Hiciste un gasto de ${plata} con ${d.banco}`, body: '¿En qué fue? Entra, ponle nombre y regístralo.' }
  return {
    title: `Gastaste ${plata} en ${d.nombre}`,
    body: d.credito ? `¿Lo registramos en ${d.credito}?`
      : d.aCredito ? 'Fue a crédito: dinos a cuál tarjeta va y regístralo.'
      : d.categoria ? `¿Lo registramos en ${d.categoria}?` : '¿Lo registramos? Entra y confírmalo con un toque.',
  }
}

/** Mismo valor en `tag` y `tipo`: con la app abierta no sale dos veces */
const etiqueta = (id: string) => `movimiento-${id}`

export function avisarMovimiento(userId: string, id: string, datos: DatosAviso): Promise<void> {
  return avisar(userId, {
    ...textoAviso(datos), tag: etiqueta(id), tipo: etiqueta(id), url: `/movimientos?id=${id}`,
    actions: [{ action: 'open', title: 'Registrar' }, { action: 'dismiss', title: 'Después' }],
  })
}

/** Ya lo resolvió: su aviso no sigue como nuevo en la campana */
export async function avisoResuelto(userId: string, ids: string[]): Promise<void> {
  await prisma.notification.updateMany({
    where: { userId, read: false, event: 'kiri:aviso', OR: ids.map(id => ({ data: { path: ['tipo'], equals: etiqueta(id) } })) },
    data: { read: true },
  }).catch(e => console.error('[MovimientosBanco:aviso]', e))
}
