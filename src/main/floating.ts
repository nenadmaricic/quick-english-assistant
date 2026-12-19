import { BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  type Anchor,
  type BarMenu,
  type BarChoice,
  type Catalog,
  customActions,
  labels,
  modelKey,
} from '../shared'
import { placement } from './placement'

export type BarRequest = { anchor: Anchor; choice: BarChoice }
type Options = {
  enabled: () => boolean
  probe: () => Promise<Anchor | undefined>
  catalog: () => Promise<Catalog>
  choose: (request: BarRequest) => void
  settings: () => void
  test: boolean
}
const mac = process.platform === 'darwin'
const page = join(__dirname, 'bar.html')
const compact = 34

export function beside(anchor: Anchor, w: number, h: number) {
  const point = { x: Math.round(anchor.x + anchor.width / 2), y: Math.round(anchor.y + anchor.height / 2) }
  return placement(anchor, screen.getDisplayNearestPoint(point).workArea, w, h)
}
function toDip(anchor: Anchor) {
  if (process.platform !== 'win32') return anchor
  const start = screen.screenToDipPoint({ x: Math.round(anchor.x), y: Math.round(anchor.y) })
  const end = screen.screenToDipPoint({
    x: Math.round(anchor.x + anchor.width),
    y: Math.round(anchor.y + anchor.height),
  })
  return { ...anchor, ...start, width: end.x - start.x, height: end.y - start.y }
}

export class FloatingBar {
  private bar: BrowserWindow
  private anchor?: Anchor
  private menu?: BarMenu
  private dismissed?: string
  private timer?: NodeJS.Timeout
  private cycle = 0
  private polling = false
  private inTeams?: boolean
  private loaded = false

  constructor(private options: Options) {
    const bar = (this.bar = new BrowserWindow({
      title: 'Quick English actions',
      width: compact,
      height: compact,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      alwaysOnTop: true,
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      ...(mac ? { type: 'panel' } : {}),
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      resizable: false,
      movable: false,
      webPreferences: {
        preload: join(__dirname, 'bar-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: options.test,
        spellcheck: false,
      },
    }))
    if (mac) bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    bar.setMenu(null)
    bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    bar.webContents.on('will-navigate', (e) => e.preventDefault())
    ipcMain.on('bar', (event, name: string, choice?: BarChoice) => {
      if (
        event.sender !== bar.webContents ||
        event.senderFrame?.url !== pathToFileURL(page).href ||
        !this.anchor ||
        !options.enabled()
      )
        return
      if (name === 'expand') void this.expand()
      if (name === 'collapse') this.collapse()
      if (name === 'dismiss') {
        this.dismissed = this.anchor.id
        this.hide()
      }
      if (name === 'settings') {
        this.hide()
        options.settings()
      }
      if (
        name === 'choose' &&
        choice &&
        this.menu?.actions.includes(choice.action) &&
        this.menu.models.some((m) => m.key === choice.key)
      ) {
        const anchor = this.anchor
        this.hide()
        options.choose({ anchor, choice })
      }
    })
  }
  async start() {
    await this.bar.loadFile(page)
    this.loaded = true
    this.wake()
  }
  foreground(active?: boolean) {
    this.inTeams = active
    if (active === false && this.anchor) this.hide()
    this.wake()
  }
  wake() {
    if (!this.loaded || this.polling || this.bar.isDestroyed()) return
    clearTimeout(this.timer)
    if (this.options.enabled()) this.timer = setTimeout(() => void this.poll(), 0)
  }
  destroy() {
    if (this.timer) clearTimeout(this.timer)
    if (!this.bar.isDestroyed()) this.bar.destroy()
  }
  hide() {
    this.cycle++
    this.menu = undefined
    this.anchor = undefined
    if (!this.bar.isDestroyed()) {
      this.bar.webContents.send('bar-state', false)
      if (this.bar.isVisible()) this.bar.hide()
    }
  }
  private position() {
    if (!this.anchor) return
    const next = this.menu
      ? beside(this.anchor, 232, 96 + 34 * Math.min(8, this.menu.actions.length))
      : beside(this.anchor, compact, compact)
    const old = this.bar.getBounds()
    if (old.x !== next.x || old.y !== next.y || old.width !== next.width || old.height !== next.height)
      this.bar.setBounds(next, false)
    if (!this.options.test && !this.bar.isVisible()) this.bar.showInactive()
  }
  private collapse() {
    this.cycle++
    this.menu = undefined
    this.bar.webContents.send('bar-state', null)
    this.position()
  }
  private async expand() {
    const cycle = ++this.cycle
    try {
      const cat = await this.options.catalog()
      if (this.cycle !== cycle || !this.anchor || !this.options.enabled()) return
      this.menu = {
        actions: Object.keys(customActions(cat.settings.custom)),
        models: cat.models.map((m) => ({ key: modelKey(m), label: m.label, provider: labels[m.provider] })),
        key: cat.settings.defaultKey,
      }
      this.position()
      this.bar.webContents.send('bar-state', this.menu)
    } catch {
      if (this.cycle === cycle) this.collapse()
    }
  }
  private async poll() {
    this.polling = true
    const cycle = this.cycle
    try {
      if (!this.options.enabled()) {
        if (this.anchor) this.hide()
        return
      }
      const raw = await this.options.probe()
      if (this.bar.isDestroyed() || cycle !== this.cycle || !this.options.enabled()) return
      if (this.inTeams === false && raw) this.inTeams = true
      if (!raw || ![raw.x, raw.y, raw.width, raw.height].every(Number.isFinite)) {
        if (this.anchor) this.hide()
        if (!raw) this.dismissed = undefined
        return
      }
      if (raw.id === this.dismissed) return
      this.dismissed = undefined
      const changed = this.anchor?.id !== raw.id
      this.anchor = toDip(raw)
      if (changed) this.collapse()
      else if (!this.menu) this.position()
    } catch {
      if (cycle === this.cycle) this.hide()
    } finally {
      this.polling = false
      // A slow fallback also recovers from missed notifications after sleep.
      if (!this.bar.isDestroyed() && this.options.enabled())
        this.timer = setTimeout(
          () => void this.poll(),
          this.inTeams === false ? 15000 : this.anchor ? 330 : 520
        )
    }
  }
}
