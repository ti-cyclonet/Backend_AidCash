/**
 * Movimientos del banco que llegan por correo (KIRI PRO, función openBanking).
 *
 *   GET  /api/movimientos-banco/estado      dirección, si ya llegan correos, enlace de Gmail
 *   POST /api/movimientos-banco/direccion   dirección nueva (la anterior deja de recibir)
 *   POST /api/movimientos-banco/gmail-listo ya aprobó el reenvío en Gmail
 *   POST /api/movimientos-banco/remitente   { correo, esMio } responde "¿este correo es tuyo?"
 *   GET  /api/movimientos-banco             los pendientes de confirmar
 *   POST /api/movimientos-banco/:id/registrado { gastoId | ingresoId | pagoId | abonoId }
 *   POST /api/movimientos-banco/:id/obligacion { tipo: deuda | fijo, obligacionId, … } fue el pago de una deuda o un gasto fijo
 *                                              { …, yaAnotado: true } ya había anotado ese pago: solo se enlaza
 *   POST /api/movimientos-banco/:id/abono   { clave, fecha? } lo mandó alguien que le debía: baja su deuda y entra a la billetera
 *                                           { yaAnotadoId } ya había anotado ese pago: solo se enlaza
 *   POST /api/movimientos-banco/:id/descartar
 *   POST /api/movimientos-banco/traspaso    { ids } fue entre sus cuentas: no es gasto ni ingreso
 *   POST /api/movimientos-banco/separar     { ids } no lo fue: no volver a proponerlo
 *
 * Cada pendiente trae lo que Kiri propone: si fue a crédito y a cuál de sus
 * créditos, si fue un avance o el pago de la tarjeta, y si parece la nómina
 * (lib/movimientos-correo/credito.ts). Se calcula al pedir la lista, así una
 * tarjeta que acaba de agregar ya sale sugerida.
 *
 * Al confirmar, la app crea el gasto o el ingreso con sus rutas de siempre
 * (alertas, misiones, tarjeta…) y luego lo marca aquí como registrado.
 */
import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { prisma } from '../config/database.js'
import { env } from '../config/env.js'
import { authMiddleware } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { requireFeature } from '../middleware/limit-enforcement.js'
import { asegurarDireccion, cambiarDireccion, clasificarPendientes, direccionDe } from '../lib/movimientos-correo/entrante.js'
import { categoriaNuevaPara } from '../lib/movimientos-correo/comercios.js'
import { contextoCredito, cuotasDe, elegirCredito, operacionDe, pareceNomina } from '../lib/movimientos-correo/credito.js'
import { avisoResuelto } from '../lib/movimientos-correo/aviso.js'
import { remitentesPorAprobar, responderRemitente, type UltimoCorreo } from '../lib/movimientos-correo/reenvio.js'
import { ErrorObligacion, pagarObligacion } from '../lib/movimientos-correo/obligacion.js'
import { fechaDelMovimiento, fechaParaGuardar } from '../lib/validacion.js'
import { ErrorAbono, abonarDesdeMovimiento, contextoPrestamos, elegirDeudor, enlazarAbono } from '../lib/movimientos-correo/prestamos.js'
import { registroVivo, traspasosPendientes } from '../lib/movimientos-correo/traspasos.js'
import type { MedioMovimiento, TipoMovimiento } from '../lib/movimientos-correo/leer.js'
import { BANCOS_CORREO } from '../lib/movimientos-correo/bancos.js'

const router = Router()
router.use(authMiddleware)
router.use(requireFeature('openBanking'))

router.get('/estado', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const codigo = await asegurarDireccion(userId)
    const [u, pendientes, porAprobar] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { correoMovimientosDesde: true, reenvioGmailUrl: true, correo: true, correoUltimo: true } }),
      prisma.movimientoBanco.count({ where: { userId, estado: 'pendiente' } }),
      remitentesPorAprobar(userId),
    ])
    const ultimo = u?.correoUltimo as unknown as UltimoCorreo | null
    res.json({
      // Sin el buzón de AWS montado los correos no llegarían: la app muestra "muy pronto"
      disponible: !!env.CORREO_ENTRANTE_TOKEN || env.NODE_ENV !== 'production',
      direccion: direccionDe(codigo),
      activo: !!u?.correoMovimientosDesde,
      desde: u?.correoMovimientosDesde ?? null,
      reenvioGmailUrl: u?.reenvioGmailUrl ?? null,
      pendientes,
      // Llegó algo desde un correo que no es el de su cuenta: ¿es suyo?
      porAprobar,
      // Lo último que llegó y no se pudo usar (una semana), para decirle qué corregir
      ultimoCorreo: ultimo && Date.now() - new Date(ultimo.cuando).getTime() < 7 * 864e5 ? ultimo : null,
      bancos: BANCOS_CORREO.map(b => b.nombre),
      // Para armar el filtro del correo con los dominios de sus bancos
      bancosDetalle: BANCOS_CORREO.map(b => ({ id: b.id, nombre: b.nombre, dominios: b.dominios })),
      // Con qué correo entra a Kiri: la guía elige Gmail u Outlook y explica el reenvío a mano
      correoCuenta: u?.correo ?? null,
    })
  } catch (e) {
    console.error('[MovimientosBanco:estado]', e)
    res.status(500).json({ error: 'No se pudo cargar tu dirección' })
  }
})

router.post('/direccion', async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ direccion: direccionDe(await cambiarDireccion(req.user!.userId)) })
  } catch (e) {
    console.error('[MovimientosBanco:direccion]', e)
    res.status(500).json({ error: 'No se pudo cambiar la dirección' })
  }
})

router.post('/gmail-listo', async (req: Request, res: Response): Promise<void> => {
  await prisma.user.update({ where: { id: req.user!.userId }, data: { reenvioGmailUrl: null } })
  res.json({ ok: true })
})

const remitenteSchema = z.object({ correo: z.string().trim().email().max(200), esMio: z.boolean() })

router.post('/remitente', validate(remitenteSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { correo, esMio } = req.body as z.infer<typeof remitenteSchema>
    if (!(await responderRemitente(req.user!.userId, correo, esMio))) { res.status(404).json({ error: 'No nos ha llegado nada de ese correo' }); return }
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:remitente]', e)
    res.status(500).json({ error: 'No se pudo guardar' })
  }
})

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    // Los que llegaron antes de saber identificar comercios se leen otra vez
    await clasificarPendientes(userId).catch(e => console.warn('[MovimientosBanco:clasificar]', (e as Error).message))
    const [lista, { creditos, aprendido }, perfil, traspasos, prestamos] = await Promise.all([prisma.movimientoBanco.findMany({
      where: { userId, estado: 'pendiente' }, orderBy: { fecha: 'desc' }, take: 100,
      select: { id: true, tipo: true, monto: true, comercio: true, banco: true, ultimos4: true, medio: true, fecha: true, budgetCategoryId: true, createdAt: true, nombreSugerido: true, rubro: true, esHormiga: true, textoOriginal: true },
    }), contextoCredito(userId), prisma.user.findUniqueOrThrow({
      where: { id: userId }, select: { tipoIngreso: true, frecuenciaIngreso: true, ingresoBase: true, ingresoQuincena1: true, ingresoQuincena2: true },
    }), traspasosPendientes(userId), contextoPrestamos(userId)])
    res.json({
      // Parejas salida → entrada que parecen una transferencia entre sus cuentas
      traspasos,
      // A quién le prestó y cuánto le debe cada uno (Me deben y Social)
      deudores: prestamos.deudores.map(({ clave, persona, origen, saldo }) => ({ clave, persona, origen, saldo })),
      movimientos: lista.map(({ textoOriginal, ...m }) => {
        const operacion = operacionDe({ tipo: m.tipo as TipoMovimiento, medio: m.medio as MedioMovimiento | null, comercio: m.comercio, banco: m.banco, texto: textoOriginal })
        const prestamo = elegirDeudor({ ...m, monto: Number(m.monto), texto: textoOriginal }, prestamos)
        return {
          ...m, monto: Number(m.monto),
          // Lo mandó alguien que le debe: se propone como pago de ese préstamo
          prestamo,
          operacion,
          cuotas: m.tipo === 'gasto' ? cuotasDe(textoOriginal) : null,
          creditoSugeridoId: m.tipo === 'gasto' ? elegirCredito({ ...m, operacion, texto: textoOriginal }, creditos, aprendido) : null,
          nomina: m.tipo === 'ingreso' && !prestamo ? pareceNomina(Number(m.monto), textoOriginal, perfil) : null,
          // Si no tiene una categoría donde encaje, la app le propone crearla
          categoriaNueva: m.tipo === 'gasto' && !m.budgetCategoryId ? categoriaNuevaPara(m.rubro) : null,
          // Lo que escribió el banco, para reconocer el gasto si el nombre no basta
          texto: textoOriginal.slice(0, 400),
        }
      }),
    })
  } catch (e) {
    console.error('[MovimientosBanco:lista]', e)
    res.status(500).json({ error: 'No se pudieron cargar tus movimientos' })
  }
})

const registradoSchema = z.object({ gastoId: z.string().uuid().optional(), ingresoId: z.string().uuid().optional(), pagoId: z.string().uuid().optional(), abonoId: z.string().uuid().optional() })
  .refine(b => [b.gastoId, b.ingresoId, b.pagoId, b.abonoId].filter(Boolean).length === 1, 'Manda gastoId, ingresoId, pagoId o abonoId')

router.post('/:id/registrado', validate(registradoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const mov = await prisma.movimientoBanco.findFirst({ where: { id: req.params.id as string, userId, estado: 'pendiente' } })
    if (!mov) { res.status(404).json({ error: 'Movimiento no encontrado' }); return }
    const { gastoId, ingresoId, pagoId, abonoId } = req.body as z.infer<typeof registradoSchema>
    const existe = gastoId
      ? await prisma.impulseExpense.count({ where: { id: gastoId, userId } })
      : pagoId ? await prisma.debtPayment.count({ where: { id: pagoId, debt: { userId } } })
      // Lo que le abonó a alguien que le prestó en Social
      : abonoId ? await prisma.loanPayment.count({ where: { id: abonoId, userId } })
      : await prisma.incomeRecord.count({ where: { id: ingresoId!, userId } })
    if (!existe) { res.status(400).json({ error: 'No encontramos ese registro' }); return }
    await prisma.movimientoBanco.update({ where: { id: mov.id }, data: { estado: 'registrado', registroId: gastoId ?? ingresoId ?? pagoId ?? abonoId, resueltoEn: new Date() } })
    await avisoResuelto(userId, [mov.id])
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:registrado]', e)
    res.status(500).json({ error: 'No se pudo marcar' })
  }
})

const obligacionSchema = z.object({
  tipo: z.enum(['deuda', 'fijo']),
  obligacionId: z.string().uuid(),
  // 'actual' | 'siguiente' (adelantar) | una cuota atrasada, ej. "2026-08"
  periodo: z.string().min(1).max(20).optional(),
  // "Con esto quedó pagada la cuota" (el recibo llegó por menos)
  cuotaCompleta: z.boolean().optional(),
  // Solo gasto fijo: null = de su plata; una tarjeta = se suma a ella
  tarjeta: z.object({ id: z.string().uuid(), cuotas: z.number().int().min(1).max(48) }).nullable().optional(),
  fecha: fechaDelMovimiento,
  yaAnotado: z.boolean().optional(),
})

router.post('/:id/obligacion', validate(obligacionSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId, id = req.params.id as string
    const { fecha, ...pedido } = req.body as z.infer<typeof obligacionSchema>
    const r = await pagarObligacion(userId, id, { ...pedido, fecha: fecha ? fechaParaGuardar(fecha) : undefined })
    await avisoResuelto(userId, [id])
    res.json({ ok: true, ...r })
  } catch (e) {
    if (e instanceof ErrorObligacion) { res.status(e.status).json({ error: e.message }); return }
    console.error('[MovimientosBanco:obligacion]', e)
    res.status(500).json({ error: 'No se pudo registrar el pago' })
  }
})

const abonoSchema = z.object({ clave: z.string().min(8).max(200).optional(), fecha: z.string().datetime().optional(), yaAnotadoId: z.string().uuid().optional() })
  .refine(b => !!b.clave !== !!b.yaAnotadoId, 'Manda clave o yaAnotadoId')

router.post('/:id/abono', validate(abonoSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId, id = req.params.id as string
    const { clave, fecha, yaAnotadoId } = req.body as z.infer<typeof abonoSchema>
    if (yaAnotadoId) {
      if (!(await enlazarAbono(userId, id, yaAnotadoId))) { res.status(404).json({ error: 'No encontramos ese registro' }); return }
      await avisoResuelto(userId, [id])
      res.json({ ok: true, abonado: 0, sobra: 0 }); return
    }
    const cuando = fecha ? new Date(fecha) : new Date()
    const r = await abonarDesdeMovimiento(userId, id, clave!, cuando > new Date() ? new Date() : cuando)
    await avisoResuelto(userId, [id])
    res.json({ ok: true, ...r })
  } catch (e) {
    if (e instanceof ErrorAbono) { res.status(e.status).json({ error: e.message }); return }
    console.error('[MovimientosBanco:abono]', e)
    res.status(500).json({ error: 'No se pudo registrar el pago' })
  }
})

const idsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(2) })

// Entre sus propias cuentas: quedan resueltos sin tocar billetera, gastos ni
// ingresos. Una mitad ya registrada solo entra si la app deshizo antes ese
// gasto o ingreso (así la plata vuelve por la ruta de siempre).
router.post('/traspaso', validate(idsSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId
    const ids = [...new Set((req.body as z.infer<typeof idsSchema>).ids)]
    const movs = await prisma.movimientoBanco.findMany({ where: { id: { in: ids }, userId, estado: { in: ['pendiente', 'registrado'] } } })
    if (movs.length !== ids.length || !movs.some(m => m.estado === 'pendiente')) { res.status(404).json({ error: 'Movimiento no encontrado' }); return }
    if (movs.length === 2 && movs[0].tipo === movs[1].tipo) { res.status(400).json({ error: 'Un traspaso tiene una salida y una entrada' }); return }
    for (const m of movs) if (m.estado === 'registrado' && await registroVivo(userId, m)) { res.status(409).json({ error: 'Ese movimiento ya está registrado: hay que deshacerlo primero' }); return }
    await prisma.$transaction(movs.map(m => prisma.movimientoBanco.update({
      where: { id: m.id }, data: { estado: 'traspaso', registroId: movs.find(x => x.id !== m.id)?.id ?? null, resueltoEn: new Date() },
    })))
    await avisoResuelto(userId, ids)
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:traspaso]', e)
    res.status(500).json({ error: 'No se pudo guardar' })
  }
})

router.post('/separar', validate(idsSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    await prisma.movimientoBanco.updateMany({ where: { id: { in: (req.body as z.infer<typeof idsSchema>).ids }, userId: req.user!.userId }, data: { noTraspaso: true } })
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:separar]', e)
    res.status(500).json({ error: 'No se pudo guardar' })
  }
})

router.post('/:id/descartar', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await prisma.movimientoBanco.updateMany({ where: { id: req.params.id as string, userId: req.user!.userId, estado: 'pendiente' }, data: { estado: 'descartado', resueltoEn: new Date() } })
    if (!r.count) { res.status(404).json({ error: 'Movimiento no encontrado' }); return }
    await avisoResuelto(req.user!.userId, [req.params.id as string])
    res.json({ ok: true })
  } catch (e) {
    console.error('[MovimientosBanco:descartar]', e)
    res.status(500).json({ error: 'No se pudo descartar' })
  }
})

export default router
