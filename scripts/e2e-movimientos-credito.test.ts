/**
 * Registrar movimientos del banco por las rutas de siempre: a crédito, avance,
 * pago de la tarjeta, nómina, con su fecha real, y las transferencias entre
 * cuentas propias. Monta las rutas en un puerto aparte con un usuario temporal.
 *   npx tsx scripts/e2e-movimientos-credito.test.ts
 */
import 'dotenv/config'

const APP_PORT = 4199
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'
delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_GENAI_API_KEY

const results: boolean[] = []
const check = (name: string, cond: unknown, extra: unknown = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra !== '' ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''}`) }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const { contextoCredito, elegirCredito, operacionDe, pareceNomina } = await import('../src/lib/movimientos-correo/credito.js')
  const { traspasosPendientes } = await import('../src/lib/movimientos-correo/traspasos.js')
  const { leerAlerta } = await import('../src/lib/movimientos-correo/leer.js')
  const app = express()
  app.use(express.json())
  // La función es de PRO: aquí se prueba el registro, no el plan
  const planes = await import('../src/lib/planes.js')
  app.use('/api/debts', (await import('../src/routes/debts.routes.js')).default)
  app.use('/api/users', (await import('../src/routes/user.routes.js')).default)
  app.use('/api/impulse-expenses', (await import('../src/routes/impulse.routes.js')).default)
  app.use('/api/movimientos-banco', (await import('../src/routes/movimientos-banco.routes.js')).default)
  const server = app.listen(APP_PORT)

  const stamp = Date.now()
  const correo = `mov-credito-${stamp}@local.test`
  const u = await prisma.user.create({ data: { nombre: 'Laura Credito', correo, username: `movcred${stamp}`.slice(0, 20), passwordHash: 'x', onboardingDone: true, ingresoBase: 2000000, frecuenciaIngreso: 'mensual', diasPago: [30], cashBalance: 1000000, walletObligaciones: 500000, walletLibre: 500000, pruebaProHasta: new Date(Date.now() + 5 * 864e5) } })
  const token = jwt.sign({ userId: u.id, correo }, process.env.JWT_SECRET!, { expiresIn: '1h' })
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${APP_PORT}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, ...(await r.json().catch(() => ({}))) } as Record<string, any>
  }
  const caja = async () => Number((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).cashBalance)
  const debe = async (id: string) => Number((await prisma.debt.findUniqueOrThrow({ where: { id } })).saldoRestante)
  const hace = (dias: number) => new Date(Date.now() - dias * 864e5)
  let k = 0
  const llega = async (banco: string, texto: string, fecha: Date) => {
    const m = leerAlerta(texto, fecha)!
    return prisma.movimientoBanco.create({ data: { userId: u.id, tipo: m.tipo, monto: m.monto, comercio: m.comercio, banco, ultimos4: m.ultimos4, medio: m.medio, fecha: m.fecha, lectura: 'patron', textoOriginal: texto, huella: `h${k++}`, clasificado: true, nombreSugerido: m.comercio } })
  }
  const estado = async (id: string) => (await prisma.movimientoBanco.findUniqueOrThrow({ where: { id } })).estado
  const sugerido = async (m: Awaited<ReturnType<typeof llega>>) => {
    const { creditos, aprendido } = await contextoCredito(u.id)
    const operacion = operacionDe({ ...m, tipo: m.tipo as 'gasto', medio: m.medio as null, texto: m.textoOriginal })
    return { operacion, credito: elegirCredito({ ...m, operacion, texto: m.textoOriginal }, creditos, aprendido) }
  }

  try {
    const pro = await planes.resolverPlan(u.id).then(p => p.features.openBanking).catch(() => false)
    const visa = (await call('POST', '/debts', { nombre: 'Visa Bancolombia', montoTotal: 1000000, saldoRestante: 200000, cuotaPeriodo: 50000, diasPago: '15', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 3000000 })).debt.id
    const addi = (await call('POST', '/debts', { nombre: 'Addi', montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 0, tipoDeuda: 'CREDITO_COMPRAS', nuevaProximoPeriodo: true })).debt?.id
    check('Se puede agregar un crédito en $0 desde la alerta', !!addi)

    // ── Compra a crédito, registrada 40 días después ──
    const compra = await llega('Bancolombia', 'Compraste $90.000 en EXITO con tu T.Cred *1234', hace(40))
    const s = await sugerido(compra)
    check('Compra con T.Cred → sugiere la Visa Bancolombia', s.operacion === 'compra' && s.credito === visa, s)
    const antes = await caja()
    const g = await call('POST', '/impulse-expenses', { nombre: 'Éxito', monto: 90000, tarjetaId: s.credito, cuotas: 3, descontarBilletera: true, fecha: compra.fecha.toISOString() })
    check('No sale de la billetera y se suma a la tarjeta', g.status === 201 && (await caja()) === antes && (await debe(visa)) === 290000, { g, caja: await caja(), debe: await debe(visa) })
    check('Queda en el historial con la fecha en que se hizo y en ese periodo', new Date(g.expense?.createdAt).getTime() === compra.fecha.getTime() && g.esPeriodoActual === false && g.expense.periodo === `${compra.fecha.getFullYear()}-${String(compra.fecha.getMonth() + 1).padStart(2, '0')}`, g.expense)
    await prisma.movimientoBanco.update({ where: { id: compra.id }, data: { estado: 'registrado', registroId: g.expense.id, resueltoEn: new Date() } })

    const mala = async (fecha: string) => (await call('POST', '/impulse-expenses', { nombre: 'X', monto: 1000, fecha })).status
    check('Fechas futuras, de hace años o inventadas se rechazan', (await mala(hace(-5).toISOString())) === 400 && (await mala(hace(900).toISOString())) === 400 && (await mala('ayer')) === 400)
    const hoy = await call('POST', '/impulse-expenses', { nombre: 'Tinto', monto: 1000, descontarBilletera: true })
    check('Sin fecha sigue siendo hoy', hoy.status === 201 && hoy.esPeriodoActual === true && Date.now() - new Date(hoy.expense.createdAt).getTime() < 60000)

    // ── La misma tarjeta sin decir "crédito": ya la conoce ──
    const otra = await llega('Bancolombia', 'Pagaste $30.000 en FRISBY con tu tarjeta *1234', hace(1))
    check('La misma tarjeta *1234 ya va sola a la Visa', (await sugerido(otra)).credito === visa, await sugerido(otra))

    // ── Avance ──
    const avance = await llega('Bancolombia', 'Realizaste un avance por $200.000 en CAJERO con tu T.Cred *1234', hace(3))
    check('Avance reconocido', (await sugerido(avance)).operacion === 'avance')
    const cajaA = await caja(), debeA = await debe(visa)
    const av = await call('POST', '/users/wallet/avance-tarjeta', { tarjetaId: visa, monto: 200000, cuotas: 1, comision: 0, fecha: avance.fecha.toISOString() })
    check('La plata entra a la billetera y queda la deuda, con su fecha', (await caja()) === cajaA + 200000 && (await debe(visa)) === debeA + 200000 && new Date(av.record?.createdAt).getTime() === avance.fecha.getTime(), av)

    // ── Pago de la tarjeta ──
    const pago = await llega('Bancolombia', 'Recibimos el pago de tu tarjeta de crédito *1234 por $100.000', hace(2))
    const sp = await sugerido(pago)
    check('Pago de la tarjeta: no es una compra', sp.operacion === 'pago_credito' && sp.credito === visa, sp)
    const cajaP = await caja(), debeP = await debe(visa)
    const pg = await call('POST', `/debts/${visa}/pay`, { monto: 100000, fecha: pago.fecha.toISOString() })
    check('Baja la deuda y sale de la billetera', pg.status === 200 && (await caja()) === cajaP - 100000 && (await debe(visa)) === debeP - 100000, pg)
    const dp = await prisma.debtPayment.findUnique({ where: { id: pg.pagoId } })
    check('El pago queda con su fecha', dp?.createdAt.getTime() === pago.fecha.getTime(), dp)
    const pg2 = await call('POST', `/debts/${visa}/pay`, { monto: 20000, fecha: hace(20).toISOString() })
    const dp2 = await prisma.debtPayment.findUnique({ where: { id: pg2.pagoId } })
    const un = await call('POST', `/debts/${visa}/undo-pay`, { alcance: 'ultimo' })
    check('Deshacer el último quita el último que se registró', dp2!.createdAt > dp!.createdAt && un.montoDevuelto === 20000, un)

    // ── Nómina ──
    const nom = await llega('Davivienda', 'Recibiste una transferencia por $1.900.000 de EMPRESA XYZ SAS', hace(6))
    check('Cerca del sueldo base → sugiere sueldo', pareceNomina(Number(nom.monto), nom.textoOriginal, { ...u, ingresoQuincena1: null, ingresoQuincena2: null }) === 'monto')
    const inc = await call('POST', '/users/wallet/income', { monto: 1900000, tipo: 'salario', descripcion: 'Empresa XYZ', fecha: nom.fecha.toISOString() })
    check('El sueldo queda con su fecha', inc.status === 201 && new Date(inc.record.createdAt).getTime() === nom.fecha.getTime(), inc)

    // ── Entre sus cuentas ──
    const sale = await llega('Bancolombia', 'Transferiste $500.000 a la cuenta *9988 desde tu cuenta *1234', hace(1))
    const gasto = await call('POST', '/impulse-expenses', { nombre: 'Transferencia', monto: 500000, descontarBilletera: true, fecha: sale.fecha.toISOString() })
    await prisma.movimientoBanco.update({ where: { id: sale.id }, data: { estado: 'registrado', registroId: gasto.expense.id, resueltoEn: new Date() } })
    const conGasto = await caja()
    const entra = await llega('Nequi', 'Recibiste $500.000 de LAURA CREDITO en tu Nequi', hace(0.9))
    const [t] = await traspasosPendientes(u.id)
    check('Llega la otra mitad: reconoce el gasto que ya había anotado', t?.salida.id === sale.id && t.entrada.id === entra.id && t.yaRegistrado?.registroId === gasto.expense.id, t)
    if (pro) {
      const l = await call('GET', '/movimientos-banco')
      check('La lista trae el traspaso', l.traspasos?.length === 1, l.traspasos)
      check('No deja cerrarlo con el gasto todavía anotado', (await call('POST', '/movimientos-banco/traspaso', { ids: [sale.id, entra.id] })).status === 409)
      await call('DELETE', `/impulse-expenses/${gasto.expense.id}`)
      const ok = await call('POST', '/movimientos-banco/traspaso', { ids: [sale.id, entra.id] })
      check('Al confirmar, la plata vuelve y no entra dos veces', ok.status === 200 && (await caja()) === conGasto + 500000 && (await estado(sale.id)) === 'traspaso' && (await estado(entra.id)) === 'traspaso', { ok, caja: await caja(), conGasto })
      check('Ya no se propone otra vez', (await traspasosPendientes(u.id)).length === 0)

      const a = await llega('Bancolombia', 'Transferiste $70.000 desde tu cuenta *1234', hace(1)), b = await llega('Nequi', 'Recibiste $70.000 en tu Nequi', hace(1))
      check('Dos pendientes también se juntan', (await traspasosPendientes(u.id)).length === 1)
      await call('POST', '/movimientos-banco/separar', { ids: [a.id, b.id] })
      check('"No, son dos": no vuelve a proponerlo y siguen pendientes', (await traspasosPendientes(u.id)).length === 0 && (await estado(a.id)) === 'pendiente' && (await estado(b.id)) === 'pendiente')
      const cajaS = await caja()
      const solo = await call('POST', '/movimientos-banco/traspaso', { ids: [a.id] })
      check('Uno suelto se puede marcar "entre mis cuentas" sin tocar la billetera', solo.status === 200 && (await estado(a.id)) === 'traspaso' && (await caja()) === cajaS)
      const listaFinal = (await call('GET', '/movimientos-banco')).movimientos as any[]
      check('La lista trae operación, cuotas, crédito y nómina', listaFinal.find(m => m.id === compra.id) === undefined && listaFinal.find(m => m.id === otra.id)?.creditoSugeridoId === visa && listaFinal.find(m => m.id === nom.id)?.nomina === 'monto', listaFinal.map(m => [m.comercio, m.operacion, m.creditoSugeridoId, m.nomina]))
      check('Otro usuario no puede tocarlos', (await call('POST', '/movimientos-banco/traspaso', { ids: ['00000000-0000-4000-8000-000000000000'] })).status === 404)
    } else check('El usuario temporal debía tener la función de PRO para probar las rutas', false, pro)
  } finally {
    await prisma.user.delete({ where: { id: u.id } }).catch(e => console.error('limpieza', e.message))
    server.close()
    await prisma.$disconnect()
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} pasaron`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch(e => { console.error(e); process.exit(1) })
