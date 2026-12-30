/**
 * La plata que llega de alguien que le debía al usuario: se reconoce por el
 * nombre, baja lo que debe (Me deben o Social) y entra a la billetera una sola
 * vez. Monta las rutas en un puerto aparte con usuarios temporales.
 *   npx tsx scripts/e2e-movimientos-prestamos.test.ts
 */
import 'dotenv/config'

const APP_PORT = 4198
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'
delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_GENAI_API_KEY

const results: boolean[] = []
const check = (name: string, cond: unknown, extra: unknown = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra !== '' ? '  → ' + JSON.stringify(extra).slice(0, 400) : ''}`) }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const { leerAlerta } = await import('../src/lib/movimientos-correo/leer.js')
  const app = express()
  app.use(express.json())
  app.use('/api/movimientos-banco', (await import('../src/routes/movimientos-banco.routes.js')).default)
  app.use('/api/external-loans', (await import('../src/routes/external-loans.routes.js')).default)
  app.use('/api/users', (await import('../src/routes/user.routes.js')).default)
  const server = app.listen(APP_PORT)

  const stamp = Date.now()
  const crear = (nombre: string, k: string) => prisma.user.create({ data: { nombre, correo: `mov-prest-${k}-${stamp}@local.test`, username: `mp${k}${stamp}`.slice(0, 20), passwordHash: 'x', onboardingDone: true, ingresoBase: 2000000, frecuenciaIngreso: 'mensual', diasPago: [30], cashBalance: 1000000, walletObligaciones: 500000, walletLibre: 500000, pruebaProHasta: new Date(Date.now() + 5 * 864e5) } })
  const yo = await crear('Alfredo Prueba', 'a'), carla = await crear('Carla Ruiz Mejía', 'b')
  const token = jwt.sign({ userId: yo.id, correo: yo.correo }, process.env.JWT_SECRET!, { expiresIn: '1h' })
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${APP_PORT}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, ...(await r.json().catch(() => ({}))) } as Record<string, any>
  }
  const caja = async (id = yo.id) => Number((await prisma.user.findUniqueOrThrow({ where: { id } })).cashBalance)
  const cuadra = async () => { const u = await prisma.user.findUniqueOrThrow({ where: { id: yo.id } }); return Math.abs(Number(u.cashBalance) - Number(u.walletLibre) - Number(u.walletObligaciones) - Number(u.walletAhorro) - Number(u.walletEndeudamiento)) < 1 }
  const hace = (dias: number) => new Date(Date.now() - dias * 864e5)
  let k = 0
  const llega = async (texto: string, dias = 1) => {
    const m = leerAlerta(texto, hace(dias))!
    return prisma.movimientoBanco.create({ data: { userId: yo.id, tipo: m.tipo, monto: m.monto, comercio: m.comercio, banco: 'Nequi', ultimos4: m.ultimos4, medio: m.medio, fecha: m.fecha, lectura: 'patron', textoOriginal: texto, huella: `p${k++}`, clasificado: true, nombreSugerido: m.comercio } })
  }
  const enLista = async (id: string) => { const l = await call('GET', '/movimientos-banco'); return { m: (l.movimientos as any[])?.find(x => x.id === id), l } }
  const abono = (id: string, body: unknown) => call('POST', `/movimientos-banco/${id}/abono`, body)
  const ext = (persona: string, monto: number) => prisma.externalLoan.create({ data: { userId: yo.id, persona, montoPrestado: monto, saldoPendiente: monto, fechaPrestamo: hace(20) } as any })
  const social = (monto: number) => prisma.loan.create({ data: { lenderId: yo.id, borrowerId: carla.id, amount: monto, remainingAmount: monto, status: 'ACTIVE' } })

  try {
    // ── Persona sin Kiri ──
    const l1 = await ext('Juan Pérez', 300000)
    const m1 = await llega('Recibiste $100.000 de JUAN CARLOS PEREZ en tu Nequi', 2)
    const v1 = await enLista(m1.id)
    check('Reconoce a quien le prestó por el nombre', v1.m?.prestamo?.persona === 'Juan Pérez' && !v1.m.nomina && v1.l.deudores?.length === 1 && v1.l.deudores[0].saldo === 300000, v1.m?.prestamo ?? v1.l)
    const c0 = await caja()
    const r1 = await abono(m1.id, { clave: v1.m.prestamo.clave, fecha: m1.fecha.toISOString() })
    const p1 = await prisma.externalLoanPayment.findFirst({ where: { loanId: l1.id } })
    check('Baja lo que debe y entra a la billetera, con su fecha', r1.status === 200 && r1.restante === 200000 && (await caja()) === c0 + 100000 && Number((await prisma.externalLoan.findUniqueOrThrow({ where: { id: l1.id } })).saldoPendiente) === 200000 && p1?.createdAt.getTime() === m1.fecha.getTime(), r1)
    check('No queda como ingreso', (await prisma.incomeRecord.count({ where: { userId: yo.id } })) === 0)
    check('Los bolsillos siguen cuadrando', await cuadra())
    const otra = await abono(m1.id, { clave: v1.m.prestamo.clave })
    check('El mismo movimiento no abona dos veces', otra.status === 404 && (await caja()) === c0 + 100000, otra)

    // ── Mandó de más ──
    const m2 = await llega('Recibiste $250.000 de JUAN PEREZ en tu Nequi')
    const c1 = await caja(), r2 = await abono(m2.id, { clave: v1.m.prestamo.clave })
    const inc = await prisma.incomeRecord.findMany({ where: { userId: yo.id } })
    check('Si manda de más: queda pagado y lo que sobra es plata extra', r2.restante === 0 && r2.sobra === 50000 && (await caja()) === c1 + 250000 && inc.length === 1 && Number(inc[0].monto) === 50000 && inc[0].tipo === 'extra' && (await prisma.externalLoan.findUniqueOrThrow({ where: { id: l1.id } })).estado === 'pagado' && await cuadra(), { r2, inc })
    const del = await call('DELETE', `/users/wallet/income/${inc[0].id}`)
    check('Ese extra se puede borrar y la plata sale', del.status === 200 && (await caja()) === c1 + 200000 && await cuadra(), del)

    // ── Ya lo había anotado a mano ──
    const l3 = await ext('Rosa Cruz', 80000)
    const mano = await call('POST', `/external-loans/${l3.id}/abono`, { monto: 80000, entraABilletera: true })
    const m3 = await llega('Recibiste $80.000 de ROSA ELENA CRUZ en tu Nequi', 0.1), c2 = await caja(), v3 = await enLista(m3.id)
    check('Ya lo había anotado: lo dice', mano.status < 300 && !!v3.m?.prestamo?.yaAnotadoId, v3.m?.prestamo ?? mano)
    const r3 = await abono(m3.id, { yaAnotadoId: v3.m.prestamo.yaAnotadoId })
    check('Al confirmar no entra otra vez', r3.status === 200 && (await caja()) === c2 && !(await enLista(m3.id)).m, r3)

    // ── Persona de Social ──
    const s1 = await social(200000), s2 = await social(50000)
    const m4 = await llega('CARLA RUIZ te envió $50.000'), v4 = await enLista(m4.id)
    check('Reconoce a la persona de Social', v4.m?.prestamo?.clave === `social:${carla.id}` && v4.l.deudores.find((d: any) => d.origen === 'social')?.saldo === 250000, v4.m)
    const c3 = await caja(), suya = await caja(carla.id), r4 = await abono(m4.id, { clave: `social:${carla.id}` })
    const [a1, a2] = await Promise.all([s1, s2].map(l => prisma.loan.findUniqueOrThrow({ where: { id: l.id }, include: { payments: true } })))
    check('Paga el préstamo que cuadra exacto y queda en los dos lados', r4.status === 200 && r4.restante === 200000 && a2.status === 'PAID' && a2.payments[0]?.status === 'CONFIRMED' && Number(a1.remainingAmount) === 200000 && (await caja()) === c3 + 50000, r4)
    check('No le saca plata de Kiri a la otra persona sin que ella lo registre', (await caja(carla.id)) === suya)
    // Ella ya lo había registrado y esperaba confirmación
    const pend = await prisma.loanPayment.create({ data: { loanId: s1.id, userId: carla.id, monto: 70000 } })
    const m5 = await llega('Recibiste $70.000 de CARLA RUIZ en tu Nequi'), c4 = await caja()
    await abono(m5.id, { clave: `social:${carla.id}` })
    check('Si ella ya lo había registrado, se confirma ese (no se crea otro)', (await prisma.loanPayment.findUniqueOrThrow({ where: { id: pend.id } })).status === 'CONFIRMED' && (await prisma.loanPayment.count({ where: { loanId: s1.id } })) === 1 && (await caja(carla.id)) === suya - 70000 && (await caja()) === c4 + 70000 && Number((await prisma.loan.findUniqueOrThrow({ where: { id: s1.id } })).remainingAmount) === 130000)

    // ── Aprende ──
    const m6 = await llega('Recibiste $30.000 de INVERSIONES LA 45 en tu Nequi', 0.5)
    check('Un nombre que no conoce no se adivina', !(await enLista(m6.id)).m?.prestamo)
    await abono(m6.id, { clave: `social:${carla.id}` })
    const m7 = await llega('Recibiste $31.000 de INVERSIONES LA 45 en tu Nequi', 0.4)
    check('Lo que eligió a mano se recuerda la próxima vez', (await enLista(m7.id)).m?.prestamo?.clave === `social:${carla.id}`)

    // ── A la vez, y lo ajeno ──
    const c5 = await caja(), dos = await Promise.all([abono(m7.id, { clave: `social:${carla.id}` }), abono(m7.id, { clave: `social:${carla.id}` })])
    check('Dos toques a la vez: solo uno cuenta', dos.filter(x => x.status === 200).length === 1 && (await caja()) === c5 + 31000 && await cuadra(), dos)
    const m8 = await llega('Recibiste $10.000 de PEDRO en tu Nequi'), c6 = await caja()
    const malos = [await abono(m8.id, { clave: 'social:00000000-0000-4000-8000-000000000000' }), await abono(m8.id, { clave: 'externo:nadie' }), await abono(m8.id, {}), await abono(m8.id, { yaAnotadoId: '00000000-0000-4000-8000-000000000000' })]
    check('Alguien que no le debe: no se registra y el movimiento sigue pendiente', malos.every(x => x.status >= 400 && x.status < 500) && (await caja()) === c6 && !!(await enLista(m8.id)).m, malos)
  } finally {
    await prisma.loan.deleteMany({ where: { lenderId: yo.id, borrowerId: carla.id } }).catch(() => {})
    for (const id of [yo.id, carla.id]) await prisma.user.delete({ where: { id } }).catch(e => console.error('limpieza', e.message))
    server.close()
    await prisma.$disconnect()
  }
  console.log(`\n${results.filter(Boolean).length}/${results.length}`)
  process.exit(results.every(Boolean) ? 0 : 1)
}
main().catch(e => { console.error(e); process.exit(1) })
