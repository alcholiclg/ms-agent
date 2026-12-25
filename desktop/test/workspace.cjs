// Run from desktop/. A clean profile and SDK home are used on every run.
// Live tests only use providers explicitly selected in the test fixture.
const { _electron: electron } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-agent-desktop-'))
const home = path.join(temp, 'home')
const packaged = process.env.DESKTOP_EXECUTABLE
const live = process.env.DESKTOP_LIVE_MODELS
const userData = '--user-data-dir=' + path.join(temp, 'profile')

async function start(recover = false) {
  const password = require('node:crypto').randomUUID()
  const instance = await electron.launch({
    executablePath: packaged || require('electron'),
    args: packaged ? [userData] : [userData, '.'],
    env: { ...process.env, MS_AGENT_HOME: home, MS_AGENT_WEBUI_AUTH_ENABLED: String(recover),
           MS_AGENT_WEBUI_USERNAME: 'admin', MS_AGENT_WEBUI_PASSWORD: recover ? password : '' },
    timeout: 90000
  })
  // Keep tracebacks for the disposable, credential-free CI development run.
  if (process.env.CI && !packaged && !live) instance.process().stderr?.pipe(process.stderr)
  try {
    const page = await instance.firstWindow()
    page.setDefaultTimeout(25000)
    if (recover) {
      await page.waitForURL(/\/login\?/, { timeout: 120000 })
      await page.locator('#password').fill(password)
      await page.locator('button[type=submit]').click()
      await page.waitForURL(/\/recovery$/)
      for (const name of ['Restore default project', 'Back up and restore', 'Continue to WebUI']) {
        await page.getByRole('button', { name, exact: true }).click()
      }
      console.log('Sign-in, confirmed backup and recovery OK')
    }
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/, { timeout: 120000 })
    await page.locator('[contenteditable=true]:visible').first().waitFor()
    const origin = new URL(page.url()).origin
    assert.equal((await fetch(origin + '/api/projects')).status, 403)
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    assert.equal(await page.evaluate(() => document.cookie.includes('msa_desktop')), false)
    return { instance, page, origin }
  } catch (e) {
    await instance.close()
    throw e
  }
}

async function api(page, route, method = 'GET', body) {
  return page.evaluate(async ({ route, method, body }) => {
    const res = await fetch('/api/' + route, {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    if (!res.ok) throw Error(method + ' ' + route + ' ' + res.status)
    if (res.status !== 204) return (await res.json()).data
  }, { route, method, body })
}

async function exercise({ page, origin, instance }) {
  if (process.platform === 'darwin') {
    const { x, height } = await page.evaluate(() => {
      const area = navigator.windowControlsOverlay.getTitlebarAreaRect()
      return { x: area.x, height: area.height }
    })
    assert(x > 0 && height > 0, 'Expected native controls inside the content area')
    const collapse = page.getByRole('button', { name: /^(Collapse|收起)$/ })
    const expand = page.getByRole('button', { name: /^(Expand|展开)$/ })
    const toggle = await collapse.boundingBox()
    assert(toggle.x >= x && toggle.y >= 0 && toggle.y < height)
    await collapse.click()
    await expand.waitFor()
    assert((await expand.boundingBox()).y >= height)
    await expand.click()
    await collapse.waitFor()
    console.log('Native window controls clear both sidebar layouts')
  }
  for (const route of ['models', 'appearance', 'personalization', 'search',
                        'mcp-skills?tab=mcps', 'mcp-skills?tab=skills']) {
    const res = await page.goto(origin + '/settings/' + route)
    assert.equal(res.status(), 200)
    await page.locator('button:visible').first().waitFor()
    assert(!await page.getByText('Unexpected Application Error!').count())
    if (route === 'appearance') {
      await page.getByText('中文', { exact: true }).click()
      await page.getByText('深色主题', { exact: true }).click()
      await page.locator('html.dark').waitFor()
      await page.getByText('English', { exact: true }).click()
      await page.getByText('Dark theme', { exact: true }).waitFor()
    }
  }
  console.log('Settings pages OK')
  await api(page, 'profile', 'PUT', { description: 'Desktop test' })
  assert.equal((await api(page, 'profile')).description, 'Desktop test')
  const search = await api(page, 'search-settings')
  const providers = await api(page, 'search-settings/providers')
  assert(providers.some(item => item.id === search.provider))
  await api(page, 'search-settings', 'PUT', { enabled: !search.enabled })
  assert.equal((await api(page, 'search-settings')).enabled, !search.enabled)
  await api(page, 'search-settings', 'PUT', { enabled: search.enabled })
  await api(page, 'model-catalog')
  const provider = await api(page, 'providers', 'POST', {
    id: 'desktop-test', name: 'Local test', base_url: 'http://127.0.0.1:1/v1', protocol: 'openai'
  })
  const model = await api(page, 'models', 'POST', { provider_id: provider.id, name: 'example' })
  await api(page, 'models/' + model.id, 'PATCH', { display_name: 'Example' })
  await api(page, 'models/' + model.id, 'DELETE')
  await api(page, 'providers/' + provider.id, 'DELETE')
  const project = await api(page, 'projects', 'POST', {
    name: 'Desktop 工作区', memory_enabled: true, memory_backend: 'file'
  })
  const base = 'projects/' + project.id
  const files = base + '/workspace/files'
  for (const suffix of ['', '/new']) {
    await page.goto(origin + '/' + base + suffix)
    await page.getByText(project.name, { exact: true }).first().waitFor()
  }
  await api(page, base, 'PATCH', { description: 'Desktop exercise' })
  await api(page, files, 'POST', { path: 'notes.txt', content: 'hello' })
  const note = await api(page, files + '/notes.txt')
  await api(page, files + '/notes.txt', 'PUT', { content: '中文测试', expected_version: note.version })
  await assert.rejects(
    api(page, files + '/notes.txt', 'PUT', { content: 'stale', expected_version: note.version }),
    /409/
  )
  await api(page, files, 'POST', { path: 'nested/原始.txt', content: 'test' })
  await api(page, files + '/copy', 'POST', { src: 'nested', dst: 'tree' })
  assert.equal((await api(page, files + '/tree/原始.txt')).content, 'test')
  await api(page, files + '/tree', 'DELETE')
  await api(page, files + '/copy', 'POST', { src: 'notes.txt', dst: 'copy.txt' })
  await api(page, files + '/move', 'POST', { src: 'copy.txt', dst: 'renamed.txt' })
  await api(page, files + '/renamed.txt', 'DELETE')
  const saved = path.join(temp, 'workspace.zip')
  await instance.evaluate(({ BrowserWindow }, file) => {
    const { session } = BrowserWindow.getAllWindows()[0].webContents
    session.once('will-download', (_, item) => item.setSavePath(file))
  }, saved)
  await page.evaluate(async base => {
    const url = '/api/' + base + '/workspace/'
    const form = new FormData()
    form.append('file', new File(['附件'], 'upload.txt'))
    const upload = await fetch(url + 'files/upload', { method: 'POST', body: form })
    if (!upload.ok || (await (await fetch(url + 'raw/upload.txt')).text()) !== '附件') {
      throw Error('Upload or preview failed')
    }
    const archive = await (await fetch(url + 'archive')).blob()
    const link = document.createElement('a')
    link.href = URL.createObjectURL(archive)
    link.download = 'workspace.zip'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }, base)
  for (let i = 0; i < 100 && !fs.existsSync(saved); i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(fs.readFileSync(saved).readUInt32LE(), 0x04034b50)
  await api(page, base + '/memory/doc', 'PUT', { content: 'Desktop test' })
  assert.match((await api(page, base + '/memory/doc')).content, /Desktop test/)
  const scope = 'project:' + project.id
  const instruction = 'instructions?scope=' + encodeURIComponent(scope)
  const original = await api(page, instruction)
  await api(page, instruction, 'PUT', { content: 'Use plain text.', expected_content: original.content })
  const endpoint = [process.execPath, path.join(__dirname, 'mcp.cjs')]
    .map(file => JSON.stringify(file.replaceAll('\\', '/'))).join(' ')
  const server = await api(page, 'mcps', 'POST', {
    scope, name: 'fixture', transport: 'stdio', endpoint, enabled: true
  })
  const probe = await api(page, 'mcps/' + server.id + '/health')
  assert(probe.healthy && probe.level === 'connection', 'MCP initialization failed')
  await api(page, 'mcps/' + server.id + '/reconnect', 'POST')
  await api(page, 'mcps/' + server.id, 'DELETE')
  const skill = await api(page, 'skills', 'POST', {
    name: 'example', scope, kind: 'bundle',
    content: JSON.stringify({ format: 'webui.skill.bundle.v1', files: [
      { path: 'SKILL.md', content: '---\nname: example\ndescription: Test skill\n---\nTest.\n' }
    ] })
  })
  assert((await api(page, 'skills?scope=' + encodeURIComponent(scope))).some(s => s.id === skill.id))
  const created = await api(page, 'sessions', 'POST', { title: 'Desktop test', project_id: project.id })
  await api(page, 'sessions/' + created.id, 'PATCH', { title: 'Saved' })
  await page.goto(origin + '/' + base + '/sessions/' + created.id)
  await page.locator('[contenteditable=true]:visible').first().waitFor()
  console.log('Project, files, memory, instructions, MCP, skills and sessions OK')
  return { base, files, session: created.id }
}

async function submit(page, prompt) {
  const box = page.locator('[contenteditable=true]:visible').first()
  await box.click()
  await page.keyboard.insertText(prompt)
  await page.keyboard.press('Enter')
}

async function toolsAndStop(page, origin, state) {
  const proof = 'FILE' + Math.floor(10000 + Math.random() * 90000)
  await api(page, state.files, 'POST', { path: 'input.txt', content: proof })
  await api(page, state.base, 'PATCH', { permission_mode: 'ask' })
  const route = 'sessions/' + state.session
  const model = (await api(page, 'models'))[0]
  await api(page, route + '/model', 'PATCH', { model_id: model.id })
  await page.goto(origin + '/' + state.base + '/' + route)
  await page.getByText(model.name, { exact: true }).first().waitFor()
  const [receipt] = await Promise.all([
    page.waitForResponse(res => res.url() === origin + '/api/chat/inputs'),
    submit(page, 'Use only read_file to read input.txt, then write_file to copy its text ' +
      'to output.txt. Do not use shell. Then reply with only the text you copied.')
  ])
  assert(receipt.ok(), 'Tool request rejected: ' + receipt.status())
  const once = page.getByRole('button', { name: 'Run once', exact: true })
  await once.waitFor({ timeout: 90000 })
  await page.getByText(/output\.txt/).last().waitFor()
  await once.click()
  await page.getByText(proof, { exact: true }).last().waitFor({ timeout: 90000 })
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  await stop.waitFor({ state: 'hidden', timeout: 90000 })
  assert.equal((await api(page, state.files + '/output.txt')).content.trim(), proof)
  await api(page, route + '/context')
  await api(page, route + '/plan')
  await submit(page, 'Without tools, count from one to two hundred in words.')
  await stop.waitFor()
  const pending = page.waitForResponse(res => res.url() === origin + '/api/chat/interrupt')
  await stop.click()
  assert.equal((await (await pending).json()).data.stopped, true)
  await stop.waitFor({ state: 'hidden' })
  console.log('Live tool call, one-time approval, workspace write and stop OK')
}

async function chat(page, origin) {
  for (const model of await api(page, 'models')) {
    await api(page, 'agent-settings', 'PUT', { default_model_id: model.id })
    await page.goto(origin + '/')
    await page.getByText(model.name, { exact: true }).first().waitFor()
    const units = Math.floor(10000 + Math.random() * 90000)
    const reply = String(units + 51)
    const stream = page.waitForResponse(res => /\/api\/chat\/sessions\/[^/]+\/events/.test(res.url()), { timeout: 60000 })
    await submit(page, 'What is ' + units + ' plus 51? Please answer with just the unformatted integer.')
    const response = await stream
    assert.match(response.headers()['content-type'], /text\/event-stream/)
    await page.getByText(reply, { exact: true }).first().waitFor({ timeout: 90000 })
    await page.waitForURL(/\/sessions\//)
    const route = 'sessions/' + new URL(page.url()).pathname.split('/').pop()
    assert.equal((await api(page, route)).model_id, model.id)
    // SSE can render the final token before the SDK commits the message.
    // Require the completed reply in storage before exporting or forking it.
    let last
    for (let attempt = 0; attempt < 50; attempt++) {
      last = (await api(page, route + '/messages')).at(-1)
      if (last?.role === 'assistant' && last.content.trim() === reply && Number.isInteger(last.fork_after_seq)) break
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal(last.role, 'assistant')
    assert.equal(last.content.trim(), reply)
    assert(Number.isInteger(last.fork_after_seq))
    const exported = await page.evaluate(async ({ path, reply }) => {
      const result = await fetch('/api/' + path + '/export?format=markdown')
      return result.ok && (await result.text()).includes(reply)
    }, { path: route, reply })
    assert(exported)
    const fork = await api(page, route + '/fork', 'POST', {
      request_id: reply, after_seq: last.fork_after_seq
    })
    assert.notEqual(fork.id, route.split('/')[1])
    await page.reload()
    await page.getByText(reply, { exact: true }).first().waitFor()
    console.log('Verified live UI, SSE, history, export, fork:', model.provider_id, model.name)
  }
}

async function run() {
  if (live) {
    execFileSync(process.platform === 'win32' ? '../webui/backend/.venv/Scripts/python.exe'
      : '../webui/backend/.venv/bin/python', ['-I', 'test/seed.py', home],
      { env: { ...process.env, MS_AGENT_WEBUI_INSTALLED: '1' } })
  }
  let state
  const first = await start()
  try {
    state = await exercise(first)
    state.history = await api(first.page, 'sessions', 'POST', { title: 'Recover me' })
    if (live) {
      await chat(first.page, first.origin)
      await toolsAndStop(first.page, first.origin, state)
    }
  } finally {
    await first.instance.close()
  }
  await assert.rejects(fetch(first.origin + '/api/health'))
  // Simulate missing metadata only inside the disposable profile.
  fs.unlinkSync(path.join(home, 'projects/_default/.ms_agent/project.json'))
  const second = await start(true)
  try {
    await second.page.locator('html.dark').waitFor()
    assert.equal((await api(second.page, state.files + '/notes.txt')).content, '中文测试')
    assert.equal((await api(second.page, 'sessions/' + state.history.id)).title, 'Recover me')
    await api(second.page, state.base, 'DELETE')
    assert(!(await api(second.page, 'projects')).some(p => 'projects/' + p.id === state.base))
    await api(second.page, 'auth/logout', 'POST')
    assert.equal((await api(second.page, 'auth/status')).authenticated, false)
    console.log('Restart, persisted state and project cleanup OK')
  } finally {
    await second.instance.close()
  }
}

run().catch(e => { console.error(e); process.exitCode = 1 })
  .finally(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 }))
