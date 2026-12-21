import { Fragment, type ReactNode } from 'react'

/**
 * Agents answer in Markdown. This shows the common parts: paragraphs, lists, headings,
 * code, bold and italic. Everything is shown as text, never run as HTML.
 */
export function Text({ children }: { children: string }) {
  return <div className="text">{blocks(children)}</div>
}

function blocks(source: string): ReactNode[] {
  const out: ReactNode[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!
    if (/^\s*```/.test(line)) {
      const code: string[] = []
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!)
      i++
      out.push(<pre key={out.length}><code>{code.join('\n')}</code></pre>)
      continue
    }
    const bullet = /^\s*[-*•]\s+/
    const number = /^\s*\d+[.)]\s+/
    if (bullet.test(line) || number.test(line)) {
      const pattern = bullet.test(line) ? bullet : number
      const items: string[] = []
      for (; i < lines.length && pattern.test(lines[i]!); i++) items.push(lines[i]!.replace(pattern, ''))
      const list = items.map((item, n) => <li key={n}>{inline(item)}</li>)
      out.push(pattern === bullet ? <ul key={out.length}>{list}</ul> : <ol key={out.length}>{list}</ol>)
      continue
    }
    if (/^#{1,6}\s+/.test(line)) {
      out.push(<h4 key={out.length}>{inline(line.replace(/^#{1,6}\s+/, ''))}</h4>)
      i++
      continue
    }
    if (!line.trim()) { i++; continue }
    const paragraph: string[] = []
    for (; i < lines.length && lines[i]!.trim() && !/^\s*(```|[-*•]\s|\d+[.)]\s|#{1,6}\s)/.test(lines[i]!); i++) paragraph.push(lines[i]!)
    out.push(<p key={out.length}>{paragraph.map((l, n) => <Fragment key={n}>{n > 0 && <br />}{inline(l)}</Fragment>)}</p>)
  }
  return out
}

/** `code`, **bold** and *italic*. */
function inline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g)
  return parts.map((part, n) => {
    if (/^`[^`]+`$/.test(part)) return <code key={n}>{part.slice(1, -1)}</code>
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={n}>{part.slice(2, -2)}</strong>
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={n}>{part.slice(1, -1)}</em>
    return part
  })
}
