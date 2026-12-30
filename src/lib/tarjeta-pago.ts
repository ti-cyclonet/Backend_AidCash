import type { Debt } from '@prisma/client'
import { prisma } from '../config/database.js'
import { esLineaCredito } from './debt-calc.js'

/** La tarjeta con que se pagó no es del usuario o ya no está activa. */
export class TarjetaNoEncontradaError extends Error { constructor() { super('Tarjeta de crédito no encontrada') } }

/** Con esa deuda no se puede pagar (es un préstamo, o es la misma que se está pagando). */
export class TarjetaInvalidaError extends Error {}

/** La tarjeta o crédito de compras con que el usuario paga otra obligación. */
export async function tarjetaParaPagar(userId: string, tarjetaId: string, obligacionId?: string): Promise<Debt> {
  const tarjeta = await prisma.debt.findFirst({ where: { id: tarjetaId, userId, estado: 'activa' } })
  if (!tarjeta) throw new TarjetaNoEncontradaError()
  if (tarjeta.id === obligacionId) throw new TarjetaInvalidaError('Una tarjeta no se puede pagar con ella misma. Escoge otra o paga desde tu billetera.')
  if (!esLineaCredito(tarjeta.tipoDeuda)) throw new TarjetaInvalidaError(`"${tarjeta.nombre}" está registrada como préstamo. Edítala en Obligaciones y cámbiala a tarjeta para pagar con ella.`)
  return tarjeta
}
