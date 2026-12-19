import { createParser } from 'eventsource-parser'
import { createInterface } from 'node:readline'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { type Model, type Provider, type Settings, modelKey } from '../shared'

export type Connection = { account: string; token?: string; alias?: string }
type Job = { model: Model; system: string; text: string; signal: AbortSignal; chunk: (delta: string) => void }
export interface Adapter {
  list: (c: Connection, signal: AbortSignal) => Promise<{ id: string; label: string }[]>
  generate: (c: Connection, j: Job) => Promise<string>
}
const openai = 'https://api.openai.com/v1',
  local = 'http://127.0.0.1:11434'
async function http(url: string, signal: AbortSignal, token?: string, body?: unknown) {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (response.status === 429) throw Error('Usage limit reached. Check usage or try again later.')
  if ([401, 403].includes(response.status))
    throw Error('Access denied. Check your connection and model permissions.')
  if (!response.ok)
    throw Error('Provider returned HTTP ' + response.status + '. Check the model and connection.')
  return response
}
export async function readStream(response: Response, chunk: Job['chunk']) {
  let output = '',
    done = false
  const parser = createParser({
    onEvent({ data }) {
      if (data === '[DONE]') return
      const event = JSON.parse(data)
      if (event.type === 'response.output_text.delta') {
        output += event.delta
        chunk(event.delta)
      }
      if (event.type === 'response.completed') {
        if (event.response?.status && event.response.status !== 'completed')
          throw Error('Incomplete response.')
        done = true
        output ||=
          event.response?.output
            ?.flatMap((m: any) => m.content ?? [])
            .filter((p: any) => p.type === 'output_text')
            .map((p: any) => p.text)
            .join('') ?? ''
      }
      if (['error', 'response.failed', 'response.incomplete'].includes(event.type))
        throw Error('Generation did not complete.')
    },
  })
  if (!response.body) throw Error('Missing response body.')
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) parser.feed(part)
  if (!done) throw Error('Interrupted response. Your previous draft is unchanged.')
  return output
}
const chatgpt: Adapter = {
  async list(c, signal) {
    const { models } = (await (await http(openai + '/models', signal, c.token)).json()) as any
    return models
      .filter((m: any) => m.visibility === 'list')
      .map((m: any) => ({ id: m.slug, label: m.display_name || m.slug }))
  },
  async generate(c, j) {
    const response = await http(openai + '/responses', j.signal, c.token, {
      model: j.model.id,
      store: false,
      stream: true,
      instructions: j.system,
      input: [{ role: 'user', content: j.text }],
    })
    return readStream(response, j.chunk)
  },
}
// Stream previews while retaining the provider's completion checks. Partial
// responses must never become eligible for replacement or reuse.
export async function readOllama(response: Response, chunk: Job['chunk']) {
  if (!response.body) throw Error('Missing response body.')
  let buffer = '',
    text = '',
    done = false
  function line(value: string) {
    if (!value.trim()) return
    const event = JSON.parse(value)
    if (done || event.error || event.done_reason === 'length')
      throw Error('Ollama stopped before completion.')
    const delta = event.message?.content
    if (typeof delta === 'string' && delta) {
      text += delta
      chunk(delta)
    }
    done = event.done === true
  }
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + part).split('\n')
    buffer = lines.pop()!
    for (const value of lines) line(value)
  }
  line(buffer)
  if (!done) throw Error('Ollama stopped before completion.')
  return text
}
export async function readGroq(response: Response, chunk: Job['chunk']) {
  if (!response.body) throw Error('Missing response body.')
  let text = '',
    stopped = false,
    done = false
  const parser = createParser({
    onEvent({ data }) {
      if (data === '[DONE]') {
        done = true
        return
      }
      const event = JSON.parse(data)
      if (event.error || done) throw Error('Generation did not complete.')
      const choice = event.choices?.[0]
      const delta = choice?.delta?.content
      if (typeof delta === 'string' && delta) {
        text += delta
        chunk(delta)
      }
      if (choice?.finish_reason) {
        if (choice.finish_reason !== 'stop') throw Error('Incomplete response.')
        stopped = true
      }
    },
  })
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) parser.feed(part)
  if (!done || !stopped) throw Error('Interrupted response. Your previous draft is unchanged.')
  return text
}
export function ollamaAdapter(url = local): Adapter {
  return {
    async list(_, signal) {
      const { models } = (await (await http(url + '/api/tags', signal)).json()) as any
      return models
        .filter((m: any) => !m.remote_model && !m.remote_host && !/cloud/i.test(m.name))
        .map((m: any) => ({ id: m.name, label: m.name }))
    },
    async generate(_, j) {
      const model = j.model.id
      const info = (await (await http(url + '/api/show', j.signal, undefined, { model })).json()) as any
      if (/cloud/i.test(model) || info.remote_model || info.remote_host || !info.model_info)
        throw Error('Choose an installed local Ollama model.')
      const response = await http(url + '/api/chat', j.signal, undefined, {
        model,
        stream: true,
        think: false,
        keep_alive: '1m',
        messages: [
          { role: 'system', content: j.system },
          { role: 'user', content: j.text },
        ],
      })
      return readOllama(response, j.chunk)
    },
  }
}
function keyed(base: string): Adapter {
  return {
    async list(c, signal) {
      const { data } = (await (await http(base + '/models', signal, c.token)).json()) as any
      return data
        .filter(
          (m: any) =>
            !/(audio|transcribe|image|realtime|whisper|moderation|embedding|tts|guard|search|video|sora)/i.test(
              m.id
            )
        )
        .filter((m: any) => base !== openai || /^(gpt-|o[1-9])/.test(m.id))
        .map((m: any) => ({ id: m.id, label: m.id }))
    },
    async generate(c, j) {
      if (base === openai) return chatgpt.generate(c, j)
      const response = await http(base + '/chat/completions', j.signal, c.token, {
        model: j.model.id,
        stream: true,
        messages: [
          { role: 'system', content: j.system },
          { role: 'user', content: j.text },
        ],
      })
      return readGroq(response, j.chunk)
    },
  }
}
// Only text deltas are previews. A successful result is required for Copy or Replace.
export function claudeOutput(chunk: Job['chunk']) {
  let result = ''
  return {
    line(line: string) {
      let record
      try {
        record = JSON.parse(line)
      } catch {
        return
      }
      if (record?.type === 'stream_event' && record.event?.type === 'content_block_delta') {
        const delta = record.event.delta
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') chunk(delta.text)
      }
      if (record?.type === 'result') {
        result =
          record.subtype === 'success' && !record.is_error && typeof record.result === 'string'
            ? record.result
            : ''
      }
    },
    result: () => result,
  }
}
function cli(args: string[], signal: AbortSignal, input = '', chunk?: Job['chunk']): Promise<string> {
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const executable =
    [join(homedir(), '.local', 'bin', name), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(
      existsSync
    ) ?? name
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|USER|LOGNAME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|LANG|PATHEXT|HOMEDRIVE|HOMEPATH)$/i.test(
        k
      )
    )
  )
  return new Promise((resolve, reject) => {
    const output = chunk && claudeOutput(chunk)
    const child = execFile(
      executable,
      args,
      { env, cwd: tmpdir(), signal, windowsHide: true, maxBuffer: 1024 * 1024 },
      (e, out) => {
        if (e) reject(Error('Claude Code unavailable. Check installation, sign-in and plan limits.'))
        else if (output && !output.result()) reject(Error('Claude did not finish. Check your plan or retry.'))
        else resolve(output ? output.result() : out)
      }
    )
    if (output && child.stdout) createInterface({ input: child.stdout }).on('line', output.line)
    child.stdin?.on('error', () => {}).end(input)
  })
}
export async function claudeIdentity(signal: AbortSignal) {
  const v = JSON.parse(await cli(['auth', 'status', '--json'], signal))
  if (!v.loggedIn || v.authMethod !== 'claude.ai' || !v.email)
    throw Error('Sign in with your Claude plan using Claude Code.')
  return createHash('sha256')
    .update(JSON.stringify([v.email, v.orgId]))
    .digest('hex')
}
const claude: Adapter = {
  async list(c) {
    return [...new Set(['sonnet', 'haiku', 'opus', c.alias].filter((x): x is string => !!x))].map((id) => ({
      id,
      label: id,
    }))
  },
  async generate(_, j) {
    // A fresh check for this request validates the signed-in account before generation.
    return cli(
      [
        '--print',
        '--model',
        j.model.id,
        '--tools',
        '',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--setting-sources',
        '',
        ...(['opus', 'sonnet'].includes(j.model.id) ? ['--effort', 'low'] : []),
        '--verbose',
        '--include-partial-messages',
        '--output-format',
        'stream-json',
        '--system-prompt',
        j.system,
      ],
      j.signal,
      j.text,
      j.chunk
    )
  },
}
export const adapters: Record<Provider, Adapter> = {
  chatgpt,
  claude,
  ollama: ollamaAdapter(),
  openai: keyed(openai),
  groq: keyed('https://api.groq.com/openai/v1'),
}

export class Generation {
  private active?: AbortController
  stop() {
    this.active?.abort()
    this.active = undefined
  }
  async start(adapter: Adapter, c: Connection, job: Omit<Job, 'signal'>) {
    this.stop()
    const ctrl = (this.active = new AbortController())
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(90000)])
    try {
      const result = await adapter.generate(c, {
        ...job,
        signal,
        chunk: (s) => {
          if (!signal.aborted) job.chunk(s)
        },
      })
      signal.throwIfAborted()
      if (!result?.trim()) throw Error('Empty response. Try another model.')
      if (result.length > 60000) throw Error('Response too long. Please select a shorter message.')
      return result.trim()
    } finally {
      if (this.active === ctrl) this.active = undefined
    }
  }
}
export function choose(models: Model[], key: string) {
  const model = models.find((m) => modelKey(m) === key)
  if (!model) throw Error('Model unavailable. Refresh and choose another model.')
  return model
}
export function preference(input: Settings, previous: Settings, models: Model[]) {
  const changed = input.defaultKey !== previous.defaultKey
  if (changed && input.defaultKey) choose(models, input.defaultKey)
  return {
    ...input,
    instant: !!input.defaultKey && !changed && input.instant,
    auto: !!input.defaultKey && !changed && input.auto,
    recent: previous.recent,
  }
}
