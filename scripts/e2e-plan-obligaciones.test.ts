/** El plan de Kiri en Obligaciones: fecha, valor, factura, tienda, anual y fin. Usa un usuario temporal.
 *  npx tsx -r dotenv/config scripts/e2e-plan-obligaciones.test.ts */
import http from 'node:http'
import type { AddressInfo } from 'node:net'

const CLAVE = 'clave-interna-de-prueba-obligaciones', CLAVE_RC = 'clave-rc-de-prueba-obligaciones'
const correo = `plan-oblig-${Date.now()}@local.test`
const results: boolean[] = []
const check = (n: string, ok: unknown, extra?: unknown) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok || extra === undefined ? '' : '  → ' + JSON.stringify(extra)}`) }
const escuchar = (s: http.Server) => new Promise<number>(r => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

async function main() {
  const authoriza = http.createServer((req, res) => {
    const json = (st: number, b: unknown) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)) }
    if (req.url?.startsWith('/api/packages/landing')) return json(200, [
      { packageId: 'b', name: 'KIRI BÁSICO', price: 6900, annualPrice: 69000 }, { packageId: 'p', name: 'KIRI PLUS', price: 14900, annualPrice: 139000 }, { packageId: 'r', name: 'KIRI PRO', price: 24900, annualPrice: 229000 }])
    if (req.url === '/api/auth/check-email') return json(200, { exists: false })
    if (req.url?.includes('upgrade-plan')) return json(200, { message: 'ok' })
    json(404, {})
  })
  process.env.AUTHORIZA_API_URL = `http://127.0.0.1:${await escuchar(authoriza)}`
  process.env.INTERNAL_API_KEY = CLAVE
  process.env.REVENUECAT_WEBHOOK_SECRET = CLAVE_RC

  const { prisma } = await import('../src/config/database.js')
  const { env } = await import('../src/config/env.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const { serializarFijo, cargarPagosFijos } = await import('../src/lib/fixed-view.js')
  const po = await import('../src/lib/plan-obligacion.js')
  const app = express(); app.use(express.json())
  app.use('/api/plan', (await import('../src/routes/plan.routes.js')).default)
  app.use('/api/pagos', (await import('../src/routes/pagos.routes.js')).default)
  app.use('/api/fixed-expenses', (await import('../src/routes/fixed-expenses.routes.js')).default)
  const server = http.createServer(app), base = `http://127.0.0.1:${await escuchar(server)}`

  const u = await prisma.user.create({ data: { nombre: 'Plan Obligaciones', username: correo.split('@')[0], correo, passwordHash: 'x', isActive: true, cashBalance: 100000 } })
  const token = jwt.sign({ userId: u.id, correo }, env.JWT_SECRET, { expiresIn: '1h' })
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = { Authorization: `Bearer ${token}` }) => {
    const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...h }, body: b ? JSON.stringify(b) : undefined })
    return { status: r.status, ...(await r.json().catch(() => ({}))) } as Record<string, any>
  }
  const interno = (p: string, b: unknown) => call('POST', p, b, { 'x-internal-key': CLAVE })
  const tienda = (event: object) => call('POST', '/api/pagos/revenuecat', { api_version: '1.0', event: { app_user_id: u.id, ...event } }, { Authorization: `Bearer ${CLAVE_RC}` })
  const fijos = async () => {
    const fs = await prisma.fixedExpense.findMany({ where: { userId: u.id, origen: 'plan_kiri' } }), pagos = await cargarPagosFijos(fs)
    return fs.map(f => serializarFijo(f, pagos.get(f.id) ?? []))
  }
  const saldo = async () => Number((await prisma.user.findUnique({ where: { id: u.id } }))!.cashBalance)
  const limpiar = () => prisma.fixedExpense.deleteMany({ where: { userId: u.id } })
  const hoy = new Date(), pago = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1)
  const f10 = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const mes = (d: Date) => f10(d).slice(0, 7)
  const vence = f10(new Date(pago.getFullYear(), pago.getMonth(), 8))

  try {
    // ── Web ──
    const up = await call('POST', '/api/plan/upgrade', { packageId: 'p', packageName: 'KIRI PLUS', acceptTerms: true, acceptHabeasData: true })
    let [f] = await fijos()
    const parte = (new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate() - hoy.getDate() + 1) / new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate()
    check('Suscribirse por la web crea el gasto fijo del plan', up.status === 200 && f?.nombre === 'Kiri Finance KIRI PLUS' && f.monto === 14900 && f.categoria === 'suscripciones', { up, f })
    check('…se paga el 1 del mes siguiente, sin pagar todavía', f?.fechaCorte === '1' && f.activoDesdePeriodo === mes(pago) && f.pendienteProximoPeriodo && !f.pagadoEstePeriodo)
    check('…con el valor de la primera factura (días del mes y precio de bienvenida)', Math.abs(f.cuotaSiguiente - 10400 * parte) <= 1, f.cuotaSiguiente)

    await interno('/api/plan/activate-user', { email: correo, planUpgraded: true, packageName: 'KIRI PLUS' })
    const w = await call('GET', '/api/plan/welcome')
    check('Activar el contrato no lo duplica', (await fijos()).length === 1)
    check('La bienvenida dice cuándo y cuánto paga', w.cobro?.fecha === f10(pago) && w.cobro.monto === f.cuotaSiguiente && w.cobro.despues === 14900, w.cobro)

    const factura = { codigo: 'DF1', valor: 10400, emitida: f10(hoy), vence, periodo: null, estado: 'Issued', plan: 'KIRI PLUS' }
    await interno('/api/plan/factura-evento', { email: correo, evento: 'emitida', factura }); [f] = await fijos()
    check('La factura emitida corrige el valor de ese mes, no el de siempre', f.cuotaSiguiente === 10400 && f.monto === 14900 && f.fechaCorte === '1', f)
    await interno('/api/plan/factura-evento', { email: correo, evento: 'pagada', factura: { ...factura, estado: 'Paid' } })
    await interno('/api/plan/factura-evento', { email: correo, evento: 'pagada', factura: { ...factura, estado: 'Paid' } }); [f] = await fijos()
    check('Pagada la factura, la cuota queda resuelta una sola vez y sin tocar la billetera', f.faltaSiguiente === 0 && f.proximaCuotaCubierta && await saldo() === 100000 && await prisma.fixedExpensePayment.count({ where: { fixedExpenseId: f.id } }) === 1, f)
    const prox = await po.proximoCobroDelPlan(u.id), sigue = new Date(pago.getFullYear(), pago.getMonth() + 1, 1)
    check('El próximo cobro ya es el del mes que sigue, a precio normal', prox?.fecha === f10(sigue) && prox.monto === 14900, prox)

    // ── Una factura de un gasto que la persona ya pagó desde Kiri ──
    await limpiar()
    await po.anotarPlan(u.id, { tier: 'FREE', monto: 6900, fecha: hoy }); [f] = await fijos()
    await call('PATCH', `/api/fixed-expenses/${f.id}/pay`, {}); [f] = await fijos()
    const trasPagar = await saldo()
    await po.anotarPlan(u.id, { tier: 'FREE', fecha: hoy, esteCobro: 6900, pagado: true })
    check('Si la persona ya la pagó en Kiri, la confirmación no la repite', trasPagar === 93100 && await saldo() === 93100 && await prisma.fixedExpensePayment.count({ where: { fixedExpenseId: f.id } }) === 1, trasPagar)
    await po.anotarPlan(u.id, { tier: 'PRO', monto: 24900, fecha: pago, esteCobro: 22400 }); let v = (await fijos())[0]
    check('Subir de plan no cambia lo que ya pagó', v.nombre === 'Kiri Finance KIRI PRO' && v.pagadoEstePeriodo && v.montoPagadoEstePeriodo === 6900 && v.cuotaSiguiente === 22400 && v.monto === 24900, v)
    await po.terminarPlan(u.id); v = (await fijos())[0]
    check('Al terminar, lo pagado sigue en su historia y no se cobra más', v.monto === 0 && v.pagadoEstePeriodo && v.faltaSiguiente === 0 && v.montoAtrasado === 0, v)
    await Promise.all([1, 2, 3].map(() => po.anotarPlan(u.id, { tier: 'PLUS', monto: 14900, fecha: pago })))
    check('Volver a suscribirse usa el mismo gasto aunque lleguen avisos a la vez', (await fijos()).length === 1 && (await fijos())[0].monto === 14900)

    // ── Anual ──
    await limpiar()
    await call('POST', '/api/plan/upgrade', { packageId: 'r', packageName: 'KIRI PRO', billingCycle: 'annual', acceptTerms: true, acceptHabeasData: true }); v = (await fijos())[0]
    check('Plan anual: un pago al año, con su mes', v?.frecuencia === 'anual' && v.monto === 229000 && v.fechaCorte === f10(pago) && (await po.proximoCobroDelPlan(u.id))?.fecha === f10(pago), v)

    // ── Tienda ──
    await limpiar()
    const ahora = Date.now(), hasta = new Date(hoy.getFullYear(), hoy.getMonth() + 1, Math.min(hoy.getDate(), 28))
    await prisma.user.update({ where: { id: u.id }, data: { primerPagoEn: null, descuentoReferidoUsado: false } })
    await tienda({ type: 'INITIAL_PURCHASE', product_id: 'kiri_pro_mensual', transaction_id: 'po-1', purchased_at_ms: ahora, expiration_at_ms: +hasta }); v = (await fijos())[0]
    check('Compra en la tienda: este mes pagado con el precio de bienvenida', v?.pagadoEstePeriodo && v.cuotaPeriodo === 22400 && v.monto === 24900 && await saldo() === 93100, v)
    check('…y el próximo pago es el día en que renueva', (await po.proximoCobroDelPlan(u.id))?.fecha === f10(hasta) && v.cuotaSiguiente === 24900, await po.proximoCobroDelPlan(u.id))
    await tienda({ type: 'RENEWAL', product_id: 'kiri_pro_mensual', transaction_id: 'po-2', purchased_at_ms: +hasta, expiration_at_ms: +new Date(hasta.getFullYear(), hasta.getMonth() + 1, hasta.getDate()) }); v = (await fijos())[0]
    check('La renovación deja pagado su mes', v.faltaSiguiente === 0 && v.cuotaPeriodo === 22400, v)
    await tienda({ type: 'EXPIRATION', product_id: 'kiri_pro_mensual', transaction_id: 'po-2' })
    check('Al vencer sale de Obligaciones', (await fijos()).length === 0)

    // ── Contrato cancelado ──
    await po.anotarPlan(u.id, { tier: 'FREE', monto: 6900, fecha: pago })
    await prisma.user.update({ where: { id: u.id }, data: { pruebaBasicoHasta: new Date(ahora - 86400000), facturaPendiente: { codigo: 'DF9' } } })
    ;(await import('../src/lib/planes.js')).olvidarPlan(u.id)
    const luego = new Date(ahora + 4 * 86400000)
    check('Con una factura por pagar no se quita', await po.quitarPlanesTerminados(luego, [u.id]) === 0 && (await fijos()).length === 1)
    await prisma.$executeRaw`UPDATE users SET factura_pendiente = NULL WHERE id = ${u.id}`
    check('Sin plan ni facturas, sale de Obligaciones', await po.quitarPlanesTerminados(luego, [u.id]) === 1 && (await fijos()).length === 0)
  } catch (e) {
    console.error('ERROR', e); results.push(false)
  } finally {
    await prisma.sincroTienda.deleteMany({ where: { userId: u.id } }).catch(() => {})
    await prisma.user.delete({ where: { id: u.id } }).catch(e => console.error(e))
    await prisma.$disconnect()
    console.log(`\n${results.filter(Boolean).length}/${results.length} OK — usuario temporal eliminado`)
    process.exit(results.every(Boolean) ? 0 : 1)
  }
}
main()
