import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { File } from '../src/index.ts'

interface Doc { id: string; path: string; content: string; protected: boolean; lastChangeId: string }
interface Recorded { method: string; path: string; key: string | undefined; body: any }
type Fault = { match: string; status?: number; code?: string; retryAfter?: string; drop?: 'before' | 'after' }

/** In-memory stand-in for the documented API behaviour, plus the GitHub comment endpoints. */
export async function startMock() {
  const docs = new Map<string, Doc>()
  const folders = new Set<string>()
  const protectedFolders = new Set<string>()
  const requests: Recorded[] = []
  const faults: Fault[] = []
  const comments: { id: number; body: string }[] = []
  const history = new Map<string, string>()
  const replays = new Map<string, { request: string; status: number; body: unknown }>()
  let n = 0
  const nextChange = (content: string) => {
    const id = `chg_${++n}`
    history.set(id, content)
    return id
  }
  const view = (d: Doc): File => ({
    object: 'file', id: d.id, path: d.path, name: d.path.split('/').pop()!, parentId: null,
    parentPath: d.path.slice(0, d.path.lastIndexOf('/')) || '/', protected: d.protected,
    lastChangeId: d.lastChangeId, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  })
  const problem = (status: number, code: string) =>
    ({ status, body: { type: 'about:blank', title: code, status, code, detail: `detail ${code}`, requestId: 'req_1' } })

  const seed = (path: string, content: string, isProtected = false) => {
    const d = { id: `doc_${++n}`, path, content, protected: isProtected, lastChangeId: nextChange(content) }
    docs.set(d.id, d)
    folders.add(path.slice(0, path.lastIndexOf('/')))
    return d
  }
  const editLive = (d: Doc, content: string) => {
    d.content = content
    d.lastChangeId = nextChange(content)
  }

  const handle = (method: string, url: URL, body: any): { status: number; body?: unknown } => {
    const path = url.pathname
    if (path.startsWith('/gh/')) {
      if (path.endsWith('/pulls')) return { status: 200, body: [{ number: 7 }] }
      if (method === 'GET') return { status: 200, body: comments }
      if (method === 'POST') { comments.push({ id: ++n, body: body.body }); return { status: 201, body: {} } }
      comments.find((c) => path.endsWith(`/${c.id}`))!.body = body.body
      return { status: 200, body: {} }
    }
    if (path === '/v1/files' && method === 'GET') {
      const prefix = url.searchParams.get('path_prefix')
      const exact = url.searchParams.get('path')
      const all = [...docs.values()].filter((d) =>
        (!prefix || d.path.startsWith(prefix + '/')) && (!exact || d.path === exact))
      const size = 2 // smaller than requested, which the API allows
      const start = Number(url.searchParams.get('cursor') ?? 0)
      const hasMore = start + size < all.length
      return { status: 200, body: { object: 'list', url: path, hasMore,
        nextCursor: hasMore ? String(start + size) : null, data: all.slice(start, start + size).map(view) } }
    }
    if (path === '/v1/files' && method === 'POST') {
      if ([...docs.values()].some((d) => d.path === body.path)) return problem(409, 'path_already_exists')
      return { status: 201, body: view(seed(body.path, body.content)) }
    }
    if (path === '/v1/folders' && method === 'GET') {
      const exact = url.searchParams.get('path')!
      return { status: 200, body: { object: 'list', url: path, hasMore: false, nextCursor: null,
        data: [{ object: 'folder', path: exact, protected: protectedFolders.has(exact) }] } }
    }
    if (path === '/v1/folders' && method === 'POST') {
      if (folders.has(body.path)) return problem(409, 'path_already_exists')
      folders.add(body.path)
      return { status: 201, body: { object: 'folder', id: `dir_${++n}`, path: body.path } }
    }
    if (path.startsWith('/v1/search/')) return { status: 200, body: { object: 'list', data: [{ kind: 'passage', text: 'hit' }] } }
    const doc = docs.get(path.split('/')[3] ?? '')
    if (!doc) return problem(404, 'file_not_found')
    if (method === 'GET') return { status: 200, body: { ...view(doc), content: doc.content } }
    const locked = doc.protected || [...protectedFolders].some((f) => doc.path.startsWith(f + '/'))
    if (method === 'DELETE') {
      if (locked) return problem(409, 'file_protected')
      docs.delete(doc.id)
      return { status: 204 }
    }
    if (method === 'PUT') {
      const base = history.get(body.baseChangeId)
      if (base === undefined) return problem(400, 'invalid_base_change')
      const stale = body.baseChangeId !== doc.lastChangeId
      if (locked || stale) {
        return { status: 202, body: { object: 'change', id: `chg_${++n}`, status: 'in_review',
          reason: locked ? 'protected' : 'conflict', fileIds: [doc.id], createdAt: '' } }
      }
      editLive(doc, body.content)
      return { status: 200, body: { object: 'edit', file: view(doc), content: doc.content } }
    }
    return problem(400, 'invalid_request')
  }

  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const url = new URL(req.url!, 'http://mock')
    const key = req.headers['idempotency-key'] as string | undefined
    const body = raw ? JSON.parse(raw) : undefined
    requests.push({ method: req.method!, path: url.pathname, key, body })
    const at = faults.findIndex((f) => f.match === `${req.method} ${url.pathname}`)
    const fault = at >= 0 ? faults.splice(at, 1)[0] : undefined
    if (fault?.drop === 'before') return void req.socket.destroy()

    let result: { status: number; body?: unknown }
    const saved = key ? replays.get(key) : undefined
    if (!url.pathname.startsWith('/gh/') && req.headers.authorization !== 'Bearer test-key') result = problem(401, 'unauthenticated')
    else if (saved) result = saved.request === raw ? saved : problem(422, 'idempotency_mismatch')
    else if (fault?.status) {
      result = problem(fault.status, fault.code!)
      if (key && fault.status === 500) replays.set(key, { request: raw, ...result, body: result.body })
    } else {
      result = handle(req.method!, url, body)
      if (key) replays.set(key, { request: raw, status: result.status, body: result.body })
    }
    if (fault?.drop === 'after') return void req.socket.destroy()
    res.writeHead(result.status, { 'Content-Type': 'application/json', ...(fault?.retryAfter ? { 'Retry-After': fault.retryAfter } : {}) })
    res.end(result.body === undefined ? undefined : JSON.stringify(result.body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    origin, baseUrl: `${origin}/v1`, docs, requests, faults, comments, protectedFolders, seed, editLive,
    byPath: (p: string) => [...docs.values()].find((d) => d.path === p),
    close: () => { server.closeAllConnections(); server.close() },
  }
}
