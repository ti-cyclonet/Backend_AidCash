/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Prueba gratis de KIRI BÁSICO (2026-12-10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Ya no hay plan gratis. Toda cuenta prueba el Básico 30 días (45 si llegó con
 * el enlace de un amigo); las cuentas que ya existían empiezan sus 30 días la
 * primera vez que entran tras la actualización. La prueba la empieza
 * lib/planes.ts (resolverPlan), una sola vez por persona.
 *
 * Al terminar, sin plan pago, la app queda bloqueada salvo Mi plan y Perfil
 * (middleware/acceso-plan.ts). Avisos por campana y celular: faltando 3, 2 y
 * 1 día, y el día que termina (cron 9:00). La app además muestra la ventana.
 * Reemplaza la prueba de KIRI PLUS de 14 días (antes lib/prueba-plus.ts).
 */
import { prisma } from '../config/database.js'
import { avisar } from './push.js'
import { resolverPlan, precioPrimerMesDisponible } from './planes.js'

const DIA = 86400000
const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`

/** Empieza la prueba si corresponde (idempotente: se llama en cada inicio de sesión). */
export async function darPruebaBasico(userId: string): Promise<void> {
  await resolverPlan(userId)
}

/** Cron: avisa faltando 3, 2 y 1 día y el día que termina. `soloUsuarios` para pruebas. */
export async function avisarFinDePrueba(now: Date = new Date(), soloUsuarios?: string[]): Promise<number> {
  const filtro = soloUsuarios ? { id: { in: soloUsuarios } } : {}
  const usuarios = await prisma.user.findMany({
    where: { ...filtro, isActive: true, pruebaBasicoHasta: { gte: new Date(now.getTime() - DIA), lt: new Date(now.getTime() + 3 * DIA) } },
    select: { id: true, pruebaBasicoHasta: true },
  })
  let n = 0
  for (const u of usuarios) {
    const plan = await resolverPlan(u.id)
    if (plan.acceso === 'pago') continue
    const quedan = Math.ceil((u.pruebaBasicoHasta!.getTime() - now.getTime()) / DIA)
    const precio = await precioPrimerMesDisponible(u.id)
    const oferta = precio ? ` Tu primer mes de KIRI BÁSICO vale ${pesos(precio.FREE)}.` : ''
    const aviso = quedan <= 0
      ? { title: 'Terminó tu prueba gratis de Kiri', body: `Elige tu plan para seguir usando Kiri: todo lo que registraste sigue aquí.${oferta}` }
      : { title: quedan === 1 ? 'Queda 1 día de tu prueba gratis' : `Quedan ${quedan} días de tu prueba gratis`, body: `Elige tu plan para no perder el ritmo.${oferta}` }
    await avisar(u.id, { ...aviso, url: '/mi-plan#planes', tag: 'prueba', tipo: 'prueba' }).catch(() => {})
    n++
  }
  return n
}
