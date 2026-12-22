/**
 * Libro de monedas (CoinLedger): el único camino para sumar o restar. Cada fila
 * lleva su motivo y una referencia única, así nada se abona dos veces.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../config/database.js'
import { todayPeriodo } from './missions.js'

/** Mueve monedas y deja la fila en el libro. null si esa referencia ya se abonó. */
export async function mover(userId: string, motivo: string, refId: string, delta: number, detalle?: string, tx: Prisma.TransactionClient = prisma) {
  /* skipDuplicates: si esa referencia ya se abonó no inserta nada (sin ensuciar el log con errores) */
  const r = await tx.coinLedger.createMany({ data: [{ userId, motivo, refId, delta, fecha: todayPeriodo(), detalle }], skipDuplicates: true })
  if (r.count === 0) return null
  if (delta >= 0) await tx.user.update({ where: { id: userId }, data: { monedas: { increment: delta } } })
  else await tx.$executeRaw`UPDATE "users" SET "monedas" = GREATEST(0, "monedas" + ${delta}) WHERE "id" = ${userId}`
  return delta
}
