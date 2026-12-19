import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
const bundle = process.argv[2] || 'dist/mac-arm64/Quick English Assistant.app'
const releaseDir = join(homedir(), '.config', 'quick-english-release')
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' })
const identity = process.env.QEA_MAC_IDENTITY
function sign(id, options = []) {
  for (const item of [join(bundle, 'Contents/Resources/bridge'), bundle]) {
    run('codesign', '--force', ...(item === bundle ? ['--deep'] : []), ...options, '--sign', id, item)
    run('codesign', '--verify', '--deep', '--strict', item)
    const requirement = run('codesign', '-d', '-r-', item)
    if (id !== '-' && !requirement.includes('anchor') && !requirement.includes('certificate'))
      throw Error('Expected a persistent signing requirement.')
    console.log(requirement.trim())
  }
}
if (identity) sign(identity)
else {
  // Preserve a per-developer identity outside the checkout. Never add trust
  // settings or import a private key into the login/system keychains.
  process.umask(0o077)
  mkdirSync(releaseDir, { recursive: true, mode: 0o700 })
  const key = join(releaseDir, 'mac-signing.p12')
  const tmp = mkdtempSync(join(releaseDir, 'sign-'))
  const chain = join(tmp, 'build.keychain-db')
  const password = randomBytes(24).toString('hex')
  const security = (...args) => run('/usr/bin/security', ...args)
  try {
    if (!existsSync(key)) {
      const pem = join(tmp, 'key.pem'),
        cert = join(tmp, 'cert.pem'),
        config = join(tmp, 'cert.cnf')
      writeFileSync(
        config,
        '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Quick English Local Signing\n[ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n'
      )
      run(
        '/usr/bin/openssl',
        'req',
        '-new',
        '-x509',
        '-nodes',
        '-days',
        '3650',
        '-newkey',
        'rsa:3072',
        '-config',
        config,
        '-keyout',
        pem,
        '-out',
        cert
      )
      run(
        '/usr/bin/openssl',
        'pkcs12',
        '-macalg',
        'sha1',
        '-keypbe',
        'PBE-SHA1-3DES',
        '-certpbe',
        'PBE-SHA1-3DES',
        '-export',
        '-inkey',
        pem,
        '-in',
        cert,
        '-out',
        join(tmp, 'identity.p12'),
        '-passout',
        'pass:local'
      )
      renameSync(join(tmp, 'identity.p12'), key)
    }
    security('create-keychain', '-p', password, chain)
    security('unlock-keychain', '-p', password, chain)
    security('import', key, '-k', chain, '-P', 'local', '-T', '/usr/bin/codesign')
    security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, chain)
    const digest = security('find-certificate', '-c', 'Quick English Local Signing', '-Z', chain).match(
      /SHA-1 hash: ([0-9A-F]{40})/i
    )?.[1]
    if (!digest) throw Error('Local signing identity unavailable.')
    sign(digest, ['--keychain', chain, '--timestamp=none'])
  } finally {
    if (existsSync(chain)) security('delete-keychain', chain)
    rmSync(tmp, { recursive: true, force: true })
  }
}
