/**
 * Obligaciones y tarjetas: pagar con tarjeta, pagar la tarjeta, compras,
 * deshacer, borrar la tarjeta, pago automático, avisos y dobles toques.
 * La billetera y los saldos tienen que cuadrar al centavo en cada paso.
 *
 *   node_modules/.bin/tsx scripts/e2e-obligaciones-creditos.test.ts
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
  const { runAutoPay } = await import('../src/lib/auto-pay.js')
  const { avisarVencimientos } = await import('../src/cron/obligation-due-dates.js')
  const { pendientes } = await import('../src/lib/pendientes.js')
  const app = express(); app.use(express.json())
  app.use('/api/debts', (await import('../src/routes/debts.routes.js')).default)
  app.use('/api/fixed-expenses', (await import('../src/routes/fixed-expenses.routes.js')).default)
  app.use('/api/impulse-expenses', (await import('../src/routes/impulse.routes.js')).default)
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
  // Las compras también nacen con el reloj de la base
  const compraEn = (dia: string, tarjetaId: string) => prisma.debtCardInstallment.updateMany({ where: { tarjetaId, createdAt: { gte: new Real(Real.now() - 6e5) } }, data: { createdAt: new Real(`${dia}T09:00:00`) } })

  try {
    // ── 1. El caso real: Addi ──
    {
      irA('2026-12-01'); const u = await usuario()
      const a = await u.crear('/debts', { nombre: 'Addi', tipoDeuda: 'CREDITO_COMPRAS', cupoTotal: 2000000, montoTotal: 1592088, saldoRestante: 1592088, cuotaPeriodo: 400000, diasPago: '1', yaPagoEstePeriodo: true })
      const e = (await u.call('PATCH', `/debts/${a.id}`, { cuotaPeriodo: 1400000 })).debt
      check('Addi: marcada + subir la cuota → sigue pagada y sin abono', e.pagadoEstePeriodo && e.montoPagadoEstePeriodo === null && e.pagadoPorFuera && e.faltaEstePeriodo === 0, e)
      const s = await u.call('POST', `/debts/${a.id}/undo-pay`, { alcance: 'todo' })
      check('Addi: "no la he pagado" → pendiente completa, sin plata devuelta', s.debt.pagadoEstePeriodo === false && s.debt.faltaEstePeriodo === 1400000 && s.montoDevuelto === 0 && await u.plata() === 10_000_000, s)
      irA('2027-01-01')
      const m = await u.deuda(a.id)
      check('Addi: el mes siguiente cobra la cuota nueva', m.cuotaPeriodo === 1400000 && !m.pagadoEstePeriodo && m.atrasos.length === 0, m)
    }
    // ── 2. Pagar un préstamo con tarjeta (con interés), en 3 cuotas que no dan exactas ──
    {
      irA('2026-12-10'); const u = await usuario()
      const p = await u.crear('/debts', { nombre: 'Libranza', montoTotal: 2000000, cuotaPeriodo: 100000, diasPago: '15', tasaInteres: 2 })
      const t = await u.crear('/debts', { nombre: 'Visa', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 5000000, montoTotal: 500000, cuotaPeriodo: 50000, diasPago: '20' })
      const r = await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 100000, cuotas: 3, sourceType: 'debt', sourceId: p.id })
      const d = await u.deuda(p.id), c = await u.deuda(t.id)
      check('Pago con tarjeta: la cuota queda pagada', r.status === 200 && d.pagadoEstePeriodo && d.montoPagadoEstePeriodo === 100000, r)
      check('…el interés se cobra igual (2% de 2.000.000)', d.saldoRestante === 1940000, d.saldoRestante)
      check('…la tarjeta debe 100.000 más y la billetera no se toca', c.saldoRestante === 600000 && await u.plata() === 10_000_000, c.saldoRestante)
      check('…y este mes la tarjeta sigue pidiendo lo mismo', c.cuotaPeriodo === 50000 && c.cuotaSiguiente === 83333.33, [c.cuotaPeriodo, c.cuotaSiguiente])
      await u.call('PATCH', `/debts/${p.id}`, { cuotaPeriodo: 180000, diasPago: '28' })
      check('…editar la deuda después no la despaga', (await u.deuda(p.id)).pagadoEstePeriodo === true)
      const s = await u.call('POST', `/debts/${p.id}/undo-pay`, { alcance: 'ultimo' })
      const c2 = await u.deuda(t.id)
      check('Deshacer: la tarjeta y la deuda vuelven exactas, sin centavos', s.debt.saldoRestante === 2000000 && c2.saldoRestante === 500000 && await u.plata() === 10_000_000, [s.debt.saldoRestante, c2.saldoRestante])
      check('…y ahora pide la cuota nueva', s.debt.cuotaPeriodo === 180000 && !s.debt.pagadoEstePeriodo, s.debt.cuotaPeriodo)
      check('No se puede pagar una tarjeta con ella misma', (await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 1000, cuotas: 1, sourceType: 'debt', sourceId: t.id })).status === 400)
      check('No se puede pagar con un préstamo', (await u.call('POST', '/debts/pay-with-card', { tarjetaId: p.id, monto: 1000, cuotas: 1, sourceType: 'debt', sourceId: t.id })).status === 400)
      const ex = await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 9000000, cuotas: 1, sourceType: 'debt', sourceId: p.id })
      check('No se puede cargar a la tarjeta más de lo que se debe', ex.status === 400 && ex.maximo === 2040000 && (await u.deuda(t.id)).saldoRestante === 500000, ex)
      // Abono en efectivo y el resto con tarjeta
      await u.call('POST', `/debts/${p.id}/pay`, { monto: 80000 })
      await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 100000, cuotas: 1, sourceType: 'debt', sourceId: p.id })
      const mix = await u.deuda(p.id)
      check('Mitad efectivo y mitad tarjeta completan la cuota', mix.pagadoEstePeriodo && mix.montoPagadoEstePeriodo === 180000 && await u.plata() === 9_920_000 && mix.saldoRestante === 1860000, mix)
      await u.call('POST', `/debts/${p.id}/undo-pay`, { alcance: 'todo' })
      check('…deshacer todo devuelve solo el efectivo', await u.plata() === 10_000_000 && (await u.deuda(t.id)).saldoRestante === 500000 && (await u.deuda(p.id)).saldoRestante === 2000000)
    }
    // ── 3. Una tarjeta pagada con otra, con planes de cuotas de por medio ──
    {
      irA('2026-12-05'); const u = await usuario()
      const a = await u.crear('/debts', { nombre: 'A', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 9000000, montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 0, diasPago: '20' })
      const b = await u.crear('/debts', { nombre: 'B', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 9000000, montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 0, diasPago: '25' })
      let va = await u.deuda(a.id)
      check('Tarjeta en ceros: nada que cobrar (no "pagada")', va.sinCobro === true && va.montoPagadoEstePeriodo === null, va)
      await u.call('POST', '/impulse-expenses', { nombre: 'Nevera', monto: 1200000, categoria: 'otro', tarjetaId: a.id, cuotas: 6 })
      va = await u.deuda(a.id)
      check('Comprar este mes no la deja vencida: se cobra en el próximo', va.sinCobro === true && va.cuotaPeriodo === 0 && va.cuotaSiguiente === 200000 && va.saldoRestante === 1200000, [va.cuotaPeriodo, va.cuotaSiguiente])
      await compraEn('2026-12-05', a.id); irA('2027-01-10')
      va = await u.deuda(a.id)
      check('En enero cobra su cuota de 200.000', va.cuotaPeriodo === 200000 && !va.pagadoEstePeriodo && !va.sinCobro, va.cuotaPeriodo)
      const r = await u.call('POST', '/debts/pay-with-card', { tarjetaId: b.id, monto: 200000, cuotas: 1, sourceType: 'debt', sourceId: a.id })
      const plan = await prisma.debtCardInstallment.findFirstOrThrow({ where: { tarjetaId: a.id } })
      check('Pagarla con otra tarjeta abona a su plan de cuotas', r.status === 200 && Number(plan.montoAbonado) === 200000 && (await u.deuda(a.id)).pagadoEstePeriodo === true && (await u.deuda(b.id)).saldoRestante === 200000, [r.status, plan.montoAbonado])
      await u.call('POST', `/debts/${a.id}/undo-pay`, { alcance: 'todo' })
      const plan2 = await prisma.debtCardInstallment.findFirstOrThrow({ where: { tarjetaId: a.id } })
      check('…y deshacer lo revierte en las dos', Number(plan2.montoAbonado) === 0 && (await u.deuda(b.id)).saldoRestante === 0 && (await u.deuda(a.id)).saldoRestante === 1200000, plan2.montoAbonado)
      // Pagar, comprar de nuevo y editar la cuota: sigue pagada
      await u.call('POST', `/debts/${a.id}/pay`, {})
      await u.call('POST', '/impulse-expenses', { nombre: 'Licuadora', monto: 90000, categoria: 'otro', tarjetaId: a.id, cuotas: 1 })
      await prisma.debtCardInstallment.updateMany({ where: { tarjetaId: a.id, descripcion: 'Licuadora' }, data: { createdAt: new Date() } })
      await u.call('PATCH', `/debts/${a.id}`, { cuotaPeriodo: 300000 })
      va = await u.deuda(a.id)
      check('Pagada + compra nueva + editar la cuota → sigue pagada con lo que pagó', va.pagadoEstePeriodo && va.montoPagadoEstePeriodo === 200000 && va.cuotaPeriodo === 200000, va)
      check('…la próxima suma base, plan y compra nueva', va.cuotaSiguiente === 590000, va.cuotaSiguiente)
      check('Pagar otra vez sin monto avisa que ya está pagada', (await u.call('POST', `/debts/${a.id}/pay`, {})).status === 400 && await u.plata() === 9_800_000)
    }
    // ── 4. "Compras sin registrar" y gasto fijo con tarjeta vinculada: también son del próximo corte ──
    {
      irA('2026-12-29'); const u = await usuario()
      const t = await u.crear('/debts', { nombre: 'Nu', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 5000000, montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 100000, diasPago: '30' })
      await u.call('POST', `/debts/${t.id}/ajustar-saldo`, { saldoBanco: 300000, motivo: 'compras' })
      const f = await u.crear('/fixed-expenses', { nombre: 'Netflix', monto: 40000, fechaCorte: '29', tarjetaVinculadaId: t.id })
      const pf = await u.call('PATCH', `/fixed-expenses/${f.id}/pay`, {})
      await prisma.impulseExpense.updateMany({ where: { tarjetaId: t.id }, data: { createdAt: new Date() } })
      let v = await u.deuda(t.id)
      check('Compras de este mes sin plan no la dejan vencida', v.sinCobro === true && v.saldoRestante === 340000, v)
      check('El fijo con tarjeta queda pagado sin tocar la billetera', pf.fixedExpense.pagadoEstePeriodo && pf.fixedExpense.montoPagadoEstePeriodo === 40000 && await u.plata() === 10_000_000)
      irA('2027-01-02'); v = await u.deuda(t.id)
      check('…al mes siguiente ya se cobran', v.cuotaPeriodo === 100000 && !v.pagadoEstePeriodo, v.cuotaPeriodo)
      irA('2026-12-29')
      // Bajar el saldo a mano y deshacer no la deja en negativo
      await u.call('PATCH', `/debts/${t.id}`, { saldoRestante: 10000 })
      await u.call('POST', `/fixed-expenses/${f.id}/undo-pay`, { alcance: 'todo' })
      check('Deshacer nunca deja la tarjeta debiendo menos que cero', (await u.deuda(t.id)).saldoRestante === 0, (await u.deuda(t.id)).saldoRestante)
    }
    // ── 5. Borrar la tarjeta y después deshacer: no inventa plata ──
    {
      irA('2026-12-10'); const u = await usuario()
      const t = await u.crear('/debts', { nombre: 'Falabella', tipoDeuda: 'TARJETA_CREDITO', cupoTotal: 5000000, montoTotal: 0, saldoRestante: 0, cuotaPeriodo: 0, diasPago: '20' })
      const p = await u.crear('/debts', { nombre: 'P', montoTotal: 1000000, cuotaPeriodo: 100000, diasPago: '15' })
      const f = await u.crear('/fixed-expenses', { nombre: 'Luz', monto: 70000, fechaCorte: '12' })
      await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 100000, cuotas: 2, sourceType: 'debt', sourceId: p.id })
      await u.call('POST', '/debts/pay-with-card', { tarjetaId: t.id, monto: 70000, cuotas: 1, sourceType: 'fixed', sourceId: f.id })
      const g = await u.call('POST', '/impulse-expenses', { nombre: 'Mercado', monto: 50000, categoria: 'otro', tarjetaId: t.id, cuotas: 1 })
      check('La tarjeta debe todo lo que pagó', (await u.deuda(t.id)).saldoRestante === 220000)
      await u.call('DELETE', `/debts/${t.id}`)
      check('…al borrarla, lo pagado sigue pagado', (await u.deuda(p.id)).pagadoEstePeriodo && (await u.fijo(f.id)).pagadoEstePeriodo)
      const s1 = await u.call('POST', `/debts/${p.id}/undo-pay`, {}), s2 = await u.call('POST', `/fixed-expenses/${f.id}/undo-pay`, {}), s3 = await u.call('DELETE', `/impulse-expenses/${g.expense.id}`)
      check('Deshacer o borrar esos pagos no le regala plata a la billetera', await u.plata() === 10_000_000 && s1.montoDevuelto === 0 && s2.montoDevuelto === 0 && s3.status === 200, await u.plata())
    }
    // ── 6. Estados y tasa ──
    {
      irA('2026-12-10'); const u = await usuario()
      const p = await u.crear('/debts', { nombre: 'P', montoTotal: 1000000, cuotaPeriodo: 300000, diasPago: '15', tasaInteres: 2 })
      await u.call('POST', `/debts/${p.id}/pay`, { monto: 300000, saldoReal: 727000 })
      check('Aprende la tasa del banco', (await u.deuda(p.id)).tasaInteresAplicada === 2.7)
      await u.call('PATCH', `/debts/${p.id}`, { nombre: 'P2', tasaInteres: 2, cuotaPeriodo: 300000 })
      check('…y editar otro dato no la borra', (await u.deuda(p.id)).tasaInteresAplicada === 2.7, (await u.deuda(p.id)).tasaInteresAplicada)
      await u.call('POST', `/debts/${p.id}/undo-pay`, {})
      check('Un préstamo no queda con cuota 0', (await u.call('PATCH', `/debts/${p.id}`, { cuotaPeriodo: 0 })).status === 400)
      check('Saldo en 0 → saldada', (await u.call('PATCH', `/debts/${p.id}`, { saldoRestante: 0 })).debt.estado === 'saldada')
      check('…y con saldo otra vez → activa', (await u.call('PATCH', `/debts/${p.id}`, { saldoRestante: 120000 })).debt.estado === 'activa')
      const u1 = await u.deuda(p.id)
      check('La última cuota es lo que queda (con interés), no la cuota completa', Math.abs(u1.cuotaPeriodo - 123240) < 0.01, u1.cuotaPeriodo)
      const antes = await u.plata()
      const fin = await u.call('POST', `/debts/${p.id}/pay`, {})
      check('…y pagarla la salda', fin.liquidada && antes - await u.plata() === 123240, [fin, antes - await u.plata()])
      const vuelve = await u.call('POST', `/debts/${p.id}/undo-pay`, { alcance: 'ultimo' })
      check('…y deshacer la revive', vuelve.debt.estado === 'activa' && vuelve.debt.saldoRestante === 120000 && await u.plata() === antes, vuelve.debt)
    }
    // ── 7. Quedó pagada con otro valor, marcar y pagar encima ──
    {
      irA('2026-12-10'); const u = await usuario()
      const f = await u.crear('/fixed-expenses', { nombre: 'Agua', monto: 90000, fechaCorte: '12' })
      let r = await u.call('PATCH', `/fixed-expenses/${f.id}/pay`, { monto: 82000, cuotaCompleta: true })
      check('Recibo más bajo: pagada, abonado 82.000, un solo pago', r.fixedExpense.pagadoEstePeriodo && r.fixedExpense.montoPagadoEstePeriodo === 82000 && r.fixedExpense.pagosPeriodo.cantidad === 1, r.fixedExpense)
      r = await u.call('POST', `/fixed-expenses/${f.id}/undo-pay`, { alcance: 'ultimo' })
      check('…deshacer el último quita el pago y su ajuste', !r.fixedExpense.pagadoEstePeriodo && r.fixedExpense.faltaEstePeriodo === 90000 && await u.plata() === 10_000_000, r.fixedExpense)
      await u.call('PATCH', `/fixed-expenses/${f.id}`, { yaPagoEstePeriodo: true })
      r = await u.call('PATCH', `/fixed-expenses/${f.id}/pay`, { monto: 20000 })
      check('Marcada + un abono extra: sigue pagada, abonado 20.000', r.fixedExpense.pagadoEstePeriodo && r.fixedExpense.montoPagadoEstePeriodo === 20000)
      r = await u.call('POST', `/fixed-expenses/${f.id}/undo-pay`, { alcance: 'ultimo' })
      check('…deshacer el último deja la marca', r.fixedExpense.pagadoEstePeriodo && r.fixedExpense.pagadoPorFuera && r.montoDevuelto === 20000, r.fixedExpense)
    }
    // ── 8. Dobles toques ──
    {
      irA('2026-12-10'); const u = await usuario()
      const p = await u.crear('/debts', { nombre: 'P', montoTotal: 1000000, cuotaPeriodo: 100000, diasPago: '15' })
      const f = await u.crear('/fixed-expenses', { nombre: 'F', monto: 50000, fechaCorte: '12' })
      const r = await Promise.all([1, 2, 3].map(() => u.call('POST', `/debts/${p.id}/pay`, { monto: 100000 })))
      const q = await Promise.all([1, 2, 3].map(() => u.call('PATCH', `/fixed-expenses/${f.id}/pay`, { monto: 50000 })))
      check('Tres toques en Pagar cobran una sola vez', await u.plata() === 9_850_000 && (await u.deuda(p.id)).saldoRestante === 900000, [await u.plata(), r.map(x => x.status), q.map(x => x.status)])
      await Promise.all([1, 2, 3].map(() => u.call('POST', `/debts/${p.id}/undo-pay`, {})))
      await Promise.all([1, 2, 3].map(() => u.call('POST', `/fixed-expenses/${f.id}/undo-pay`, {})))
      check('Tres toques en Deshacer devuelven una sola vez', await u.plata() === 10_000_000 && (await u.deuda(p.id)).saldoRestante === 1000000, await u.plata())
    }
    // ── 9. Pago automático y avisos ──
    {
      irA('2026-12-10'); const u = await usuario()
      const f = await u.crear('/fixed-expenses', { nombre: 'Arriendo', monto: 900000, fechaCorte: '31', pagoAutomatico: true })
      const p = await u.crear('/debts', { nombre: 'Carro', montoTotal: 9000000, cuotaPeriodo: 500000, diasPago: '31' })
      await u.call('PATCH', `/debts/${p.id}`, { pagoAutomatico: true })
      await u.call('POST', `/debts/${p.id}/pay`, { monto: 200000 })
      irA('2026-12-31')
      let a = await runAutoPay(new Date(), [u.id])
      check('Pago automático: solo lo que falta de cada cuota', a.debtsPaid === 1 && a.fixedExpensesPaid === 1 && await u.plata() === 10_000_000 - 900000 - 500000, [a, await u.plata()])
      a = await runAutoPay(new Date(), [u.id])
      check('…y correrlo otra vez no cobra de nuevo', a.debtsPaid + a.fixedExpensesPaid === 0)
      // Adelantar enero con mucha anticipación
      await u.call('POST', `/debts/${p.id}/pay`, { periodo: 'siguiente' })
      await prisma.debtPayment.updateMany({ where: { debtId: p.id, periodo: '2027-01' }, data: { createdAt: new Real('2026-11-20') } })
      irA('2027-01-31'); a = await runAutoPay(new Date(), [u.id])
      check('Una cuota adelantada hace más de 40 días no se cobra otra vez', a.debtsPaid === 0 && a.fixedExpensesPaid === 1, a)
      irA('2027-02-26'); let av = await avisarVencimientos(new Date(), [u.id])
      check('El día 31 en febrero avisa 2 días antes del 28', av.length === 2 && av.every(x => x.aviso === 2), av)
      irA('2027-02-28'); a = await runAutoPay(new Date(), [u.id])
      check('…y el 28 cobra', a.debtsPaid === 1 && a.fixedExpensesPaid === 1, a)
      irA('2027-03-01'); av = await avisarVencimientos(new Date(), [u.id])
      check('…y el 1 de marzo no dice que está vencido', av.length === 0, av)
      await u.call('PATCH', `/debts/${p.id}`, { pagoAutomatico: false }); irA('2027-04-01'); av = await avisarVencimientos(new Date(), [u.id])
      check('La que venció el 31 sin pagar sí avisa el 1', av.some(x => x.nombre === 'Carro' && x.aviso === 'vencida'), av)
      const x = await pendientes(await prisma.debt.findMany({ where: { id: p.id } }), [])
      check('…y marzo queda atrasado', x.get(p.id)!.atrasados.join() === '2027-03', x.get(p.id))
      // Pagar la atrasada y subir la cuota: no revive
      await u.call('POST', `/debts/${p.id}/pay`, { periodo: '2027-03' })
      await u.call('PATCH', `/debts/${p.id}`, { cuotaPeriodo: 800000 }); await u.call('PATCH', `/fixed-expenses/${f.id}`, { monto: 1500000 })
      irA('2027-04-02')
      check('Subir la cuota no revive meses pagados', (await u.deuda(p.id)).atrasos.length === 0 && (await u.fijo(f.id)).atrasos.filter((q: Any) => q.periodo < '2027-03').length === 0, [(await u.deuda(p.id)).atrasos, (await u.fijo(f.id)).atrasos])
      check('…y lo que quedó debiendo debe lo de entonces', (await u.fijo(f.id)).atrasos.every((q: Any) => q.falta === 900000), (await u.fijo(f.id)).atrasos)
    }
    // ── 10. Solo este mes ──
    {
      irA('2026-12-10'); const u = await usuario()
      const p = await u.crear('/debts', { nombre: 'P', montoTotal: 3000000, cuotaPeriodo: 200000, diasPago: '15' })
      let e = (await u.call('PATCH', `/debts/${p.id}`, { cuotaSoloEstePeriodo: 260000 })).debt
      check('Solo este mes: 260.000 ahora y 200.000 después', e.cuotaPeriodo === 260000 && e.cuotaBase === 200000 && e.cuotaSiguiente === 200000 && !e.pagadoEstePeriodo, e)
      e = (await u.call('PATCH', `/debts/${p.id}`, { nombre: 'Otro', cuotaPeriodo: 200000 })).debt
      check('…guardar otro dato no pierde el ajuste', e.cuotaPeriodo === 260000, e.cuotaPeriodo)
      e = (await u.call('PATCH', `/debts/${p.id}`, { cuotaSoloEstePeriodo: null })).debt
      check('…quitar el ajuste vuelve a la normal', e.cuotaPeriodo === 200000 && !e.cuotaAjustadaEstePeriodo, e)
      e = (await u.call('PATCH', `/debts/${p.id}`, { cuotaSoloEstePeriodo: 260000 })).debt
      await u.call('POST', `/debts/${p.id}/pay`, {})
      check('…y pagar cobra 260.000', await u.plata() === 9_740_000)
      irA('2027-01-10'); e = await u.deuda(p.id)
      check('…en enero vuelve sola a 200.000, sin atrasos', e.cuotaPeriodo === 200000 && e.atrasos.length === 0, e.atrasos)
      await u.call('PATCH', `/debts/${p.id}`, { cuotaPeriodo: 350000 })
      irA('2027-02-10'); e = await u.deuda(p.id)
      check('…y diciembre sigue pagado tras cambiar la cuota en enero', e.atrasos.length === 1 && e.atrasos[0].periodo === '2027-01' && e.atrasos[0].falta === 350000, e.atrasos)
    }
  } finally {
    corrido = 0
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    server.close(); await prisma.$disconnect()
  }
  console.log(`\nObligaciones y tarjetas: ${ok} bien, ${mal} mal`)
  process.exit(mal ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
