import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QontextApiError } from '../src/errors.ts'
import { parseRetryAfter, retryDelay, type Safety } from '../src/retry.ts'

const failed = (status: number, code = 'x', retryAfterMs?: number) =>
  new QontextApiError(status, { code }, { outcomeUnknown: false, retryAfterMs })

test('what gets retried', () => {
  const cases: [string, QontextApiError | undefined, Record<Safety, boolean>][] = [
    ['no response', undefined, { read: true, keyed: true, write: false }],
    ['429', failed(429), { read: true, keyed: true, write: false }],
    ['500', failed(500), { read: true, keyed: false, write: false }],
    ['503', failed(503), { read: true, keyed: true, write: false }],
    ['still running', failed(409, 'idempotency_conflict'), { read: false, keyed: true, write: false }],
    ['other conflict', failed(409, 'path_already_exists'), { read: false, keyed: false, write: false }],
    ['404', failed(404), { read: false, keyed: false, write: false }],
  ]
  for (const [name, error, expected] of cases) {
    for (const [safety, retried] of Object.entries(expected) as [Safety, boolean][]) {
      assert.equal(retryDelay(safety, 0, error) !== undefined, retried, `${name}, ${safety}`)
    }
  }
})

test('how long it waits', () => {
  assert.equal(retryDelay('read', 0, failed(503, 'x', 2_000)), 2_000)
  assert.equal(retryDelay('read', 0, failed(503, 'x', 60_001)), undefined)
  for (let attempt = 0; attempt < 10; attempt++) {
    const ceiling = Math.min(500 * 2 ** attempt, 8_000)
    const wait = retryDelay('read', attempt)!
    assert.ok(wait >= ceiling / 2 && wait <= ceiling)
  }
})

test('Retry-After as seconds, a date, or nonsense', () => {
  assert.equal(parseRetryAfter('3'), 3_000)
  const wait = parseRetryAfter(new Date(Date.now() + 10_000).toUTCString())!
  assert.ok(wait > 8_000 && wait <= 10_000)
  assert.equal(parseRetryAfter('Thu, 01 Jan 1970 00:00:00 GMT'), 0)
  assert.equal(parseRetryAfter('soon'), undefined)
  assert.equal(parseRetryAfter(null), undefined)
})
