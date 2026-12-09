/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Cron: Recordatorios de "Me deben"
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * La persona que debe no usa Kiri, así que el recordatorio es para QUIEN
 * PRESTÓ: le avisa para que cobre (desde la app puede abrir WhatsApp con el
 * mensaje ya redactado). Corre a las 9:15 AM, después de los avisos de
 * obligaciones propias (9:00), para no juntarlos en el mismo minuto:
 *   - 1 día antes de la fecha prometida
 *   - el día prometido
 *   - al día siguiente si no pagó, y luego cada 7 días mientras siga vencido
 */
import cron from 'node-cron'
import { planDeCuotas } from '../lib/loan-cuotas.js'
import { prisma } from '../config/database.js'
import { avisar } from '../lib/push.js'
import { INCLUDE_OBLIGACION, serializarObligacion } from '../lib/shared-obligations.js'

const DIA = 86_400_000

/** Días entre hoy (local) y una fecha guardada como DATE (medianoche UTC). */
function diasHasta(fecha: Date, hoy: Date): number {
  const objetivo = new Date(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate())
  const base = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())
  return Math.round((objetivo.getTime() - base.getTime()) / DIA)
}

export async function runExternalLoanReminders(now: Date = new Date()): Promise<number> {
  const loans = await prisma.externalLoan.findMany({
    where: { estado: 'activo', fechaCompromiso: { not: null } },
    select: { userId: true, persona: true, saldoPendiente: true, fechaCompromiso: true },
  })
  let enviados = 0
  for (const l of loans) {
    const d = diasHasta(l.fechaCompromiso!, now)
    const monto = `$${Math.round(Number(l.saldoPendiente)).toLocaleString('es-CO')}`
    let payload: { title: string; body: string } | null = null
    if (d === 1) payload = { title: `💸 Mañana ${l.persona} te paga`, body: `Quedó de pagarte ${monto} mañana.` }
    else if (d === 0) payload = { title: `💸 Hoy ${l.persona} te paga ${monto}`, body: 'Si ya te pagó, regístralo en Kiri. Si no, puedes recordarle por WhatsApp.' }
    else if (d < 0 && (d === -1 || -d % 7 === 0)) payload = { title: `⏰ ${l.persona} te debe ${monto}`, body: `Lleva ${-d} día${d === -1 ? '' : 's'} de retraso. Recuérdale desde Kiri con un toque.` }
    if (!payload) continue
    await avisar(l.userId, { ...payload, tag: `me-deben-${l.persona}`, url: '/obligaciones?tab=me_deben' }).catch(() => {})
    enviados++
  }
  return enviados
}

/**
 * Préstamos entre usuarios de Kiri (Social): aquí SÍ se le avisa a quien debe
 * (usa Kiri) y también a quien prestó. Mismos momentos que "Me deben".
 */
export async function runSocialLoanReminders(now: Date = new Date(), soloLoans?: string[]): Promise<number> {
  const loans = await prisma.loan.findMany({
    where: { status: 'ACTIVE', fechaCompromiso: { not: null }, ...(soloLoans ? { id: { in: soloLoans } } : {}) },
    select: {
      id: true, lenderId: true, borrowerId: true, amount: true, remainingAmount: true, fechaCompromiso: true,
      cuotas: true, frecuenciaCuotas: true, baseCuotas: true,
      lender: { select: { nombre: true } }, borrower: { select: { nombre: true } },
    },
  })
  let enviados = 0
  for (const l of loans) {
    // A cuotas: el aviso es por la próxima cuota (su fecha y su monto), no por todo el saldo
    const plan = planDeCuotas(l)
    if (!plan.proxima) continue
    const d = diasHasta(plan.proxima.fecha ?? l.fechaCompromiso!, now)
    const monto = `$${Math.round(plan.proxima.monto).toLocaleString('es-CO')}`
    const cual = plan.cuotas > 1 ? ` (cuota ${plan.proxima.numero} de ${plan.cuotas})` : ''
    const lender = l.lender.nombre.split(' ')[0]
    const borrower = l.borrower.nombre.split(' ')[0]
    let aQuienDebe: { title: string; body: string } | null = null
    let aQuienPresto: { title: string; body: string } | null = null
    if (d === 1) {
      aQuienDebe = { title: `💸 Mañana le pagas a ${lender}`, body: `Quedaste de pagarle ${monto}${cual} mañana. Regístralo en Social cuando lo hagas.` }
    } else if (d === 0) {
      aQuienDebe = { title: `💸 Hoy le pagas ${monto} a ${lender}`, body: `${cual ? `Es la${cual.replace(' (', ' ').replace(')', '')}. ` : ''}Cuando le pagues, registra el abono en Social para que lo confirme.` }
      aQuienPresto = { title: `💸 Hoy ${borrower} te paga ${monto}`, body: `${cual ? `Es la${cual.replace(' (', ' ').replace(')', '')}. ` : ''}Cuando te pague, confirma el abono en Social.` }
    } else if (d < 0 && (d === -1 || -d % 7 === 0)) {
      aQuienDebe = { title: `⏰ Tu pago a ${lender} está atrasado`, body: `Llevas ${-d} día${d === -1 ? '' : 's'} de retraso con ${monto}${cual}. Si necesitas más plazo, cambia la fecha en Social.` }
      aQuienPresto = { title: `⏰ ${borrower} te debe ${monto}`, body: `Lleva ${-d} día${d === -1 ? '' : 's'} de retraso con el préstamo.` }
    }
    if (aQuienDebe) { await avisar(l.borrowerId, { ...aQuienDebe, tag: `loan-${l.id}`, tipo: 'prestamo-recordatorio', url: '/social' }).catch(() => {}); enviados++ }
    if (aQuienPresto) { await avisar(l.lenderId, { ...aQuienPresto, tag: `loan-${l.id}`, tipo: 'prestamo-recordatorio', url: '/social' }).catch(() => {}); enviados++ }
  }
  return enviados
}

/**
 * Obligaciones compartidas: a cada persona (no al dueño) le recuerda pasarle
 * su parte al dueño un día antes, el día y si se atrasa. `soloUsuarios` limita
 * la corrida (pruebas).
 */
export async function runSharedObligationReminders(now: Date = new Date(), soloUsuarios?: string[]): Promise<number> {
  const lista = await prisma.sharedObligation.findMany({
    where: soloUsuarios ? { members: { some: { userId: { in: soloUsuarios } } } } : {},
    include: INCLUDE_OBLIGACION,
  })
  let enviados = 0
  for (const o of lista) {
    if (o.debt && o.debt.estado === 'saldada') continue
    for (const m of o.members) {
      if (m.userId === o.ownerId || (soloUsuarios && !soloUsuarios.includes(m.userId))) continue
      const e = await serializarObligacion(o, m.userId, now)
      if (!e.fechaVence || e.miFalta <= 0) continue
      const [y, mes, dia] = e.fechaVence.split('-').map(Number)
      const d = diasHasta(new Date(Date.UTC(y, mes - 1, dia)), now)
      const dueno = o.owner.nombre.split(' ')[0]
      const monto = `$${Math.round(e.miFalta).toLocaleString('es-CO')}`
      let aviso: { title: string; body: string } | null = null
      if (d === 1) aviso = { title: `Mañana se paga "${e.nombre}"`, body: `Tu parte es ${monto}. Pásasela a ${dueno} y regístralo en Social.` }
      else if (d === 0) aviso = { title: `Hoy se paga "${e.nombre}"`, body: `Tu parte es ${monto}. Cuando se la pases a ${dueno}, regístralo en Social.` }
      else if (d < 0 && (d === -1 || -d % 7 === 0)) aviso = { title: `Tu parte de "${e.nombre}" está pendiente`, body: `Faltan ${monto} para ${dueno} desde hace ${-d} día${d === -1 ? '' : 's'}.` }
      if (aviso) { await avisar(m.userId, { ...aviso, tag: `oblig-${o.id}`, tipo: 'obligacion-compartida', url: '/social?tab=debts' }).catch(() => {}); enviados++ }
    }
  }
  return enviados
}

export function initExternalLoansCron() {
  cron.schedule('15 9 * * *', async () => {
    try {
      const n = await runExternalLoanReminders()
      const m = await runSocialLoanReminders()
      const o = await runSharedObligationReminders()
      console.log(`[Cron] Recordatorios "Me deben": ${n} · préstamos de Social: ${m} · obligaciones compartidas: ${o}`)
    } catch (error) {
      console.error('[Cron] Error en recordatorios "Me deben":', error)
    }
  }, { timezone: 'America/Bogota' })

  console.log('[Cron] Recordatorios "Me deben" programados (9:15 AM diario)')
}
