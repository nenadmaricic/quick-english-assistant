import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const issuer = 'https://auth.openai.com',
  resource = 'https://api.openai.com/v1'
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'))
const random = () => randomBytes(32).toString('base64url')
const permission = 'chatgpt.tokens.use.direct'
export type Session = {
  client: string
  sub: string
  email: string
  access: string
  refresh: string
  expiry: number
}
type Login = { host: string; previous?: Session; open: (url: string) => Promise<void>; signal: AbortSignal }
export function checkGrant(data: any, refresh = false) {
  if (
    !data?.access_token ||
    !Number.isFinite(data.expires_in) ||
    (!refresh && !data.refresh_token) ||
    ((!refresh || data.scope != null) && !String(data.scope).split(' ').includes(permission))
  )
    throw Error('ChatGPT plan access was not granted. Check permissions and reconnect.')
}
async function token(fields: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(issuer + '/api/accounts/oauth/token', {
    redirect: 'error',
    method: 'POST',
    body: new URLSearchParams({ ...fields, resource }),
    signal,
  })
  if (!response.ok) throw Error('ChatGPT session unavailable. Sign in again.')
  const data = (await response.json()) as any
  checkGrant(data, fields.grant_type === 'refresh_token')
  return {
    access: data.access_token as string,
    refresh: data.refresh_token as string,
    expiry: Date.now() + data.expires_in * 1000,
    identity: data.id_token as string,
  }
}
export async function authorize({ host, previous, open, signal }: Login): Promise<Session> {
  const nonce = random(),
    state = random(),
    verifier = random()
  const server = createServer()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening', { signal })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Callback port unavailable.')
    const origin = 'http://127.0.0.1:' + address.port
    const redirect_uri = origin + '/auth/callback'
    const params = new URLSearchParams({
      client_id: previous?.client ?? 'dynamic_agent_client',
      ext_agent_host_id: host,
      scope: 'openid profile email offline_access resource.invoke ' + permission,
      redirect_uri,
      state,
      nonce,
      resource,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    if (!previous) params.set('agent_name_hint', 'Quick English Assistant')
    const query = await new Promise<URLSearchParams>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Error('Sign-in cancelled or timed out.')), { once: true })
      server.on('request', (req, res) => {
        const url = new URL(origin + (req.url ?? '/'))
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        if (
          req.method !== 'GET' ||
          'http://' + req.headers.host !== origin ||
          url.pathname !== '/auth/callback' ||
          url.searchParams.get('state') !== state
        ) {
          res.writeHead(400).end('Invalid callback.')
          return
        }
        res.end('Return to Quick English Assistant to check your connection.')
        resolve(url.searchParams)
      })
      open(issuer + '/api/accounts/authorize?' + params).catch(() =>
        reject(Error('Could not open the browser.'))
      )
    })
    const client = query.get('client_id') || previous?.client,
      code = query.get('code')
    if (
      query.has('error') ||
      !code ||
      !client ||
      client === 'dynamic_agent_client' ||
      (previous && client !== previous.client) ||
      (query.has('iss') && query.get('iss') !== issuer)
    )
      throw Error('Sign-in incomplete. Please try again.')
    const data = await token(
      { grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri },
      signal
    )
    const { payload } = await jwtVerify(data.identity, jwks, {
      issuer,
      audience: client,
      requiredClaims: ['exp', 'sub', 'nonce'],
      algorithms: ['RS256'],
    })
    if (!payload.sub || payload.nonce !== nonce || (previous && payload.sub !== previous.sub))
      throw Error('Account verification failed.')
    return {
      client,
      sub: payload.sub,
      email: String(payload.email || 'ChatGPT account'),
      access: data.access,
      refresh: data.refresh,
      expiry: data.expiry,
    }
  } finally {
    server.close()
  }
}
export async function refreshSession(s: Session): Promise<Session> {
  const data = await token(
    { client_id: s.client, grant_type: 'refresh_token', refresh_token: s.refresh },
    AbortSignal.timeout(15000)
  )
  return { ...s, access: data.access, refresh: data.refresh || s.refresh, expiry: data.expiry }
}
export async function revoke(s: Session) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(issuer + '/api/accounts/oauth/revoke', {
        method: 'POST',
        redirect: 'error',
        body: new URLSearchParams({
          client_id: s.client,
          token: s.refresh,
          token_type_hint: 'refresh_token',
        }),
        signal: AbortSignal.timeout(5000),
      })
      if (res.ok) return true
      if (res.status < 500) return false
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}
