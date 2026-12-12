/**
 * Entrada de correos: AWS SES recibe lo que llega a <codigo>@<dominio> y lo
 * entrega aquí por SNS (acción "SNS" de la regla de recepción, codificación
 * BASE64). Sin sesión: se protege con la clave CORREO_ENTRANTE_TOKEN en la URL
 * y, por correo, con la firma DKIM del banco (lib/movimientos-correo).
 *
 *   POST /api/correo-entrante/ses?token=…   ← suscripción HTTPS del tema SNS
 *   POST /api/correo-entrante/prueba        ← solo fuera de producción
 */
import express, { Router, Request, Response } from 'express'
import { timingSafeEqual } from 'crypto'
import { env } from '../config/env.js'
import { procesarCorreo } from '../lib/movimientos-correo/entrante.js'

const router = Router()
// SNS manda el JSON como text/plain
router.use(express.text({ type: '*/*', limit: '2mb' }))

const tokenValido = (t: unknown) => {
  if (!env.CORREO_ENTRANTE_TOKEN || typeof t !== 'string') return false
  const a = Buffer.from(t), b = Buffer.from(env.CORREO_ENTRANTE_TOKEN)
  return a.length === b.length && timingSafeEqual(a, b)
}

router.post('/ses', async (req: Request, res: Response): Promise<void> => {
  if (!tokenValido(req.query.token)) { res.status(403).json({ error: 'No autorizado' }); return }
  let sns: { Type?: string; SubscribeURL?: string; Message?: string }
  try { sns = JSON.parse(typeof req.body === 'string' ? req.body : JSON.stringify(req.body)) } catch { res.status(400).json({ error: 'JSON inválido' }); return }

  try {
    if (sns.Type === 'SubscriptionConfirmation' && sns.SubscribeURL) {
      // Solo se confirma contra SNS de AWS
      const url = new URL(sns.SubscribeURL)
      if (url.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)) await fetch(url)
      res.json({ ok: true }); return
    }
    if (sns.Type !== 'Notification' || !sns.Message) { res.json({ ok: true, ignorado: true }); return }

    const msg = JSON.parse(sns.Message) as { notificationType?: string; content?: string; receipt?: { recipients?: string[] }; mail?: { destination?: string[] } }
    if (msg.notificationType !== 'Received' || !msg.content) { res.json({ ok: true, ignorado: true }); return }
    // BASE64 (recomendado) o UTF-8, según la regla de SES
    const crudo = /^[A-Za-z0-9+/=\r\n]+$/.test(msg.content.slice(0, 200)) ? Buffer.from(msg.content, 'base64') : Buffer.from(msg.content)
    const r = await procesarCorreo({ crudo, destinatarios: msg.receipt?.recipients ?? msg.mail?.destination })
    if (r.resultado !== 'creado' && r.resultado !== 'duplicado') console.log(`[CorreoEntrante] ${r.resultado}`)
    res.json({ ok: true, resultado: r.resultado })
  } catch (e) {
    console.error('[CorreoEntrante]', e)
    // 200 igual: si SNS reintenta, el mismo correo con error volvería a fallar
    res.json({ ok: false })
  }
})

// Pruebas locales: { crudo, sinFirma? }
router.post('/prueba', async (req: Request, res: Response): Promise<void> => {
  if (env.NODE_ENV === 'production') { res.status(404).end(); return }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
    res.json(await procesarCorreo({ crudo: String(body.crudo ?? ''), sinFirma: !!body.sinFirma }))
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
})

export default router
