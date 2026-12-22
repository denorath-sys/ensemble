import { API_METHODS, type EnsembleApi, type Place, type Reply } from '../../api'

declare global {
  interface Window {
    ensembleBridge: Record<string, (...args: unknown[]) => Promise<Reply>>
    ensembleEvents: {
      onChange(listener: (what: string) => void): () => void
      onTyping(listener: (key: string, text: string) => void): () => void
      onGo(listener: (place: Place) => void): () => void
    }
  }
}

const unwrap = (method: string) => async (...args: unknown[]): Promise<unknown> => {
  const reply = await window.ensembleBridge[method]!(...args)
  if (!reply.ok) throw new Error(reply.message)
  return reply.value
}

export const api = Object.fromEntries(API_METHODS.map((m) => [m, unwrap(m)])) as unknown as EnsembleApi

export const onChange = (listener: (what: string) => void): (() => void) => window.ensembleEvents.onChange(listener)

export const onGo = (listener: (place: Place) => void): (() => void) => window.ensembleEvents.onGo(listener)

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
