/**
 * Movimientos del banco por correo, de punta a punta (sin AWS):
 * firma DKIM real con una llave de prueba, remitentes falsos, confirmación de
 * Gmail, duplicados y marcar como registrado. Usuario temporal @local.test.
 *   npx tsx scripts/e2e-movimientos-correo.test.ts
 */
import { generateKeyPairSync } from 'crypto'
import { dkimSign } from 'mailauth/lib/dkim/sign.js'
import { prisma } from '../src/config/database.js'
import { remitentesPorAprobar, responderRemitente } from '../src/lib/movimientos-correo/reenvio.js'
import { sealMessage } from 'mailauth/lib/arc/index.js'
import { avisoResuelto } from '../src/lib/movimientos-correo/aviso.js'
import { env } from '../src/config/env.js'
import { asegurarDireccion, cambiarDireccion, clasificarPendientes, direccionDe, procesarCorreo } from '../src/lib/movimientos-correo/entrante.js'

let pasaron = 0, fallaron = 0
const check = (nombre: string, ok: boolean, extra?: unknown) => {
  if (ok) { pasaron++; console.log('PASS ', nombre) } else { fallaron++; console.log('FAIL ', nombre, extra !== undefined ? ' → ' + JSON.stringify(extra) : '') }
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
// DNS de mentira: la llave de "kiri._domainkey" para cualquier dominio de prueba
const resolver = async (nombre: string, tipo: string) => {
  if (tipo === 'TXT' && nombre.startsWith('kiri._domainkey.')) return [[`v=DKIM1; k=rsa; p=${pub}`]]
  const e = new Error('no existe') as Error & { code: string }; e.code = 'ENOTFOUND'; throw e
}

function correo(o: { de: string; para: string; asunto: string; texto: string; fecha?: string }) {
  return [
    `From: Alertas <${o.de}>`, `To: ${o.para}`, `Subject: ${o.asunto}`,
    `Date: ${o.fecha ?? 'Tue, 08 Dec 2026 14:33:00 -0500'}`, `Message-ID: <${Math.random().toString(36).slice(2)}@prueba>`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', o.texto, '',
  ].join('\r\n')
}
async function firmado(mensaje: string, dominio: string) {
  const r = await dkimSign(mensaje, { canonicalization: 'relaxed/relaxed', signatureData: [{ signingDomain: dominio, selector: 'kiri', privateKey: pem }] })
  return Buffer.from(r.signatures + mensaje)
}

async function main() {
  const stamp = Date.now()
  const u = await prisma.user.create({ data: { nombre: 'Correo Banco', correo: `mov-correo-${stamp}@local.test`, username: `movcorreo${stamp}`, passwordHash: 'x', onboardingDone: true, isActive: true } })
  try {
    const codigo = await asegurarDireccion(u.id)
    const para = direccionDe(codigo)
    check('Cada usuario tiene su dirección propia', /^k[a-z2-9]{10}$/.test(codigo) && para.endsWith('@' + env.CORREO_MOVIMIENTOS_DOMINIO), para)
    check('Pedirla otra vez da la misma', (await asegurarDireccion(u.id)) === codigo)

    const texto = 'Bancolombia: Compraste $45.000,00 en EXITO CALLE 80 con tu T.Cred *1234, el 08/12/2026 a las 14:32.'
    const bueno = await firmado(correo({ de: 'alertasynotificaciones@bancolombia.com.co', para, asunto: 'Alertas y Notificaciones', texto }), 'bancolombia.com.co')
    const r1 = await procesarCorreo({ crudo: bueno, resolver })
    check('Alerta de Bancolombia firmada → movimiento por confirmar', r1.resultado === 'creado', r1)
    const mov = r1.movimientoId ? await prisma.movimientoBanco.findUnique({ where: { id: r1.movimientoId } }) : null
    check('Lee monto, comercio, tarjeta y banco', !!mov && Number(mov.monto) === 45000 && mov.comercio === 'EXITO CALLE 80' && mov.ultimos4 === '1234' && mov.medio === 'tarjeta_credito' && mov.banco === 'Bancolombia' && mov.estado === 'pendiente', mov)
    await new Promise(r => setTimeout(r, 600))
    const enCampana = await prisma.notification.findMany({ where: { userId: u.id } })
    const aviso = enCampana[0]?.data as Record<string, string> | undefined
    check('El movimiento avisa en la campana y abre su tarjeta', enCampana.length === 1 && /\$45\.000/.test(aviso?.message ?? '') && aviso?.route === `/movimientos?id=${r1.movimientoId}` && aviso?.tipo === `movimiento-${r1.movimientoId}`, enCampana)
    await avisoResuelto(u.id, [r1.movimientoId!])
    check('Al registrarlo su aviso queda leído', (await prisma.notification.count({ where: { userId: u.id, read: false } })) === 0)
    check('Queda marcado que ya llegan correos', !!(await prisma.user.findUnique({ where: { id: u.id } }))?.correoMovimientosDesde)

    const r2 = await procesarCorreo({ crudo: bueno, resolver })
    check('El mismo correo dos veces no se duplica', r2.resultado === 'duplicado' && r2.movimientoId === r1.movimientoId, r2)

    const falsoSinFirma = Buffer.from(correo({ de: 'alertasynotificaciones@bancolombia.com.co', para, asunto: 'Alerta', texto: texto.replace('45.000', '99.000') }))
    check('Sin firma DKIM del banco se rechaza (no se pueden inventar movimientos)', (await procesarCorreo({ crudo: falsoSinFirma, resolver })).resultado === 'firma_no_valida')

    const firmaDeOtro = await firmado(correo({ de: 'alertasynotificaciones@bancolombia.com.co', para, asunto: 'Alerta', texto: texto.replace('45.000', '98.000') }), 'estafa.com')
    check('Firmado por otro dominio haciéndose pasar por el banco se rechaza', (await procesarCorreo({ crudo: firmaDeOtro, resolver })).resultado === 'firma_no_valida')

    const desconocido = await firmado(correo({ de: 'promo@tienda.com', para, asunto: 'Compraste', texto }), 'tienda.com')
    check('Un remitente que no es banco se ignora', (await procesarCorreo({ crudo: desconocido, resolver })).resultado === 'remitente_no_valido')

    const codigoOtp = await firmado(correo({ de: 'alertas@bancolombia.com.co', para, asunto: 'Código', texto: 'Tu código de seguridad es 482913. No lo compartas.' }), 'bancolombia.com.co')
    check('Un código de seguridad no es movimiento', (await procesarCorreo({ crudo: codigoOtp, resolver })).resultado === 'no_es_movimiento')

    const ingreso = await firmado(correo({ de: 'notificaciones@davivienda.com', para, asunto: 'Abono', texto: 'Recibiste una transferencia por $1.900.000 de EMPRESA XYZ SAS en tu cuenta *4455' }), 'davivienda.com')
    const r3 = await procesarCorreo({ crudo: ingreso, resolver })
    const movI = r3.movimientoId ? await prisma.movimientoBanco.findUnique({ where: { id: r3.movimientoId } }) : null
    check('Davivienda: un ingreso queda como ingreso', movI?.tipo === 'ingreso' && Number(movI.monto) === 1900000 && movI.banco === 'Davivienda', movI)

    const gmail = await firmado(correo({ de: 'forwarding-noreply@google.com', para, asunto: '(#123456) Confirmación de reenvío de Gmail', texto: 'Para permitir el reenvío haz clic en el enlace: https://mail-settings.google.com/mail/vf-%5BANGjdJ8abc%5D-xyz Código de confirmación: 123456' }), 'google.com')
    check('Confirmación de reenvío de Gmail → se guarda el enlace', (await procesarCorreo({ crudo: gmail, resolver })).resultado === 'confirmacion_gmail'
      && (await prisma.user.findUnique({ where: { id: u.id } }))?.reenvioGmailUrl === 'https://mail-settings.google.com/mail/vf-%5BANGjdJ8abc%5D-xyz')

    const propio = await firmado(correo({ de: u.correo, para, asunto: 'Fwd: Alerta', texto: '---------- Forwarded message --------- De: Bancolombia <alertasynotificaciones@bancolombia.com.co> Pagaste $12.500 en TOSTAO 07/12/2026 08:10' }), 'local.test')
    const r4 = await procesarCorreo({ crudo: propio, resolver })
    const movP = r4.movimientoId ? await prisma.movimientoBanco.findUnique({ where: { id: r4.movimientoId } }) : null
    check('Reenviado a mano desde su propio correo (firmado) también vale', r4.resultado === 'creado' && movP?.banco === 'Bancolombia' && movP?.comercio === 'TOSTAO', { r4, movP })

    // ── Outlook "Reenviar a": llega desde el correo del usuario, que no siempre es el de su cuenta ──
    const otroCorreo = `laura-${stamp}@hotmail.test`
    const reenviado = async (monto: string, de = otroCorreo) => procesarCorreo({ crudo: await firmado(correo({ de, para, asunto: 'RV: Alertas y Notificaciones', texto: `De: Alertas y Notificaciones <alertasynotificaciones@notificacionesbancolombia.com> Enviado: martes, 8 de diciembre de 2026 14:33 Para: ${de} Asunto: Alertas Bancolombia: Compraste $${monto} en FARMATODO con tu T.Deb *1234, el 08/12/2026 a las 14:32.` }), 'hotmail.test'), resolver })
    const a1 = await reenviado('21.000'), a2 = await reenviado('22.000')
    check('Reenviado desde otro correo: no se pierde, se pregunta si es suyo', a1.resultado === 'remitente_por_aprobar' && a2.resultado === 'remitente_por_aprobar' && (await remitentesPorAprobar(u.id))[0]?.movimientos === 2, { a1, a2 })
    check('…y mientras tanto no sale en los pendientes', (await prisma.movimientoBanco.count({ where: { userId: u.id, estado: 'pendiente', comercio: 'FARMATODO' } })) === 0)
    await new Promise(r => setTimeout(r, 500))
    check('…pregunta una sola vez en la campana', (await prisma.notification.count({ where: { userId: u.id, data: { path: ['tipo'], equals: 'correo-reenvio' } } })) === 1)
    check('No se puede aprobar un correo del que no ha llegado nada', (await responderRemitente(u.id, 'otro@hotmail.test', true)) === false)
    await responderRemitente(u.id, otroCorreo, true)
    const aprobados = await prisma.movimientoBanco.findMany({ where: { userId: u.id, estado: 'pendiente', remitente: otroCorreo } })
    check('"Sí, es mío": aparecen los que esperaban, con su banco', aprobados.length === 2 && aprobados.every(x => x.banco === 'Bancolombia'), aprobados)
    const a3 = await reenviado('23.000')
    check('…y los siguientes entran directo', a3.resultado === 'creado', a3)
    await reenviado('24.000', `extrano-${stamp}@hotmail.test`)
    await responderRemitente(u.id, `extrano-${stamp}@hotmail.test`, false)
    check('"No es mío": se descarta y no vuelve a preguntar', (await reenviado('25.000', `extrano-${stamp}@hotmail.test`)).resultado === 'remitente_no_valido' && (await remitentesPorAprobar(u.id)).length === 0)
    const sinFirmar = await procesarCorreo({ crudo: Buffer.from(correo({ de: otroCorreo, para, asunto: 'RV', texto: 'De: <alertas@bancolombia.com.co> Compraste $26.000 en FARMATODO con tu T.Deb *1234' })), resolver })
    check('Alguien que finge ser su correo (sin firma) se rechaza', sinFirmar.resultado === 'remitente_no_valido', sinFirmar)
    await procesarCorreo({ crudo: await firmado(correo({ de: otroCorreo, para, asunto: 'hola', texto: 'probando' }), 'hotmail.test'), resolver })
    const ult = (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).correoUltimo as Record<string, unknown> | null
    check('Un correo de prueba cualquiera queda anotado como "sí llegó"', ult?.resultado === 'no_es_movimiento' && ult.de === otroCorreo, ult)
    await prisma.movimientoBanco.deleteMany({ where: { userId: u.id, comercio: 'FARMATODO' } })

    // ── Outlook "Redirigir a": sigue siendo del banco, pero la firma se rompe ──
    const redirigido = async (sella: string, veredicto: string, monto: string) => {
      const roto = Buffer.from((await firmado(correo({ de: 'alertas@bancolombia.com.co', para, asunto: 'Alerta', texto: 'original' }), 'bancolombia.com.co')).toString().replace('original', `Compraste $${monto} en DROGAS LA 80 con tu T.Deb *1234`))
      const sello = await sealMessage(roto, { signingDomain: sella, selector: 'kiri', privateKey: pem, authResults: `mx.${sella}; ${veredicto}`, cv: 'none' })
      return procesarCorreo({ crudo: Buffer.concat([sello, roto]), resolver })
    }
    const okArc = await redirigido('microsoft.com', 'dkim=pass header.d=bancolombia.com.co', '31.000')
    check('Redirigido con la firma rota: vale si Microsoft certifica la del banco', okArc.resultado === 'creado', okArc)
    check('…no vale si Microsoft dijo que la firma falló', (await redirigido('microsoft.com', 'dkim=fail header.d=bancolombia.com.co', '32.000')).resultado === 'firma_no_valida')
    check('…ni si lo certifica un desconocido', (await redirigido('estafa.com', 'dkim=pass header.d=bancolombia.com.co', '33.000')).resultado === 'firma_no_valida')
    await prisma.movimientoBanco.deleteMany({ where: { userId: u.id, comercio: { contains: 'DROGAS' } } })

    // Registrar: el gasto lo crea la app; aquí se valida que sea suyo
    const gasto = await prisma.impulseExpense.create({ data: { userId: u.id, nombre: 'EXITO CALLE 80', monto: 45000, periodo: '2026-12-1' } })
    await prisma.movimientoBanco.update({ where: { id: r1.movimientoId! }, data: { estado: 'registrado', registroId: gasto.id } })
    check('Registrado ya no sale en pendientes', (await prisma.movimientoBanco.count({ where: { userId: u.id, estado: 'pendiente' } })) === 2)

    // ─── Qué es cada gasto: nombre, categoría y hormiga ───
    delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_GENAI_API_KEY // sin IA: que baste la lista
    const comida = await prisma.budgetCategory.create({ data: { userId: u.id, nombre: 'Alimentación', tipo: 'gasto' } })
    const moto = await prisma.budgetCategory.create({ data: { userId: u.id, nombre: 'Moto', tipo: 'gasto' } })
    let k = 0
    const llega = async (txt: string) => {
      const r = await procesarCorreo({ crudo: await firmado(correo({ de: 'alertasynotificaciones@bancolombia.com.co', para, asunto: 'Alerta', texto: txt, fecha: `Tue, 08 Dec 2026 16:${10 + k++}:00 -0500` }), 'bancolombia.com.co'), resolver })
      return prisma.movimientoBanco.findUnique({ where: { id: r.movimientoId ?? '' } })
    }
    const frisby = await llega('Bancolombia: Compraste COP25.000,00 en FRISBY CC UNICO con tu T.Deb *1234')
    check('Frisby → restaurante, Alimentación, hormiga', frisby?.nombreSugerido === 'Frisby CC Unico' && frisby.rubro === 'restaurante' && frisby.budgetCategoryId === comida.id && frisby.esHormiga === true, frisby)
    const eds = await llega('Bancolombia: Compraste COP18.000,00 en EDS EL PRADO con tu T.Deb *1234')
    check('Bomba de gasolina → "Gasolina…", su categoría Moto, no es hormiga', eds?.nombreSugerido === 'Gasolina EDS el Prado' && eds.budgetCategoryId === moto.id && eds.esHormiga === false, eds)
    const raro = await llega('Bancolombia: Compraste COP70.000,00 en ZXQ INVERSIONES con tu T.Deb *1234')
    check('Uno que no conoce: deja el nombre del comercio, sin inventar categoría', raro?.nombreSugerido === 'Zxq Inversiones' && raro.rubro === null && raro.budgetCategoryId === null, raro)
    const editado = await prisma.impulseExpense.create({ data: { userId: u.id, nombre: 'Repuestos de la moto', monto: 70000, periodo: '2026-12-1', budgetCategoryId: moto.id, esHormiga: false } })
    await prisma.movimientoBanco.update({ where: { id: raro!.id }, data: { estado: 'registrado', registroId: editado.id, resueltoEn: new Date() } })
    const otraVez = await llega('Bancolombia: Compraste COP32.000,00 en ZXQ INVERSIONES con tu T.Deb *1234')
    check('Lo que el usuario le puso la vez pasada se repite solo', otraVez?.nombreSugerido === 'Repuestos de la moto' && otraVez.budgetCategoryId === moto.id && otraVez.esHormiga === false, otraVez)
    const viejo = await prisma.movimientoBanco.create({ data: { userId: u.id, tipo: 'gasto', monto: 20000, comercio: 'Gasto', banco: 'Davivienda', fecha: new Date(), lectura: 'patron', huella: 'vieja-1', textoOriginal: 'Fecha: 2026/12/20 Hora: 12:30 Valor Transacción: $20,000 Clase de Movimiento: Compra. Lugar de Transacción: BOMBA TERPEL CIRCUNVALAR' } })
    await clasificarPendientes(u.id)
    const releido = await prisma.movimientoBanco.findUnique({ where: { id: viejo.id } })
    check('Los que ya estaban como "Gasto" se leen otra vez', releido?.nombreSugerido === 'Gasolina Bomba Terpel Circunvalar' && releido.budgetCategoryId === moto.id && releido.clasificado, releido)

    // Dirección nueva: la vieja deja de recibir
    await cambiarDireccion(u.id)
    check('Con dirección nueva, la vieja ya no recibe', (await procesarCorreo({ crudo: bueno, resolver })).resultado === 'usuario_desconocido')
  } finally {
    await prisma.user.delete({ where: { id: u.id } }).catch(() => {})
    await prisma.$disconnect()
  }
  console.log(`\n${pasaron}/${pasaron + fallaron} pasaron`)
  if (fallaron) process.exit(1)
}
main().catch(e => { console.error(e); process.exit(1) })
