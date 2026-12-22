const COLOURS = ['#1f6b55', '#3a5fa8', '#8a4f9e', '#b5662b', '#2f7f8f', '#9a4a5e', '#5b6b2a', '#6a5acd']
const FIXED: Record<string, string> = {
  manager: COLOURS[0]!, coder: COLOURS[1]!, designer: COLOURS[2]!, 'sound designer': COLOURS[3]!, writer: COLOURS[4]!, tester: COLOURS[5]!, reviewer: COLOURS[6]!,
  'claude-code': COLOURS[1]!, codex: COLOURS[2]!, antigravity: COLOURS[3]!, opencode: COLOURS[4]!, local: COLOURS[5]!
}

/** A round mark with a letter, in a colour that stays the same for the same name. */
export function Avatar({ name, colourOf = name, small = false }: { name: string; colourOf?: string; small?: boolean }) {
  return (
    <span className={small ? 'avatar small' : 'avatar'} style={{ background: colourFor(colourOf) }} aria-hidden="true">
      {initials(name)}
    </span>
  )
}

export function colourFor(key: string): string {
  const fixed = FIXED[key.toLowerCase()]
  if (fixed) return fixed
  let hash = 0
  for (const c of key.toLowerCase()) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return COLOURS[hash % COLOURS.length]!
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  return words[0]!.charAt(0).toUpperCase()
}
