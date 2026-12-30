/**
 * "No es eso" → "Pagué una deuda / un gasto fijo" con un movimiento del banco, y
 * que todo lo que se registra mueva bien la billetera. Rutas en un puerto
 * aparte con un usuario temporal.
 *   npx tsx scripts/e2e-movimientos-obligaciones.test.ts
 */
import 'dotenv/config'

const APP_PORT = 4197
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'
delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_GENAI_API_KEY

const results: boolean[] = []
const check = (name: string, cond: unknown, extra: unknown = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra !== '' ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''}`) }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const app = express()
  app.use(express.json())
  app.use('/api/debts', (await import('../src/routes/debts.routes.js')).default)
  app.use('/api/fixed-expenses', (await import('../src/routes/fixed-expenses.routes.js')).default)
  app.use('/api/loans', (await import('../src/routes/loans.routes.js')).default)
  app.use('/api/users', (await import('../src/routes/user.routes.js')).default)
  app.use('/api/impulse-expenses', (await import('../src/routes/impulse.routes.js')).default)
  app.use('/api/movimientos-banco', (await import('../src/routes/movimientos-banco.routes.js')).default)
  const server = app.listen(APP_PORT)

  const stamp = Date.now()
  const nuevo = (n: string) => prisma.user.create({ data: { nombre: n, correo: `mov-obl-${n.split(' ')[0].toLowerCase()}-${stamp}@local.test`, username: `mo${n[0]}${stamp}`.slice(0, 20), passwordHash: 'x', onboardingDone: true, ingresoBase: 2000000, frecuenciaIngreso: 'mensual', diasPago: [30], cashBalance: 2000000, walletObligaciones: 1000000, walletLibre: 1000000, pruebaProHasta: new Date(Date.now() + 5 * 864e5) } })
  const u = await nuevo('Laura Pagos'), amiga = await nuevo('Carla Presta')
  const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!, { expiresIn: '1h' })
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${APP_PORT}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, ...(await r.json().catch(() => ({}))) } as Record<string, any>
  }
  const caja = async () => Number((await call('GET', '/users/wallet')).wallet.cashBalance)
  let k = 0
  const llega = (monto: number, tipo = 'gasto') => prisma.movimientoBanco.create({ data: { userId: u.id, tipo, monto, comercio: 'PSE', banco: 'Bancolombia', medio: 'cuenta', fecha: new Date(Date.now() - 3600e3), lectura: 'patron', textoOriginal: 'Pagaste por PSE', huella: `o${k++}`, clasificado: true } })
  const mov = (id: string) => prisma.movimientoBanco.findUniqueOrThrow({ where: { id } })
  const fijo = async (id: string) => (await call('GET', '/fixed-expenses')).fixedExpenses.find((f: any) => f.id === id)
  const deuda = async (id: string) => (await call('GET', '/debts')).debts.find((d: any) => d.id === id)
  const paga = (m: { id: string; fecha: Date }, body: object) => call('POST', `/movimientos-banco/${m.id}/obligacion`, { fecha: m.fecha.toISOString(), ...body })

  try {
    const visa = (await call('POST', '/debts', { nombre: 'Visa', montoTotal: 1000000, saldoRestante: 200000, cuotaPeriodo: 50000, diasPago: '15', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 3000000 })).debt.id
    const moto = (await call('POST', '/debts', { nombre: 'Moto', montoTotal: 3000000, saldoRestante: 900000, cuotaPeriodo: 300000, diasPago: '15', tipoDeuda: 'PRESTAMO' })).debt.id
    const crearFijo = async (nombre: string, monto: number) => (await call('POST', '/fixed-expenses', { nombre, monto, fechaCorte: '15', categoria: 'servicios', frecuencia: 'mensual' })).fixedExpense.id as string
    const luz = await crearFijo('Luz', 100000), arriendo = await crearFijo('Arriendo', 500000), netflix = await crearFijo('Netflix', 40000)

    // ── La billetera, con lo de siempre ──
    let antes = await caja()
    const compra = await llega(45000)
    const g = await call('POST', '/impulse-expenses', { nombre: 'Almuerzo', monto: 45000, descontarBilletera: true, fecha: compra.fecha.toISOString() })
    await call('POST', `/movimientos-banco/${compra.id}/registrado`, { gastoId: g.expense.id })
    check('Un gasto baja la billetera', (await caja()) === antes - 45000)
    antes = await caja()
    const ent = await llega(60000, 'ingreso')
    const inc = await call('POST', '/users/wallet/income', { monto: 60000, tipo: 'extra', descripcion: 'Venta', fecha: ent.fecha.toISOString() })
    await call('POST', `/movimientos-banco/${ent.id}/registrado`, { ingresoId: inc.record.id })
    check('Un ingreso la sube', (await caja()) === antes + 60000)
    antes = await caja()
    await call('POST', '/impulse-expenses', { nombre: 'Zapatos', monto: 80000, tarjetaId: visa, cuotas: 2, descontarBilletera: true })
    check('Una compra a crédito no la toca y sube la tarjeta', (await caja()) === antes && Number((await deuda(visa)).saldoRestante) === 280000)

    // ── Gasto fijo ──
    antes = await caja()
    const m1 = await llega(500000)
    const [r1, r1b] = await Promise.all([paga(m1, { tipo: 'fijo', obligacionId: arriendo }), paga(m1, { tipo: 'fijo', obligacionId: arriendo })])
    check('Dos toques seguidos pagan una sola vez', [r1.status, r1b.status].sort().join() === '200,404' && (await caja()) === antes - 500000, { r1, r1b, caja: await caja(), antes })
    const pagoId = r1.pagoId ?? r1b.pagoId, pf = await prisma.fixedExpensePayment.findUnique({ where: { id: pagoId } })
    check('El arriendo queda pagado, con la fecha del banco y enlazado', (await fijo(arriendo)).pagadoEstePeriodo && pf?.createdAt.getTime() === m1.fecha.getTime() && (await mov(m1.id)).registroId === pagoId && (await mov(m1.id)).estado === 'registrado', pf)

    antes = await caja()
    const m2 = await llega(92000)
    await paga(m2, { tipo: 'fijo', obligacionId: luz, cuotaCompleta: true })
    check('El recibo llegó por menos: sale lo que se pagó y queda al día', (await caja()) === antes - 92000 && (await fijo(luz)).pagadoEstePeriodo)

    antes = await caja()
    const m3 = await llega(40000)
    const r3 = await paga(m3, { tipo: 'fijo', obligacionId: netflix, tarjeta: { id: visa, cuotas: 1 } })
    check('Cobrado a una tarjeta: no sale de la billetera, sube la tarjeta', r3.status === 200 && (await caja()) === antes && Number((await deuda(visa)).saldoRestante) === 320000 && (await fijo(netflix)).pagadoEstePeriodo, r3)
    const un = await call('POST', `/fixed-expenses/${netflix}/undo-pay`, { alcance: 'ultimo' })
    check('Deshacerlo devuelve la tarjeta', un.status === 200 && Number((await deuda(visa)).saldoRestante) === 280000 && (await caja()) === antes, un)

    await prisma.fixedExpense.update({ where: { id: netflix }, data: { tarjetaVinculadaId: visa } })
    const m4 = await llega(40000)
    await paga(m4, { tipo: 'fijo', obligacionId: netflix, tarjeta: null })
    check('Con tarjeta vinculada pero pagado de su plata: sale de la billetera', (await caja()) === antes - 40000 && Number((await deuda(visa)).saldoRestante) === 280000)

    // ── Ya lo había anotado ──
    antes = await caja()
    const agua = await crearFijo('Agua', 70000)
    await call('PATCH', `/fixed-expenses/${agua}/pay`, { monto: 70000 })
    const conAgua = await caja(), m5 = await llega(70000)
    const r5 = await paga(m5, { tipo: 'fijo', obligacionId: agua, yaAnotado: true })
    check('Ya estaba anotado: se enlaza y no sale dos veces', r5.status === 200 && conAgua === antes - 70000 && (await caja()) === conAgua && (await mov(m5.id)).registroId === r5.pagoId, r5)
    const m6 = await llega(70000)
    const r6 = await paga(m6, { tipo: 'fijo', obligacionId: agua, yaAnotado: true })
    check('Ese mismo pago no sirve para otro movimiento, que sigue pendiente', r6.status === 409 && (await mov(m6.id)).estado === 'pendiente', r6)
    const r6b = await paga(m6, { tipo: 'fijo', obligacionId: agua, periodo: 'siguiente' })
    check('Otro pago: adelanta la próxima cuota', r6b.status === 200 && (await fijo(agua)).proximaCuotaCubierta === true, r6b)

    // ── Deuda ──
    antes = await caja()
    const m7 = await llega(300000)
    const r7 = await paga(m7, { tipo: 'deuda', obligacionId: moto })
    check('Pagar una deuda: baja el saldo y la billetera', r7.status === 200 && Number((await deuda(moto)).saldoRestante) === 600000 && (await deuda(moto)).pagadoEstePeriodo && (await caja()) === antes - 300000, r7)
    const m8 = await llega(5000000)
    const r8 = await paga(m8, { tipo: 'deuda', obligacionId: moto })
    check('Más de lo que debe: avisa, no mueve nada y sigue pendiente', r8.status === 400 && (await mov(m8.id)).estado === 'pendiente' && (await caja()) === antes - 300000, r8)
    const m9 = await llega(600000)
    const r9 = await paga(m9, { tipo: 'deuda', obligacionId: moto })
    check('Al terminar de pagarla lo dice', r9.liquidada === true, r9)

    // ── Lo que le prestaron en Social ──
    const prestamo = await prisma.loan.create({ data: { lenderId: amiga.id, borrowerId: u.id, amount: 200000, remainingAmount: 200000, status: 'ACTIVE' } })
    const m10 = await llega(50000)
    const ab = await call('POST', '/loans/payment', { loanId: prestamo.id, monto: 50000 })
    const r10 = await call('POST', `/movimientos-banco/${m10.id}/registrado`, { abonoId: ab.payment.id })
    check('El abono de Social cierra el movimiento', r10.status === 200 && (await mov(m10.id)).registroId === ab.payment.id, r10)

    // ── Permisos ──
    const ajeno = await prisma.fixedExpense.create({ data: { userId: amiga.id, nombre: 'Ajeno', monto: 1000, fechaCorte: '15' } })
    const m11 = await llega(1000)
    check('No puede pagar lo de otra persona', (await paga(m11, { tipo: 'fijo', obligacionId: ajeno.id })).status === 404 && (await mov(m11.id)).estado === 'pendiente')
    check('Una entrada de plata no paga obligaciones', (await paga(await llega(1000, 'ingreso'), { tipo: 'fijo', obligacionId: luz })).status === 404)
    const w = await prisma.user.findUniqueOrThrow({ where: { id: u.id } })
    check('La billetera cuadra con sus partes', Math.abs(Number(w.cashBalance) - [w.walletAhorro, w.walletObligaciones, w.walletLibre, w.walletEndeudamiento].reduce((s, x) => s + Number(x), 0)) < 0.01, w)
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [u.id, amiga.id] } } }).catch(e => console.error('limpieza', e.message))
    server.close()
    await prisma.$disconnect()
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} pasaron`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch(e => { console.error(e); process.exit(1) })
