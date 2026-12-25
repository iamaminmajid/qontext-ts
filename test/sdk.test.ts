import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { Qontext, QontextApiError, QontextConnectionError, QontextError } from '../src/index.ts'
import { startMock } from './mock.ts'

let mock: Awaited<ReturnType<typeof startMock>>
let q: Qontext
beforeEach(async () => {
  mock = await startMock()
  q = new Qontext({ apiKey: 'test-key', baseUrl: mock.baseUrl })
})
afterEach(() => mock.close())

test('iterate follows cursors past short pages', async () => {
  for (let i = 0; i < 5; i++) mock.seed(`/docs/${i}.md`, 'x')
  const paths: string[] = []
  for await (const file of q.files.iterate({ pathPrefix: '/docs' })) paths.push(file.path)
  assert.equal(paths.length, 5)
  assert.equal(mock.requests.length, 3)
})

test('a create whose response was lost is retried with the same key and not duplicated', async () => {
  mock.seed('/docs/x.md', '')
  mock.faults.push({ match: 'POST /v1/files', drop: 'after' })
  const file = await q.files.create({ path: '/docs/a.md', content: 'A' })
  assert.equal(file.path, '/docs/a.md')
  assert.equal(mock.docs.size, 2)
  const keys = mock.requests.map((r) => r.key)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
  assert.match(keys[0]!, /^"[0-9a-f-]{36}"$/)
})

test('a 500 on create is not retried, a 500 on read is', async () => {
  mock.faults.push({ match: 'POST /v1/files', status: 500, code: 'internal_error' })
  await assert.rejects(q.files.create({ path: '/a.md', content: '' }), { status: 500 })
  assert.equal(mock.requests.length, 1)
  mock.faults.push({ match: 'GET /v1/files', status: 500, code: 'internal_error' })
  await q.files.list()
  assert.equal(mock.requests.length, 3)
})

test('503 waits for Retry-After', async () => {
  mock.faults.push({ match: 'GET /v1/files', status: 503, code: 'service_unavailable', retryAfter: '1' })
  const start = Date.now()
  await q.files.list()
  assert.ok(Date.now() - start >= 990)
})

test('idempotency_conflict is retried with the same key', async () => {
  mock.seed('/docs/x.md', '')
  mock.faults.push({ match: 'POST /v1/files', status: 409, code: 'idempotency_conflict' })
  await q.files.create({ path: '/docs/a.md', content: '' }, { idempotencyKey: 'mine' })
  assert.deepEqual(mock.requests.map((r) => r.key), ['"mine"', '"mine"'])
})

test('a content update is never resent, and says the outcome is unknown', async () => {
  const doc = mock.seed('/a.md', 'old')
  mock.faults.push({ match: `PUT /v1/files/${doc.id}/content`, drop: 'after' })
  await assert.rejects(
    q.files.replaceContent(doc.id, { baseChangeId: doc.lastChangeId, content: 'new' }),
    (e) => e instanceof QontextConnectionError && e.outcomeUnknown,
  )
  assert.equal(mock.requests.length, 1)
  assert.equal(doc.content, 'new')
})

test('review outcomes are distinct from live ones', async () => {
  const open = mock.seed('/a.md', 'old')
  const locked = mock.seed('/b.md', 'old', true)
  assert.equal((await q.files.edit(open.id, () => 'new'))?.status, 'live')
  const result = await q.files.edit(locked.id, () => 'new')
  assert.ok(result?.status === 'in_review' && result.change.reason === 'protected')
  assert.equal(locked.content, 'old')
  assert.equal(await q.files.edit(open.id, (c) => c), undefined)
})

test('edit sends the version it read, so a concurrent edit is not lost', async () => {
  const doc = mock.seed('/a.md', 'old')
  const result = await q.files.edit(doc.id, () => { mock.editLive(doc, 'theirs'); return 'mine' })
  assert.ok(result?.status === 'in_review' && result.change.reason === 'conflict')
  assert.equal(doc.content, 'theirs')
})

test('errors are typed and carry the request id', async () => {
  await assert.rejects(q.files.get('doc_missing'), (e) =>
    e instanceof QontextApiError && e.code === 'file_not_found' && e.requestId === 'req_1')
})

test('search sends no idempotency key', async () => {
  const [hit] = await q.search.hybrid({ mode: 'passages', query: 'x' })
  assert.equal(hit?.text, 'hit')
  assert.equal(mock.requests[0]?.key, undefined)
})

test('timeouts and caller aborts are told apart', async () => {
  const hang: typeof fetch = (_, init) => new Promise((_r, reject) =>
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))
  const slow = new Qontext({ apiKey: 'k', fetch: hang, timeoutMs: 20, maxRetries: 0 })
  const keepAlive = setTimeout(() => {}, 5000)
  await assert.rejects(slow.files.list(), QontextConnectionError)
  await assert.rejects(slow.files.list({}, { signal: AbortSignal.abort(new Error('stop')) }), /stop/)
  clearTimeout(keepAlive)
})

const stub = (respond: () => Response, options = {}) => {
  const sent: string[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    sent.push(`${init?.method} ${url}`)
    return respond()
  }
  return { sent, q: new Qontext({ apiKey: 'k', fetch, ...options }) }
}

test('a bad id never reaches the network', async () => {
  const { q: client, sent } = stub(() => new Response(null, { status: 204 }))
  for (const id of ['', ' ', '.', '..', undefined as unknown as string]) {
    await assert.rejects(client.folders.delete(id, { recursive: true }), /Invalid id/)
    await assert.rejects(client.files.delete(id), /Invalid id/)
  }
  assert.deepEqual(sent, [])
})

test('a broken cursor is an error, not a short or endless list', async () => {
  for (const nextCursor of [null, 'same']) {
    const { q: client } = stub(() => Response.json({ data: [{}], hasMore: true, nextCursor }))
    await assert.rejects(async () => { for await (const _ of client.files.iterate()); }, /without a new cursor/)
  }
})

test('the API key is trimmed, checked up front, and never shown', () => {
  new Qontext({ apiKey: 'fine\n' })
  assert.throws(() => new Qontext({ apiKey: 'sec\nret' }), (e) =>
    e instanceof QontextError && !e.message.includes('sec') && !e.message.includes('ret\n'))
})

test('a failed create hands back its key, and retrying with it does not duplicate', async () => {
  const once = new Qontext({ apiKey: 'test-key', baseUrl: mock.baseUrl, maxRetries: 0 })
  mock.faults.push({ match: 'POST /v1/files', drop: 'after' })
  const params = { path: '/a.md', content: 'A' }
  let key: string | undefined
  await assert.rejects(once.files.create(params), (e) => {
    assert.ok(e instanceof QontextConnectionError && e.outcomeUnknown)
    key = e.idempotencyKey
    return true
  })
  assert.ok(key)
  assert.equal((await once.files.create(params, { idempotencyKey: key })).path, '/a.md')
  assert.equal(mock.docs.size, 1)
})

test('five parallel creates with one key make one file', async () => {
  const create = () => q.files.create({ path: '/a.md', content: 'A' }, { idempotencyKey: 'one' })
  const ids = (await Promise.all([1, 2, 3, 4, 5].map(create))).map((f) => f.id)
  assert.equal(new Set(ids).size, 1)
})

test('a 5xx on a write says the outcome is unknown, a 4xx does not', async () => {
  const doc = mock.seed('/a.md', 'old')
  const put = () => q.files.replaceContent(doc.id, { baseChangeId: 'chg_bad', content: 'new' })
  mock.faults.push({ match: `PUT /v1/files/${doc.id}/content`, status: 500, code: 'internal_error' })
  await assert.rejects(put(), { outcomeUnknown: true })
  await assert.rejects(put(), { code: 'invalid_base_change', outcomeUnknown: false })
})

test('a long Retry-After goes to the caller instead of retrying early', async () => {
  const { q: client, sent } = stub(() => Response.json({}, { status: 503, headers: { 'Retry-After': '600' } }))
  await assert.rejects(client.files.list(), { status: 503, retryAfterMs: 600_000 })
  assert.equal(sent.length, 1)
})

test('redirects are errors', async () => {
  mock.faults.push({ match: 'POST /v1/files', status: 301, code: 'moved' })
  await assert.rejects(q.files.create({ path: '/a.md', content: '' }), { status: 301 })
})

test('unsupported options cannot replace the request', async () => {
  const options = { body: { path: '/wrong.md', content: '' }, method: 'DELETE', idempotencyKey: 'mine' }
  const file = await q.files.create({ path: '/right.md', content: '' }, options)
  assert.equal(file.path, '/right.md')
  assert.equal(mock.requests[0]?.key, '"mine"')
})
