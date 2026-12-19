import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultAction,
  glossary,
  instruction,
  profiles,
  accessHelp,
  customActions,
  modelKey,
  type Model,
  type Settings,
} from '../src/shared'
import {
  choose,
  claudeOutput,
  Generation,
  ollamaAdapter,
  preference,
  readStream,
  readOllama,
  readGroq,
  type Adapter,
} from '../src/main/providers'
import { authorize, checkGrant } from '../src/main/auth'
import { createHash } from 'node:crypto'
import { placement, toolbarPlacement } from '../src/main/placement'
import { macPrivacyPane, Platform } from '../src/main/platform'

const model: Model = { account: 'local', provider: 'ollama', id: 'model', label: 'Model' }
test('selection access reflects the running helper, even when an old app grant is visible', () => {
  const info = {
    app: 'Quick English Assistant.app',
    pane: 'Device Control and Data Access',
    trusted: false,
    hostTrusted: false,
  }
  assert.match(accessHelp(info), /remove the old entry/)
  assert.match(accessHelp({ ...info, hostTrusted: true }), /helper still lacks access/)
  assert.match(accessHelp({ ...info, trusted: true }), /is enabled/)
})
const settings: Settings = {
  defaultKey: modelKey(model),
  dictionary: '',
  profile: 'Natural',
  floating: true,
  detect: true,
  instant: true,
  auto: true,
  live: false,
  delay: 700,
  claude: false,
  alias: '',
  custom: '',
  recent: [],
  shortcut: 'Control+Shift+E',
  instantShortcut: 'Control+Alt+Shift+E',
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
  assert.equal(preference({ ...settings, defaultKey: modelKey(other) }, settings, [other]).instant, false)
  assert.equal(preference(settings, settings, [model]).instant, true)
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

test('macOS privacy links follow the 27.0 rename and 27.3 split', () => {
  for (const version of ['27.0', '27.1.0', '27.2.1']) {
    assert.equal(macPrivacyPane(version).name, 'Device Control and Data Access')
    assert.match(macPrivacyPane(version).url, /\?Privacy_Accessibility$/)
  }
  assert.equal(macPrivacyPane('26.5').name, 'Accessibility')
  assert.match(macPrivacyPane('26.5').url, /\?Privacy_Accessibility$/)
  for (const version of ['27.3', '27.10', '28.0']) {
    assert.equal(macPrivacyPane(version).name, 'Accessibility')
    assert.equal(macPrivacyPane(version).url, 'x-apple.systempreferences:com.apple.preference.security')
  }
})

test('Claude previews only text and requires a successful final response', () => {
  const chunks: string[] = []
  const stream = claudeOutput((s) => chunks.push(s))
  for (const type of ['thinking_delta', 'text_delta'])
    stream.line(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type, text: 'preview' } },
      })
    )
  stream.line(JSON.stringify({ type: 'assistant', message: 'ignored' }))
  assert.deepEqual(chunks, ['preview'])
  assert.equal(stream.result(), '')
  stream.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'error' }))
  assert.equal(stream.result(), '')
  stream.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'final' }))
  assert.equal(stream.result(), 'final')
})

test('verified Teams copies and whole drafts keep a one-use replacement target', async () => {
  const platform = new Platform('')
  let capture = { text: 'text', source: 'Microsoft Teams', copied: true, whole: false, replace: true }
  const pastes: string[] = []
  Object.defineProperty(platform, 'command', {
    value: async (op: string, text: string) => {
      if (op === 'capture') return capture
      assert.equal(op, 'replace')
      pastes.push(text)
      return {}
    },
  })
  const first = await platform.capture()
  assert.ok(first.target)
  assert.equal(first.text, capture.text)
  await platform.replace(first.target, 'reviewed')
  await assert.rejects(platform.replace(first.target, 'second paste'), /expired/)
  assert.deepEqual(pastes, ['reviewed'])
  capture = { ...capture, copied: false, whole: true }
  const whole = await platform.capture()
  assert.ok(whole.target)
  assert.equal(whole.text, capture.text)
  capture = { ...capture, replace: false }
  assert.equal((await platform.capture()).target, undefined)
  await assert.rejects(platform.replace(whole.target, 'stale'), /expired/)
})

test('unchanged instant results release the native selection without pasting', async () => {
  const platform = new Platform('')
  const commands: string[] = []
  Object.defineProperty(platform, 'command', {
    value: async (op: string) => {
      commands.push(op)
      return { text: 'Already English', copied: true, replace: true }
    },
  })
  const selection = await platform.capture(undefined, true)
  assert.ok(selection.target)
  await platform.discardTarget()
  await assert.rejects(platform.replace(selection.target, 'Other', true), /expired/)
  assert.deepEqual(commands, ['capture', 'clear'])
})

test('floating controls stay in the work area and clear the selection', () => {
  const area = { x: -1200, y: -200, width: 1200, height: 900 }
  for (const [width, height] of [
    [34, 34],
    [232, 274],
    [460, 320],
  ]) {
    for (const y of [-196, 650]) {
      const anchor = { id: 'field', x: -1200, y, width: 40, height: 20 }
      const rect = placement(anchor, area, width, height)
      assert.ok(rect.x >= area.x && rect.x + rect.width <= 0)
      assert.ok(rect.y >= area.y && rect.y + rect.height <= 700)
      assert.ok(rect.y + rect.height <= y || rect.y >= y + anchor.height)
    }
  }
})
test('Teams toolbar keeps its lower-right position through focus, selection and expansion', () => {
  const area = { x: -1440, y: 24, width: 1440, height: 900 }
  const corner = { x: -40, y: 870 }
  const window = { id: 'window', x: -1280, y: 90, width: 1240, height: 780, fallback: true, corner }
  const field = { id: 'draft', x: -980, y: 782, width: 890, height: 50, corner }
  const selection = { ...field, id: 'selection', x: -910, width: 84, height: 18 }
  for (const anchor of [window, field, selection, { ...field, y: 600, height: 232 }]) {
    for (const [width, height] of [
      [34, 34],
      [232, 368],
    ]) {
      const rect = toolbarPlacement(anchor, area, width, height)
      assert.equal(rect.x + width, corner.x - 14)
      assert.equal(rect.y + height, corner.y - 56)
    }
  }
  const moved = toolbarPlacement({ ...field, corner: { x: -240, y: 760 } }, area, 34, 34)
  assert.deepEqual(moved, { x: -288, y: 670, width: 34, height: 34 })
  const clipped = toolbarPlacement({ ...field, corner: { x: 3, y: 100 } }, area, 232, 368)
  assert.equal(clipped.y, area.y + 4)
  assert.ok(clipped.x + clipped.width <= 0)
})

test('Teams editor and progress clear the command rows in normal, expanded and window-only layouts', () => {
  const area = { x: -1440, y: 24, width: 1440, height: 900 }
  const field = { id: 'field', x: -980, y: 782, width: 890, height: 50 }
  const expanded = { ...field, y: 600, height: 232 }
  const window = { ...field, x: -1280, y: 90, width: 1240, height: 780, fallback: true }
  for (const [w, h] of [
    [460, 320],
    [162, 39],
  ]) {
    for (const anchor of [field, expanded, window, { ...window, fallback: false }]) {
      const rect = placement(anchor, area, w, h)
      const commandTop = anchor.height > 450 ? window.y + window.height - 150 : anchor.y - 48
      assert.ok(rect.y + h <= commandTop)
      assert.ok(rect.y >= area.y && rect.x >= anchor.x && rect.x + w <= anchor.x + anchor.width)
    }
  }
})

test('toolbar observation asks only for geometry and passes the observed identity when capturing', async () => {
  const p = new Platform('')
  const calls: string[] = []
  Object.defineProperty(p, 'command', {
    value: async (op: string, _text?: string, guard?: string) => {
      calls.push(op)
      if (op === 'probe') return { anchor: { id: 'focus-1', x: 50, y: 40, width: 20, height: 20 } }
      if (guard !== 'focus-1') throw Error('Focus changed')
      return { text: 'Selected', replace: true }
    },
  })
  const anchor = await p.probe()
  assert.deepEqual(calls, ['probe'])
  await assert.rejects(p.capture('old'), /Focus changed/)
  const current = await p.capture(anchor?.id)
  assert.equal(current.text, 'Selected')
  assert.equal(await p.probe(), undefined)
  assert.deepEqual(calls, ['probe', 'capture', 'capture'])
})

function splitResponse(text: string) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
  )
}
test('Ollama streams split lines and refuses incomplete or truncated replies', async () => {
  const parts: string[] = []
  const partial = '{"message":{"content":"Možeš "},"done":false}\r\n'
  const end = '{"message":{"content":"li?"},"done":true,"done_reason":"stop"}'
  assert.equal(await readOllama(splitResponse(partial + end), (d) => parts.push(d)), 'Možeš li?')
  assert.deepEqual(parts, ['Možeš ', 'li?'])
  for (const body of [partial, partial + end.replace('stop', 'length'), partial + '{"error":"offline"}'])
    await assert.rejects(readOllama(new Response(body), () => {}))
})
test('Groq streams only content and requires a successful finish and end marker', async () => {
  const parts: string[] = []
  const partial =
    'data: {"choices":[{"delta":{"reasoning":"hidden"}}]}\n\ndata: {"choices":[{"delta":{"content":"Ćao"}}]}\n\n'
  const end = 'data: {"choices":[{"finish_reason":"stop"}]}\n\n'
  const done = 'data: [DONE]\n\n'
  assert.equal(await readGroq(splitResponse(partial + end + done), (d) => parts.push(d)), 'Ćao')
  assert.deepEqual(parts, ['Ćao'])
  for (const body of [partial + done, partial + end, partial + end.replace('stop', 'length') + done])
    await assert.rejects(readGroq(new Response(body), () => {}))
})

test('invisible clipboard markers cannot become a draft or a replacement target', async () => {
  const p = new Platform('')
  Object.defineProperty(p, 'command', { value: async () => ({ text: '\u200b\ufeff\n', replace: true }) })
  await assert.rejects(p.capture(), /No text captured/)
})

test('each profile changes style and keeps the transformation constraints', () => {
  for (const name of Object.keys(profiles) as (keyof typeof profiles)[]) {
    const prompt = instruction('Fix English', name)
    assert.ok(prompt.includes(profiles[name]))
    assert.match(prompt, /Return only/)
  }
})

test('only whole matching dictionary terms go to a model', () => {
  const entries = 'C++\nZahtev = request\nИзмена = change\nInternal = secret'
  assert.equal(glossary(entries, 'Internalization'), '')
  const terms = glossary(entries, 'C++ ZAHTEV, измена.')
  assert.match(terms, /request/)
  assert.match(terms, /change/)
  assert.match(terms, /C\+\+/)
  assert.doesNotMatch(terms, /secret/)
  assert.throws(() => glossary('abc\nABC = test', ''))
  assert.throws(() => glossary('term = ', ''))
})

test('detect English while keeping Serbian and ambiguous technical input on translation', () => {
  for (const s of [
    'Could you review the MR?',
    'Thanks!',
    'I has a problem',
    'Please check https://primer.rs/izveštaj',
  ])
    assert.equal(defaultAction(s, true), 'Fix English')
  for (const s of [
    'Да ли ради?',
    'Mozes li da proveris ovaj pull request?',
    'Hvala!',
    'E-1234',
    'Hvala za code review',
    'Čekam odgovor.',
  ])
    assert.equal(defaultAction(s, true), 'Translate to English')
  assert.equal(defaultAction('Are you ready?', false), 'Translate to English')
})
