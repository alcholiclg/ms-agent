const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { authorize, childEnv, endpoint, header, origin } = require('../out/protocol.js')

const token = randomBytes(32).toString('hex')
const api = randomBytes(32).toString('hex')
const port = 49152

test('service discovery requires a valid local port and a 256-bit credential', () => {
  assert.deepEqual(endpoint({ port, token }), { port, token })
  for (const value of [null, {}, { port: -1, token }, { port: 65536, token },
                       { port: 1.2, token }, { port, token: 'x'.repeat(64) }]) {
    assert.throws(() => endpoint(value))
  }
})

function request(headers = {}) {
  return {
    socket: { localPort: port },
    headers: { host: '127.0.0.1:' + port, [header]: token, ...headers }
  }
}

test('reject missing, forged or cross-origin requests before proxying', () => {
  for (const extra of [{ host: 'localhost:' + port }, { origin: 'null' },
                       { origin: origin(port + 1) }, { [header]: undefined },
                       { [header]: api }, { [header]: [token] }]) {
    const req = request(extra)
    assert.equal(authorize(req, token, api), false)
    assert.equal(req.headers.cookie, undefined)
  }
})

test('preserve WebUI cookies and keep browser and API credentials separate', () => {
  const req = request({ origin: origin(port), cookie: 'lang=zh' })
  assert(authorize(req, token, api))
  assert.equal(req.headers[header], undefined)
  assert.equal(req.headers.cookie, 'lang=zh; msa_desktop=' + api)
})

test('developer credentials and runtime injection settings stay outside services', () => {
  const vars = ['OPENAI_API_KEY', 'NODE_OPTIONS', 'PYTHONPATH', 'GITHUB_TOKEN']
  for (const key of vars) process.env[key] = 'test'
  const env = childEnv()
  assert(!vars.some(key => key in env))
  assert(Object.keys(env).some(key => key.toUpperCase() === 'PATH'))
})
