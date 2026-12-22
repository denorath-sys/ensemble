import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { protocol } from 'electron'
import { PREVIEW_SCHEME } from '../api'

/**
 * The window's own files are served from app://ensemble/ instead of file://.
 * file:// pages get extra rights in Electron, which the packaged app turns off (see electron-builder.yml).
 */
export const APP_ORIGIN = 'app://ensemble'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json'
}

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
  ])
}

/** Serves files from `root` only; anything outside it, or any other host, is not found. */
export function serveApp(root: string): void {
  const base = normalize(root + sep)
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    if (url.host !== 'ensemble') return new Response('Not found', { status: 404 })
    const path = normalize(join(base, decodeURIComponent(url.pathname)))
    if (!path.startsWith(base)) return new Response('Not found', { status: 404 })
    try {
      const body = await readFile(path)
      return new Response(body, { headers: { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
