import type { EngineInterface } from 'claude-code'

export const STORE_UPDATE_ATTEMPTS = 8

/**
 * Decode and change are pure: a competing writer can make either run again.
 * Only an accepted conditional write commits the result. Returning the same
 * value skips a write when an idempotent batch was already acknowledged.
 */
export async function updateStored<T>(
  $: Pick<EngineInterface, 'store'>,
  key: string,
  decode: (value: unknown) => T,
  change: (current: T) => T,
): Promise<T> {
  for (let attempt = 0; attempt < STORE_UPDATE_ATTEMPTS; attempt += 1) {
    const held = await $.store.get(key, { isVersioned: true })
    const current = decode(held.value)
    const next = change(current)
    if (next === current) return current
    const wrote = await $.store.set(key, next, { ifVersion: held.version })
    if (wrote.isSet) return next
  }
  throw new Error(`Store update for ${key} could not be confirmed after ${STORE_UPDATE_ATTEMPTS} conflicts; retry the pending change`)
}
