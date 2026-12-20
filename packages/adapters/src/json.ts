// Careful reading of output that may change between CLI versions.
export type Json = Record<string, unknown>
export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
export const object = (v: unknown): Json => (isObject(v) ? v : {})
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : [])
export const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
export const number = (v: unknown): number | null => (typeof v === 'number' ? v : null)
/** Commands can be whole scripts. The start is enough to show what is going on. */
export const oneLine = (v: string): string => {
  const flat = v.replace(/\s+/g, ' ').trim()
  return flat.length > 90 ? `${flat.slice(0, 89)}…` : flat
}
