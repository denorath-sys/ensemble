import { readFileSync } from 'node:fs'
// Lets the stand-in agents use the team tools. A prompt line `TEAM <tool> <json>` is one call.
export async function useTeam(prompt, { url, token } = {}) {
  const answers = []
  for (const [, name, input] of prompt.matchAll(/^TEAM (\w+) (\{.*\})$/gm)) {
    if (!url) { answers.push('no team'); continue }
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(input) } })
    })
    const { result, error } = await response.json()
    answers.push(error?.message ?? result.content[0].text)
  }
  return answers.join('\n')
}

// For the README's pictures: $FAKE_DEMO names a JSON list of { when, agent?, talk?, team?, files?, say }.
// The first entry whose `when` is in the prompt (and whose agent matches, if it names one) decides the answer.
export function demoFor(prompt, agent) {
  if (!process.env.FAKE_DEMO) return undefined
  const entries = JSON.parse(readFileSync(process.env.FAKE_DEMO, 'utf8'))
  return entries.find((e) => prompt.includes(e.when) && (!e.agent || e.agent === agent))
}
