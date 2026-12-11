/**
 * Prueba gratis de KIRI BÁSICO (2026-12-10): ya no hay plan gratis. Toda
 * cuenta prueba el Básico 30 días (una sola vez); el invitado además recibe
 * el árbol Cerezo. Avisos faltando 3/2/1 días y al terminar; vencida y sin
 * plan pago, la app se bloquea salvo Mi plan y Perfil (402 PLAN_VENCIDO).
 *
 *   npx tsx scripts/e2e-prueba-basico.test.ts   (usuarios temporales @local.test)
 */
import 'dotenv/config'

let fallas = 0
const check = (nombre: string, ok: boolean, info?: unknown) => {
  if (!ok) fallas++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${nombre}${info !== undefined ? '  → ' + JSON.stringify(info) : ''}`)
}
const DIA = 86400000

;(async () => {
  // Authoriza de mentira: nadie tiene contrato (así la prueba vencida bloquea de verdad)
  const http = await import('node:http')
  const stub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(req.url?.startsWith('/api/auth/check-email') ? '{"exists":false}' : '[]')
  })
  await new Promise<void>(r => stub.listen(0, '127.0.0.1', () => r()))
  process.env.AUTHORIZA_API_URL = `http://127.0.0.1:${(stub.address() as { port: number }).port}`
  const { prisma } = await import('../src/config/database.js')
  const pb = await import('../src/lib/prueba-basico.js')
  const { resolverPlan, invalidarPlan, alargarPruebaBasico, PRUEBA_BASICO_DIAS, precioPrimerMesDisponible, pctPrimerMes } = await import('../src/lib/planes.js')
  const { darPruebaInvitado, ARBOL_INVITADO, PRUEBA_INVITADO_DIAS } = await import('../src/lib/referidos.js')
  const { rutaPermitidaSinPlan, exigirAcceso } = await import('../src/middleware/acceso-plan.js')
  const stamp = Date.now()
  const crear = (sufijo: string, extra: Record<string, unknown> = {}) => prisma.user.create({ data: { nombre: 'Prueba ' + sufijo, correo: `basico-${sufijo}-${stamp}@local.test`, username: `pb${sufijo}${stamp}`, passwordHash: 'x', onboardingDone: true, isActive: true, ...extra } })
  const nuevo = await crear('nuevo')
  const invitado = await crear('inv', { invitedById: nuevo.id })
  const ids = [invitado.id, nuevo.id]
  try {
    check('Prueba de 30 días, también para invitados', PRUEBA_BASICO_DIAS === 30 && PRUEBA_INVITADO_DIAS === 30)

    await pb.darPruebaBasico(nuevo.id)
    invalidarPlan(nuevo.id)
    const plan = await resolverPlan(nuevo.id)
    const u = await prisma.user.findUnique({ where: { id: nuevo.id }, select: { pruebaBasicoHasta: true } })
    const dias = u?.pruebaBasicoHasta ? Math.round((u.pruebaBasicoHasta.getTime() - Date.now()) / DIA) : 0
    check('Cuenta nueva: prueba de KIRI BÁSICO de 30 días', plan.acceso === 'prueba' && plan.tier === 'FREE' && plan.planName === 'KIRI BÁSICO' && dias === 30, { acceso: plan.acceso, tier: plan.tier, dias })
    check('Límites del Básico (5 categorías, 3 bolsillos, 30 mensajes)', plan.limites.nCategorias?.maxValue === 5 && plan.limites.nBolsillos?.maxValue === 3 && plan.limites.iaMensajesMes?.maxValue === 30, plan.limites.nCategorias)
    await prisma.user.update({ where: { id: nuevo.id }, data: { pruebaBasicoHasta: new Date(Date.now() + 10 * DIA) } })
    invalidarPlan(nuevo.id); await pb.darPruebaBasico(nuevo.id)
    const u2 = await prisma.user.findUnique({ where: { id: nuevo.id }, select: { pruebaBasicoHasta: true } })
    check('No vuelve a empezar al entrar otra vez', Math.round((u2!.pruebaBasicoHasta!.getTime() - Date.now()) / DIA) === 10)

    // Invitado: sus 30 días y el árbol Cerezo, una sola vez
    check('Invitado: recibe el árbol de regalo', await darPruebaInvitado(invitado.id, 'Prueba nuevo'))
    const cos = await prisma.userCosmetic.findFirst({ where: { userId: invitado.id, tipo: ARBOL_INVITADO.tipo, clave: ARBOL_INVITADO.clave } })
    invalidarPlan(invitado.id)
    const pi = await resolverPlan(invitado.id)
    check('El Cerezo queda en su tienda y prueba 30 días (no 45)', !!cos && pi.acceso === 'prueba' && Math.round((new Date(pi.pruebaBasicoHasta!).getTime() - Date.now()) / DIA) === 30, { cos: !!cos, acceso: pi.acceso })
    check('El regalo no se repite', (await darPruebaInvitado(invitado.id)) === false)

    // Precio de bienvenida del primer mes
    const precio = await precioPrimerMesDisponible(nuevo.id)
    check('Primer mes: 3.900 / 10.400 / 22.400', precio?.FREE === 3900 && precio?.PLUS === 10400 && precio?.PRO === 22400, precio)
    check('Descuento en Authoriza: Básico 43.48%, PLUS 30.2%, PRO 10.04%', pctPrimerMes('FREE', 6900) === 43.48 && pctPrimerMes('PLUS', 14900) === 30.2 && pctPrimerMes('PRO', 24900) === 10.04, [pctPrimerMes('FREE', 6900), pctPrimerMes('PLUS', 14900), pctPrimerMes('PRO', 24900)])

    // Premio a quien no paga: días de Básico
    const antes = (await prisma.user.findUnique({ where: { id: nuevo.id }, select: { pruebaBasicoHasta: true } }))!.pruebaBasicoHasta!
    const despues = await alargarPruebaBasico(nuevo.id, 30)
    check('Premio sin pagar: +30 días de Básico', Math.round((despues.getTime() - antes.getTime()) / DIA) === 30)

    // Avisos: faltan ~1,5 días → "quedan 2 días"; terminó hace horas → aviso de fin
    await prisma.user.update({ where: { id: nuevo.id }, data: { pruebaBasicoHasta: new Date(Date.now() + 1.5 * DIA) } })
    invalidarPlan(nuevo.id)
    check('Aviso de "quedan 2 días"', (await pb.avisarFinDePrueba(new Date(), [nuevo.id])) === 1)
    await prisma.user.update({ where: { id: nuevo.id }, data: { pruebaBasicoHasta: new Date(Date.now() - 3 * 3600000) } })
    invalidarPlan(nuevo.id)
    check('Aviso de fin de prueba', (await pb.avisarFinDePrueba(new Date(), [nuevo.id])) === 1)
    const fin = await resolverPlan(nuevo.id)
    check('Al terminar sin plan pago: vencido', fin.acceso === 'vencido', { acceso: fin.acceso, fuente: fin.fuente })

    // Bloqueo: qué rutas siguen abiertas
    check('Abiertas: Mi plan, perfil, avisos, eliminar cuenta', ['/api/plan', '/api/plan/available', '/api/users/profile', '/api/notifications', '/api/auth/me', '/api/users/me'].every(rutaPermitidaSinPlan))
    check('Bloqueadas: gastos, billetera, jardín, coach', !['/api/expenses', '/api/users/wallet', '/api/jardin/estado', '/api/coach/chat', '/api/users/dashboard-summary'].some(rutaPermitidaSinPlan))
    {
      let codigo = 0, cuerpo: { code?: string } = {}
      const res = { status(c: number) { codigo = c; return this }, json(b: { code?: string }) { cuerpo = b; return this } }
      const siguio = await exigirAcceso({ originalUrl: '/api/expenses' } as never, res as never, nuevo.id)
      check('Con la prueba vencida responde 402 PLAN_VENCIDO', !siguio && codigo === 402 && cuerpo.code === 'PLAN_VENCIDO', { codigo, cuerpo })
      const abierta = await exigirAcceso({ originalUrl: '/api/plan' } as never, res as never, nuevo.id)
      check('Mi plan sigue abierto', abierta)
    }
    // Comprar el Básico en la tienda devuelve el acceso
    await prisma.user.update({ where: { id: nuevo.id }, data: { planTienda: 'BASICO', planTiendaHasta: new Date(Date.now() + 30 * DIA) } })
    invalidarPlan(nuevo.id)
    const pagado = await resolverPlan(nuevo.id)
    check('Básico comprado en la tienda: acceso pago, funciones del Básico', pagado.acceso === 'pago' && pagado.tier === 'FREE', { acceso: pagado.acceso, tier: pagado.tier })
  } finally {
    await prisma.referidoPremio.deleteMany({ where: { userId: { in: ids } } })
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } }).catch(() => {})
    await prisma.userCosmetic.deleteMany({ where: { userId: { in: ids } } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
    stub.close()
  }
  console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK — usuarios temporales eliminados')
  process.exit(fallas ? 1 : 0)
})()
