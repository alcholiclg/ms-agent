import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export type Endpoint = { port: number; token: string }
export const header = 'x-ms-agent-desktop'

export function endpoint(value: unknown): Endpoint {
  const { port, token } = (value ?? {}) as Partial<Endpoint>
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Invalid service handshake')
  }
  return { port, token }
}

export function origin(port: number) {
  return 'http://127.0.0.1:' + port
}

export function authorize(req: IncomingMessage, token: string, apiToken: string) {
  const value = req.headers[header]
  const port = req.socket.localPort
  if (!port || req.headers.host !== '127.0.0.1:' + port ||
      (req.headers.origin && req.headers.origin !== origin(port)) ||
      typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(value))) return false

  // Keep both credentials off the renderer's cookie jar. React Router
  // propagates the request cookie to its API loaders via AsyncLocalStorage.
  delete req.headers[header]
  req.headers.cookie = [req.headers.cookie, 'msa_desktop=' + apiToken].filter(Boolean).join('; ')
  return true
}

export function childEnv() {
  // Do not pass shell tokens, npm auth or Python/Node injection variables to
  // either service. Use the SDK's encrypted provider settings.
  const allowed = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL',
    'TMPDIR', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SYSTEMROOT',
    'WINDIR', 'COMSPEC', 'PATHEXT', 'SYSTEMDRIVE', 'HOMEDRIVE', 'HOMEPATH',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'MS_AGENT_HOME']
  return Object.fromEntries(Object.entries(process.env).filter(
    ([key]) => allowed.includes(key.toUpperCase())
  )) as Record<string, string>
}
