import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { protocol, session, type WebContents } from 'electron'
import { PREVIEW_SCHEME } from '../api'

// Pages, pictures and sounds an agent made are shown from preview://<project id>/, never from the app's own address.
// So a page there is a stranger to the app: it cannot reach the window around it or anything the window may ask for.

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm'
}

/** `find` gives the real place of a file, or null for everything that may not be shown. */
export function servePreview(find: (host: string, path: string) => string | null): void {
  // No camera, microphone or location, and no downloads. The window itself needs none of these.
  session.defaultSession.setPermissionRequestHandler((_, __, answer) => answer(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.on('will-download', (event) => event.preventDefault())
  protocol.handle(PREVIEW_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      let file = find(url.host, decodeURIComponent(url.pathname))
      if (file && (await stat(file)).isDirectory()) file = find(url.host, join(decodeURIComponent(url.pathname), 'index.html').replaceAll('\\', '/'))
      return file ? await send(file, request.headers.get('range')) : notFound()
    } catch {
      return notFound()
    }
  })
}

const notFound = () => new Response('Not found', { status: 404 })

/** Sound and video players ask for one part at a time. */
async function send(file: string, range: string | null): Promise<Response> {
  const { size } = await stat(file)
  const headers = {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes'
  }
  const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
  if (!asked) return new Response(body(file), { headers: { ...headers, 'content-length': String(size) } })
  const from = Number(asked[1])
  const to = Math.min(asked[2] ? Number(asked[2]) : size - 1, size - 1)
  if (from > to) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
  return new Response(body(file, { start: from, end: to }), {
    status: 206, headers: { ...headers, 'content-length': String(to - from + 1), 'content-range': `bytes ${from}-${to}/${size}` }
  })
}

const body = (file: string, part?: { start: number; end: number }) => Readable.toWeb(createReadStream(file, part)) as unknown as ReadableStream

/** A page in the preview stays in its own project. Links to anywhere else do nothing. */
export function guardPreview(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return // The window itself never goes anywhere: see createWindow.
    const from = event.frame?.origin
    if (!event.url.startsWith(`${PREVIEW_SCHEME}://`) || (from?.startsWith(`${PREVIEW_SCHEME}://`) && new URL(event.url).host !== new URL(from).host)) event.preventDefault()
  })
}
