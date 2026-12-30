/**
 * Recordar un préstamo: solo quien prestó, con el préstamo activo y una vez al
 * día. Y darlo por saldado no mueve plata de ninguna billetera.
 *
 *   node_modules/.bin/tsx scripts/e2e-prestamo-recordar.test.ts
 */
import 'dotenv/config'
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'

let ok = 0, mal = 0
const check = (n: string, c: boolean, d?: unknown) => { if (c) ok++; else { mal++; console.log(' X', n, d !== undefined ? JSON.stringify(d).slice(0, 500) : '') } }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const app = express(); app.use(express.json())
  app.use('/api/loans', (await import('../src/routes/loans.routes.js')).default)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any
  const ids: string[] = []
  const usuario = async (nombre: string) => {
    const u = await prisma.user.create({ data: { nombre, correo: `rec-${Math.random()}@local.test`, username: `rc${process.pid}${Math.random().toString(36).slice(2, 11)}`, passwordHash: 'x', onboardingDone: true, cashBalance: 500_000, walletLibre: 500_000, pruebaProHasta: new Date(Date.now() + 30 * 864e5) } })
    ids.push(u.id)
    const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!)
    const call = async (m: string, p: string, b?: unknown): Promise<Any> => {
      const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
      return { status: r.status, ...(await r.json() as Any) }
    }
    const recordatorios = async (loanId: string): Promise<Any[]> => (await prisma.notification.findMany({ where: { userId: u.id } })).map(n => n.data as Any).filter(d => d.tipo === `recordar-prestamo-${loanId}`)
    const saldo = async () => Number((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).cashBalance)
    return { id: u.id, call, recordatorios, saldo }
  }

  try {
    const presta = await usuario('Ana Ruiz'), debe = await usuario('Beto Díaz'), ajeno = await usuario('Caro Paz')
    await prisma.connection.create({ data: { requesterId: presta.id, addresseeId: debe.id, status: 'ACCEPTED', role: 'FRIEND' } })
    const pedido = await debe.call('POST', '/loans/request', { lenderId: presta.id, amount: 100_000, descripcion: 'Moto' })
    const id = pedido.loan?.id
    check('se pide el préstamo', !!id, pedido)
    check('pendiente: todavía no se puede recordar', (await presta.call('POST', `/loans/${id}/recordar`)).status === 404)
    check('se aprueba', (await presta.call('POST', '/loans/approve', { loanId: id, tasaInteres: 0 })).status === 200)

    check('quien debe no se recuerda a sí mismo', (await debe.call('POST', `/loans/${id}/recordar`)).status === 404)
    check('un ajeno tampoco puede', (await ajeno.call('POST', `/loans/${id}/recordar`)).status === 404)
    const uno = await presta.call('POST', `/loans/${id}/recordar`)
    check('quien prestó sí', uno.status === 200, uno)
    const avisos = await debe.recordatorios(id)
    check('le llega un aviso a quien debe', avisos.length === 1, avisos)
    check('dice quién, qué y cuánto', JSON.stringify(avisos[0]).includes('Ana te recuerda un préstamo') && JSON.stringify(avisos[0]).includes('Moto') && JSON.stringify(avisos[0]).includes('100.000'), avisos[0])
    const dos = await presta.call('POST', `/loans/${id}/recordar`)
    check('solo una vez al día', dos.status === 429 && (await debe.recordatorios(id)).length === 1, dos)
    check('no creó abonos', (await prisma.loanPayment.count({ where: { loanId: id } })) === 0)

    const [a, b] = [await presta.saldo(), await debe.saldo()]
    const sald = await presta.call('POST', `/loans/${id}/ajustar`, { tipo: 'disminuir', monto: 100_000, nota: 'Ya me pagó por fuera de Kiri' })
    check('darlo por saldado lo deja pagado', sald.loan?.status === 'PAID', sald)
    check('saldarlo no mueve billeteras', a === await presta.saldo() && b === await debe.saldo())
    check('saldado: ya no se recuerda', (await presta.call('POST', `/loans/${id}/recordar`)).status === 404)
  } finally {
    await prisma.loanPayment.deleteMany({ where: { loan: { OR: [{ lenderId: { in: ids } }, { borrowerId: { in: ids } }] } } })
    await prisma.loan.deleteMany({ where: { OR: [{ lenderId: { in: ids } }, { borrowerId: { in: ids } }] } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    server.close(); await prisma.$disconnect()
  }
  console.log(mal ? `FALLÓ: ${mal} (bien ${ok})` : `TODO BIEN: ${ok} comprobaciones`)
  process.exit(mal ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
