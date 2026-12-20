import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  screen,
  shell,
  systemPreferences,
  Tray,
} from 'electron'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FloatingBar, beside, type BarRequest } from './floating'
import { download, releases, type Download } from './releases'
import { install } from './install'
import { normalizeShortcut } from '../shortcuts'
import { Shortcuts } from './shortcuts'
import { Store } from './store'
import { Platform, macPrivacyPane } from './platform'
import { adapters, choose, Generation, preference, ollamaAdapter } from './providers'
import {
  type Capture,
  type Settings,
  type Request,
  defaultAction,
  glossary,
  customActions,
  instruction,
  profiles,
} from '../shared'

const mac = process.platform === 'darwin'
const file = join(__dirname, 'index.html')
const platform = new Platform(app.isPackaged ? process.resourcesPath : __dirname)
const generation = new Generation()
let floating: FloatingBar | undefined
let store: Store, win: BrowserWindow, tray: Tray
let busy = false,
  quitting = false,
  epoch = 0,
  connecting = false
const test = !app.isPackaged && process.env.QEA_TEST_DIR
const testBar = !!test && process.env.QEA_TEST_BAR === '1'
if (test) {
  app.setPath('userData', test)
  adapters.ollama = ollamaAdapter('http://127.0.0.1:' + Number(process.env.QEA_TEST_PORT))
  if (testBar) {
    const replacements: string[] = []
    Object.assign(globalThis, { instantReplace, replacements, platform, reviewInstant })
    platform.replace = async (target, text, instant) => {
      if (target === 'test-target' && instant) replacements.push(text)
    }
    platform.capture = async (guard) => {
      // Simulate an asynchronous desktop capture without touching the user's apps.
      await new Promise((resolve) => setTimeout(resolve, 100))
      return {
        text: guard ? 'Synthetic toolbar draft' : 'First line\nSecond line',
        source: 'Microsoft Teams',
        target: 'test-target',
      }
    }
  }
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win) void open()
  })
  app.on('before-quit', () => {
    quitting = true
    checking?.abort()
    floating?.destroy()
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
// A single account check may overlap only the capture that started it.
let preflight: { key: string; started: number; check: ReturnType<Store['connection']> } | undefined
let preparing: AbortController | undefined
function startAccountCheck(key: string) {
  if (!key || !store.hasClaudeModel(key)) return
  const check = store.connection('claude', AbortSignal.timeout(12000))
  void check.catch(() => {}) // Capture can fail or be cancelled before the check is consumed.
  preflight = { key, started: performance.now(), check }
  return epoch
}
function stop() {
  preflight = undefined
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
async function open(
  mode: 'manual' | 'capture' | 'settings' | 'review' = 'manual',
  ready = false,
  request?: BarRequest
) {
  if (busy) return
  floating?.hide()
  if (win.isMinimized() && mode !== 'capture') win.restore()
  if (win.isVisible() && !ready) {
    if (mode === 'settings') win.webContents.send('settings')
    if (mode === 'capture' && (mac || !win.isFocused())) win.webContents.send('shortcut')
    else {
      win.focus()
      if (mode !== 'settings') win.webContents.send('focus-original')
    }
    return
  }
  busy = true
  const start = performance.now()
  function positionEditor() {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const [w, h] = win.getSize()
    if (request) win.setBounds(beside(request.anchor, w, h))
    else
      win.setPosition(Math.round(area.x + (area.width - w) / 2), Math.round(area.y + (area.height - h) / 2))
  }
  const data: Capture = (mode === 'review' && recovery) || {
    text: '',
    source: 'Manual input',
    settings: mode === 'settings',
  }
  forgetRecovery()
  if (mode === 'capture') {
    stop()
    // On macOS even an inactive window under the pointer can be raised
    // while Teams is handling Copy. Keep it in place until capture ends.
    win.webContents.send('capturing')
    if (!mac) {
      positionEditor()
      if (!test && !win.isVisible()) win.showInactive()
      data.visibleMs = Math.round(performance.now() - start)
    }
    const key = request?.choice.key ?? (store.settings.auto ? store.settings.defaultKey : '')
    data.checkId = startAccountCheck(key)
    const captureStart = performance.now()
    try {
      const captured = await platform.capture(request?.anchor.id)
      Object.assign(data, captured)
      if (request) data.choice = request.choice
    } catch (e) {
      platform.clear()
      preflight = undefined
      data.notice = (e as Error).message
    }
    data.captureMs = Math.round(performance.now() - captureStart)
  }
  if (mac || mode !== 'capture') positionEditor()
  if (mac && mode === 'capture') data.visibleMs = Math.round(performance.now() - start)
  win.webContents.send('open', data)
  if (!test) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  busy = false
}
const shortcuts = new Shortcuts(
  mac,
  test ? { register: () => true, unregister: () => {} } : globalShortcut,
  () => void open('capture'),
  () => void instantReplace()
)
let instantPhase: 'idle' | 'capturing' | 'translating' | 'pasting' | 'cancelled' = 'idle'
// A failed paste must never be retried against an old destination. Keep only
// the text in memory until the next action, or at most two minutes.
let recovery: Capture | undefined
let expiry: NodeJS.Timeout | undefined
function forgetRecovery() {
  if (!recovery) return
  clearTimeout(expiry)
  recovery = undefined
  updateTray()
}
async function reviewInstant(id = expiry) {
  if (!recovery || id !== expiry || busy || quitting || win.isVisible()) return
  await open('review')
}
function instantError(error: unknown, text: string, result: string) {
  const reason = error instanceof Error ? error.message : ''
  let body: string
  if (instantPhase === 'pasting') {
    const notice = /focus/i.test(reason)
      ? 'Teams lost focus.'
      : /selection|draft changed/i.test(reason)
        ? 'Could not verify the Teams selection.'
        : 'Could not verify the paste.'
    recovery = {
      source: 'Microsoft Teams',
      text,
      recoveredResult: result,
      notice: notice + ' Check the draft before pasting manually.',
    }
    expiry = setTimeout(forgetRecovery, 120000)
    updateTray()
    body = notice + ' Open the translation from the tray menu within 2 minutes.'
  } else if (instantPhase === 'translating') {
    body = 'Translation failed. Check your default model, sign-in and usage limits.'
  } else if (/accessibility|selection access/i.test(reason)) {
    body = 'Check Settings → Selection access, then try again.'
  } else {
    body = 'Could not read an editable Teams draft. Select the text and try again.'
  }
  if (test || !Notification.isSupported()) return
  const notification = new Notification({ title: 'Quick English', body })
  const id = expiry
  if (recovery) notification.on('click', () => void reviewInstant(id))
  notification.show()
}
async function instantReplace() {
  if (instantPhase === 'capturing' || instantPhase === 'translating') {
    instantPhase = 'cancelled'
    floating?.hide()
    stop()
    return
  }
  const key = store.settings.defaultKey
  if (!store.settings.instant || !key || busy || connecting || win.isVisible() || quitting) return
  forgetRecovery()
  busy = true
  instantPhase = 'capturing'
  const cancelled = () => quitting || instantPhase === 'cancelled'
  let text = '',
    result = '',
    unchanged = false
  try {
    floating?.showProgress('Reading')
    tray.setToolTip('Translating in Teams… Press the shortcut again to cancel.')
    const checkId = startAccountCheck(key)
    const captured = await platform.capture(undefined, true)
    if (cancelled()) return
    if (!captured.target) throw Error('No editable selection.')
    text = captured.text
    instantPhase = 'translating'
    const action = defaultAction(text, store.settings.detect)
    floating?.showProgress(action === 'Fix English' ? 'Editing' : 'Translating')
    result = await run({ id: 'instant', key, text, action, checkId }, true)
    if (cancelled()) return
    // Providers trim their responses. Keep spaces and line breaks at the
    // edges of the selection so adjacent words don't run together.
    result = text.replace(text.trim(), () => result)
    check(result)
    if (result === text) {
      await platform.discardTarget()
      if (!cancelled()) {
        unchanged = true
        floating?.showProgress('No changes')
      }
      return
    }
    instantPhase = 'pasting'
    floating?.showProgress('Replacing')
    await platform.replace(captured.target, result, true)
  } catch (error) {
    if (!cancelled()) instantError(error, text, result)
  } finally {
    preflight = undefined
    instantPhase = 'idle'
    busy = false
    if (!quitting) {
      tray.setToolTip('Quick English Assistant')
      if (!unchanged) {
        floating?.hide()
        platform.clear()
        platform.warm()
        floating?.wake()
      }
    }
  }
}
function check(text: string, max = 60000) {
  if (typeof text !== 'string' || !text.trim() || text.length > max)
    throw Error('Enter between 1 and ' + max + ' characters.')
}
async function save(s: Settings) {
  if (
    !Object.hasOwn(profiles, s.profile) ||
    typeof s.profile !== 'string' ||
    typeof s.shortcut !== 'string' ||
    s.shortcut.length > 60 ||
    typeof s.detect !== 'boolean' ||
    typeof s.instant !== 'boolean' ||
    typeof s.auto !== 'boolean' ||
    typeof s.floating !== 'boolean' ||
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
  glossary(s.dictionary, '')
  customActions(s.custom)
  const prev = store.settings
  const next = preference(
    {
      dictionary: s.dictionary,
      profile: s.profile,
      shortcut: normalizeShortcut(s.shortcut, mac),
      instantShortcut: normalizeShortcut(s.instantShortcut, mac),
      custom: s.custom,
      alias: s.alias,
      detect: s.detect,
      instant: s.instant,
      auto: s.auto,
      floating: s.floating,
      live: s.live,
      delay: s.delay,
      defaultKey: s.defaultKey,
      claude: s.claude,
      recent: [],
    },
    prev,
    (await store.catalog()).models
  )
  shortcuts.apply(next, () => store.save(next))
  if (prev.floating !== next.floating) updateTray()
}
async function run(r: Request, instant = false) {
  const early = r.checkId === epoch ? preflight : undefined
  stop()
  const version = epoch
  check(r.text, 20000)
  check(r.id, 90)
  const prompts = customActions(store.settings.custom)
  if (!Object.hasOwn(prompts, r.action)) throw Error('Unknown action.')
  const model = choose((await store.catalog(false, r.key === store.settings.defaultKey)).models, r.key)
  if (version !== epoch) throw Error('Cancelled.')
  const controller = (preparing = new AbortController())
  const c =
    early && early.key === r.key && model.provider === 'claude' && performance.now() - early.started < 2000
      ? await early.check
      : await store.connection(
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
    system: instruction(
      prompts[r.action],
      store.settings.profile,
      glossary(store.settings.dictionary, r.text)
    ),
    text: r.text,
    chunk: (delta) => {
      if (!instant && version === epoch) win.webContents.send('chunk', r.id, delta)
    },
  })
}
async function invoke(name: string, a: any, b: any) {
  if (name === 'catalog') return store.catalog(!!a, !!b)
  if ((!test && !win.isVisible()) || busy) throw Error('Window unavailable.')
  switch (name) {
    case 'updates':
      return updates(a, b)
    case 'close':
      return close()
    case 'focus':
      win.focus()
      return
    case 'capture':
      // On macOS the native helper checks the foreground process. Electron
      // can still report the previous key window during an app switch.
      if (mac || !win.isFocused()) return open('capture', true)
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
      // On Windows the helper requests the source window while its parent
      // still owns the foreground. Hiding first can activate an unrelated app.
      if (mac) win.hide()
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
    frame: mac,
    ...(mac
      ? {
          titleBarStyle: 'hidden' as const,
          trafficLightPosition: { x: 12, y: 11 },
          vibrancy: 'sidebar' as const,
          visualEffectState: 'active' as const,
        }
      : {}),
    alwaysOnTop: true,
    fullscreenable: false,
    backgroundColor: mac ? '#00000000' : '#f5f6fa',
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
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { label: 'Settings…', accelerator: 'Command+,', click: () => void open('settings') },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ])
    )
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
  updateTray()
  win.on('show', updateTray)
  win.on('hide', updateTray)
  if (!test || testBar) {
    floating = new FloatingBar({
      enabled: () => store.settings.floating && !quitting && !busy && !win.isVisible(),
      probe: async () =>
        testBar
          ? { id: 'test-field', x: 125, y: 330, width: 200, height: 20, corner: { x: 520, y: 510 } }
          : platform.probe(),
      catalog: () => store.catalog(),
      choose: (request) => void open('capture', true, request),
      settings: () => void open('settings'),
      test: testBar,
    })
    platform.onTeamsChange = (active) => floating?.foreground(active)
    win.on('hide', () => floating?.wake())
  }
  try {
    shortcuts.apply({ ...store.settings, instant: false })
  } catch {
    dialog.showErrorBox('Shortcut unavailable', 'Open Settings to choose a different global shortcut.')
  }
  if (store.settings.instant)
    try {
      shortcuts.apply(store.settings)
    } catch {
      store.save({ ...store.settings, instant: false })
      dialog.showErrorBox('Instant replacement disabled', 'Shortcut unavailable. Check Settings.')
    }
  await open()
  await floating?.start()
  if (app.isPackaged) {
    setTimeout(() => void checkUpdates(), 15000).unref()
    setInterval(() => void checkUpdates(), 6 * 60 * 60 * 1000).unref()
  }
}

let checking: AbortController | undefined,
  readyUpdate: Download | undefined,
  updateMessage = ''
async function checkUpdates() {
  const token = store.updateToken
  if (!token || checking || !app.isPackaged || quitting) return
  const current = (checking = new AbortController())
  updateMessage = 'Checking GitHub…'
  try {
    const result = await download(
      token,
      app.getVersion(),
      join(app.getPath('userData'), 'updates'),
      current.signal
    )
    if (current.signal.aborted) return
    const notify = result && readyUpdate?.tag !== result.tag
    readyUpdate = result
    updateMessage = result
      ? result.tag + ' ready. Close the editor and install from the tray menu.'
      : 'Up to date.'
    updateTray()
    if (notify && Notification.isSupported())
      new Notification({ title: 'Quick English update', body: updateMessage }).show()
  } catch {
    if (!current.signal.aborted)
      updateMessage = 'Update check failed. Check repository access and network or download from Releases.'
  } finally {
    if (current === checking) checking = undefined
  }
}
async function updates(op: string, token?: string) {
  if (op === 'releases') await shell.openExternal(releases)
  if (op === 'enable' || op === 'disable') {
    if (op === 'enable' && (typeof token !== 'string' || !/^github_pat_[A-Za-z0-9_]{20,255}$/.test(token)))
      throw Error('Use a fine-grained GitHub token with Contents read access.')
    store.updateToken = op === 'enable' ? token : undefined
    checking?.abort()
    checking = readyUpdate = undefined
    updateMessage = ''
    updateTray()
  }
  if (op === 'enable' || op === 'check') await checkUpdates()
  const enabled = !!store.updateToken
  return {
    enabled,
    message:
      'v' +
      app.getVersion() +
      ' · ' +
      (!app.isPackaged
        ? 'Development build'
        : updateMessage || (enabled ? 'Auto-download on' : 'Auto-download off')),
  }
}
async function installFromTray() {
  if (!readyUpdate || win.isVisible() || busy || quitting) return
  const update = readyUpdate
  busy = true
  floating?.hide()
  try {
    const { response } = await dialog.showMessageBox({
      message: 'Install Quick English ' + update.tag + '?',
      detail: 'Quick English will quit to apply the update.',
      buttons: ['Install', 'Later'],
      cancelId: 1,
    })
    if (response === 0) await install(update)
  } catch {
    dialog.showErrorBox(
      'Update failed',
      'Verify the app folder is writable or download the release manually.'
    )
  } finally {
    busy = false
    if (!quitting) floating?.wake()
  }
}
function updateTray() {
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Install ' + (readyUpdate?.tag || 'update') + '…',
        visible: !!readyUpdate,
        enabled: !win.isVisible(),
        click: () => void installFromTray(),
      },
      { label: 'Open editor', click: () => void open() },
      { label: 'Review translation…', visible: !!recovery, click: () => void reviewInstant() },
      { label: 'Settings…', click: () => void open('settings') },
      {
        type: 'checkbox',
        label: 'Floating toolbar in Teams',
        checked: store.settings.floating,
        enabled: !win.isVisible(),
        click: (item) => {
          try {
            if (busy) {
              item.checked = store.settings.floating
              return
            }
            store.save({ ...store.settings, floating: item.checked })
            if (!item.checked) {
              floating?.hide()
              platform.clear()
            }
            floating?.wake()
          } catch {
            item.checked = store.settings.floating
          }
        },
      },
      { type: 'separator' },
      { role: 'quit' },
    ])
  )
}
