import { test } from 'node:test'
import assert from 'node:assert/strict'
import { customActions, modelKey, type Model, type Settings } from '../src/shared'
import {
  choose,
  Generation,
  ollamaAdapter,
  preference,
  readStream,
  type Adapter,
} from '../src/main/providers'
import { authorize, checkGrant } from '../src/main/auth'
import { createHash } from 'node:crypto'

const model: Model = { account: 'local', provider: 'ollama', id: 'model', label: 'Model' }
const settings: Settings = {
  defaultKey: modelKey(model),
  auto: true,
  claude: false,
  alias: '',
  custom: '',
  recent: [],
  shortcut: 'Control+Shift+E',
}
test('identity includes the provider, model and account, never falls back', () => {
  for (const delta of [{ account: 'other' }, { provider: 'chatgpt' as const }, { id: 'updated' }]) {
    assert.throws(() => choose([{ ...model, ...delta }], modelKey(model)), /unavailable/)
  }
})
test('changing the default resets automatic sending', () => {
  const other = { ...model, id: 'second' }
  assert.equal(preference({ ...settings, defaultKey: modelKey(other) }, settings, [other]).auto, false)
  assert.equal(preference(settings, settings, [model]).auto, true)
})
test('prompts are unique and preserve equal signs', () => {
  assert.equal(customActions('Ticket = Retain x = y').Ticket, 'Retain x = y')
  for (const line of ['Fix English = override', 'A = test\nA = test', '__proto__ = test', 'Bad line'])
    assert.throws(() => customActions(line))
})
test('cancellation ignores stale chunks even if an adapter ignores the signal', async () => {
  const g = new Generation()
  const chunks: string[] = []
  const job = { model, system: 'Rewrite', text: 'sample', chunk: (s: string) => chunks.push(s) }
  let resolve!: () => void
  const blocked = new Promise<void>((r) => {
    resolve = r
  })
  const slow: Adapter = {
    list: async () => [],
    async generate(_, j) {
      await blocked
      j.chunk('bad')
      return 'stale'
    },
  }
  const a = g.start(slow, { account: 'local' }, job)
  assert.equal(
    await g.start({ ...slow, generate: async () => 'latest' }, { account: 'local' }, job),
    'latest'
  )
  resolve()
  await assert.rejects(a)
  assert.deepEqual(chunks, [])
})
test('stream must complete, including across split UTF-8 bytes', async () => {
  const data = 'data: {"type":"response.output_text.delta","delta":"Možeš"}\n\n'
  const bytes = new TextEncoder().encode(data + 'data: {"type":"response.completed"}\n\n')
  const response = new Response(
    new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b))
        c.close()
      },
    })
  )
  const chunks: string[] = []
  assert.equal(await readStream(response, (d) => chunks.push(d)), 'Možeš')
  assert.deepEqual(chunks, ['Možeš'])
  await assert.rejects(
    readStream(new Response(data), () => {}),
    /Interrupted/
  )
  await assert.rejects(readStream(new Response('data: {"type":"response.failed"}\n\n'), () => {}))
})
test('ChatGPT identity alone cannot authorize inference', () => {
  const token = { access_token: 'test', refresh_token: 'test', expires_in: 30, scope: 'openid profile' }
  assert.throws(() => checkGrant(token))
  assert.doesNotThrow(() => checkGrant({ ...token, scope: 'openid chatgpt.tokens.use.direct' }))
})
test('OAuth rejects incorrect state and declined consent without exchanging a code', async () => {
  const signal = AbortSignal.timeout(4000)
  await assert.rejects(
    authorize({
      host: 'urn:uuid:test',
      signal,
      open: async (url) => {
        const p = new URL(url).searchParams
        assert.equal(p.get('code_challenge_method'), 'S256')
        assert.equal(p.get('client_id'), 'dynamic_agent_client')
        const redirect = p.get('redirect_uri')
        const wrong = await fetch(redirect + '?state=bad&code=test')
        assert.equal(wrong.status, 400)
        await fetch(redirect + '?error=access_denied&state=' + p.get('state'))
      },
    }),
    /incomplete/
  )
})
test('OAuth uses a fresh PKCE verifier, blocks unverified identity', async (t) => {
  let challenge = '',
    checked = false
  const request = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!url.startsWith('https://auth.openai.com/')) return request(url, init)
    const body = init.body as URLSearchParams
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), challenge)
    assert.equal(body.get('client_id'), 'test-client')
    checked = true
    return Response.json({
      scope: 'chatgpt.tokens.use.direct',
      access_token: 'test',
      refresh_token: 'test',
      id_token: 'invalid',
      expires_in: 90,
    })
  })
  await assert.rejects(
    authorize({
      host: 'urn:uuid:test',
      signal: AbortSignal.timeout(4000),
      open: async (url) => {
        const p = new URL(url).searchParams
        challenge = p.get('code_challenge')!
        await fetch(p.get('redirect_uri') + '?client_id=test-client&code=test&state=' + p.get('state'))
      },
    })
  )
  assert.equal(checked, true)
})
test('Ollama blocks remote metadata before sending user content', async (t) => {
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(!String(init.body).includes('private message'))
    urls.push(url)
    return Response.json({ remote_host: 'example.invalid', model_info: {} })
  })
  await assert.rejects(
    ollamaAdapter().generate(
      { account: 'local' },
      { model, signal: AbortSignal.timeout(500), text: 'private message', system: 'Test', chunk() {} }
    ),
    /local/
  )
  assert.deepEqual(urls, ['http://127.0.0.1:11434/api/show'])
})
