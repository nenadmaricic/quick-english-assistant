import { execFileSync } from 'node:child_process'
import { sign } from 'node:crypto'
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { digest, packageName, repo, signedDigest } from '../src/main/releases'

function run(cmd: string, ...args: string[]) {
  execFileSync(cmd, args, { stdio: 'inherit' })
}
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const version = () => JSON.parse(readFileSync('package.json', 'utf8')).version as string
const api = 'https://api.github.com/repos/' + repo
function credentials() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  const data = execFileSync('git', ['credential', 'fill'], {
    encoding: 'utf8',
    input: 'protocol=https\nhost=github.com\npath=' + repo + '.git\n\n',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  const token = data.match(/^password=(.+)$/m)?.[1]
  if (!token) throw Error('No GitHub login available.')
  return token
}
async function main() {
  const bump = process.argv[2]
  const resume = bump === 'resume'
  if (!resume && !['patch', 'minor', 'major'].includes(bump))
    throw Error('Use npm run release -- patch, minor, major or resume.')
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw Error('Release on the Apple Silicon signing Mac.')
  if (git('status', '--porcelain') || git('branch', '--show-current') !== 'main')
    throw Error('Use a clean main branch.')
  const remote = git('remote', 'get-url', 'origin').replace(/\.git$/, '')
  if (!['https://github.com/' + repo, 'git@github.com:' + repo].includes(remote))
    throw Error('Unexpected remote.')
  const privateKey = readFileSync(join(homedir(), '.config', 'quick-english-release', 'update.pem'))
  const token = credentials()
  // Only the release API client needs this credential. Keep it out of the build and tests.
  delete process.env.GH_TOKEN
  async function request(path: string, method = 'GET', data?: object, upload?: string) {
    const response = await fetch((upload ? 'https://uploads.github.com/repos/' + repo : api) + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': upload ? 'application/octet-stream' : 'application/json',
      },
      redirect: 'error',
      body: upload ? readFileSync(upload) : JSON.stringify(data),
      signal: AbortSignal.timeout(600000),
    })
    if (!response.ok) throw Error('GitHub ' + method + ' ' + path + ' returned ' + response.status)
    return (await response.json()) as any
  }
  if (!(await request('')).private) throw Error('Expected private repository.')
  if (!resume) {
    run('git', 'fetch', 'origin', 'main', '--tags')
    run('git', 'merge-base', '--is-ancestor', 'origin/main', 'HEAD')
    run('npm', 'version', bump, '--no-git-tag-version', '--ignore-scripts')
  }
  const tag = 'v' + version(),
    dir = join('dist', 'releases', tag)
  const files = [packageName(tag, 'darwin'), packageName(tag, 'win32')]
  const sums = join(dir, 'SHA256SUMS')
  if (!resume) {
    if (git('tag', '--list', tag)) throw Error('Version already exists.')
    mkdirSync(dir, { recursive: true })
    for (const command of ['test', 'test:mac', 'smoke']) run('npm', 'run', command)
    const buildDir = join(dir, 'build')
    run(
      'electron-builder',
      '--publish',
      'never',
      '--mac',
      'dir',
      '--arm64',
      '--config.directories.output=' + buildDir
    )
    const app = join(buildDir, 'mac-arm64', 'Quick English Assistant.app')
    run('node', 'scripts/sign-mac.mjs', app)
    run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, join(dir, files[0]))
    run('node', 'scripts/build.mjs', 'win32')
    run(
      'electron-builder',
      '--publish',
      'never',
      '--win',
      'nsis',
      '--x64',
      '--config.directories.output=' + buildDir
    )
    copyFileSync(join(buildDir, 'Quick English Assistant Setup ' + version() + '.exe'), join(dir, files[1]))
    const bytes = Buffer.from(
      (await Promise.all(files.map(async (f) => (await digest(join(dir, f))) + '  ' + f + '\n'))).join('')
    )
    const sig = sign(null, bytes, privateKey)
    signedDigest(files[0], bytes, sig)
    writeFileSync(sums, bytes)
    writeFileSync(sums + '.sig', sig)
    run('git', 'add', 'package.json', 'package-lock.json')
    run('git', 'diff', '--cached', '--check')
    run('git', 'commit', '-m', 'Release ' + tag)
    run('git', 'tag', '-a', tag, '-m', 'Quick English ' + tag)
  }
  const sha = git('rev-parse', 'HEAD')
  if (git('rev-parse', tag + '^{commit}') !== sha) throw Error('Release tag must identify HEAD.')
  for (const f of files) {
    if ((await digest(join(dir, f))) !== signedDigest(f, readFileSync(sums), readFileSync(sums + '.sig')))
      throw Error('Asset changed.')
  }
  run('git', 'push', '--atomic', 'origin', 'main', 'refs/tags/' + tag)
  const existing = (await request('/releases?per_page=100')).find((r: any) => r.tag_name === tag)
  if (existing && !existing.draft) throw Error('Release already published.')
  const previous = git('tag', '--merged', 'HEAD~1', '--sort=-version:refname', '--list', 'v*').split('\n')[0]
  const notes = git('log', '--format=- %s', previous ? previous + '..HEAD~1' : 'HEAD~1')
  const body =
    'Download the Mac Apple Silicon ZIP or Windows x64 installer below. The Mac app is locally signed without notarization. Windows uses an unsigned installer. Verify downloads with SHA256SUMS.\n\n### Changes\n\n' +
    notes
  const draft =
    existing ||
    (await request('/releases', 'POST', {
      tag_name: tag,
      name: 'Quick English ' + tag,
      body,
      draft: true,
      target_commitish: sha,
    }))
  for (const f of [...files, 'SHA256SUMS', 'SHA256SUMS.sig']) {
    const path = join(dir, f)
    console.log('Verifying upload', f)
    const asset =
      draft.assets.find((a: any) => a.name === f) ||
      (await request(
        '/releases/' + draft.id + '/assets?name=' + encodeURIComponent(f),
        'POST',
        undefined,
        path
      ))
    if (asset.state !== 'uploaded' || asset.digest !== 'sha256:' + (await digest(path)))
      throw Error('GitHub checksum mismatch for ' + f)
  }
  const release = await request('/releases/' + draft.id, 'PATCH', { draft: false, make_latest: 'true' })
  console.log('Published', release.html_url)
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
