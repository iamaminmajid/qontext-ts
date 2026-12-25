import type { QontextApiError } from './errors.ts'

/**
 * read:  no side effects, so any transient failure is retried.
 * keyed: a create with an Idempotency-Key. Always retried with the same key.
 * write: PUT, PATCH, DELETE. The API has no idempotency key for these, so never retried.
 */
export type Safety = 'read' | 'keyed' | 'write'

/** If the API asks for a longer wait, the error goes to the caller instead of blocking. */
const MAX_WAIT_MS = 60_000

/**
 * How long to wait before trying again, or undefined to give up.
 * Leave `error` out when no response arrived at all.
 */
export function retryDelay(
  safety: Safety, attempt: number, error?: QontextApiError,
): number | undefined {
  if (safety === 'write') return undefined
  if (!error) return backoff(attempt)
  if (!isTransient(error, safety)) return undefined
  const wait = error.retryAfterMs ?? backoff(attempt)
  return wait > MAX_WAIT_MS ? undefined : wait
}

function isTransient({ status, code }: QontextApiError, safety: Safety): boolean {
  if (status === 429 || status === 503) return true
  if (safety === 'read') return status >= 500
  // Qontext stores 5xx responses against the key, so repeating a 500 only replays it,
  // and a new key could create a duplicate. A conflict means the first try is still running.
  return code === 'idempotency_conflict'
}

function backoff(attempt: number): number {
  const ceiling = Math.min(500 * 2 ** attempt, 8_000)
  return ceiling / 2 + Math.random() * (ceiling / 2)
}

/** The header holds either seconds or a date. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  return Number.isNaN(ms) ? undefined : Math.max(ms, 0)
}
