import { createHash, verify } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { publicKey } from './update-key'

export const repo = 'nenadmaricic/quick-english-assistant'
export const releases = 'https://github.com/' + repo + '/releases'
const api = 'https://api.github.com/repos/' + repo + '/releases/'
export function newer(tag: string, installed: string) {
  const version = /^v(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/
  if (!version.test(tag) || !version.test('v' + installed)) return false
  const previous = installed.split('.').map(Number)
  for (const [i, n] of tag.slice(1).split('.').map(Number).entries()) {
    if (n !== previous[i]) return n > previous[i]
  }
  return false
}
export function packageName(tag: string, platform = process.platform) {
  if (platform !== 'darwin' && platform !== 'win32') throw Error('Unsupported platform.')
  return 'Quick-English-' + tag + (platform === 'darwin' ? '-mac-arm64.zip' : '-windows-x64.exe')
}
export function signedDigest(name: string, manifest: Buffer, signature: Buffer, key = publicKey) {
  if (!verify(null, manifest, key, signature)) throw Error('Invalid release signature.')
  for (const line of manifest.toString().split('\n')) {
    const [hash, file] = line.split('  ')
    if (file === name && /^[0-9a-f]{64}$/.test(hash)) return hash
  }
  throw Error('Missing checksum for this version.')
}
export async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
export type Download = { path: string; tag: string; hash: string }
type Asset = { id: number; name: string; size: number }
async function github(token: string, signal: AbortSignal, id?: number) {
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: id ? 'application/octet-stream' : 'application/vnd.github+json',
  }
  let res = await fetch(api + (id ? 'assets/' + id : 'latest'), { headers, signal, redirect: 'manual' })
  if (id && res.status === 302) {
    const location = new URL(res.headers.get('location') || '')
    if (location.protocol !== 'https:' || !location.hostname.endsWith('.githubusercontent.com'))
      throw Error('Unexpected release host.')
    res = await fetch(location, { signal, redirect: 'error' })
  }
  if (!res.ok || !res.body) throw Error('Unable to access private releases.')
  return res
}
export async function download(
  token: string,
  installed: string,
  dir: string,
  cancel: AbortSignal
): Promise<Download | undefined> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(300000)])
  const info = (await (await github(token, signal)).json()) as {
    tag_name: string
    assets: Asset[]
    draft: boolean
    prerelease: boolean
  }
  const tag = info.tag_name
  if (info.draft || info.prerelease || !newer(tag, installed)) return
  const name = packageName(tag)
  async function asset(file: string, max = 4096) {
    const data = info.assets.find((a) => a.name === file)
    if (!data || !Number.isSafeInteger(data.id) || data.id <= 0 || data.size <= 0 || data.size > max)
      throw Error('Missing or invalid asset.')
    return github(token, signal, data.id)
  }
  const small = async (file: string) => Buffer.from(await (await asset(file)).arrayBuffer())
  const hash = signedDigest(name, await small('SHA256SUMS'), await small('SHA256SUMS.sig'))
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, name),
    tmp = path + '.part'
  if ((await digest(path).catch(() => null)) !== hash) {
    const response = await asset(name, 512 * 1024 * 1024)
    await rm(tmp, { force: true })
    try {
      await pipeline(response.body!, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), { signal })
      if ((await digest(tmp)) !== hash) throw Error('Download checksum mismatch.')
      signal.throwIfAborted()
      await rename(tmp, path)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  return { tag, path, hash }
}
