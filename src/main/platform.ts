import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import type { Capture } from '../shared'

type Reply = { text?: string; replace?: boolean; source?: string; error?: string }
export class Platform {
  private process?: ChildProcessWithoutNullStreams
  private pending?: (r: Reply) => void
  private target?: string
  constructor(private root: string) {}
  private start() {
    const path = join(this.root, process.platform === 'darwin' ? 'bridge' : 'windows/Bridge.exe')
    const child = (this.process = spawn(path, [], { windowsHide: true }))
    const fail = () => {
      if (this.process !== child) return
      this.process = undefined
      this.target = undefined
      this.pending?.({ error: 'Desktop integration unavailable. Use manual copy and paste.' })
    }
    child.on('error', fail).on('exit', fail)
    child.stdin.on('error', fail)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.process !== child) return
      try {
        this.pending?.(JSON.parse(line))
      } catch {
        child.kill()
        fail()
      }
    })
    return child
  }
  private command(op: string, text?: string): Promise<Reply> {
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
      child.stdin.write(JSON.stringify({ op, text }) + '\n')
    })
  }
  async capture(): Promise<Capture> {
    this.clear()
    const reply = await this.command('capture')
    if (!reply.text?.trim() || reply.text.length > 20000)
      throw Error('Select between 1 and 20,000 characters.')
    if (reply.replace) this.target = randomUUID()
    return {
      text: reply.text,
      target: this.target,
      source: reply.source || 'Selection',
      notice: this.target ? '' : 'Use Copy for this selection.',
    }
  }
  async replace(id: string, text: string) {
    if (!this.target || id !== this.target) throw Error('Selection expired. Use Copy.')
    this.target = undefined
    try {
      await this.command('replace', text)
    } finally {
      this.clear()
    }
  }
  async permission() {
    await this.command('permission')
  }
  clear() {
    this.pending?.({ error: 'Cancelled.' })
    this.target = undefined
    this.process?.kill()
    this.process = undefined
  }
}
