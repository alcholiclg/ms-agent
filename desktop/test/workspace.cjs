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

async function start() {
  const instance = await electron.launch({
    executablePath: packaged || require('electron'),
    args: packaged ? [userData] : [userData, '.'],
    env: { ...process.env, MS_AGENT_HOME: home },
    timeout: 90000
  })
  try {
    const page = await instance.firstWindow()
    page.setDefaultTimeout(25000)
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

async function exercise(page, origin) {
  for (const route of ['models', 'appearance', 'personalization', 'search',
                        'mcp-skills?tab=mcps', 'mcp-skills?tab=skills']) {
    const res = await page.goto(origin + '/settings/' + route)
    assert.equal(res.status(), 200)
    await page.locator('button:visible').first().waitFor()
    assert(!await page.getByText('Unexpected Application Error!').count())
  }
  console.log('Settings pages OK')
  await api(page, 'profile', 'PUT', { description: 'Desktop test' })
  assert.equal((await api(page, 'profile')).description, 'Desktop test')
  await api(page, 'search-settings')
  await api(page, 'search-settings/providers')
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
  await api(page, files + '/copy', 'POST', { src: 'notes.txt', dst: 'copy.txt' })
  await api(page, files + '/move', 'POST', { src: 'copy.txt', dst: 'renamed.txt' })
  await api(page, files + '/renamed.txt', 'DELETE')
  await page.evaluate(async base => {
    const url = '/api/' + base + '/workspace/'
    const form = new FormData()
    form.append('file', new File(['附件'], 'upload.txt'))
    const upload = await fetch(url + 'files/upload', { method: 'POST', body: form })
    if (!upload.ok || (await (await fetch(url + 'raw/upload.txt')).text()) !== '附件') {
      throw Error('Upload or preview failed')
    }
    const archive = new Uint8Array(await (await fetch(url + 'archive')).arrayBuffer())
    if (archive[0] !== 80 || archive[1] !== 75) throw Error('Expected a ZIP file')
  }, base)
  await api(page, base + '/memory/doc', 'PUT', { content: 'Desktop test' })
  assert.match((await api(page, base + '/memory/doc')).content, /Desktop test/)
  const scope = 'project:' + project.id
  const instruction = 'instructions?scope=' + encodeURIComponent(scope)
  const original = await api(page, instruction)
  await api(page, instruction, 'PUT', { content: 'Use plain text.', expected_content: original.content })
  const server = await api(page, 'mcps', 'POST', {
    scope, name: 'inactive', transport: 'stdio', endpoint: 'not-started', enabled: false
  })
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

async function chat(page, origin) {
  for (const model of await api(page, 'models')) {
    await api(page, 'agent-settings', 'PUT', { default_model_id: model.id })
    await page.goto(origin + '/')
    await page.getByText(model.name, { exact: true }).first().waitFor()
    const reply = 'CHECK' + Math.floor(10000 + Math.random() * 90000)
    const box = page.locator('[contenteditable=true]:visible').first()
    await box.click()
    await page.keyboard.insertText('Do not use tools. Reply with exactly ' + reply)
    const stream = page.waitForResponse(res => /\/api\/chat\/sessions\/[^/]+\/events/.test(res.url()), { timeout: 60000 })
    await page.keyboard.press('Enter')
    const response = await stream
    assert.match(response.headers()['content-type'], /text\/event-stream/)
    await page.getByText(reply, { exact: true }).first().waitFor({ timeout: 90000 })
    await page.waitForURL(/\/sessions\//)
    const route = 'sessions/' + new URL(page.url()).pathname.split('/').pop()
    assert.equal((await api(page, route)).model_id, model.id)
    const messages = await api(page, route + '/messages')
    const last = messages.at(-1)
    assert.equal(last.role, 'assistant')
    assert.equal(last.content.trim(), reply)
    const exported = await page.evaluate(async path => {
      const result = await fetch('/api/' + path + '/export?format=markdown')
      return result.ok && (await result.text()).includes('CHECK')
    }, route)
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
  let first = await start()
  try {
    state = await exercise(first.page, first.origin)
    if (live) await chat(first.page, first.origin)
  } finally {
    await first.instance.close()
  }
  await assert.rejects(fetch(first.origin + '/api/health'))
  const second = await start()
  try {
    assert.equal((await api(second.page, state.files + '/notes.txt')).content, '中文测试')
    assert.equal((await api(second.page, 'sessions/' + state.session)).title, 'Saved')
    await api(second.page, state.base, 'DELETE')
    assert(!(await api(second.page, 'projects')).some(p => 'projects/' + p.id === state.base))
    console.log('Restart, persisted state and project cleanup OK')
  } finally {
    await second.instance.close()
  }
}

run().catch(e => { console.error(e); process.exitCode = 1 })
  .finally(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 }))
