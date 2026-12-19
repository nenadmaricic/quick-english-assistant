import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  systemPreferences,
  Tray,
} from 'electron'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Store } from './store'
import { Platform, macPrivacyPane } from './platform'
import { adapters, choose, Generation, preference, ollamaAdapter } from './providers'
import { type Capture, type Settings, type Request, customActions, instruction } from '../shared'

const mac = process.platform === 'darwin'
const file = join(__dirname, 'index.html')
const platform = new Platform(app.isPackaged ? process.resourcesPath : __dirname)
const generation = new Generation()
let store: Store, win: BrowserWindow, tray: Tray
let busy = false,
  quitting = false,
  epoch = 0,
  connecting = false
const test = !app.isPackaged && process.env.QEA_TEST_DIR
if (test) {
  app.setPath('userData', test)
  adapters.ollama = ollamaAdapter('http://127.0.0.1:' + Number(process.env.QEA_TEST_PORT))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win) void open()
  })
  app.on('before-quit', () => {
    quitting = true
    stop()
    store?.cancel()
    platform.clear()
    globalShortcut.unregisterAll()
  })
  app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(
        'Quick English Assistant',
        'Could not load settings or protected credentials. Check system access.'
      )
      app.quit()
    })
}
let preparing: AbortController | undefined
function stop() {
  preparing?.abort()
  preparing = undefined
  epoch++
  generation.stop()
}
function close() {
  if (busy) return
  stop()
  store.cancel()
  platform.clear()
  platform.warm()
  win.hide()
  win.webContents.send('open', { source: '', text: '' })
}
async function open(mode: 'manual' | 'capture' | 'settings' = 'manual', ready = false) {
  if (busy) return
  if (win.isVisible() && !ready) {
    if (mode === 'settings') win.webContents.send('settings')
    if (mode === 'capture' && !win.isFocused()) win.webContents.send('shortcut')
    else win.focus()
    return
  }
  busy = true
  const data: Capture = { text: '', source: 'Manual input', settings: mode === 'settings' }
  if (mode === 'capture') {
    stop()
    try {
      Object.assign(data, await platform.capture())
    } catch (e) {
      platform.clear()
      data.notice = (e as Error).message
    }
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const [w, h] = win.getSize()
  win.setPosition(Math.round(area.x + (area.width - w) / 2), Math.round(area.y + (area.height - h) / 2))
  win.webContents.send('open', data)
  if (!test) {
    win.show()
    win.focus()
  }
  busy = false
}
function bind(shortcut: string) {
  if (
    !/^(?:(?:Command|Control|Option|Alt|Shift)\+)+[A-Z0-9]$/i.test(shortcut) ||
    !/(Command|Control|Option|Alt)\+/i.test(shortcut)
  )
    throw Error('Use modifiers plus one letter or digit.')
  if (!test && !globalShortcut.register(shortcut, () => void open('capture')))
    throw Error('Shortcut taken. Choose a different combination.')
}
function check(text: string, max = 60000) {
  if (typeof text !== 'string' || !text.trim() || text.length > max)
    throw Error('Enter between 1 and ' + max + ' characters.')
}
async function save(s: Settings) {
  if (
    typeof s.shortcut !== 'string' ||
    s.shortcut.length > 60 ||
    typeof s.auto !== 'boolean' ||
    typeof s.live !== 'boolean' ||
    !Number.isInteger(s.delay) ||
    s.delay < 300 ||
    s.delay > 5000 ||
    typeof s.claude !== 'boolean' ||
    typeof s.custom !== 'string' ||
    s.custom.length > 12000 ||
    typeof s.defaultKey !== 'string' ||
    typeof s.alias !== 'string' ||
    !/^(?:[a-zA-Z0-9][a-zA-Z0-9._-]{0,119})?$/.test(s.alias)
  )
    throw Error('Check the model ID and settings.')
  customActions(s.custom)
  const prev = store.settings
  const next = preference(
    {
      shortcut: s.shortcut,
      custom: s.custom,
      alias: s.alias,
      auto: s.auto,
      live: s.live,
      delay: s.delay,
      defaultKey: s.defaultKey,
      claude: s.claude,
      recent: [],
    },
    prev,
    (await store.catalog()).models
  )
  const change = prev.shortcut !== next.shortcut
  if (change) bind(next.shortcut)
  try {
    store.save(next)
  } catch (e) {
    if (change) globalShortcut.unregister(next.shortcut)
    throw e
  }
  if (change) globalShortcut.unregister(prev.shortcut)
}
async function run(r: Request) {
  stop()
  const version = epoch
  check(r.text, 20000)
  check(r.id, 90)
  const prompts = customActions(store.settings.custom)
  if (!Object.hasOwn(prompts, r.action)) throw Error('Unknown action.')
  const model = choose((await store.catalog()).models, r.key)
  if (version !== epoch) throw Error('Cancelled.')
  const controller = (preparing = new AbortController())
  const c = await store.connection(
    model.provider,
    AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
  )
  if (c.account !== model.account || version !== epoch) throw Error('Cancelled. Check your model selection.')
  if (store.settings.recent[0] !== r.key)
    store.save({
      ...store.settings,
      recent: [r.key, ...store.settings.recent.filter((k) => k !== r.key)].slice(0, 4),
    })
  return generation.start(adapters[model.provider], c, {
    model,
    system: instruction(prompts[r.action]),
    text: r.text,
    chunk: (delta) => {
      if (version === epoch) win.webContents.send('chunk', r.id, delta)
    },
  })
}
async function invoke(name: string, a: any, b: any) {
  if (name === 'catalog') return store.catalog(!!a)
  if ((!test && !win.isVisible()) || busy) throw Error('Window unavailable.')
  switch (name) {
    case 'close':
      return close()
    case 'focus':
      win.focus()
      return
    case 'capture':
      if (!win.isFocused()) return open('capture', true)
      return
    case 'stop':
      return stop()
    case 'macAccess': {
      if (!mac || !['check', 'open', 'reveal'].includes(a)) throw Error('Invalid permission action.')
      const bundle = resolve(process.execPath, '../../..')
      const pane = macPrivacyPane(process.getSystemVersion())
      if (a !== 'check') {
        win.setAlwaysOnTop(false)
        try {
          if (a === 'reveal') shell.showItemInFolder(bundle)
          else await shell.openExternal(pane.url)
        } catch {
          win.setAlwaysOnTop(true)
          throw Error('Open System Settings → Privacy & Security → ' + pane.name + ' manually.')
        }
      }
      return {
        app: basename(bundle),
        pane: pane.name,
        hostTrusted: systemPreferences.isTrustedAccessibilityClient(false),
        trusted: await platform.permission(),
      }
    }
    case 'connect':
      if (a === 'cancelLogin' || a === 'usage') return store.connect(a)
      if (connecting) throw Error('Connection in progress.')
      stop()
      connecting = true
      try {
        return await store.connect(a, b)
      } finally {
        connecting = false
      }
    case 'save':
      return save(a)
    case 'run':
      if (connecting) throw Error('Connection in progress.')
      return run(a)
    case 'copy':
      check(a)
      clipboard.writeText(a)
      return
    case 'replace':
      check(b)
      stop()
      busy = true
      win.hide()
      try {
        await platform.replace(a, b)
      } catch (e) {
        if (!test) win.show()
        throw e
      } finally {
        busy = false
      }
      return close()
    default:
      throw Error('Unknown action.')
  }
}
async function start() {
  store = new Store()
  platform.warm()
  // Overlap provider discovery with creating the editor.
  void store.catalog().catch(() => {})
  app.dock?.hide()
  win = new BrowserWindow({
    width: 460,
    height: 320,
    minWidth: 390,
    minHeight: 260,
    show: false,
    frame: false,
    alwaysOnTop: true,
    fullscreenable: false,
    backgroundColor: '#f5f6fa',
    title: 'Quick English Assistant',
    webPreferences: {
      backgroundThrottling: !test,
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  })
  if (mac) {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.on('focus', () => {
      if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true)
    })
  }
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      close()
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  ipcMain.handle('assistant', async (event, name, a, b) => {
    if (event.sender !== win.webContents || event.senderFrame?.url !== pathToFileURL(file).href)
      return { error: 'Invalid caller.' }
    try {
      return { value: await invoke(name, a, b) }
    } catch (e) {
      const message =
        e instanceof Error && e.constructor === Error && !('code' in e)
          ? e.message
          : 'Request failed. Check provider and system access.'
      return { error: message }
    }
  })
  await win.loadFile(file)
  const icon = nativeImage.createFromPath(join(__dirname, mac ? 'trayTemplate.png' : 'tray.png'))
  icon.setTemplateImage(mac)
  tray = new Tray(icon)
  tray.setToolTip('Quick English Assistant')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open editor', click: () => void open() },
      { label: 'Settings…', click: () => void open('settings') },
      { type: 'separator' },
      { role: 'quit' },
    ])
  )
  try {
    bind(store.settings.shortcut)
  } catch {
    dialog.showErrorBox('Shortcut unavailable', 'Open Settings to choose a different global shortcut.')
  }
  await open()
}
