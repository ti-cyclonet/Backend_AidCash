/**
 * Kiri Finance — Racha global: el ranking de rachas de TODA la comunidad Kiri
 * (la de Social, entre amigos, sigue igual).
 *
 * Una racha cuenta solo si sigue viva: se registró hoy o ayer (si no, al
 * volver arranca de 1). Por privacidad, de los demás se muestra solo el primer
 * nombre y la inicial del apellido, sin foto. Las cuentas de prueba
 * (@qa-navegador.test) no aparecen para los usuarios reales; una cuenta de
 * prueba sí las ve, para poder probar el ranking.
 */
import { prisma } from '../config/database.js'
import { todayPeriodo } from './missions.js'

const TOP = 10
const CACHE_MS = 60_000
const CORREOS_PRUEBA = '@qa-navegador.test'

export interface PuestoRacha { puesto: number; nombre: string; iniciales: string; racha: number; mejor: number; esYo: boolean }
export interface RachaGlobal {
  top: PuestoRacha[]
  yo: { puesto: number | null; racha: number; mejor: number }
  comunidad: { conRacha: number; cuidaronHoy: number; rachaMasLarga: number }
}

const fecha = (d: Date) => new Date(`${todayPeriodo(d)}T00:00:00.000Z`)

/** "Laura M." a partir de las partes del nombre (o de `nombre` si no las hay) */
export function nombrePublico(u: { nombre: string; primerNombre: string | null; primerApellido: string | null }): { nombre: string; iniciales: string } {
  const partes = u.nombre.trim().split(/\s+/).filter(Boolean)
  const primero = (u.primerNombre?.trim() || partes[0] || 'Kiri').split(/\s+/)[0]
  const apellido = u.primerApellido?.trim() || partes[1] || ''
  const ini = apellido ? `${apellido[0].toUpperCase()}.` : ''
  return { nombre: ini ? `${primero} ${ini}` : primero, iniciales: `${primero[0] ?? 'K'}${apellido[0] ?? ''}`.toUpperCase() }
}

interface Cache { hasta: number; dia: string; ids: string[]; top: Omit<PuestoRacha, 'esYo'>[]; comunidad: RachaGlobal['comunidad'] }
/** Una caché para usuarios reales y otra para cuentas de prueba */
const caches = new Map<boolean, Cache>()

export async function rachaGlobal(userId: string): Promise<RachaGlobal> {
  const ahora = new Date()
  const ayerD = new Date(ahora)
  ayerD.setDate(ayerD.getDate() - 1)
  const hoy = fecha(ahora)
  const ayer = fecha(ayerD)
  const dia = todayPeriodo(ahora)

  const yo = await prisma.user.findUnique({ where: { id: userId }, select: { correo: true, streakActual: true, streakMejor: true, streakUltimoCheck: true, createdAt: true } })
  const esPrueba = !!yo?.correo.endsWith(CORREOS_PRUEBA)
  const sinPrueba = esPrueba ? {} : { NOT: { correo: { endsWith: CORREOS_PRUEBA } } }
  const viva = { streakActual: { gt: 0 }, streakUltimoCheck: { gte: ayer }, ...sinPrueba }

  let cache = caches.get(esPrueba)
  if (!cache || cache.hasta < Date.now() || cache.dia !== dia) {
    const [filas, conRacha, cuidaronHoy] = await Promise.all([
      prisma.user.findMany({
        where: viva,
        orderBy: [{ streakActual: 'desc' }, { streakMejor: 'desc' }, { createdAt: 'asc' }],
        take: TOP,
        select: { id: true, nombre: true, primerNombre: true, primerApellido: true, streakActual: true, streakMejor: true },
      }),
      prisma.user.count({ where: viva }),
      prisma.user.count({ where: { streakUltimoCheck: hoy, ...sinPrueba } }),
    ])
    cache = {
      hasta: Date.now() + CACHE_MS,
      dia,
      ids: filas.map(f => f.id),
      top: filas.map((f, i) => ({ puesto: i + 1, ...nombrePublico(f), racha: f.streakActual, mejor: f.streakMejor })),
      comunidad: { conRacha, cuidaronHoy, rachaMasLarga: filas[0]?.streakActual ?? 0 },
    }
    caches.set(esPrueba, cache)
  }

  const miRacha = yo && yo.streakUltimoCheck && yo.streakUltimoCheck >= ayer ? yo.streakActual : 0
  let puesto: number | null = null
  if (yo && miRacha > 0) {
    const delante = await prisma.user.count({
      where: {
        ...viva,
        OR: [
          { streakActual: { gt: miRacha } },
          { streakActual: miRacha, streakMejor: { gt: yo.streakMejor } },
          { streakActual: miRacha, streakMejor: yo.streakMejor, createdAt: { lt: yo.createdAt } },
        ],
      },
    })
    puesto = delante + 1
  }
  const c = cache
  return {
    // Tu fila siempre con tu racha de ahora (el resto puede ser de hace un minuto)
    top: c.top.map((p, i) => (c.ids[i] === userId ? { ...p, esYo: true, racha: Math.max(p.racha, miRacha) } : { ...p, esYo: false })),
    yo: { puesto, racha: miRacha, mejor: yo?.streakMejor ?? 0 },
    // Tu propia cuenta siempre cuenta en el total (el ranking en caché puede ser de hace un minuto)
    comunidad: { ...c.comunidad, conRacha: Math.max(c.comunidad.conRacha, puesto ?? 0) },
  }
}
