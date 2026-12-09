import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { prisma } from '../config/database.js'
import { exigirAcceso } from './acceso-plan.js'

export interface AuthPayload {
  userId: string
  correo: string
  // Campos de Authoriza (opcionales — presentes cuando el token viene de Authoriza)
  tenantId?: string
  rol?: string
  source?: 'kiri' | 'authoriza'
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload
    }
  }
}

/**
 * Estado de sesión por usuario, 15 s en memoria. Antes cada petición hacía esta
 * consulta: en la prueba de carga era la mitad de las consultas de los
 * endpoints simples. Quien bloquea una cuenta o revoca sesiones llama a
 * `olvidarSesion` y el cambio aplica al instante en esta instancia (en otras,
 * a más tardar en 15 s).
 */
const cacheSesion = new Map<string, { isActive: boolean; sessionsValidAfter: Date | null; hasta: number }>()
export function olvidarSesion(userId: string) { cacheSesion.delete(userId) }
async function estadoSesion(userId: string) {
  const c = cacheSesion.get(userId)
  if (c && c.hasta > Date.now()) return c
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, sessionsValidAfter: true } })
  if (!user) return null
  if (cacheSesion.size > 20000) cacheSesion.clear()
  const e = { ...user, hasta: Date.now() + 15_000 }
  cacheSesion.set(userId, e)
  return e
}

/**
 * Middleware de autenticación dual.
 * Intenta validar el token primero con el secret de Kiri (tokens locales),
 * y si falla, intenta con el secret de Authoriza (tokens del ecosistema Cyclonet).
 */
export async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token de autorización requerido' })
    return
  }

  const token = authHeader.split(' ')[1]

  // 1. Intentar con el secret propio de Kiri
  let kiriPayload: any = null
  try {
    kiriPayload = jwt.verify(token, env.JWT_SECRET)
  } catch {
    // Token no es de Kiri, intentar con Authoriza
  }

  if (kiriPayload) {
    const userId = kiriPayload.userId || kiriPayload.sub
    // El JWT dura días: sin esta consulta, un usuario bloqueado o con la
    // contraseña restablecida desde Authoriza seguía dentro hasta que venciera.
    try {
      const user = await estadoSesion(userId)
      if (!user || user.isActive === false) {
        res.status(401).json({ error: 'Tu sesión ya no es válida. Inicia sesión de nuevo.', code: 'SESSION_REVOKED' })
        return
      }
      // iat va en segundos: se compara contra el segundo de la revocación para
      // no rechazar el token que se emite en el mismo segundo tras el nuevo login.
      if (user.sessionsValidAfter && (kiriPayload.iat ?? 0) < Math.floor(user.sessionsValidAfter.getTime() / 1000)) {
        res.status(401).json({ error: 'Tu sesión ya no es válida. Inicia sesión de nuevo.', code: 'SESSION_REVOKED' })
        return
      }
    } catch (dbErr) {
      console.error('[Auth] Error verificando sesión:', (dbErr as Error).message)
      res.status(503).json({ error: 'No pudimos verificar tu sesión. Intenta de nuevo.' })
      return
    }

    req.user = {
      userId,
      correo: kiriPayload.correo || kiriPayload.email,
      source: 'kiri',
    }
    // Prueba vencida sin plan: solo Mi plan y Perfil (middleware/acceso-plan.ts)
    if (!(await exigirAcceso(req, res, userId))) return
    next()
    return
  }

  // 2. Intentar con el secret de Authoriza
  try {
    const payload = jwt.verify(token, env.AUTHORIZA_JWT_SECRET) as any

    // Gate por aplicación: un token de Authoriza solo habilita Kiri si su rol
    // pertenece a Kiri. Un token de otra app (InOut/Shotra/FactoNet) NO da acceso.
    const KIRI_ROLES = ['adminKiri', 'userKiri']
    if (payload.rol && !KIRI_ROLES.includes(payload.rol)) {
      res.status(403).json({
        error: 'Este token no tiene acceso a Kiri. Inicia sesión en Kiri.',
        code: 'WRONG_APP_TOKEN',
      })
      return
    }

    // tenantId = dueño del contrato (lo emite Authoriza). No usar contractId como
    // fallback (namespace distinto). Kiri scopea por userId igualmente.
    const tenantId = payload.tenantId || null
    req.user = {
      userId: payload.sub || payload.id,
      correo: payload.email || payload.username,
      tenantId,
      rol: payload.rol,
      source: 'authoriza',
    }
    if (!(await exigirAcceso(req, res, req.user.userId))) return
    next()
    return
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.status(401).json({ error: 'Token expirado', code: 'TOKEN_EXPIRED' })
      return
    }
    res.status(401).json({ error: 'Token inválido' })
  }
}
