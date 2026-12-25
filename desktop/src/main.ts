import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron'
import { join } from 'node:path'
import { header, origin } from './protocol'
import { Runtime } from './runtime'

const mac = process.platform === 'darwin'
const smoke = process.argv.includes('--smoke-test')
let window: BrowserWindow | undefined
let runtime: Runtime | undefined
let quitting = false
let stopped = false
let address = ''
let failed = false
let exitCode = 0

function show() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function failure(context: string) {
  if (failed || quitting) return
  failed = true
  exitCode = 1
  if (!smoke) {
    const zh = app.getLocale().startsWith('zh')
    const retry = dialog.showMessageBoxSync({
      type: 'error', title: 'MS-Agent',
      message: zh ? '工作区无法运行' : 'Workspace unavailable',
      detail: context,
      buttons: zh ? ['重新启动', '退出'] : ['Restart', 'Quit'],
      cancelId: 1
    }) === 0
    if (retry) app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {})
  }
  console.error('MS-Agent Desktop: ' + context)
  app.quit()
}

function menu() {
  const zh = app.getLocale().startsWith('zh')
  const go = (path: string) => {
    if (address && window) {
      show()
      void window.loadURL(address + path).catch(() => failure('Navigation'))
    }
  }
  const items: Electron.MenuItemConstructorOptions[] = []
  if (mac) items.push({ role: 'appMenu' })
  items.push({
    label: zh ? '文件' : 'File',
    submenu: [
      { label: zh ? '新对话' : 'New chat', accelerator: 'CmdOrCtrl+N', click: () => go('/') },
      { label: zh ? '模型设置' : 'Model settings', accelerator: 'CmdOrCtrl+,',
        click: () => go('/settings/models') },
      { type: 'separator' },
      { role: mac ? 'close' : 'quit' }
    ]
  }, { role: 'editMenu' }, {
    label: zh ? '视图' : 'View',
    submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' },
      { role: 'zoomOut' }, { role: 'togglefullscreen' }]
  }, { role: 'windowMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(items))
}

async function launch() {
  const isolated = session.fromPartition('persist:ms-agent', { cache: false })
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_web, _name, answer) => answer(false))
  isolated.setDevicePermissionHandler(() => false)
  await isolated.setProxy({ mode: 'direct' })
  if (quitting) return
  const win = window = new BrowserWindow({
    title: 'MS-Agent', width: 1320, height: 860, minWidth: 820, minHeight: 560,
    show: false, autoHideMenuBar: !mac,
    // Keep the native controls. The overlay exposes their actual footprint
    // to WebUI via CSS env(), including after a change in page zoom.
    ...(mac && {
      titleBarStyle: 'hidden', titleBarOverlay: true,
      trafficLightPosition: { x: 16, y: 18 }
    }),
    icon: join(__dirname, 'logo.png'),
    webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged
    }
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(({ url }) => {
    if (!URL.canParse(url)) return { action: 'deny' }
    const dest = new URL(url)
    if (dest.origin === address) void win.loadURL(url).catch(() => failure('Navigation'))
    else if (dest.protocol === 'https:' && !dest.username && !dest.password) {
      void shell.openExternal(dest.href).catch(() => console.error('Could not open link'))
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!URL.canParse(url) || new URL(url).origin !== address) event.preventDefault()
  })
  contents.on('render-process-gone', () => failure('Renderer'))
  win.on('close', event => {
    if (mac && !quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  menu()
  await win.loadFile(join(__dirname, '../loading.html'))
  if (quitting) return
  show()
  runtime = new Runtime(failure)
  const service = await runtime.start()
  if (quitting) return
  address = origin(service.port)

  // No preload, IPC bridge, URL parameter or cookie accessible to page JS.
  // Check the exact origin again after every redirect.
  isolated.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    callback({ cancel: url.origin !== address && !['blob:', 'data:'].includes(url.protocol) })
  })
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    if (new URL(details.url).origin !== address) return callback({})
    callback({ requestHeaders: { ...details.requestHeaders, [header]: service.token } })
  })
  await win.loadURL(address)
  if (smoke) {
    if (new URL(contents.getURL()).pathname === '/') await win.loadURL(address + '/settings/models')
    const ok = await contents.executeJavaScript(`
      (async () => document.styleSheets.length > 0 &&
        !!document.querySelector('button') && typeof require === 'undefined' &&
        (await (await fetch('/api/health')).json()).status === 'ok' &&
        (location.pathname === '/recovery' || location.pathname === '/login' ||
         (await (await fetch('/api/providers')).json()).data.length > 0))()
    `)
    if (!ok) throw new Error('Packaged smoke check failed')
    console.log('MS-Agent Desktop smoke passed')
    app.quit()
  }
}

app.setName('MS-Agent')
if (!app.requestSingleInstanceLock()) {
  app.exit(smoke ? 1 : 0)
} else {
  app.on('second-instance', show)
  app.on('activate', show)
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (stopped) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    window?.destroy()
    void Promise.resolve(runtime?.stop()).finally(() => {
      stopped = true
      app.releaseSingleInstanceLock()
      app.exit(exitCode)
    })
  })
  process.once('SIGTERM', () => app.quit())
  process.once('SIGINT', () => app.quit())
  void app.whenReady().then(launch).catch(error => {
    if (!app.isPackaged) console.error(error)
    failure('WebUI startup')
  })
}
