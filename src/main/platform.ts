import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import type { Anchor, Capture } from '../shared'

type Reply = {
  anchor?: Anchor
  text?: string
  replace?: boolean
  source?: string
  error?: string
  trusted?: boolean
  copied?: boolean
  whole?: boolean
}

export function macPrivacyPane(version: string) {
  const [major, minor = 0] = version.split('.').map(Number)
  const combined = major === 27 && minor < 3
  // Starting with 27.3 the old anchor can open a different permission.
  const split = major > 27 || (major === 27 && minor >= 3)
  return {
    name: combined ? 'Device Control and Data Access' : 'Accessibility',
    url: 'x-apple.systempreferences:com.apple.preference.security' + (split ? '' : '?Privacy_Accessibility'),
  }
}
export class Platform {
  onTeamsChange?: (active?: boolean) => void
  private process?: ChildProcessWithoutNullStreams
  private observing?: Promise<Anchor | undefined>
  private pending?: (r: Reply) => void
  private target?: string
  constructor(private root: string) {}
  private start() {
    const path = join(this.root, process.platform === 'darwin' ? 'bridge' : 'windows/Bridge.exe')
    const child = (this.process = spawn(path, [], { windowsHide: true }))
    const fail = () => {
      if (this.process !== child) return
      this.process = undefined
      this.onTeamsChange?.()
      this.target = undefined
      this.pending?.({ error: 'Desktop integration unavailable. Use manual copy and paste.' })
    }
    child.on('error', fail).on('exit', fail)
    child.stdin.on('error', fail)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.process !== child) return
      try {
        const message = JSON.parse(line)
        if (typeof message.teamsActive === 'boolean') this.onTeamsChange?.(message.teamsActive)
        else this.pending?.(message)
      } catch {
        child.kill()
        fail()
      }
    })
    return child
  }
  private command(op: string, text?: string, guard?: string, instant = false): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.pending) return reject(Error('Desktop integration is busy.'))
      const child = this.process ?? this.start()
      const timer = setTimeout(() => {
        this.pending?.({ error: 'Desktop integration timed out. Check the source and use Copy.' })
        this.clear()
      }, 5500)
      this.pending = (reply) => {
        clearTimeout(timer)
        this.pending = undefined
        if (reply.error) reject(Error(reply.error))
        else resolve(reply)
      }
      child.stdin.write(JSON.stringify({ op, text, guard, instant }) + '\n')
    })
  }
  warm() {
    if (!this.process) this.start()
  }
  async probe() {
    if (this.target || this.pending) return
    this.observing = this.command('probe').then(
      (reply) => reply.anchor,
      () => undefined
    )
    return this.observing
  }
  async capture(guard?: string, instant = false): Promise<Capture> {
    await this.observing
    this.target = undefined
    const reply = await this.command('capture', undefined, guard, instant)
    if (!reply.text || !/[^\s\u200b\ufeff]/u.test(reply.text))
      throw Error('No text captured. Click in your draft and press the shortcut again.')
    if (reply.text.length > 20000) throw Error('Select up to 20,000 characters.')
    if (reply.replace) this.target = randomUUID()
    return {
      text: reply.text,
      target: this.target,
      source: reply.source || 'Selection',
      notice: !this.target
        ? 'Use Copy for this selection.'
        : reply.whole
          ? 'Review the entire draft before replacing it.'
          : reply.copied
            ? 'Teams selection will be checked before pasting.'
            : '',
    }
  }
  async replace(id: string, text: string, instant = false) {
    if (!this.target || id !== this.target) throw Error('Selection expired. Use Copy.')
    this.target = undefined
    try {
      const child = this.process
      if (process.platform === 'win32' && !instant && child?.pid) {
        // Only a foreground-eligible process can grant this permission. Start
        // this short-lived child while Electron still owns the editor window.
        try {
          await promisify(execFile)(
            join(this.root, 'windows/Bridge.exe'),
            ['--allow-foreground', String(child.pid), String(process.pid)],
            { windowsHide: true, timeout: 2000 }
          )
        } catch {
          throw Error('Cannot restore focus. Use Copy.')
        }
        if (this.process !== child) throw Error('Selection expired. Use Copy.')
      }
      await this.command('replace', text, undefined, instant)
    } finally {
      this.clear()
    }
  }
  // Drop the native selection but keep foreground events for the brief status panel.
  async discardTarget() {
    if (!this.target) return
    this.target = undefined
    await this.command('clear')
  }
  async permission() {
    await this.observing
    // Recheck permissions on a fresh process unless a replacement is pending.
    if (!this.target && !this.pending) this.clear()
    const { trusted } = await this.command('permission')
    if (typeof trusted !== 'boolean') throw Error('Could not check macOS selection access.')
    return trusted
  }
  clear() {
    this.pending?.({ error: 'Cancelled.' })
    this.target = undefined
    this.process?.kill()
    this.process = undefined
    this.onTeamsChange?.()
  }
}
