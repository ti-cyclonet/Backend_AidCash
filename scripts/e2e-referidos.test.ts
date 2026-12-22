/**
 * Programa "Invita y gana" (lib/referidos.ts) sin Authoriza real: rutas en un
 * puerto aparte (sin crons) y un Authoriza simulado con los contratos y los
 * meses gratis. Crea usuarios temporales y los borra al final.
 *   npx tsx scripts/e2e-referidos.test.ts
 */
import http from 'node:http'
import 'dotenv/config'

const MOCK_PORT = 4188
const APP_PORT = 4187
const CLAVE = 'clave-interna-de-prueba-1234567890'
process.env.AUTHORIZA_API_URL = `http://127.0.0.1:${MOCK_PORT}`
process.env.INTERNAL_API_KEY = CLAVE

// correo → paquete pago en Authoriza
const contratos = new Map<string, string>()
// Meses gratis que Kiri pidió (correo, meses, si mandó la clave)
const mesesPedidos: { correo: string; meses: number; conClave: boolean }[] = []
// Correos para los que "free-months" falla (Authoriza caído en ese momento)
const freeMonthsCaido = new Set<string>()
// Descuentos en la próxima factura que Kiri pidió (correo → % acumulado) y los caídos
const descuentos = new Map<string, number>()
const descuentoCaido = new Set<string>()

const mock = http.createServer((req, res) => {
  let data = ''
  req.on('data', c => { data += c })
  req.on('end', () => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.url === '/api/auth/check-email') {
      const { email } = JSON.parse(data || '{}')
      return json(200, { exists: true, userId: encodeURIComponent(email) })
    }
    const lim = req.url?.match(/^\/api\/contracts\/tenant\/([^/]+)\/limits/)
    if (lim) {
      const pkg = contratos.get(decodeURIComponent(lim[1]))
      if (!pkg) return json(404, { message: 'Sin contrato activo' })
      return json(200, { packageName: pkg, contractId: `c-${pkg}`, isBillable: true, limits: [] })
    }
    const fm = req.url?.match(/^\/api\/contracts\/tenant\/([^/]+)\/free-months/)
    if (fm && req.method === 'POST') {
      const correo = decodeURIComponent(fm[1])
      if (freeMonthsCaido.has(correo)) return json(500, {})
      const { months } = JSON.parse(data || '{}')
      mesesPedidos.push({ correo, meses: months, conClave: req.headers['x-internal-key'] === CLAVE })
      return json(200, contratos.get(correo) ? { applied: true, freeMonthsCredit: months } : { applied: false, reason: 'sin_contrato' })
    }
    const dc = req.url?.match(/^\/api\/contracts\/tenant\/([^/]+)\/invoice-discount/)
    if (dc && req.method === 'POST') {
      const correo = decodeURIComponent(dc[1])
      if (descuentoCaido.has(correo) || req.headers['x-internal-key'] !== CLAVE) return json(500, {})
      if (!contratos.get(correo)) return json(200, { applied: false, reason: 'sin_contrato' })
      const { pct, maxPct } = JSON.parse(data || '{}')
      const actual = descuentos.get(correo) ?? 0
      if (actual >= maxPct) return json(200, { applied: false, reason: 'tope', nextInvoiceDiscountPct: actual })
      descuentos.set(correo, Math.min(maxPct, actual + pct))
      return json(200, { applied: true, nextInvoiceDiscountPct: descuentos.get(correo) })
    }
    json(404, {})
  })
})

const results: boolean[] = []
const check = (name: string, cond: unknown, extra: unknown = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== '' ? '  → ' + JSON.stringify(extra) : ''}`) }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const { periodoIA } = await import('../src/middleware/limit-enforcement.js')
  const { resolverPlan, invalidarPlan } = await import('../src/lib/planes.js')
  const { acreditarReferido } = await import('../src/lib/invitaciones.js')
  const { recordMissionAction } = await import('../src/lib/missions.js')
  const { periodoBono, revisarNiveles, reintentarPendientes } = await import('../src/lib/referidos.js')
  const app = express()
  app.use(express.json({ limit: '2mb' }))
  for (const [base, archivo] of [['/api/plan', 'plan'], ['/api/ai', 'ai'], ['/api/usage-status', 'usage-status'], ['/api/gamification', 'gamification']] as const) {
    app.use(base, (await import(`../src/routes/${archivo}.routes.js`)).default)
  }
  const server = app.listen(APP_PORT)
  mock.listen(MOCK_PORT)

  const stamp = Date.now()
  const ids: string[] = []
  const crear = async (nombre: string, extra: Record<string, unknown> = {}) => {
    const correo = `${nombre.toLowerCase()}-${stamp}@referidos.test`
    const u = await prisma.user.create({ data: { nombre: `${nombre} Prueba`, correo, username: `${nombre.toLowerCase()}r${stamp}`, passwordHash: 'x', onboardingDone: true, ...extra } })
    ids.push(u.id)
    return { ...u, token: jwt.sign({ userId: u.id, correo }, process.env.JWT_SECRET!, { expiresIn: '1h' }) }
  }
  const call = async (u: { token: string }, method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${APP_PORT}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, ...(await r.json().catch(() => ({}))) } as Record<string, any>
  }
  const pagada = (u: { correo: string }, codigo: string) => fetch(`http://127.0.0.1:${APP_PORT}/api/plan/factura-evento`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-internal-key': CLAVE },
    body: JSON.stringify({ email: u.correo, evento: 'pagada', factura: { codigo, valor: 7450 } }),
  }).then(r => r.json() as Promise<Record<string, any>>)
  const dias = async (id: string, campo: 'pruebaPlusHasta' | 'pruebaProHasta' | 'pruebaBasicoHasta' = 'pruebaBasicoHasta') => {
    const x = await prisma.user.findUnique({ where: { id }, select: { pruebaPlusHasta: true, pruebaProHasta: true, pruebaBasicoHasta: true } })
    const f = x?.[campo]
    return f ? (f.getTime() - Date.now()) / 86_400_000 : 0
  }
  const bonos = async (id: string) => {
    const filas = await prisma.aiBono.groupBy({ by: ['tipo'], where: { userId: id, periodo: periodoBono() }, _sum: { cantidad: true } })
    return Object.fromEntries(filas.map(f => [f.tipo, f._sum.cantidad ?? 0])) as Record<string, number>
  }
  const gasto = (userId: string, haceDias = 0) => prisma.impulseExpense.create({
    data: { userId, nombre: 'Café', monto: 5000, periodo: periodoIA(), createdAt: new Date(Date.now() - haceDias * 86_400_000) } as any,
  })
  /** Amigo invitado por `inviter` que ya usa Kiri (3 movimientos en 2 días) */
  const amigoActivo = async (nombre: string, inviterId: string) => {
    const a = await crear(nombre, { invitedById: inviterId, isActive: true })
    await gasto(a.id, 1); await gasto(a.id); await gasto(a.id)
    await recordMissionAction(a.id, 'gasto_hormiga')
    return a
  }

  try {
    // ── Momento 1: llega con el enlace ──
    const Ana = await crear('Ana')
    const Beto = await crear('Beto', { invitedById: Ana.id, isActive: true })
    await acreditarReferido(Beto.id)
    const dB = await dias(Beto.id)
    check('Beto llega con el enlace de Ana → su prueba de 30 días de KIRI BÁSICO (no PLUS)', dB > 29.9 && dB <= 30.01 && (await dias(Beto.id, 'pruebaPlusHasta')) === 0, dB.toFixed(2))
    check('…y el árbol Cerezo de regalo', !!(await prisma.userCosmetic.findFirst({ where: { userId: Beto.id, tipo: 'especie', clave: 'cerezo' } })))
    check('Ana todavía no gana nada (Beto aún no usa Kiri)', Object.keys(await bonos(Ana.id)).length === 0 && !(await prisma.user.findUnique({ where: { id: Ana.id } }))?.monedas)

    // ── Momento 2: Beto empieza a usar Kiri ──
    await gasto(Beto.id); await gasto(Beto.id)
    await recordMissionAction(Beto.id, 'gasto_hormiga')
    check('2 movimientos el mismo día → aún no cuenta como activo', (await prisma.user.findUnique({ where: { id: Beto.id } }))?.referidoActivadoEn === null)
    await gasto(Beto.id, 1)
    await recordMissionAction(Beto.id, 'gasto_hormiga')
    check('3 movimientos en 2 días distintos → Beto queda activo', !!(await prisma.user.findUnique({ where: { id: Beto.id } }))?.referidoActivadoEn)
    const bB = await bonos(Beto.id)
    check('Beto gana +20 mensajes, +10 dictados y +5 escaneos', bB.coach === 20 && bB.dictado === 10 && bB.escaneo === 5, bB)
    const bA = await bonos(Ana.id)
    check('Ana gana el mismo bono, más 20 mensajes del nivel de 1 amigo', bA.coach === 40 && bA.dictado === 10 && bA.escaneo === 5, bA)
    const ana = await prisma.user.findUnique({ where: { id: Ana.id }, select: { monedas: true, capullosGanados: true } })
    check('Por Beto, Ana (FREE) gana +250 monedas y 1 capullo para su racha', ana?.monedas === 250 && ana?.capullosGanados === 1, ana)
    check('…y un cofre raro en su isla', !!(await prisma.userChest.findUnique({ where: { userId_origen_refId: { userId: Ana.id, origen: 'invitado', refId: Beto.id } } })))
    check('Ana está en FREE: no se pide descuento en factura', !descuentos.has(Ana.correo))
    check('…y la insignia "Primer brote"', !!(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: Ana.id, badgeId: 'ref_primer_brote' } } })))
    await recordMissionAction(Beto.id, 'gasto_hormiga')
    check('Más movimientos no repiten el bono', (await bonos(Beto.id)).coach === 20 && (await bonos(Ana.id)).coach === 40)

    if (periodoBono() === periodoIA()) {
      const usoA = await call(Ana, 'GET', '/ai/uso')
      check('Kiri Coach de Ana (Básico): 30 del plan + 40 extra = 70 este mes', usoA.coach?.limite === 70 && usoA.coach?.extra === 40, usoA.coach)
      await prisma.aiUso.create({ data: { userId: Ana.id, periodo: periodoIA(), tipo: 'coach', cantidad: 12 } })
      const usoA2 = await call(Ana, 'GET', '/ai/uso')
      check('Con 12 mensajes usados le quedan 58', usoA2.coach?.restantes === 58, usoA2.coach)
      const usage = await call(Ana, 'GET', '/usage-status')
      const ia = usage.variables?.find((v: any) => v.variableName === 'iaMensajesMes')
      check('Tu uso este mes: 12 de 70 mensajes (30 del plan + 40 extra)', ia?.currentCount === 12 && ia?.maxValue === 70 && ia?.extra === 40, ia)
    } else {
      console.log('SKIP  (fin de mes: el bono quedó para el mes siguiente)')
    }

    const misionAna = async (key: string) => (await prisma.missionProgress.findUnique({ where: { userId_missionKey_periodo: { userId: Ana.id, missionKey: key, periodo: 'referidos' } } }))?.progress ?? 0
    check('La misión "Tu primer amigo usa Kiri" de Ana se completa', (await misionAna('referido_1')) === 1)

    // ── Niveles: 3 amigos → 1 mes de su plan (Ana no paga → 30 días de KIRI BÁSICO) ──
    invalidarPlan(Ana.id); await resolverPlan(Ana.id)
    const dA0 = await dias(Ana.id)
    await amigoActivo('Caro', Ana.id)
    check('Con 2 amigos activos todavía no hay mes gratis', Math.abs((await dias(Ana.id)) - dA0) < 0.05)
    await amigoActivo('Dani', Ana.id)
    const dA3 = await dias(Ana.id)
    check('3 amigos activos → Ana (sin pagar) gana 30 días de KIRI BÁSICO, no PLUS', Math.abs(dA3 - dA0 - 30) < 0.05 && (await dias(Ana.id, 'pruebaPlusHasta')) === 0, (dA3 - dA0).toFixed(2))
    invalidarPlan(Ana.id)
    const planAna = await call(Ana, 'GET', '/plan')
    check('Mi plan de Ana: 3 activos, siguiente premio en 5 (faltan 2) y el nivel de 3 logrado',
      planAna.referidos?.activos === 3 && planAna.referidos?.siguiente?.amigos === 5 && planAna.referidos?.siguiente?.faltanAmigos === 2
      && planAna.referidos?.niveles?.find((n: any) => n.amigos === 3)?.logrado === true,
      { activos: planAna.referidos?.activos, siguiente: planAna.referidos?.siguiente })
    check('…y muestra los premios ganados (bono por Beto, nivel 1 y nivel 3)', (planAna.referidos?.premios ?? []).length >= 3, planAna.referidos?.premios?.map((p: any) => p.premio))
    check('Ana ve la oferta para sus amigos: 30 días de prueba y el árbol Cerezo', planAna.referidos?.reglas?.pruebaAmigoDias === 30 && planAna.referidos?.reglas?.arbolAmigo === 'Cerezo')

    // ── 10 amigos activos pero ninguno paga → todavía no hay PRO ──
    const extra: { id: string; correo: string }[] = []
    for (const n of ['Eva', 'Fer', 'Gabo', 'Hugo', 'Ines', 'Juan', 'Kike']) extra.push(await crear(n, { invitedById: Ana.id, isActive: true, referidoActivadoEn: new Date() }))
    await revisarNiveles(Ana.id)
    check('5 amigos → insignia "Jardinero social"', !!(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: Ana.id, badgeId: 'ref_jardinero_social' } } })))
    const dA10 = await dias(Ana.id)
    check('10 activos sin ninguno con plan pago → aún no gana los 3 meses', !(await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Ana.id, clave: 'nivel_10' } } })))

    // ── Momento 3: amigos que pagan ──
    const antes = dA10
    const r1 = await pagada(extra[0], 'R-1')
    check('Eva paga → Ana (sin pagar) gana 1 mes: +30 días de KIRI BÁSICO', r1.referidoPremiado === true && Math.abs((await dias(Ana.id)) - antes - 30) < 0.05, ((await dias(Ana.id)) - antes).toFixed(2))
    await pagada(extra[0], 'R-1b')
    check('Una segunda factura de Eva no vuelve a premiar', Math.abs((await dias(Ana.id)) - antes - 30) < 0.05)
    await pagada(extra[1], 'R-2')
    const dNivel = (await dias(Ana.id)) - antes
    // Eva y Fabio pagan: +30 cada uno, y el nivel de 10 amigos: 3 meses (90 días) de Básico
    check('10 activos y 2 con plan → 3 meses de Básico (90 días) e insignia Embajador', Math.abs(dNivel - 150) < 0.1
      && !!(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: Ana.id, badgeId: 'ref_embajador' } } })), dNivel.toFixed(2))
    invalidarPlan(Ana.id)
    const pAna = await resolverPlan(Ana.id)
    check('Ya no se presta PRO ni PLUS: Ana sigue en KIRI BÁSICO de prueba', pAna.tier === 'FREE' && pAna.acceso === 'prueba' && (await dias(Ana.id, 'pruebaProHasta')) === 0, { tier: pAna.tier, acceso: pAna.acceso })

    // ── Quien ya paga recibe el mes gratis en su factura ──
    const Pedro = await crear('Pedro')
    contratos.set(Pedro.correo, 'KIRI PLUS')
    const Quin = await crear('Quin', { invitedById: Pedro.id, isActive: true })
    mesesPedidos.length = 0
    await pagada(Quin, 'Q-1')
    check('Quin se suscribe → Pedro (paga PLUS) gana 10% por amigo activo + 50% por la suscripción = 60%', descuentos.get(Pedro.correo) === 60, descuentos.get(Pedro.correo))
    check('…ya no se pide un mes gratis ni se le prestan días de PLUS', mesesPedidos.length === 0 && (await dias(Pedro.id)) === 0, mesesPedidos)
    const premioPedro = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Pedro.id, clave: `pago:${Quin.id}` } } })
    check('…el premio dice "50% de descuento en tu próxima factura"', /^50% de descuento en tu próxima factura/.test(premioPedro?.premio ?? '') && premioPedro?.estado === 'entregado', premioPedro?.premio)
    const pDesc = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Pedro.id, clave: `descuento:${Quin.id}` } } })
    check('…y el 10% por amigo activo queda entregado', pDesc?.estado === 'entregado' && /10% de descuento/.test(pDesc.premio), pDesc?.premio)
    for (const n of ['Q2', 'Q3', 'Q4', 'Q5', 'Q6']) await amigoActivo(n, Pedro.id)
    check('Más amigos activos no suben el 10% por amigo por encima del tope de 50% (queda en 60%)', descuentos.get(Pedro.correo) === 60, descuentos.get(Pedro.correo))
    const pedro = await prisma.user.findUnique({ where: { id: Pedro.id }, select: { capullosGanados: true, monedas: true } })
    check('…pero Pedro sí gana 6 capullos y 1.500 monedas', pedro?.capullosGanados === 6 && pedro?.monedas === 1500, pedro)
    const Q7 = await crear('Q7', { invitedById: Pedro.id, isActive: true })
    await pagada(Q7, 'Q-7')
    check('Otra suscripción: 60% + 50% se queda en 100% (un mes gratis)', descuentos.get(Pedro.correo) === 100, descuentos.get(Pedro.correo))
    const Q8 = await crear('Q8', { invitedById: Pedro.id, isActive: true })
    await pagada(Q8, 'Q-8')
    check('Con la próxima factura ya gratis, la siguiente suscripción da 1 mes gratis', mesesPedidos.some(m => m.correo === Pedro.correo && m.meses === 1), mesesPedidos)

    // ── Authoriza no responde: queda pendiente y se reintenta ──
    const Rosa = await crear('Rosa')
    contratos.set(Rosa.correo, 'KIRI PRO')
    descuentoCaido.add(Rosa.correo)
    const Saul = await crear('Saul', { invitedById: Rosa.id, isActive: true })
    await pagada(Saul, 'S-1')
    const pend = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Rosa.id, clave: `pago:${Saul.id}` } } })
    const pendD = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Rosa.id, clave: `descuento:${Saul.id}` } } })
    check('Authoriza caído → el 50% y el 10% de Rosa quedan pendientes', pend?.estado === 'pendiente' && pendD?.estado === 'pendiente', [pend?.estado, pendD?.estado])
    descuentoCaido.delete(Rosa.correo)
    mesesPedidos.length = 0
    await reintentarPendientes(Rosa.id)
    const ok = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Rosa.id, clave: `pago:${Saul.id}` } } })
    const okD = await prisma.referidoPremio.findUnique({ where: { userId_clave: { userId: Rosa.id, clave: `descuento:${Saul.id}` } } })
    check('…al reintentar se entregan los dos: 60% en su próxima factura (sin pedir meses gratis)', ok?.estado === 'entregado' && okD?.estado === 'entregado' && descuentos.get(Rosa.correo) === 60 && mesesPedidos.length === 0, { pct: descuentos.get(Rosa.correo), meses: mesesPedidos })

    // ── Plan PRO ganado encima de un PLUS pagado ──
    const Tere = await crear('Tere', { pruebaProHasta: new Date(Date.now() + 10 * 86_400_000) })
    contratos.set(Tere.correo, 'KIRI PLUS')
    invalidarPlan(Tere.id)
    const pTere = await call(Tere, 'GET', '/plan')
    check('Tere paga PLUS y tiene meses de PRO ganados → usa PRO y Mi plan sabe que paga PLUS', pTere.tier === 'PRO' && pTere.tierContrato === 'PLUS', { tier: pTere.tier, tierContrato: pTere.tierContrato })

    // ── Seguridad ──
    const insignia = await call(Ana, 'POST', '/gamification/badges', { badgeId: 'ref_embajador' })
    check('Las insignias de invitar no se pueden pedir desde la app', insignia.status === 403)
    const Uli = await crear('Uli', { invitedById: Ana.id, isActive: false })
    await gasto(Uli.id, 1); await gasto(Uli.id); await gasto(Uli.id)
    await recordMissionAction(Uli.id, 'gasto_hormiga')
    check('Una cuenta sin verificar no cuenta como amigo activo', (await prisma.user.findUnique({ where: { id: Uli.id } }))?.referidoActivadoEn === null)
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    const quedan = await prisma.user.count({ where: { id: { in: ids } } })
    console.log(`\nUsuarios temporales borrados (${ids.length}); quedan: ${quedan}`)
    server.close(); mock.close()
    await prisma.$disconnect()
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} pasaron`)
  process.exit(ok === results.length ? 0 : 1)
}

main().catch(e => { console.error(e); process.exit(1) })
