import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { newer, packageName, signedDigest } from '../src/main/releases'

test('only newer stable releases of the correct platform qualify', () => {
  assert.ok(newer('v0.10.0', '0.9.9'))
  for (const tag of ['v0.2.0', 'v0.1.9', 'v0.3.0-rc1', 'v0.02.2', 'v../../test', 'v0.2.0\n'])
    assert.equal(newer(tag, '0.2.0'), false)
  assert.equal(packageName('v0.2.0', 'win32'), 'Quick-English-v0.2.0-windows-x64.exe')
  assert.equal(packageName('v0.2.0', 'darwin'), 'Quick-English-v0.2.0-mac-arm64.zip')
})
test('verify signed manifest, version and platform before accepting an update', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const file = packageName('v0.2.1', 'darwin')
  const hash = 'a'.repeat(64)
  const bytes = Buffer.from(hash + '  ' + file + '\n')
  const sig = sign(null, bytes, privateKey)
  assert.equal(signedDigest(file, bytes, sig, key), hash)
  assert.throws(() => signedDigest(file, bytes, sig))
  assert.throws(() => signedDigest(packageName('v0.2.2', 'darwin'), bytes, sig, key))
  assert.throws(() => signedDigest(packageName('v0.2.1', 'win32'), bytes, sig, key))
  bytes[0]++
  assert.throws(() => signedDigest(file, bytes, sig, key))
})
