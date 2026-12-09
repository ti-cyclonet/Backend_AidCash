/**
 * Compras con la tienda del celular en Authoriza (lib/compras-tienda.ts):
 * el webhook de RevenueCat registra cada cobro en Authoriza; si Authoriza está
 * caído queda pendiente y se reintenta; Mi plan → Tus facturas las muestra; y
 * quien paga con la tienda no puede contratar otro plan por la web (doble cobro).
 * Authoriza de mentira en un puerto libre; usuario temporal @local.test.
 *
 *   npx tsx scripts/e2e-compras-tienda.test.ts
 */
import 'dotenv/config'

let fallas = 0
const check = (nombre: string, ok: boolean, info?: unknown) => {
  if (!ok) fallas++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${nombre}${info !== undefined ? '  → ' + JSON.stringify(info) : ''}`)
}
process.env.REVENUECAT_WEBHOOK_SECRET = 'clave-de-prueba-revenuecat-123'

;(async () => {
  const TENANT = '9b2f7c1e-1111-4222-8333-944455556666'
  // Authoriza de mentira: guarda los avisos como lo haría la tabla store_purchases
  const http = await import('node:http')
  const recibidos: any[] = []
  let caido = false
  const stub = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (caido) { res.statusCode = 503; return res.end('{}') }
      const url = req.url ?? ''
      if (url.startsWith('/api/auth/check-email')) return res.end(JSON.stringify({ exists: true, userId: TENANT }))
      if (url === '/api/store-purchases/events' && req.method === 'POST') {
        if (req.headers['x-internal-key'] !== (process.env.INTERNAL_API_KEY || '')) { res.statusCode = 401; return res.end('{}') }
        recibidos.push(JSON.parse(body)); return res.end('{"ok":true,"action":"created"}')
      }
      if (url.startsWith(`/api/store-purchases/tenant/${TENANT}`)) {
        const filas = recibidos.filter(r => ['INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE'].includes(r.event.type)).map((r, i) => ({
          id: `p${i}`, store: r.event.store, environment: r.event.environment, productId: r.event.productId, kind: r.event.kind,
          description: r.event.description, eventType: r.event.type, periodType: r.event.periodType, price: r.event.price != null ? String(r.event.price) : null,
          currency: r.event.currency, purchasedAt: r.event.purchasedAt, expiresAt: r.event.expiresAt, status: 'paid', renewal: r.event.kind === 'subscription' ? 'active' : null,
        }))
        return res.end(JSON.stringify(filas.reverse()))
      }
      if (url.includes('/api/invoices/tenant/')) return res.end('[]')
      res.statusCode = 404; res.end('{}')
    })
  })
  await new Promise<void>(r => stub.listen(0, '127.0.0.1', () => r()))
  process.env.AUTHORIZA_API_URL = `http://127.0.0.1:${(stub.address() as { port: number }).port}`

  const { prisma } = await import('../src/config/database.js')
  const express = (await import('express')).default
  const jwt = (await import('jsonwebtoken')).default
  const { env } = await import('../src/config/env.js')
  const pagos = (await import('../src/routes/pagos.routes.js')).default
  const planRoutes = (await import('../src/routes/plan.routes.js')).default
  const ct = await import('../src/lib/compras-tienda.js')
  const app = express(); app.use(express.json()); app.use('/api/pagos', pagos); app.use('/api/plan', planRoutes)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const stamp = Date.now()
  const u = await prisma.user.create({ data: { nombre: 'Tienda Authoriza', correo: `tienda-az-${stamp}@local.test`, username: `tiendaaz${stamp}`, passwordHash: 'x', onboardingDone: true, isActive: true, pruebaBasicoHasta: new Date(Date.now() + 20 * 86400000) } })
  const token = jwt.sign({ userId: u.id, correo: u.correo }, env.JWT_SECRET, { expiresIn: '1h' })
  const evento = async (event: Record<string, unknown>) => {
    const r = await fetch(`${base}/api/pagos/revenuecat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.REVENUECAT_WEBHOOK_SECRET}` }, body: JSON.stringify({ event: { app_user_id: u.id, store: 'APP_STORE', environment: 'PRODUCTION', currency: 'COP', ...event } }) })
    return r.status
  }
  const pendientes = () => prisma.sincroTienda.count({ where: { userId: u.id } })
  try {
    const ahora = Date.now()
    check('Compra del plan en la tienda → 200', await evento({ type: 'INITIAL_PURCHASE', product_id: 'kiri_plus_mensual', transaction_id: 'tx-1', original_transaction_id: 'tx-1', period_type: 'INTRO', price: 1.95, price_in_purchased_currency: 7900, takehome_percentage: 0.85, purchased_at_ms: ahora, expiration_at_ms: ahora + 30 * 86400000 }) === 200)
    const r0 = recibidos[0]
    check('Authoriza la recibe con la cuenta, el precio en pesos y el plan', r0?.tenantId === TENANT && r0?.application === 'Kiri' && r0?.event.price === 7900 && r0?.event.priceUsd === 1.95 && r0?.event.description === 'KIRI PLUS' && r0?.event.kind === 'subscription' && r0?.event.periodType === 'INTRO', r0?.event)
    await evento({ type: 'NON_RENEWING_PURCHASE', product_id: 'kiri_monedas_600', transaction_id: 'tx-m1', price_in_purchased_currency: 4900, purchased_at_ms: ahora })
    check('Las monedas también se registran (consumible)', recibidos[1]?.event.kind === 'consumable' && recibidos[1]?.event.description === '600 monedas', recibidos[1]?.event)
    await evento({ type: 'BILLING_ISSUE', product_id: 'kiri_plus_mensual', transaction_id: 'tx-1' })
    check('Eventos sin interés para Authoriza no se mandan', recibidos.length === 2)

    // Authoriza caído: el cobro igual activa el plan en Kiri y queda pendiente
    caido = true
    check('Con Authoriza caído el webhook responde 200 (el plan se activa igual)', await evento({ type: 'RENEWAL', product_id: 'kiri_plus_mensual', transaction_id: 'tx-2', original_transaction_id: 'tx-1', price_in_purchased_currency: 14900, purchased_at_ms: ahora + 1000, expiration_at_ms: ahora + 60 * 86400000 }) === 200)
    check('…y el aviso queda pendiente', await pendientes() === 1)
    const r1 = await ct.reintentarComprasTienda([u.id])
    check('Reintento con Authoriza aún caído: sigue pendiente', r1.registradas === 0 && await pendientes() === 1, r1)
    caido = false
    const r2 = await ct.reintentarComprasTienda([u.id])
    check('Reintento con Authoriza arriba: se registra y se borra el pendiente', r2.registradas === 1 && await pendientes() === 0 && recibidos.at(-1)?.event.transactionId === 'tx-2', r2)

    // Mi plan → Tus facturas
    const fr = await fetch(`${base}/api/plan/facturas`, { headers: { Authorization: `Bearer ${token}` } })
    const fd = await fr.json() as { disponible: boolean; pagosTienda: any[]; facturas: any[] }
    const ultimo = fd.pagosTienda?.[0]
    check('Tus facturas trae los pagos de la tienda', fr.status === 200 && fd.disponible && fd.pagosTienda.length === 3 && ultimo?.tienda === 'app_store' && ultimo?.evento === 'renovacion' && ultimo?.valor === 14900, { n: fd.pagosTienda?.length, ultimo })
    check('El de bienvenida y el de monedas se distinguen', fd.pagosTienda.some(p => p.precioBienvenida && p.tipo === 'suscripcion') && fd.pagosTienda.some(p => p.tipo === 'monedas'))

    // Paga con la tienda: no puede contratar otro plan por la web
    const up = await fetch(`${base}/api/plan/upgrade`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ packageId: 'pkg-pro', packageName: 'KIRI PRO', acceptTerms: true, acceptHabeasData: true }) })
    const ud = await up.json() as { code?: string }
    check('Paga con la tienda → la web no le deja contratar otro plan (409)', up.status === 409 && ud.code === 'PAGA_CON_TIENDA', { status: up.status, ud })
  } catch (e) {
    console.error('ERROR', e)
    fallas++
  } finally {
    await prisma.sincroTienda.deleteMany({ where: { userId: u.id } }).catch(() => {})
    await prisma.user.delete({ where: { id: u.id } }).catch(() => {})
    await prisma.$disconnect()
    server.close(); stub.close()
    console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK — usuario temporal eliminado')
    process.exit(fallas ? 1 : 0)
  }
})()
