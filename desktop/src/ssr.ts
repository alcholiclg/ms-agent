import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { authorize, endpoint, origin } from './protocol'

// Electron's Node utility process hosts the same SSR, static and streaming
// proxy entry as the website. There is no system Node dependency.
process.parentPort.once('message', async ({ data }) => {
  const api = endpoint(data)
  const token = randomBytes(32).toString('hex')
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'production',
    MS_AGENT_API_BASE_URL: origin(api.port),
    MS_AGENT_FRONTEND_API_BASE_URL: origin(api.port)
  })
  const entry = pathToFileURL(join(process.cwd(), 'server.js')).href
  const { startServer } = await import(entry)
  const server: Server = startServer((req: import('node:http').IncomingMessage) =>
    authorize(req, token, api.token))
  const close = () => {
    server.close(() => process.exit(0))
    server.closeAllConnections()
  }
  process.parentPort.once('message', close)
  process.once('SIGTERM', close)
  server.once('listening', () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing SSR address')
    process.parentPort.postMessage({ port: address.port, token })
  })
})
