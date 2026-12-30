/**
 * Ahorro compartido entre varias personas: cada movimiento es de quien lo
 * hizo, y los avisos dicen quién fue y en cuál ahorro.
 *
 *   node_modules/.bin/tsx scripts/e2e-ahorros-compartidos.test.ts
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
  app.use('/api/shared-pockets', (await import('../src/routes/shared-pockets.routes.js')).default)
  app.use('/api/connections', (await import('../src/routes/connections.routes.js')).default)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any
  const ids: string[] = []
  let pocketId = ''
  const usuario = async (nombre: string) => {
    const u = await prisma.user.create({ data: { nombre, correo: `ahc-${Math.random()}@local.test`, username: `ah${process.pid}${Math.random().toString(36).slice(2, 11)}`, passwordHash: 'x', onboardingDone: true, cashBalance: 1_000_000, walletAhorro: 1_000_000, pruebaProHasta: new Date(Date.now() + 30 * 864e5) } })
    ids.push(u.id)
    const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!)
    const call = async (m: string, p: string, b?: unknown): Promise<Any> => {
      const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
      return { status: r.status, ...(await r.json() as Any) }
    }
    const avisos = async (type: string): Promise<Any[]> => (await prisma.notification.findMany({ where: { userId: u.id, event: 'social:shared_deposit' } })).map(n => n.data as Any).filter(d => d.type === type)
    return { id: u.id, nombre, call, avisos }
  }

  try {
    const ana = await usuario('Ana Ruiz'), beto = await usuario('Beto Díaz'), caro = await usuario('Caro Paz'), dani = await usuario('Dani Gil')
    const con = await prisma.connection.create({ data: { requesterId: ana.id, addresseeId: beto.id, status: 'ACCEPTED', role: 'FRIEND' } })
    for (const p of [caro, dani]) await prisma.connection.create({ data: { requesterId: ana.id, addresseeId: p.id, status: 'ACCEPTED', role: 'FRIEND' } })
    const creado = await ana.call('POST', '/shared-pockets', { partnerIds: [beto.id, caro.id, dani.id], nombre: 'Viaje', meta: 500_000, tipoGrupo: 'AMIGOS' })
    pocketId = creado.pocket?.id
    check('se crea entre cuatro', creado.status === 201, creado)

    const pone: [typeof ana, number][] = [[ana, 10_000], [beto, 20_000], [caro, 30_000], [dani, 40_000]]
    for (const [p, monto] of pone) check(`${p.nombre} deposita`, (await p.call('POST', `/shared-pockets/${pocketId}/deposit`, { monto })).status === 201)

    // Los cuatro ven lo mismo: cada depósito con su autor, y todos los autores son miembros con nombre
    for (const [p] of pone) {
      const pk = (await p.call('GET', '/shared-pockets')).pockets.find((x: Any) => x.id === pocketId)
      const autor = (monto: number) => pk.members.find((m: Any) => m.id === pk.deposits.find((d: Any) => d.monto === monto)?.userId)?.nombre
      check(`${p.nombre} ve el autor de cada depósito`, pone.every(([q, monto]) => autor(monto) === q.nombre), pk.deposits)
      check(`${p.nombre} ve lo que puso cada uno`, pone.every(([q, monto]) => pk.members.find((m: Any) => m.id === q.id).aportado === monto), pk.members)
    }

    // Retiro: pedirlo no resta todavía; lo aprueba otro miembro
    const retiro = await caro.call('POST', `/shared-pockets/${pocketId}/deposit`, { monto: 5_000, tipo: 'retiro' })
    const otro = await beto.call('POST', `/shared-pockets/${pocketId}/deposit`, { monto: 7_000, tipo: 'retiro' })
    const juntos = async () => (await ana.call('GET', `/connections/${con.id}/shared`)).pockets[0].contributions
    check('un retiro sin aprobar no baja el aporte', (await juntos())[beto.id] === 20_000, await juntos())
    check('Dani aprueba el de Caro', (await dani.call('POST', `/shared-pockets/${pocketId}/deposit/${retiro.deposit.id}/approve`)).newBalance === 95_000)
    check('Ana aprueba el de Beto', (await ana.call('POST', `/shared-pockets/${pocketId}/deposit/${otro.deposit.id}/approve`)).newBalance === 88_000)
    check('ya aprobado sí baja', (await juntos())[beto.id] === 13_000, await juntos())
    const tercero = await caro.call('POST', `/shared-pockets/${pocketId}/deposit`, { monto: 1_000, tipo: 'retiro' })
    await beto.call('POST', `/shared-pockets/${pocketId}/deposit/${tercero.deposit.id}/reject`)
    await ana.call('PATCH', `/shared-pockets/${pocketId}`, { meta: 600_000 })
    await dani.call('DELETE', `/shared-pockets/${pocketId}`)
    await new Promise(r => setTimeout(r, 1200)) // los avisos se guardan aparte

    const creo = await beto.avisos('pocket_created')
    check('aviso: quién lo creó', creo.length === 1 && creo[0].by.nombre === 'Ana Ruiz' && creo[0].nombre === 'Viaje', creo)
    const dep = await ana.avisos('aporte')
    check('avisos de depósito con el nombre de cada uno', dep.length === 3 && ['Beto Díaz', 'Caro Paz', 'Dani Gil'].every(n => dep.some(d => d.by.nombre === n && d.pocketName === 'Viaje')), dep)
    const pide = await ana.avisos('retiro')
    check('avisos de retiro con el nombre', pide.length === 3 && pide.filter(d => d.by.nombre === 'Caro Paz').length === 2, pide)
    const ap = await caro.avisos('approved'), re = await caro.avisos('rejected')
    check('aprobado: quién y en cuál', ap.length === 1 && ap[0].by.nombre === 'Dani Gil' && ap[0].pocketName === 'Viaje', ap)
    check('rechazado: quién y en cuál', re.length === 1 && re[0].by.nombre === 'Beto Díaz' && re[0].pocketName === 'Viaje', re)
    check('cambiar la meta no deja un aviso repetido', (await beto.avisos('updated')).length === 0)
    check('pide eliminar: quién', (await ana.avisos('delete_request'))[0]?.by.nombre === 'Dani Gil')
  } finally {
    if (pocketId) await prisma.sharedPocket.deleteMany({ where: { id: pocketId } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    server.close()
    await prisma.$disconnect()
  }
  console.log(`ahorros compartidos: ${ok} bien, ${mal} mal`)
  process.exit(mal ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
