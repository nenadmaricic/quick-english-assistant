import { defaultInstantShortcut } from '../shortcuts'
import { app, safeStorage, shell } from 'electron'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { authorize, refreshSession, revoke, type Session } from './auth'
import { adapters, claudeIdentity, type Connection } from './providers'
import { type Provider, type Settings, type Catalog, labels, modelKey } from '../shared'

type Secrets = { github?: string; session?: Session; openai?: string; groq?: string }
const atomic = (path: string, data: Buffer | string) => {
  writeFileSync(path + '.tmp', data, { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
export class Store {
  private dir = app.getPath('userData')
  private path = join(this.dir, 'preferences.json')
  private secure = join(this.dir, 'credentials.bin')
  private host = 'urn:uuid:' + randomUUID()
  private secrets: Secrets = {}
  private refreshing?: Promise<Session>
  private login?: AbortController
  private revision = 0
  private cache?: Catalog
  private loading?: Promise<Catalog>
  private preferred?: Promise<Catalog>
  settings: Settings = {
    shortcut: process.platform === 'darwin' ? 'Command+Option+E' : 'Control+Shift+E',
    dictionary: '',
    profile: 'Natural',
    custom: '',
    defaultKey: '',
    floating: true,
    detect: true,
    instantShortcut: defaultInstantShortcut(process.platform === 'darwin'),
    instant: false,
    auto: false,
    recent: [],
    live: false,
    delay: 700,
    claude: false,
    alias: '',
  }
  constructor() {
    if (existsSync(this.path)) {
      const data = JSON.parse(readFileSync(this.path, 'utf8'))
      this.host = data.host
      this.settings = { ...this.settings, ...data.settings }
    } else this.save(this.settings)
    if (existsSync(this.secure))
      this.secrets = JSON.parse(safeStorage.decryptString(readFileSync(this.secure)))
  }
  save(settings: Settings) {
    if (settings.claude !== this.settings.claude || settings.alias !== this.settings.alias) this.invalidate()
    atomic(this.path, JSON.stringify({ host: this.host, settings }))
    this.settings = settings
  }
  private invalidate() {
    this.revision++
    this.cache = undefined
    this.preferred = undefined
    this.loading = undefined
  }
  private write(data: Secrets) {
    if (!safeStorage.isEncryptionAvailable()) throw Error('System credential storage unavailable.')
    atomic(this.secure, safeStorage.encryptString(JSON.stringify(data)))
    this.secrets = data
    this.invalidate()
  }
  get updateToken() {
    return this.secrets.github
  }
  set updateToken(token: string | undefined) {
    this.write({ ...this.secrets, github: token })
  }
  cancel() {
    this.login?.abort()
  }
  async connect(op: string, key?: string) {
    if (op === 'usage') {
      await shell.openExternal('https://chatgpt.com/settings/usage')
      return ''
    }
    if (op === 'cancelLogin') {
      this.cancel()
      return ''
    }
    if (this.login) throw Error('Finish the pending sign-in first.')
    if (op === 'openai' || op === 'groq') {
      if (typeof key !== 'string' || key.length > 1024 || /\s/.test(key)) throw Error('Invalid key.')
      this.write({ ...this.secrets, [op]: key || undefined })
      return key ? 'Key saved to system-protected storage.' : 'Key removed.'
    }
    await this.refreshing?.catch(() => {})
    const previous = this.secrets.session
    if (op === 'logout' && previous) {
      const ok = await revoke(previous)
      this.write({ ...this.secrets, session: { ...previous, access: '', refresh: '', expiry: 0 } })
      return ok ? 'Signed out.' : 'Signed out locally. Check the connection in ChatGPT Settings.'
    }
    if (op !== 'login' && op !== 'new') throw Error('Unknown connection.')
    if (op === 'new' && previous?.access) throw Error('Sign out before changing accounts.')
    const ctrl = (this.login = new AbortController())
    try {
      const session = await authorize({
        host: this.host,
        previous: op === 'new' ? undefined : previous,
        open: (u) => shell.openExternal(u),
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(180000)]),
      })
      ctrl.signal.throwIfAborted()
      this.write({ ...this.secrets, session })
      return 'Connected. Eligible requests use your ChatGPT plan. Manage usage in ChatGPT settings.'
    } finally {
      this.login = undefined
    }
  }
  async connection(p: Provider, signal: AbortSignal): Promise<Connection> {
    if (p === 'chatgpt') {
      let s = this.secrets.session
      if (!s?.access) throw Error('Continue with ChatGPT in Settings.')
      if (s.expiry < Date.now() + 90000) {
        this.refreshing ??= refreshSession(s)
          .then((session) => {
            if (this.secrets.session !== s) throw Error('Account changed.')
            this.write({ ...this.secrets, session })
            return session
          })
          .finally(() => {
            this.refreshing = undefined
          })
        s = await this.refreshing
      }
      return { account: s.client, token: s.access }
    }
    if (p === 'ollama') return { account: 'localhost' }
    if (p === 'claude') {
      if (!this.settings.claude) throw Error('Enable Claude Code in Settings.')
      return { account: await claudeIdentity(signal), alias: this.settings.alias }
    }
    const token = this.secrets[p]
    if (!token) throw Error('Add an API key in Settings.')
    return { token, account: createHash('sha256').update(token).digest('hex') }
  }
  hasClaudeModel(key: string) {
    return !!this.cache?.models.some((m) => m.provider === 'claude' && modelKey(m) === key)
  }
  catalog(refresh = false, early = false): Promise<Catalog> {
    if (this.cache && !refresh) return Promise.resolve({ ...this.cache, settings: this.settings })
    if (!this.loading) {
      // A slow unrelated provider must not hold up the selected model.
      let notify!: (catalog: Catalog) => void
      const preferred = new Promise<Catalog>((resolve) => {
        notify = resolve
      })
      const request = this.loadCatalog(notify).finally(() => {
        if (this.loading === request) {
          this.loading = undefined
          this.preferred = undefined
        }
      })
      this.loading = request
      this.preferred = Promise.race([request, preferred])
      void this.preferred.catch(() => {})
    }
    return early && this.preferred ? this.preferred : this.loading
  }
  private async loadCatalog(notify: (value: Catalog) => void): Promise<Catalog> {
    const revision = this.revision
    const s = this.secrets.session
    const result: Catalog = {
      settings: this.settings,
      models: [],
      issues: {},
      connected: !!s?.access,
      account: s?.email || '',
      keys: ['groq', 'openai'].filter((k) => this.secrets[k as 'openai' | 'groq']),
    }
    const lists = await Promise.all(
      (Object.keys(labels) as Provider[]).map(async (provider) => {
        try {
          const signal = AbortSignal.timeout(provider === 'ollama' ? 1500 : 12000)
          const c = await this.connection(provider, signal)
          const models = await adapters[provider].list(c, signal)
          if (!models.length) throw Error('No available models.')
          const ready = models.map((m) => ({ ...m, provider, account: c.account }))
          if (revision === this.revision && ready.some((m) => modelKey(m) === this.settings.defaultKey))
            notify({ ...result, settings: this.settings, models: ready, partial: true })
          return ready
        } catch (e) {
          result.issues[provider] =
            provider === 'ollama'
              ? 'Start Ollama with a local model.'
              : e instanceof Error && !(e instanceof SyntaxError)
                ? e.message
                : 'Check connection.'
          return []
        }
      })
    )
    result.models = lists.flat()
    if (revision !== this.revision) return this.catalog()
    result.settings = this.settings
    this.cache = result
    return result
  }
}
