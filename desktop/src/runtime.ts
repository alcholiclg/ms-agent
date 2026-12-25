import { app, utilityProcess } from 'electron'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { childEnv, endpoint, header, origin, type Endpoint } from './protocol'

const dev = !app.isPackaged
const root = dev ? resolve(__dirname, '..') : join(process.resourcesPath, 'runtime')
const web = resolve(root, '../webui')
const frontend = dev ? join(web, 'frontend') : join(root, 'frontend')
const python = dev
  ? join(web, 'backend/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  : join(root, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3.12')

async function ready(service: Endpoint, signal: AbortSignal) {
  const url = origin(service.port)
  const get = async (path: string) => {
    const response = await fetch(url + path, {
      headers: { [header]: service.token }, redirect: 'error', signal
    })
    if (!response.ok) throw new Error('WebUI failed readiness check')
    return response
  }
  const health = await (await get('/api/health')).json()
  if (health.status !== 'ok') throw new Error('API unavailable')
  // Never forward credentials through redirects. Render the actual landing
  // page directly when WebUI requires sign-in or project recovery.
  const auth = await (await get('/api/auth/status')).json()
  const landing = auth.data.enabled ? '/login' : health.mode === 'recovery' ? '/recovery' : '/'
  const css = JSON.parse(readFileSync(join(frontend, 'build/client/antd/manifest.json'), 'utf8')).href
  if (!/^\/assets\/antd\.[\w-]+\.css$/.test(css) || !(await (await get(landing)).text()).includes(css)) {
    throw new Error('Invalid WebUI build')
  }
  const manifest = JSON.parse(readFileSync(join(frontend, 'build/webui-build.json'), 'utf8'))
  const hash = createHash('sha256').update(Buffer.from(await (await get(css)).arrayBuffer())).digest('hex')
  if (hash !== manifest.outputs['build/client' + css]) throw new Error('Invalid CSS')
}

export class Runtime {
  private controller = new AbortController()
  private shutdown: Array<() => Promise<void>> = []
  private stopping?: Promise<void>

  constructor(private failed: (label: string) => void) {}

  async start(): Promise<Endpoint> {
    const timeout = setTimeout(() => this.controller.abort(), 120_000)
    try {
      const backend = await this.handshake('API', done => {
        const env = childEnv()
        for (const key of ['MS_AGENT_WEBUI_AUTH_ENABLED', 'MS_AGENT_WEBUI_USERNAME',
                           'MS_AGENT_WEBUI_PASSWORD', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY',
                           'NO_PROXY', 'ALL_PROXY']) {
          if (process.env[key]) env[key] = process.env[key]!
        }
        const child = spawn(python, ['-I', '-B', '-X', 'utf8', join(root, 'backend.py')], {
          cwd: app.getPath('userData'), windowsHide: true, env,
          detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
        })
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
        child.stdin.on('error', () => {})
        child.stderr.on('data', data => { if (dev) process.stderr.write(data) })
        const lines = createInterface({ input: child.stdout })
        lines.on('line', line => {
          if (!line.startsWith('MS_AGENT_READY ')) return
          try { done(JSON.parse(line.slice('MS_AGENT_READY '.length))) }
          catch { this.controller.abort() }
        })
        this.shutdown.push(async () => {
          child.stdin.end()
          const kill = setTimeout(() => {
            if (!child.pid || child.exitCode !== null || child.signalCode) return
            if (process.platform === 'win32') {
              spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
                windowsHide: true, stdio: 'ignore'
              }).on('error', () => child.kill())
            } else {
              try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
            }
          }, 8000)
          await Promise.race([closed, delay(11000, undefined, { ref: false })])
          clearTimeout(kill)
        })
        child.once('error', () => this.exited('API'))
        child.once('exit', () => this.exited('API'))
      })
      const service = await this.handshake('SSR', done => {
        const child = utilityProcess.fork(join(__dirname, 'ssr.js'), [], {
          cwd: frontend, env: childEnv(), stdio: dev ? 'inherit' : 'ignore',
          serviceName: 'MS-Agent WebUI'
        })
        const closed = new Promise<void>(resolve => child.once('exit', () => {
          resolve()
          this.exited('SSR')
        }))
        this.shutdown.push(async () => {
          if (!child.pid) return
          child.postMessage('stop')
          const timeout = setTimeout(() => child.kill(), 2000)
          await Promise.race([closed, delay(4000, undefined, { ref: false })])
          clearTimeout(timeout)
        })
        child.once('message', done)
        child.postMessage(backend)
      })
      await ready(service, this.controller.signal)
      return service
    } finally {
      clearTimeout(timeout)
    }
  }

  private handshake(label: string, launch: (done: (value: unknown) => void) => void) {
    const { signal } = this.controller
    return new Promise<Endpoint>((resolve, reject) => {
      signal.throwIfAborted()
      const abort = () => reject(new Error(label + ' startup interrupted'))
      signal.addEventListener('abort', abort, { once: true })
      launch(value => {
        signal.removeEventListener('abort', abort)
        try { resolve(endpoint(value)) } catch (e) { reject(e) }
      })
    })
  }

  private exited(label: string) {
    if (this.controller.signal.aborted) return
    this.controller.abort()
    this.failed(label)
  }

  stop() {
    this.controller.abort()
    return this.stopping ??= Promise.all(this.shutdown.reverse().map(stop => stop())).then(() => {})
  }
}
