import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import {
  auth, type OAuthClientMetadata, type OAuthClientProvider, type OAuthDiscoveryState,
  type StoredOAuthClientInformation, type StoredOAuthTokens
} from '@modelcontextprotocol/client'
import type { Secrets } from './connectors'
import { UserError } from './types'

// Signing in to a hosted MCP server with the user's own account (OAuth 2.1 with PKCE).
// The service's own page opens in the browser. Ensemble never sees the password, and the
// tokens are kept with the keys, encrypted with a key from the OS keychain.

/** How Ensemble introduces itself to a service. */
export interface OAuthApp {
  /**
   * Ensemble's client ID: the https address of its public client metadata document
   * (docs/oauth/client.json). Services that support this need no registration.
   */
  metadataUrl: string
  /** Fixed loopback ports, the same as in that document. The first free one is used. */
  ports: number[]
}

interface Saved {
  tokens?: StoredOAuthTokens
  client?: StoredOAuthClientInformation
  discovery?: OAuthDiscoveryState
}

/** Tokens and what the client learned about the service, in one encrypted entry. */
export class StoredSignIn implements OAuthClientProvider {
  private verifier = ''
  private readonly expectedState = randomBytes(24).toString('base64url')

  constructor(
    private readonly secrets: Secrets,
    private readonly name: string,
    private readonly app: OAuthApp,
    private readonly redirect: string,
    private readonly scope: string,
    /** Opens the service's sign-in page. Unset when only stored tokens may be used. */
    private readonly open: ((url: URL) => void) | null
  ) {}

  get clientMetadataUrl(): string { return this.app.metadataUrl }
  get redirectUrl(): string { return this.redirect }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Ensemble', redirect_uris: this.app.ports.map((p) => loopback(p)),
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'none', scope: this.scope
    }
  }

  state(): string { return this.expectedState }
  clientInformation() { return this.read().client }
  saveClientInformation(client: StoredOAuthClientInformation) { this.write({ client }) }
  tokens() { return this.read().tokens }
  saveTokens(tokens: StoredOAuthTokens) { this.write({ tokens }) }
  discoveryState() { return this.read().discovery }
  saveDiscoveryState(discovery: OAuthDiscoveryState) { this.write({ discovery }) }
  saveCodeVerifier(verifier: string) { this.verifier = verifier }
  codeVerifier(): string { return this.verifier }

  redirectToAuthorization(url: URL): void {
    if (!this.open) throw new UserError('Sign in again on the Paid tools screen.')
    if (url.protocol !== 'https:' && !isLoopback(url.hostname)) throw new Error('The sign-in page is not secure.')
    this.open(url)
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'verifier') { this.verifier = ''; return }
    if (scope === 'all') { this.secrets.remove(this.name); return }
    const saved = this.read()
    delete saved[scope === 'client' ? 'client' : scope === 'tokens' ? 'tokens' : 'discovery']
    this.secrets.set(this.name, JSON.stringify(saved))
  }

  private read(): Saved {
    try { return JSON.parse(this.secrets.get(this.name) ?? '{}') as Saved } catch { return {} }
  }

  private write(part: Saved): void {
    this.secrets.set(this.name, JSON.stringify({ ...this.read(), ...part }))
  }
}

/** True when tokens were stored by an earlier sign-in. */
export function hasSignIn(secrets: Secrets, name: string): boolean {
  try { return !!(JSON.parse(secrets.get(name) ?? '{}') as Saved).tokens } catch { return false }
}

/**
 * Opens the service's sign-in page and waits until the browser comes back to Ensemble.
 * Gives up after `timeoutMs`, or when `signal` is aborted.
 */
export async function signInWithBrowser(options: {
  serverUrl: string; scope: string; app: OAuthApp; secrets: Secrets; name: string
  open: (url: URL) => void; timeoutMs?: number; signal?: AbortSignal
}): Promise<void> {
  const { server, port } = await listen(options.app.ports)
  try {
    let provider!: StoredSignIn
    const code = new Promise<{ code: string; iss?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new UserError('Signing in took too long. Try again.')), options.timeoutMs ?? 10 * 60_000)
      options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new UserError('Signing in was cancelled.')) })
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', loopback(port))
        if (url.pathname !== '/callback') return void res.writeHead(404).end()
        const done = (ok: boolean) => res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(page(ok))
        if (url.searchParams.get('state') !== provider.state()) return done(false) // Not from this sign-in.
        clearTimeout(timer)
        const got = url.searchParams.get('code')
        const iss = url.searchParams.get('iss') ?? undefined
        if (!got) {
          done(false)
          return reject(new UserError(url.searchParams.get('error') === 'access_denied' ? 'Signing in was cancelled.' : 'Signing in did not work. Try again.'))
        }
        done(true)
        resolve(iss ? { code: got, iss } : { code: got })
      })
    })
    code.catch(() => {})
    provider = new StoredSignIn(options.secrets, options.name, options.app, loopback(port), options.scope, options.open)
    const first = await auth(provider, { serverUrl: options.serverUrl, scope: options.scope })
    if (first === 'AUTHORIZED') return // Tokens that still worked.
    const back = await code
    const result = await auth(provider, { serverUrl: options.serverUrl, scope: options.scope, authorizationCode: back.code, ...(back.iss ? { iss: back.iss } : {}) })
    if (result !== 'AUTHORIZED') throw new UserError('Signing in did not work. Try again.')
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

const loopback = (port: number) => `http://127.0.0.1:${port}/callback`
const isLoopback = (host: string) => host === '127.0.0.1' || host === 'localhost' || host === '[::1]'

async function listen(ports: number[]): Promise<{ server: Server; port: number }> {
  for (const port of ports) {
    const server = createServer()
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => resolve(true))
    })
    if (ok) return { server, port }
  }
  throw new UserError('Another program is using the ports Ensemble signs in through. Close it and try again.')
}

function page(ok: boolean): string {
  const text = ok ? 'You are signed in. You can close this tab and go back to Ensemble.' : 'Signing in did not work. Go back to Ensemble and try again.'
  return `<!doctype html><meta charset="utf-8"><title>Ensemble</title><body style="font:16px system-ui;margin:4em auto;max-width:32em">${text}</body>`
}
