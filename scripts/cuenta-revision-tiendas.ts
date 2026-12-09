/**
 * Deja lista la cuenta de prueba que se entrega a los revisores de Apple y
 * Google: le alarga la prueba de KIRI BÁSICO para que, aunque la revisión tarde
 * o se repita semanas después, la app no aparezca bloqueada y los revisores
 * puedan probar las compras de BÁSICO, PLUS y PRO con su cuenta sandbox.
 *
 * Antes: crea la cuenta normalmente (registro en la app o en la web) con un
 * correo del equipo y datos de ejemplo.
 *   npx tsx scripts/cuenta-revision-tiendas.ts <correo> [días=90]
 * Solo toca la cuenta de ese correo. No le da ningún plan pago.
 */
import 'dotenv/config'

async function main() {
  const [correo, diasTxt] = process.argv.slice(2)
  if (!correo || !correo.includes('@')) {
    console.error('Uso: npx tsx scripts/cuenta-revision-tiendas.ts <correo> [días=90]')
    process.exit(1)
  }
  const dias = Math.min(365, Math.max(1, Number(diasTxt) || 90))
  const { prisma } = await import('../src/config/database.js')
  const { invalidarPlan } = await import('../src/lib/planes.js')
  const user = await prisma.user.findUnique({ where: { correo: correo.trim().toLowerCase() }, select: { id: true } })
  if (!user) {
    console.error('No existe una cuenta de Kiri con ese correo. Créala primero desde la app o la web.')
    process.exit(1)
  }
  const hasta = new Date(Date.now() + dias * 86_400_000)
  await prisma.user.update({
    where: { id: user.id },
    data: { pruebaBasicoHasta: hasta, novedadesPlanVistoEn: new Date() },
  })
  invalidarPlan(user.id)
  console.log(JSON.stringify({ ok: true, userId: user.id, pruebaBasicoHasta: hasta.toISOString() }))
  await prisma.$disconnect()
}

main().catch(e => { console.error(e); process.exit(1) })
