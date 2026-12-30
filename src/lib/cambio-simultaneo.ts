import { Prisma } from '@prisma/client'

/** Otro toque (u otro dispositivo) cambió la misma obligación mientras se guardaba este. */
export class CambioSimultaneoError extends Error { constructor() { super('Ese movimiento ya se estaba guardando. Revisa cómo quedó antes de intentarlo otra vez.') } }

/**
 * Corre la transacción de un pago (o de deshacerlo) que actualiza la obligación
 * solo si sigue como se leyó (`where: { id, updatedAt }`). Dos toques seguidos
 * en "Pagar" descontaban la plata dos veces; ahora el segundo no pasa.
 */
export async function sinRepetir<T>(transaccion: Promise<T>): Promise<T> {
  try { return await transaccion } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2025' || e.code === 'P2034')) throw new CambioSimultaneoError()
    throw e
  }
}
