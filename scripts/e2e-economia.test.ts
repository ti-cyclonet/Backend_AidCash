/**
 * Economía del árbol 3D (lib/economia.ts): monedas, tienda, habitantes, oferta del
 * día y cofres. Usa un usuario temporal y lo borra al terminar.
 *   npx tsx scripts/e2e-economia.test.ts
 */
import 'dotenv/config'
import { Prisma } from '@prisma/client'

const results: boolean[] = []
const check = (name: string, cond: unknown, extra: unknown = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== '' ? '  → ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''}`) }

async function main() {
  const { prisma } = await import('../src/config/database.js')
  const eco = await import('../src/lib/economia.js')
  const stamp = Date.now()
  const u = await prisma.user.create({ data: { nombre: 'Eco Prueba', correo: `eco-${stamp}@local.test`, username: `eco${stamp}`, passwordHash: 'x', onboardingDone: true } })
  const id = u.id
  const err = async (fn: () => Promise<unknown>) => { try { await fn(); return null } catch (e) { return e instanceof eco.EconomiaError ? e.status : -1 } }
  try {
    // ── Estado inicial ──
    let t = await eco.estadoTienda(id)
    check('Arranca con 0 monedas y sin habitantes (ya no viene el chanchito)', t.monedas === 0 && t.equipado.habitantes.length === 0, t.equipado)
    const precios = Object.fromEntries((t.catalogo.habitante ?? []).map(a => [a.clave, a.precio]))
    check('Habitantes por lo que hacen: chanchito < pájaros < gnomo, ninguno gratis', precios.chanchito > 0 && precios.chanchito < precios.pajaros && precios.pajaros < precios.gnomo, precios)
    check('Hay oferta del día con 30 % de descuento sobre algo que no tiene', !!t.oferta && t.oferta.precio < t.oferta.precioNormal && t.oferta.precio > 0, t.oferta)
    const t2 = await eco.estadoTienda(id)
    check('La oferta es la misma todo el día', t2.oferta?.clave === t.oferta?.clave && t2.oferta?.tipo === t.oferta?.tipo)

    // ── Abonos con tope y reverso ──
    for (const r of ['a1', 'a2', 'a3', 'a4']) await eco.abonarAhorro(id, r)
    t = await eco.estadoTienda(id)
    check('Ahorrar: +10 hasta 2 veces al día (4 ahorros → 20)', t.monedas === 20, t.monedas)
    await eco.revertirAbono(id, 'ahorro', 'a2')
    t = await eco.estadoTienda(id)
    check('Borrar un ahorro del día devuelve sus 10 monedas', t.monedas === 10, t.monedas)
    await eco.premiarDeudaSaldada(id, 'deuda-1'); await eco.premiarDeudaSaldada(id, 'deuda-1')
    t = await eco.estadoTienda(id)
    check('Saldar una deuda: +40 y un cofre común, una sola vez', t.monedas === 50 && t.cofres.filter(c => c.tipo === 'comun').length === 1, { monedas: t.monedas, cofres: t.cofres.length })
    check('…y la insignia "Deuda saldada"', !!(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: id, badgeId: 'deuda_saldada' } } })))

    // ── Compras y habitantes ──
    check('Comprar sin saldo → 402', await err(() => eco.comprar(id, 'habitante', 'pajaros')) === 402)
    check('Poner un habitante que no tiene → 403', await err(() => eco.equipar(id, 'habitante', 'pajaros')) === 403)
    await prisma.user.update({ where: { id }, data: { monedas: 9000 } })
    t = await eco.estadoTienda(id)
    const precioGnomo = t.oferta?.tipo === 'habitante' && t.oferta.clave === 'gnomo' ? t.oferta.precio : 2000
    const ofertaAntes = t.oferta
    await eco.comprar(id, 'habitante', 'gnomo')
    t = await eco.estadoTienda(id)
    if (!(ofertaAntes?.tipo === 'habitante' && ofertaAntes.clave === 'gnomo')) check('Comprar otra cosa no cambia la oferta del día', t.oferta?.clave === ofertaAntes?.clave && t.oferta?.tipo === ofertaAntes?.tipo, { antes: ofertaAntes, ahora: t.oferta })
    check('Comprar un habitante lo deja en la isla y cobra su precio', t.equipado.habitantes.includes('gnomo') && t.monedas === 9000 - precioGnomo, { hab: t.equipado.habitantes, monedas: t.monedas })
    check('Comprar lo mismo dos veces → 409', await err(() => eco.comprar(id, 'habitante', 'gnomo')) === 409)
    let eq = await eco.equipar(id, 'habitante', 'gnomo')
    check('Tocar "quitar" saca al habitante de la isla (sigue siendo suyo)', !eq.habitantes.includes('gnomo'))
    eq = await eco.equipar(id, 'habitante', 'gnomo')
    check('…y "ponerlo" lo vuelve a poner', eq.habitantes.includes('gnomo'))
    eq = await eco.equipar(id, 'especie', 'kiri')
    check('Equipar una especie no toca los habitantes', eq.especie === 'kiri' && eq.habitantes.includes('gnomo'))

    // ── Oferta del día: se cobra con descuento ──
    t = await eco.estadoTienda(id)
    if (t.oferta) {
      const antes = t.monedas, o = t.oferta
      await eco.comprar(id, o.tipo, o.clave)
      t = await eco.estadoTienda(id)
      check('La oferta del día se cobra con su descuento', t.monedas === antes - o.precio, { antes, despues: t.monedas, precio: o.precio })
    } else check('La oferta del día se cobra con su descuento', true, 'sin oferta (lo tiene todo)')

    // ── Cofres ──
    const comun = t.cofres.find(c => c.tipo === 'comun')!
    const antesCofre = t.monedas
    const pc = await eco.abrirCofre(id, comun.id)
    t = await eco.estadoTienda(id)
    check('Cofre común: 30–120 monedas y nada más', pc.monedas >= 30 && pc.monedas <= 120 && !pc.articulo && t.monedas === antesCofre + pc.monedas, pc)
    check('Un cofre no se abre dos veces → 409', await err(() => eco.abrirCofre(id, comun.id)) === 409)
    const antesLeg = (await eco.estadoTienda(id)).monedas
    const leg = await eco.comprarCofre(id, 'legendario')
    check('Comprar un cofre legendario cuesta 3.000', (await eco.estadoTienda(id)).monedas === antesLeg - 3000)
    const pl = await eco.abrirCofre(id, leg.id)
    check('Cofre legendario: 150–400 monedas y, si toca, un aspecto o color (nunca un habitante)', pl.monedas >= 150 && pl.monedas <= 400 && pl.articulo?.tipo !== 'habitante', pl)
    let habitanteEnCofre = false
    for (let i = 0; i < 12; i++) {
      await prisma.user.update({ where: { id }, data: { monedas: { increment: 3000 } } })
      const c = await eco.comprarCofre(id, i % 2 ? 'raro' : 'legendario')
      const p = await eco.abrirCofre(id, c.id)
      if (p.articulo?.tipo === 'habitante') habitanteEnCofre = true
    }
    check('Ningún cofre suelta habitantes (12 abiertos)', !habitanteEnCofre)

    // ── Datos raros en lo equipado ──
    await prisma.user.update({ where: { id }, data: { jardinEquipado: { especie: 'inventada', habitantes: ['gato-falso', 'gnomo', 7] } } })
    t = await eco.estadoTienda(id)
    check('Lo equipado inválido vuelve a lo seguro (especie por defecto, solo habitantes que existen)', t.equipado.especie === 'kiri' && t.equipado.habitantes.join() === 'gnomo', t.equipado)
    await prisma.user.update({ where: { id }, data: { jardinEquipado: { especie: 'kiri', habitantes: ['chanchito', 'gnomo'] } } })
    t = await eco.estadoTienda(id)
    check('Un habitante que no compró no sale en la isla', t.equipado.habitantes.join() === 'gnomo', t.equipado)

    // ── Cuentas de antes: conservan el chanchito que venía incluido ──
    await prisma.user.update({ where: { id }, data: { createdAt: new Date('2026-11-01T12:00:00Z'), jardinEquipado: Prisma.DbNull } })
    t = await eco.estadoTienda(id)
    check('Cuenta de antes: tiene el chanchito y sale en la isla', t.equipado.habitantes.includes('chanchito') && !!t.catalogo.habitante.find(a => a.clave === 'chanchito')?.tiene, t.equipado)
    check('…y comprarlo otra vez → 409', await err(() => eco.comprar(id, 'habitante', 'chanchito')) === 409)

    // ── Lo que trae el plan con el bono ──
    const nuevo = await prisma.user.create({ data: { nombre: 'Eco Pro', correo: `eco-pro-${stamp}@local.test`, username: `ecop${stamp}`, passwordHash: 'x', onboardingDone: true } })
    try {
      await eco.regaloDelPlan(nuevo.id, 'PRO')
      const tp = await eco.estadoTienda(nuevo.id)
      check('KIRI PRO trae a Don Gnomo, ya en la isla', tp.equipado.habitantes.join() === 'gnomo' && !!tp.catalogo.habitante.find(a => a.clave === 'gnomo')?.tiene, tp.equipado)
      await eco.regaloDelPlan(nuevo.id, 'PLUS')
      const especies = (await prisma.userCosmetic.findMany({ where: { userId: nuevo.id, tipo: 'especie', origen: 'plan' } })).length
      check('KIRI PLUS trae una especie de árbol', especies === 1, especies)
    } finally { await prisma.user.delete({ where: { id: nuevo.id } }).catch(() => {}) }

    // ── Bono del plan ──
    check('Sin plan pago no hay bono de bienvenida', t.plan.bono === 0 && t.plan.regaloRecibido === 0, t.plan)
    check('No se venden monedas por ahora', t.paquetes.length === 0)

    // ── Regalar cofres a un amigo de Social ──
    const amigo = await prisma.user.create({ data: { nombre: 'Ana Amiga', primerNombre: 'Ana', correo: `eco-amiga-${stamp}@local.test`, username: `ecoa${stamp}`, passwordHash: 'x', onboardingDone: true } })
    try {
      await prisma.user.update({ where: { id }, data: { monedas: 2000, primerNombre: 'Eco' } })
      check('Regalar a alguien que no es tu conexión → 403', await err(() => eco.regalarCofre(id, amigo.id, 'raro')) === 403)
      await prisma.connection.create({ data: { requesterId: id, addresseeId: amigo.id, status: 'ACCEPTED' } })
      check('Regalarte a ti mismo → 400', await err(() => eco.regalarCofre(id, id, 'raro')) === 400)
      const r = await eco.regalarCofre(id, amigo.id, 'raro')
      const yo = await eco.estadoTienda(id), ella = await eco.estadoTienda(amigo.id)
      const suyo = ella.cofres.find(c => c.id === r.id)
      check('Regalar un cofre raro: me cobra 1.200 y le llega a ella con mi nombre', yo.monedas === 800 && !!suyo && suyo.tipo === 'raro' && suyo.de === 'Eco', { yo: yo.monedas, suyo })
      check('…y gano la insignia "Detallista"', !!(await prisma.userBadge.findUnique({ where: { userId_badgeId: { userId: id, badgeId: 'primer_regalo' } } })))
      check('Regalar sin saldo → 402', await err(() => eco.regalarCofre(id, amigo.id, 'legendario')) === 402)
      const premio = await eco.abrirCofre(amigo.id, r.id)
      check('Ella abre el cofre regalado (el premio es suyo)', premio.monedas >= 80 && (await eco.estadoTienda(amigo.id)).monedas === premio.monedas, premio)
    } finally { await prisma.user.delete({ where: { id: amigo.id } }).catch(() => {}) }
  } catch (e) {
    console.error('ERROR', e)
    results.push(false)
  } finally {
    await prisma.user.delete({ where: { id } }).catch(() => {})
    await prisma.$disconnect()
    console.log(`\n${results.filter(Boolean).length}/${results.length} OK — usuario temporal eliminado`)
    process.exit(0)
  }
}
main()
