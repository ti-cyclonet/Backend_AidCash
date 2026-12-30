/**
 * Versiones de los documentos legales: la app y el servidor se publican por
 * separado, así que el registro acepta la versión vigente o una más nueva, y
 * guarda exactamente la que la persona vio. Una anterior o inventada, no.
 *
 *   node_modules/.bin/tsx scripts/e2e-consentimiento.test.ts
 */
import 'dotenv/config'
import http from 'http'

let ok = 0, mal = 0
const check = (n: string, c: boolean, d?: unknown) => { if (c) ok++; else { mal++; console.log(' X', n, d !== undefined ? JSON.stringify(d).slice(0, 500) : '') } }

async function main() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any
  // Authoriza de mentira: guarda lo que le llega
  const recibido: Any[] = []
  const authoriza = http.createServer((q, r) => {
    let s = ''; q.on('data', d => { s += d }).on('end', () => {
      recibido.push({ url: q.url, ...JSON.parse(s || '{}') })
      r.setHeader('content-type', 'application/json'); r.end('{"success":true}')
    })
  })
  await new Promise<void>(listo => authoriza.listen(0, '127.0.0.1', () => listo()))
  process.env.AUTHORIZA_API_URL = `http://127.0.0.1:${(authoriza.address() as { port: number }).port}`

  const { prisma } = await import('../src/config/database.js')
  const { LEGAL_VERSIONS: V, consentimientoPendiente } = await import('../src/lib/legal.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const app = express(); app.use(express.json())
  app.use('/api/auth', (await import('../src/routes/auth.routes.js')).default)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/auth`
  const correos: string[] = []

  const dia = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  const otra = (version: string, fecha: string) => version.slice(0, -10) + fecha
  // Una fecha posterior a la vigente que ya pasó (o es hoy). Si la vigente es de hoy no existe
  const nueva = dia(0) > V.terms.slice(-10) ? otra(V.terms, dia(0)) : null
  const nuevaDatos = otra(V.habeasData, dia(0))

  const registrar = async (terms: string, datos: string) => {
    const correo = `consent-${process.pid}-${Math.random().toString(36).slice(2, 9)}@local.test`
    correos.push(correo)
    const r = await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nombre: 'Prueba Consent', correo, password: 'Prueba-Local-123', firstName: 'Prueba', firstSurname: 'Consent', documentType: 'CC', documentNumber: '1000000001', acceptTerms: true, acceptHabeasData: true, termsVersion: terms, habeasDataVersion: datos }) })
    const cuerpo = await r.json() as Any
    return { status: r.status, cuerpo, user: await prisma.user.findUnique({ where: { correo } }), envio: recibido.find(x => x.email === correo) }
  }

  try {
    const igual = await registrar(V.terms, V.habeasData)
    check('versión vigente: se registra', igual.status === 201, igual.cuerpo)
    check('queda guardada la vigente', igual.user?.terminosVersion === V.terms && igual.envio?.termsVersion === V.terms)

    const datosNuevos = await registrar(V.terms, nuevaDatos)
    check('la app salió primero: se registra', datosNuevos.status === 201, datosNuevos.cuerpo)
    check('queda en Kiri la que vio', datosNuevos.user?.datosVersion === nuevaDatos, datosNuevos.user?.datosVersion)
    check('y la misma en la prueba de Authoriza', datosNuevos.envio?.habeasDataVersion === nuevaDatos, datosNuevos.envio)
    check('no se le vuelve a pedir', !!datosNuevos.user && !consentimientoPendiente(datosNuevos.user))
    if (nueva) check('términos más nuevos: se registra', (await registrar(nueva, V.habeasData)).status === 201)

    for (const [nombre, terms] of [
      ['anterior', otra(V.terms, '2026-01-01')], ['con fecha futura', otra(V.terms, dia(3))],
      ['fecha imposible', otra(V.terms, '2026-02-31')], ['de otro documento', otra(V.habeasData, dia(0))], ['inventada', 'x'],
    ] as const) {
      const r = await registrar(terms, V.habeasData)
      check(`versión ${nombre}: no pasa ni crea cuenta`, r.status === 409 && r.cuerpo.code === 'LEGAL_VERSION' && !r.user, r)
    }

    // Aceptar desde la app con la cuenta ya creada
    const u = igual.user!
    await prisma.user.update({ where: { id: u.id }, data: { isActive: true, terminosVersion: otra(V.terms, '2026-01-01') } })
    const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!)
    const h = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    const estado = async () => (await (await fetch(`${base}/consentimiento`, { headers: h })).json() as Any).pendiente
    check('con una anterior se le pide aceptar', await estado() === true)
    const r = await fetch(`${base}/consentimiento`, { method: 'POST', headers: h, body: JSON.stringify({ acceptTerms: true, acceptHabeasData: true, termsVersion: V.terms, habeasDataVersion: nuevaDatos }) })
    check('acepta', r.status === 200, r.status)
    check('ya no está pendiente', await estado() === false)
    check('Authoriza recibe la que aceptó', recibido.some(x => x.url.endsWith('/consents') && x.email === u.correo && x.habeasDataVersion === nuevaDatos))
  } finally {
    await prisma.user.deleteMany({ where: { correo: { in: correos } } })
    server.close(); authoriza.close(); await prisma.$disconnect()
  }
  console.log(mal ? `FALLARON ${mal} de ${ok + mal}` : `TODO BIEN: ${ok}`)
  process.exit(mal ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
