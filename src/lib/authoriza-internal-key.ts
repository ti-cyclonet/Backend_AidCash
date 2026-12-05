/**
 * Identifica a este backend ante Authoriza en TODAS sus llamadas: agrega la
 * cabecera `x-internal-key` (INTERNAL_API_KEY) a cada petición `fetch` cuyo
 * destino es Authoriza. Authoriza exige sesión o esta clave en
 * sus rutas, así que no hace falta acordarse de ponerla en cada llamada.
 *
 * Solo se agrega para el origen de Authoriza (AUTHORIZA_API_URL,
 * AUTHORIZA_URL y los nombres internos de Docker): la clave nunca sale hacia
 * otros servicios. Si la petición ya trae la cabecera, no se toca.
 */
export const INTERNAL_KEY_HEADER = 'x-internal-key';
const INTERNAL_HOSTS = ['http://authoriza:3000', 'http://cyclonet-authoriza-api:3000'];

export function authorizaOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const urls = [env.AUTHORIZA_API_URL, env.AUTHORIZA_URL, ...INTERNAL_HOSTS];
  const origins = urls
    .filter((u): u is string => !!u)
    .map((u) => {
      try {
        return new URL(u).origin;
      } catch {
        return null;
      }
    })
    .filter((o): o is string => !!o);
  return [...new Set(origins)];
}

export function isAuthorizaUrl(url: string | undefined, origins: string[]): boolean {
  if (!url) return false;
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

function urlOf(input: unknown): string | undefined {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof (input as { url?: unknown }).url === 'string') return (input as { url: string }).url;
  return undefined;
}

let installed = false;

/** Se llama una vez al arrancar, antes de crear la app. */
export function installAuthorizaInternalKey(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env.INTERNAL_API_KEY;
  if (!key) {
    console.warn('[authoriza] INTERNAL_API_KEY no está configurada: las llamadas a Authoriza irán sin clave interna.');
    return false;
  }
  if (installed) return true;
  installed = true;
  const origins = authorizaOrigins(env);

  const originalFetch = globalThis.fetch;
  if (typeof originalFetch === 'function') {
    globalThis.fetch = ((input: any, init: any = {}) => {
      if (isAuthorizaUrl(urlOf(input), origins)) {
        const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
        if (!headers.has(INTERNAL_KEY_HEADER)) headers.set(INTERNAL_KEY_HEADER, key);
        init = { ...init, headers };
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  }

  return true;
}
