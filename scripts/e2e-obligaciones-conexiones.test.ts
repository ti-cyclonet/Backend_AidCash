/**
 * Obligaciones y lo que se conecta con ellas: Social (compartidas),
 * Presupuesto, Balance, Ahorro y movimientos del banco. Editar una obligación
 * no puede mover plata, partes ni gastos en ninguna de esas pantallas.
 *
 *   node_modules/.bin/tsx scripts/e2e-obligaciones-conexiones.test.ts
 */
import 'dotenv/config'
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'

const Real = Date
let corrido = 0
// @ts-expect-error reloj corrido solo para esta prueba
globalThis.Date = class extends Real {
  constructor(...a: unknown[]) { if (a.length === 0) super(Real.now() + corrido); else super(...(a as [number])) }
  static now() { return Real.now() + corrido }
}
const irA = (dia: string) => { corrido = new Real(`${dia}T10:00:00`).getTime() - Real.now() }

let ok = 0, mal = 0
const check = (n: string, c: boolean, d?: unknown) => { if (c) { ok++ } else { mal++; console.log(' X', n, d !== undefined ? JSON.stringify(d).slice(0, 500) : '') } }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const app = express(); app.use(express.json())
  app.use('/api/debts', (await import('../src/routes/debts.routes.js')).default)
  app.use('/api/fixed-expenses', (await import('../src/routes/fixed-expenses.routes.js')).default)
  app.use('/api/impulse-expenses', (await import('../src/routes/impulse.routes.js')).default)
  for (const [r, f] of [['shared-obligations', 'shared-obligations'], ['budget-categories', 'budget-categories'], ['savings-pockets', 'savings-pockets'], ['reports', 'reports'], ['movimientos-banco', 'movimientos-banco']]) app.use('/api/' + r, (await import(`../src/routes/${f}.routes.js`)).default)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any
  const ids: string[] = []
  const usuario = async (plata = 10_000_000) => {
    const u = await prisma.user.create({ data: { nombre: 'QA', correo: `obl-c-${Math.random()}@local.test`, username: `c${process.pid}${Math.random().toString(36).slice(2, 11)}`, passwordHash: 'x', onboardingDone: true, cashBalance: plata, walletObligaciones: plata, pruebaProHasta: new Real(Real.now() + 300 * 864e5) } })
    ids.push(u.id)
    const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!)
    const call = async (m: string, p: string, b?: unknown): Promise<Any> => {
      const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
      return { status: r.status, ...(await r.json() as Any) }
    }
    return {
      id: u.id, call,
      plata: async () => Number((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).cashBalance),
      deuda: async (id: string): Promise<Any> => { for (const e of ['activa', 'saldada']) { const d = (await call('GET', `/debts?estado=${e}`)).debts.find((x: Any) => x.id === id); if (d) return d } return null },
      fijo: async (id: string): Promise<Any> => (await call('GET', '/fixed-expenses')).fixedExpenses.find((x: Any) => x.id === id),
      // La base pone la fecha de creación con su propio reloj: se ajusta al de la prueba
      crear: async (ruta: string, b: unknown): Promise<Any> => {
        const r = await call('POST', ruta, b); const x = r.debt ?? r.fixedExpense
        if (!x) throw new Error(JSON.stringify(r))
        const datos = { where: { id: x.id }, data: { createdAt: new Date() } }
        if (r.debt) await prisma.debt.update(datos); else await prisma.fixedExpense.update(datos)
        return x
      },
    }
  }

  try {
    irA('2026-12-10')
    // ── Social: una deuda y un gasto fijo entre dos ──
    const ana = await usuario(), beto = await usuario()
    await prisma.connection.create({ data: { requesterId: ana.id, addresseeId: beto.id, status: 'ACCEPTED', role: 'FAMILY' } })
    const deuda = await ana.crear('/debts', { nombre: 'Carro', montoTotal: 9_000_000, cuotaPeriodo: 400_000, diasPago: '20' })
    const gym = await ana.crear('/fixed-expenses', { nombre: 'Gimnasio', monto: 200_000, fechaCorte: '5,20', frecuencia: 'quincenal' })
    const comp = await ana.call('GET', '/shared-obligations/compartibles')
    check('compartibles: la cuota de la deuda', comp.deudas[0].cuota === 400_000, comp)
    check('compartibles: quincenal muestra lo de cada quincena', comp.gastosFijos[0].cuota === 100_000, comp.gastosFijos)
    const compartir = async (b: Any) => (await ana.call('POST', '/shared-obligations', { tipoGrupo: 'FAMILIA', miembros: [{ userId: ana.id, porcentaje: 50 }, { userId: beto.id, porcentaje: 50 }], ...b }))
    const c1 = await compartir({ debtId: deuda.id }), c2 = await compartir({ fixedExpenseId: gym.id })
    check('compartir la deuda', c1.obligacion?.miParte === 200_000, c1)
    check('compartir el gasto quincenal', c2.obligacion?.miParte === 50_000, c2)
    const O1 = c1.obligacion.id
    const verDe = async (u: typeof ana, id: string): Promise<Any> => { const r = await u.call('GET', '/shared-obligations'); return (r.obligaciones ?? []).find((x: Any) => x.id === id) }
    await beto.call('POST', `/shared-obligations/${O1}/pagar`, {})
    const pend = (await verDe(ana, O1)).porConfirmar[0]
    const rr = await ana.call('POST', `/shared-obligations/pagos/${pend.id}/responder`, { aceptar: true })
    check('confirmar su parte', rr.status === 200, rr)
    check('la plata pasó de uno al otro', await ana.plata() === 10_200_000 && await beto.plata() === 9_800_000)
    await ana.call('PATCH', `/debts/${deuda.id}`, { cuotaPeriodo: 1_000_000 })
    let v = await verDe(beto, O1)
    check('subió la cuota sin pagar: le falta lo nuevo', v.miParte === 500_000 && v.miFalta === 300_000, { p: v.miParte, f: v.miFalta })
    await ana.call('PATCH', `/debts/${deuda.id}`, { cuotaPeriodo: 400_000 })
    v = await verDe(beto, O1)
    check('volvió al valor de antes: al día', v.miFalta === 0, v.miFalta)
    await ana.call('PATCH', `/debts/${deuda.id}`, { diasPago: '25' })
    v = await verDe(beto, O1)
    check('cambiar el día no borra lo que pasó', v.miFalta === 0 && v.fechaVence === '2026-12-25', v)
    await ana.call('PATCH', `/debts/${deuda.id}`, { frecuenciaPago: 'quincenal', diasPago: '10,25' })
    v = await verDe(beto, O1)
    check('cambiar a quincenal no borra lo que pasó', v.miembros.find((m: Any) => m.userId === beto.id).pagado === 200_000, v)
    await ana.call('PATCH', `/debts/${deuda.id}`, { frecuenciaPago: 'mensual', diasPago: '20' })
    await ana.call('POST', `/debts/${deuda.id}/pay`, {})
    await ana.call('PATCH', `/debts/${deuda.id}`, { cuotaPeriodo: 900_000 })
    v = await verDe(ana, O1)
    check('ya pagada: editar la cuota no le cambia la parte a nadie', v.itemPagado && v.cuota === 400_000 && v.miembros.every((m: Any) => m.falta === 0), v)
    irA('2027-01-05')
    v = await verDe(beto, O1)
    check('el mes siguiente ya trae la cuota nueva', v.miParte === 450_000 && v.miFalta === 450_000, { p: v.miParte, f: v.miFalta })
    irA('2026-12-10')

    // ── Presupuesto: solo cuenta lo que se pagó de verdad ──
    const u = await usuario()
    const cat = (await u.call('POST', '/budget-categories', { nombre: 'Casa', tipo: 'gasto', icono: 'home', montoLimite: 1_000_000 })).category
    const cat2 = (await u.call('POST', '/budget-categories', { nombre: 'Otra', tipo: 'gasto', icono: 'home', montoLimite: 1_000_000 })).category
    const gastado = async (id = cat.id) => (await u.call('GET', '/budget-categories/resumen')).categorias.find((c: Any) => c.id === id)?.gastado
    const luz = await u.crear('/fixed-expenses', { nombre: 'Luz', monto: 100_000, fechaCorte: '20', budgetCategoryId: cat.id })
    const agua = await u.crear('/fixed-expenses', { nombre: 'Agua', monto: 60_000, fechaCorte: '5', budgetCategoryId: cat.id, yaPagoEstePeriodo: true })
    check('presupuesto: lo pagado por fuera no gasta', await gastado() === 0, await gastado())
    await u.call('PATCH', `/fixed-expenses/${agua.id}`, { monto: 500_000 })
    check('presupuesto: editar el monto no gasta', await gastado() === 0, await gastado())
    await u.call('PATCH', `/fixed-expenses/${luz.id}/pay`, {})
    check('presupuesto: el pago cuenta', await gastado() === 100_000, await gastado())
    await u.call('PATCH', `/fixed-expenses/${luz.id}`, { monto: 300_000, fechaCorte: '28' })
    check('presupuesto: editar después no cambia lo gastado', await gastado() === 100_000, await gastado())
    await u.call('PATCH', `/fixed-expenses/${luz.id}`, { budgetCategoryId: cat2.id })
    check('presupuesto: cambiar la categoría mueve el gasto', await gastado() === 0 && await gastado(cat2.id) === 100_000)
    const moto = await u.crear('/debts', { nombre: 'Moto', montoTotal: 3_000_000, cuotaPeriodo: 200_000, diasPago: '20', budgetCategoryId: cat.id })
    await u.call('POST', `/debts/${moto.id}/pay`, { monto: 50_000 })
    await u.call('PATCH', `/debts/${moto.id}`, { cuotaPeriodo: 800_000 })
    check('presupuesto: un abono cuenta lo abonado', await gastado() === 50_000, await gastado())
    await u.call('POST', `/debts/${moto.id}/undo-pay`, { alcance: 'todo', periodo: 'actual' })
    check('presupuesto: deshacer lo quita', await gastado() === 0, await gastado())
    const visa = await u.crear('/debts', { nombre: 'Visa', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 5_000_000, montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 0, diasPago: '28' })
    await u.call('POST', '/debts/pay-with-card', { tarjetaId: visa.id, monto: 200_000, cuotas: 2, sourceType: 'debt', sourceId: moto.id })
    check('presupuesto: pagado con tarjeta cuenta una vez', await gastado() === 200_000, await gastado())

    // ── Balance: lo mismo que salió de la billetera ──
    const bal = async (): Promise<Any> => (await u.call('GET', '/reports/balance?from=2026-12-01&to=2026-12-31'))
    const b1 = await bal()
    check('balance: gastos fijos y deudas pagados de verdad', b1.summary?.totalFixed === 100_000 && b1.summary?.totalDebts === 200_000, b1.summary)

    // ── Ahorro: sacar de un bolsillo para pagar ──
    const w = await usuario(500_000)
    const bol = (await w.call('POST', '/savings-pockets', { nombre: 'Viaje', meta: 1_000_000 })).pocket
    await w.call('POST', `/savings-pockets/${bol.id}/deposit`, { monto: 400_000 })
    check('ahorro: guardar baja el saldo', await w.plata() === 100_000, await w.plata())
    const arr = await w.crear('/fixed-expenses', { nombre: 'Arriendo', monto: 350_000, fechaCorte: '10' })
    await w.call('POST', `/savings-pockets/${bol.id}/withdraw`, { monto: 250_000 })
    const pa = await w.call('PATCH', `/fixed-expenses/${arr.id}/pay`, {})
    check('ahorro: paga con lo que sacó del bolsillo', pa.fixedExpense?.pagadoEstePeriodo && await w.plata() === 0, { pa: pa.error, p: await w.plata() })
    await w.call('PATCH', `/fixed-expenses/${arr.id}`, { monto: 900_000 })
    const bols = (await w.call('GET', '/savings-pockets')).pockets
    check('ahorro: editar la obligación no toca nada', await w.plata() === 0 && Number(bols[0].acumulado ?? bols[0].montoActual) === 150_000, bols)

    // ── Movimientos del banco ──
    const m = await usuario()
    let n = 0
    const mov = (monto: number) => prisma.movimientoBanco.create({ data: { userId: m.id, tipo: 'gasto', monto, comercio: 'PSE', banco: 'Bancolombia', medio: 'cuenta', fecha: new Date(), lectura: 'patron', textoOriginal: 'Pagaste', huella: `h${n++}`, clasificado: true } })
    const estado = async (id: string) => (await prisma.movimientoBanco.findUniqueOrThrow({ where: { id } }))
    const addi = await m.crear('/debts', { nombre: 'Addi', tipoDeuda: 'CREDITO_COMPRAS', cupoTotal: 2_000_000, montoTotal: 1_592_088, saldoRestante: 1_592_088, cuotaPeriodo: 400_000, diasPago: '1', yaPagoEstePeriodo: true })
    await m.call('PATCH', `/debts/${addi.id}`, { cuotaPeriodo: 1_400_000 })
    let d = await m.deuda(addi.id)
    check('Addi: marcada, subir la cuota no inventa un abono', d.pagadoEstePeriodo && !d.montoPagadoEstePeriodo && d.faltaEstePeriodo === 0 && d.saldoRestante === 1_592_088, d)
    const m1 = await mov(400_000)
    await m.call('POST', `/movimientos-banco/${m1.id}/obligacion`, { tipo: 'deuda', obligacionId: addi.id })
    d = await m.deuda(addi.id)
    check('banco: el pago real baja el saldo y la billetera', d.saldoRestante === 1_192_088 && d.montoPagadoEstePeriodo === 400_000 && d.pagadoEstePeriodo && await m.plata() === 9_600_000, { s: d.saldoRestante, m: d.montoPagadoEstePeriodo, p: await m.plata() })
    await m.call('PATCH', `/debts/${addi.id}`, { cuotaPeriodo: 300_000, diasPago: '15' })
    d = await m.deuda(addi.id)
    check('banco: editar después no mueve el pago', d.montoPagadoEstePeriodo === 400_000 && d.pagadoEstePeriodo && await m.plata() === 9_600_000, d)
    await m.call('POST', `/debts/${addi.id}/undo-pay`, { alcance: 'todo', periodo: 'actual' })
    const e1 = await estado(m1.id)
    check('banco: al deshacer, el movimiento vuelve a quedar por registrar', e1.estado === 'pendiente' && !e1.registroId && await m.plata() === 10_000_000, e1)
    const net = await m.crear('/fixed-expenses', { nombre: 'Internet', monto: 89_000, fechaCorte: '12' })
    const m2 = await mov(92_000)
    await m.call('POST', `/movimientos-banco/${m2.id}/obligacion`, { tipo: 'fijo', obligacionId: net.id, cuotaCompleta: true })
    let f = await m.fijo(net.id)
    check('banco: gasto fijo con el valor del banco', f.pagadoEstePeriodo && f.montoPagadoEstePeriodo === 92_000, f)
    await m.call('PATCH', `/fixed-expenses/${net.id}`, { monto: 120_000 })
    f = await m.fijo(net.id)
    check('banco: subir el internet no lo deja debiendo', f.pagadoEstePeriodo && f.cuotaSiguiente === 120_000, f)
    await m.call('POST', `/fixed-expenses/${net.id}/undo-pay`, { alcance: 'todo', periodo: 'actual' })
    check('banco: deshacer el fijo libera su movimiento', (await estado(m2.id)).estado === 'pendiente')
    const m3 = await mov(30_000)
    const g = await m.call('POST', '/impulse-expenses', { nombre: 'Rappi', monto: 30_000, descontarBilletera: true })
    await m.call('POST', `/movimientos-banco/${m3.id}/registrado`, { gastoId: g.expense.id })
    await m.call('DELETE', `/impulse-expenses/${g.expense.id}`)
    check('banco: borrar el gasto libera su movimiento', (await estado(m3.id)).estado === 'pendiente' && await m.plata() === 10_000_000)
    // Una compra no se puede cargar a un préstamo
    const pr = await m.crear('/debts', { nombre: 'Libranza', montoTotal: 1_000_000, cuotaPeriodo: 100_000, diasPago: '20' })
    const mala = await m.call('POST', '/impulse-expenses', { nombre: 'Tenis', monto: 50_000, tarjetaId: pr.id })
    check('compra con un préstamo: no se puede', mala.status === 400 && (await m.deuda(pr.id)).saldoRestante === 1_000_000, mala)
    // Pago registrado con un movimiento: no se vuelve traspaso sin deshacerlo
    const m4 = await mov(89_000)
    await m.call('POST', `/movimientos-banco/${m4.id}/obligacion`, { tipo: 'fijo', obligacionId: net.id })
    const ent = await prisma.movimientoBanco.create({ data: { userId: m.id, tipo: 'ingreso', monto: 89_000, comercio: 'X', banco: 'Nequi', medio: 'cuenta', fecha: new Date(), lectura: 'patron', textoOriginal: 'Recibiste', huella: 'e1', clasificado: true } })
    check('banco: un pago de obligación no se convierte en traspaso', (await m.call('POST', '/movimientos-banco/traspaso', { ids: [m4.id, ent.id] })).status === 409)
  } finally {
    corrido = 0
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    server.close(); await prisma.$disconnect()
    console.log(`${ok} bien, ${mal} mal`)
    process.exit(mal ? 1 : 0)
  }
}
main().catch(e => { console.error(e); process.exit(1) })
