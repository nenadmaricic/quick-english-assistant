import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { join, dirname, basename, resolve } from 'node:path'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { digest, type Download } from './releases'

const run = promisify(execFile)
export async function install(update: Download) {
  if (!app.isPackaged || (await digest(update.path)) !== update.hash) throw Error('Invalid update.')
  if (process.platform === 'win32') {
    const child = spawn(update.path, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', () => resolve())
    })
    child.unref()
  } else {
    const current = resolve(process.execPath, '../../..')
    if (!current.endsWith('.app')) throw Error('Invalid installation.')
    const { stdout } = await run('/usr/bin/codesign', ['-d', '-r-', current])
    const requirement = stdout.match(/^designated => (.+)$/m)?.[1]
    if (!requirement || !/(certificate|anchor)/.test(requirement))
      throw Error('Stable signing identity required.')
    const staging = await mkdtemp(join(dirname(current), '.quick-english-'))
    const next = join(staging, 'Quick English Assistant.app')
    const backup = join(staging, basename(current) + '.previous')
    let preserve = false
    try {
      await run('/usr/bin/ditto', ['-x', '-k', update.path, staging])
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, next])
      await rename(current, backup)
      try {
        await rename(next, current)
      } catch (error) {
        preserve = true
        await rename(backup, current)
        preserve = false
        throw error
      }
      app.relaunch({ execPath: process.execPath, args: [] })
    } finally {
      if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }
  app.quit()
}
