import { useSyncExternalStore } from 'react'

/** What agents are writing right now, by whose message it is. Only here: the finished message comes with everything else. */
const texts = new Map<string, string>()
const listeners = new Set<() => void>()

window.ensembleEvents.onTyping((key, text) => {
  if (text) texts.set(key, text)
  else texts.delete(key)
  for (const listener of listeners) listener()
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useTyping = (key: string): string | null => useSyncExternalStore(subscribe, () => texts.get(key) ?? null)
