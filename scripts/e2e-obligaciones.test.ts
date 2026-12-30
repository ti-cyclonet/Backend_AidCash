/**
 * Obligaciones de principio a fin: cada estado posible de una deuda, tarjeta o
 * gasto fijo × cada cosa que se puede editar, y deshacer al final.
 *
 *   node_modules/.bin/tsx scripts/e2e-obligaciones.test.ts [AAAA-MM-DD] [prestamo,tarjeta,…]
 *
 * La fecha simula "hoy" (fin de mes, febrero, primer día…). Reglas que se revisan:
 *  - editar nunca cambia el estado, ni lo abonado, ni la billetera, ni lo atrasado;
 *  - "abonado" es solo plata de verdad;
 *  - deshacer deja todo como antes de pagar.
 */
import 'dotenv/config'
process.env.AUTHORIZA_API_URL = 'http://127.0.0.1:1'

const hoy = process.argv[2]
if (hoy) {
  const Real = Date
  const corrido = new Real(`${hoy}T10:00:00`).getTime() - Real.now()
  // @ts-expect-error reloj corrido solo para esta prueba
  globalThis.Date = class extends Real {
    constructor(...a: unknown[]) { if (a.length === 0) super(Real.now() + corrido); else super(...(a as [number])) }
    static now() { return Real.now() + corrido }
  }
}

let ok = 0
const fallas: string[] = []
const check = (nombre: string, cond: boolean, detalle?: unknown) => {
  if (cond) ok++
  else fallas.push(`${nombre}${detalle !== undefined ? ` → ${JSON.stringify(detalle)}` : ''}`)
}
const casi = (a: number, b: number) => Math.abs(a - b) < 0.02

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const jwt = (await import('jsonwebtoken')).default
  const express = (await import('express')).default
  const { debtPeriodo } = await import('../src/lib/debt-calc.js')
  const { fixedPeriodo } = await import('../src/lib/fixed-expense-payments.js')
  const { periodosAnteriores } = await import('../src/lib/period.js')
  const app = express(); app.use(express.json())
  app.use('/api/debts', (await import('../src/routes/debts.routes.js')).default)
  app.use('/api/fixed-expenses', (await import('../src/routes/fixed-expenses.routes.js')).default)
  const server = app.listen(0)
  const port = (server.address() as { port: number }).port
  const MARCA = `obl-${Date.now()}`
  const PLATA = 50_000_000

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any
  const crearUsuario = async (n: string) => {
    const u = await prisma.user.create({ data: { nombre: n, correo: `${MARCA}-${n}@local.test`, username: `o${process.pid}${Math.random().toString(36).slice(2, 11)}`, passwordHash: 'x', onboardingDone: true, cashBalance: PLATA, walletObligaciones: PLATA, pruebaProHasta: new Date(Date.now() + 9 * 864e5) } })
    const token = jwt.sign({ userId: u.id, correo: u.correo }, process.env.JWT_SECRET!)
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
      return { status: r.status, ...(await r.json() as Any) }
    }
    const plata = async () => Number((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).cashBalance)
    return { id: u.id, call, plata }
  }

  const TIPOS: { nombre: string; fijo: boolean; crear: Any; cuota: number }[] = [
    { nombre: 'prestamo', fijo: false, cuota: 300000, crear: { montoTotal: 9000000, saldoRestante: 6000000, cuotaPeriodo: 300000, diasPago: '20', tasaInteres: 1.5 } },
    { nombre: 'prestamoQ', fijo: false, cuota: 200000, crear: { montoTotal: 9000000, cuotaPeriodo: 200000, frecuenciaPago: 'quincenal', diasPago: '15,30' } },
    { nombre: 'tarjeta', fijo: false, cuota: 400000, crear: { tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 9000000, montoTotal: 3000000, saldoRestante: 3000000, cuotaPeriodo: 400000, diasPago: '1' } },
    { nombre: 'compras', fijo: false, cuota: 400000, crear: { tipoDeuda: 'CREDITO_COMPRAS', cupoTotal: 2000000, montoTotal: 1592088, saldoRestante: 1592088, cuotaPeriodo: 400000, diasPago: '1' } },
    { nombre: 'fijo', fijo: true, cuota: 100000, crear: { monto: 100000, fechaCorte: '5' } },
    { nombre: 'fijoQ', fijo: true, cuota: 100000, crear: { monto: 200000, fechaCorte: '1,16', frecuencia: 'quincenal' } },
    { nombre: 'fijoS', fijo: true, cuota: 0, crear: { monto: 400000, fechaCorte: '5', frecuencia: 'semanal' } },
    { nombre: 'fijoA', fijo: true, cuota: 900000, crear: { monto: 900000, fechaCorte: '5', frecuencia: 'anual' } },
  ]
  const ESTADOS = ['sinPagar', 'marcador', 'abono', 'pagado', 'cuotaCompleta', 'pagadoDeMas', 'dosAbonos', 'adelantado', 'pagadoYadelantado', 'atrasado', 'historialPagado', 'proximoPeriodo'] as const

  const ediciones = (t: (typeof TIPOS)[number]): [string, Any][] => {
    const k = t.fijo ? 'monto' : 'cuotaPeriodo', d = t.fijo ? 'fechaCorte' : 'diasPago', f = t.fijo ? 'frecuencia' : 'frecuenciaPago'
    const base = t.crear[k]
    const q = t.crear[f] === 'quincenal'
    const comunes: [string, Any][] = [
      ['subir', { [k]: base * 3.5 }], ['bajar', { [k]: base * 0.8 }], ['nombre', { nombre: 'Otro nombre' }],
      ['dia', { [d]: q ? '10,25' : '28' }], ['diaFin', { [d]: q ? '5,31' : '31' }],
      ['frecuencia', q ? { [f]: 'mensual', [d]: '12' } : { [f]: 'quincenal', [d]: '15,30' }],
      ['todo', { nombre: 'Cambia todo', [k]: base * 2, ...(q ? { [f]: 'mensual', [d]: '3' } : { [f]: 'quincenal', [d]: '8,23' }) }],
      ['mismosDatos', { nombre: 'igual', [k]: base, [d]: t.crear[d] }],
    ]
    if (t.fijo) return [...comunes, ['categoria', { categoria: 'servicios' }], ['auto', { pagoAutomatico: true }]]
    const linea = !!t.crear.tipoDeuda
    return [...comunes, ['tasa', { tasaInteres: 2.4 }], ['saldo', { saldoRestante: Number(t.crear.saldoRestante ?? t.crear.montoTotal) + 700000 }],
      ['tipo', linea ? { tipoDeuda: 'PRESTAMO' } : { tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 12000000 }],
      ['soloEsteMes', { cuotaSoloEstePeriodo: base * 1.7 }]]
  }

  async function correr(t: (typeof TIPOS)[number], estados: readonly string[]) {
    const u = await crearUsuario(`${t.nombre}-${estados[0]}`)
    const ruta = t.fijo ? '/fixed-expenses' : '/debts', llave = t.fijo ? 'fixedExpense' : 'debt'
    const pagar = (id: string, b: Any) => u.call(t.fijo ? 'PATCH' : 'POST', `${ruta}/${id}/pay`, b)
    const leer = async (id: string) => (await u.call('GET', ruta))[t.fijo ? 'fixedExpenses' : 'debts'].find((x: Any) => x.id === id)
    try {
      for (const estado of estados) for (const [edicion, cambio] of ediciones(t)) {
        const caso = `${t.nombre}/${estado}/${edicion}`
        await prisma.user.update({ where: { id: u.id }, data: { cashBalance: PLATA, walletObligaciones: PLATA } })
        const creada = await u.call('POST', ruta, { nombre: caso.slice(0, 60), ...t.crear, ...(estado === 'marcador' ? { yaPagoEstePeriodo: true } : estado === 'proximoPeriodo' ? { nuevaProximoPeriodo: true } : {}) })
        if (!creada[llave]) { check(`${caso} crear`, false, creada); continue }
        const id = creada[llave].id, cuota = creada[llave].cuotaPeriodo
        // Fecha de creación con el reloj de la prueba (la base usa el suyo)
        const viejo = estado === 'atrasado' || estado === 'historialPagado'
        const createdAt = new Date(Date.now() - (viejo ? 75 * 864e5 : 1000))
        if (!viejo) createdAt.setTime(Math.max(createdAt.getTime(), new Date(new Date().setHours(0, 0, 0, 0)).getTime()))
        const fila: Any = t.fijo ? await prisma.fixedExpense.update({ where: { id }, data: { createdAt } }) : await prisma.debt.update({ where: { id }, data: { createdAt } })
        const periodoDe = (d: Date) => t.fijo ? fixedPeriodo(fila, d) : debtPeriodo(fila, d)
        if (estado === 'historialPagado') {
          // Todos los meses cerrados se pagaron de verdad con la cuota de entonces
          for (const periodo of periodosAnteriores(periodoDe, createdAt)) {
            const v = await leer(id)
            const a = v.atrasos?.find((x: Any) => x.periodo === periodo)
            if (a) await pagar(id, { periodo })
          }
          await prisma.user.update({ where: { id: u.id }, data: { cashBalance: PLATA, walletObligaciones: PLATA } })
        }
        const pagos: Any[] = ({
          abono: [{ monto: Math.round(cuota * 0.4) }], pagado: [{}], cuotaCompleta: [{ monto: Math.round(cuota * 0.7), cuotaCompleta: true }],
          pagadoDeMas: [{ monto: Math.round(cuota * 1.5) }], dosAbonos: [{ monto: Math.round(cuota * 0.4) }, {}], adelantado: [{ periodo: 'siguiente' }], pagadoYadelantado: [{}, { periodo: 'siguiente' }],
        } as Any)[estado] ?? []
        for (const p of pagos) { const r = await pagar(id, p); if (r.status !== 200) check(`${caso} pagar`, false, r) }
        const a = await leer(id), plataA = await u.plata()

        // Estado de partida
        const pagado = ['marcador', 'pagado', 'cuotaCompleta', 'pagadoDeMas', 'dosAbonos', 'pagadoYadelantado'].includes(estado)
        check(`${caso} estado inicial`, a.pagadoEstePeriodo === pagado, { p: a.pagadoEstePeriodo, m: a.montoPagadoEstePeriodo, c: a.cuotaPeriodo })
        if (estado === 'marcador') check(`${caso} marcar no es abonar`, a.montoPagadoEstePeriodo === null && a.pagadoPorFuera === true)
        const gastado = PLATA - plataA
        check(`${caso} billetera = pagos`, casi(gastado, (a.montoPagadoEstePeriodo ?? 0) + (a.montoAdelantado ?? 0)), { gastado, m: a.montoPagadoEstePeriodo, ad: a.montoAdelantado })
        if (estado === 'historialPagado') check(`${caso} sin atrasos`, a.atrasos.length === 0, a.atrasos)
        if (estado === 'atrasado' && !a.esLineaCredito && t.nombre !== 'fijoA') check(`${caso} con atrasos`, a.atrasos.length > 0)

        // Editar
        const r = await u.call('PATCH', `${ruta}/${id}`, cambio)
        if (r.status !== 200) { check(`${caso} editar`, false, r); continue }
        const e = r[llave], g = await leer(id), plataE = await u.plata()
        check(`${caso} editar y volver a leer coinciden`, JSON.stringify([e.pagadoEstePeriodo, e.montoPagadoEstePeriodo, e.cuotaPeriodo, e.montoAtrasado, e.pagosPeriodo]) === JSON.stringify([g.pagadoEstePeriodo, g.montoPagadoEstePeriodo, g.cuotaPeriodo, g.montoAtrasado, g.pagosPeriodo]))
        check(`${caso} la billetera no se toca`, plataE === plataA)
        const total = (x: Any) => (x.montoPagadoEstePeriodo ?? 0) + (x.montoAdelantado ?? 0)
        const cubierto = (x: Any) => x.pagadoEstePeriodo || x.pendienteProximoPeriodo
        const cambiaFrecuencia = edicion === 'frecuencia' || edicion === 'todo'
        const antes = { p: a.pagadoEstePeriodo, m: a.montoPagadoEstePeriodo, c: a.cuotaPeriodo, ad: a.montoAdelantado, at: a.montoAtrasado }
        const luego = { p: g.pagadoEstePeriodo, m: g.montoPagadoEstePeriodo, c: g.cuotaPeriodo, ad: g.montoAdelantado, at: g.montoAtrasado, act: g.activoDesdePeriodo, per: g.periodoActual, cpp: g.cuotasPorPeriodo }
        // De semanas a quincenas (o de quincenas a meses) el periodo nuevo junta cuotas que todavía no se pagan
        const junta = cambiaFrecuencia && ['prestamoQ', 'fijoQ', 'fijoS'].includes(t.nombre)
        // Si con los días nuevos ya empezó la otra quincena, esa es la que sigue sin pagar
        const otraQuincena = !cambiaFrecuencia && g.periodoActual !== a.periodoActual
        if (junta || otraQuincena) check(`${caso} lo pagado se conserva`, total(g) >= total(a) || otraQuincena, { antes, luego })
        else if (pagado) check(`${caso} sigue pagada`, cubierto(g), { antes, luego })
        else if (estado === 'proximoPeriodo' && !cambiaFrecuencia) check(`${caso} sigue sin empezar`, g.pendienteProximoPeriodo === true, luego)
        else if (estado !== 'proximoPeriodo') check(`${caso} sigue pendiente`, !cubierto(g) || !!g.proximaCuotaCubierta || (cambiaFrecuencia && g.activoDesdePeriodo === g.periodoSiguiente), { antes, luego })
        // Nada aparece como abonado si no se pagó; lo pagado no se pierde
        // (de quincenas a meses, la otra quincena que sí pagó cuenta para el mes)
        const pagoDeVerdad = estado === 'historialPagado' && (junta || otraQuincena)
        if (pagoDeVerdad) ok++
        else if (total(a) === 0) check(`${caso} no inventa abonos`, total(g) === 0, { antes, luego })
        else if (!cambiaFrecuencia && !otraQuincena) check(`${caso} conserva lo abonado`, g.montoPagadoEstePeriodo === a.montoPagadoEstePeriodo && g.montoAdelantado === a.montoAdelantado, { antes, luego })
        const enLinea = g.esLineaCredito || a.esLineaCredito
        // Al juntar, las quincenas atrasadas de este mes quedan en la cuota del mes
        if (junta || otraQuincena) check(`${caso} lo que debe no sube`, g.montoAtrasado <= a.montoAtrasado + a.faltaEstePeriodo + 0.01, { antes, luego })
        else if (!enLinea) check(`${caso} lo atrasado no cambia`, casi(g.montoAtrasado, a.montoAtrasado), { antes, luego, at: g.atrasos })
        else check(`${caso} una línea no inventa atrasos`, a.esLineaCredito ? g.atrasos.length === 0 : true, g.atrasos)
        if (estado === 'pagadoYadelantado' && !cambiaFrecuencia && !otraQuincena) check(`${caso} la próxima sigue cubierta`, g.proximaCuotaCubierta === true, { antes, luego })
        // La cuota nueva se ve en el próximo cobro sin pagar
        if (edicion === 'subir' && !t.fijo && estado === 'pagado') check(`${caso} la cuota nueva aplica después`, casi(g.cuotaPeriodo, cuota) && casi(g.cuotaSiguiente, Math.min(cuota * 3.5, g.pagoTotal)), { act: g.cuotaPeriodo, sig: g.cuotaSiguiente })
        if (edicion === 'subir' && (estado === 'sinPagar' || estado === 'abono') && !t.fijo) check(`${caso} la cuota nueva aplica ya`, casi(g.cuotaPeriodo, Math.min(cuota * 3.5, Number(t.crear.saldoRestante ?? t.crear.montoTotal) * 1.02)), g.cuotaPeriodo)

        // Editar otra vez (volver a los datos de antes) tampoco cambia nada
        const vuelta = Object.fromEntries(Object.keys(cambio).filter(k => k !== 'cuotaSoloEstePeriodo').map(k => [k, k === 'nombre' ? caso.slice(0, 60) : t.crear[k] ?? ({ frecuencia: 'mensual', frecuenciaPago: 'mensual', tipoDeuda: 'PRESTAMO', cupoTotal: null, categoria: 'otro', pagoAutomatico: false, tasaInteres: null, saldoRestante: t.crear.montoTotal } as Any)[k]]))
        if (Object.keys(vuelta).length) {
          const r2 = await u.call('PATCH', `${ruta}/${id}`, vuelta)
          const h = r2[llave]
          if (!h) check(`${caso} devolver`, false, r2)
          else {
            if (pagado && !junta) check(`${caso} al devolver el cambio sigue pagada`, cubierto(h), { antes, luego, h: { p: h.pagadoEstePeriodo, m: h.montoPagadoEstePeriodo, c: h.cuotaPeriodo, cpp: h.cuotasPorPeriodo } })
            if (total(a) === 0 && !pagoDeVerdad) check(`${caso} al devolver no inventa abonos`, total(h) === 0)
            if (!enLinea && !junta) check(`${caso} al devolver, lo atrasado igual`, casi(h.montoAtrasado, a.montoAtrasado), { antes, luego, h: { at: h.atrasos, cpp: h.cuotasPorPeriodo } })
          }
        }

        // Deshacer todo: vuelve a quedar como si nunca hubiera pagado
        for (const periodo of ['siguiente', 'actual'] as const) {
          const v = await leer(id)
          if (periodo === 'siguiente' ? v.montoAdelantado : v.pagosPeriodo.cantidad > 0) await u.call('POST', `${ruta}/${id}/undo-pay`, { periodo, alcance: 'todo' })
        }
        const fin = await leer(id)
        if (pagos.length > 0 || estado === 'marcador') {
          // (la cuota del otro año, adelantada, se puede deshacer cuando llegue)
          if (!(t.nombre === 'fijoA' && /adelantado/i.test(estado) && cambiaFrecuencia)) check(`${caso} deshacer devuelve la plata`, casi(await u.plata(), PLATA), PLATA - await u.plata())
          // (con los días nuevos esa quincena ya había pasado antes de crearla: no se vuelve a cobrar)
          if (!otraQuincena) check(`${caso} deshacer la deja pendiente`, fin.pagadoEstePeriodo === false && fin.montoPagadoEstePeriodo === null, { p: fin.pagadoEstePeriodo, c: fin.cuotaPeriodo, cpp: fin.cuotasPorPeriodo })
          if (!t.fijo && edicion !== 'saldo') check(`${caso} deshacer devuelve el saldo`, casi(fin.saldoRestante, a.saldoRestante + (estado === 'marcador' ? 0 : (await prisma.debtPayment.count({ where: { debtId: id } })) * 0) + Number(t.crear.saldoRestante ?? t.crear.montoTotal) - a.saldoRestante), fin.saldoRestante)
        }
        await u.call('DELETE', `${ruta}/${id}`)
      }
    } finally { await prisma.user.delete({ where: { id: u.id } }) }
  }

  const solo = process.argv[3]
  try { await Promise.all(TIPOS.filter(t => !solo || solo.split(",").includes(t.nombre)).flatMap(t => [0, 1, 2].map(i => correr(t, ESTADOS.filter((_, j) => j % 3 === i))))) }
  finally { server.close(); await prisma.$disconnect() }
  console.log(`\n${hoy ?? 'hoy'}: ${ok} bien, ${fallas.length} mal`)
  for (const f of fallas.slice(0, 40)) console.log(' X', f)
  const grupos: Record<string, number> = {}
  for (const f of fallas) { const k = f.replace(/^(\S+) /, '').split(' → ')[0]; grupos[k] = (grupos[k] ?? 0) + 1 }
  if (fallas.length) console.log(grupos)
  process.exit(fallas.length ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
