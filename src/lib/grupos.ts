/**
 * Con quiénes se arma algo entre varios (ahorro, préstamo entre varios u
 * obligación compartida). Se escoge al crearlo:
 *
 * - AMIGOS:  cualquiera de tus conexiones — amigos, familia y tu pareja.
 * - FAMILIA: solo tu familia y tu pareja (nunca amigos).
 * - PAREJA:  solo tú y tu pareja.
 */
import type { ConnectionRole, TipoGrupo } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '../config/database.js'

export const tipoGrupoSchema = z.enum(['AMIGOS', 'FAMILIA', 'PAREJA'])

export const ROLES_DEL_GRUPO: Record<TipoGrupo, ConnectionRole[]> = {
  AMIGOS: ['FRIEND', 'FAMILY', 'PARTNER'],
  FAMILIA: ['FAMILY', 'PARTNER'],
  PAREJA: ['PARTNER'],
}

const NOMBRE: Record<TipoGrupo, string> = { AMIGOS: 'entre amigos', FAMILIA: 'en familia', PAREJA: 'en pareja' }

/** Rol de la conexión aceptada entre `userId` y cada una de las personas. */
export async function rolesCon(userId: string, otros: string[]): Promise<Map<string, ConnectionRole>> {
  const ids = otros.filter(id => id !== userId)
  const conns = ids.length === 0 ? [] : await prisma.connection.findMany({
    where: {
      status: 'ACCEPTED',
      OR: [
        { requesterId: userId, addresseeId: { in: ids } },
        { addresseeId: userId, requesterId: { in: ids } },
      ],
    },
    select: { requesterId: true, addresseeId: true, role: true },
  })
  const m = new Map<string, ConnectionRole>()
  for (const c of conns) m.set(c.requesterId === userId ? c.addresseeId : c.requesterId, c.role)
  return m
}

/**
 * ¿Pueden estas personas estar en un grupo de ese tipo con `userId`?
 * Devuelve el error para mostrar, o null si todo bien.
 */
export async function validarGrupo(userId: string, tipo: TipoGrupo, otros: string[]): Promise<string | null> {
  const ids = [...new Set(otros.filter(id => id !== userId))]
  if (ids.length === 0) return 'Escoge al menos una persona'
  if (tipo === 'PAREJA' && ids.length > 1) return 'En pareja son solo tú y tu pareja'
  const roles = await rolesCon(userId, ids)
  const permitidos = ROLES_DEL_GRUPO[tipo]
  for (const id of ids) {
    const r = roles.get(id)
    if (!r) return 'Solo puedes incluir a tus conexiones'
    if (!permitidos.includes(r)) {
      return tipo === 'PAREJA'
        ? 'En pareja solo entra tu pareja'
        : `Un grupo ${NOMBRE[tipo]} no puede incluir amigos: escoge "Entre amigos"`
    }
  }
  return null
}

/** El tipo que corresponde a un grupo que no lo trae (datos viejos o 1 a 1). */
export async function tipoSugerido(userId: string, otros: string[]): Promise<TipoGrupo> {
  const roles = [...(await rolesCon(userId, otros)).values()]
  if (roles.length === 1 && roles[0] === 'PARTNER') return 'PAREJA'
  if (roles.length > 0 && roles.every(r => r !== 'FRIEND')) return 'FAMILIA'
  return 'AMIGOS'
}
