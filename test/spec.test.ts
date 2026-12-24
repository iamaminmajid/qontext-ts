import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Ajv } from 'ajv'
import { Qontext } from '../src/index.ts'

// Checks what the client really sends against Qontext's own spec, not against our mock.
const spec = JSON.parse(readFileSync(join(import.meta.dirname, '../openapi.json'), 'utf8'))
const ajv = new Ajv({ strict: false, validateFormats: false })
ajv.addSchema(spec, 'spec')

const operations = Object.entries<any>(spec.paths).flatMap(([path, methods]) =>
  Object.entries<any>(methods).map(([method, operation]) => ({
    method: method.toUpperCase(),
    pattern: new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`),
    path,
    operation,
  })))

const used = new Set<string>()
function check(url: URL, init: RequestInit): void {
  const found = operations.find((o) => o.method === init.method && o.pattern.test(url.pathname))
  assert.ok(found, `${init.method} ${url.pathname} is not in the spec`)
  const { operation, path } = found
  used.add(operation.operationId)
  const parameters: any[] = (operation.parameters ?? []).map((p: any) =>
    p.$ref ? spec.components.parameters[p.$ref.split('/').pop()] : p)

  for (const [name, value] of url.searchParams) {
    const parameter = parameters.find((p) => p.in === 'query' && p.name === name)
    assert.ok(parameter, `${path} has no query parameter ${name}`)
    const type = parameter.schema.type
    const parsed = type === 'string' ? value : JSON.parse(value)
    assert.ok(ajv.validate(parameter.schema, parsed), `${path} ${name}: ${ajv.errorsText()}`)
  }
  const key = new Headers(init.headers).get('Idempotency-Key')
  if (key) {
    const parameter = parameters.find((p) => p.in === 'header' && p.name === 'Idempotency-Key')
    assert.ok(parameter && ajv.validate(parameter.schema, key), `${path} idempotency key`)
  }
  assert.equal(init.body !== undefined, operation.requestBody !== undefined, `${path} body`)
  if (init.body) {
    const pointer = `spec#/paths/${path.replace(/~/g, '~0').replace(/\//g, '~1').replace(/[{}]/g, encodeURIComponent)}` +
      `/${init.method!.toLowerCase()}/requestBody/content/application~1json/schema`
    const validate = ajv.getSchema(pointer)
    assert.ok(validate, `no body schema at ${pointer}`)
    assert.ok(validate(JSON.parse(init.body as string)), `${path}: ${ajv.errorsText(validate.errors)}`)
  }
}

test('every request the client can send is valid against the spec', async () => {
  const q = new Qontext({
    apiKey: 'k',
    fetch: async (url, init) => {
      check(url as URL, init!)
      return init!.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : Response.json({ data: [], hasMore: false, nextCursor: null, content: 'old', lastChangeId: 'chg_1' })
    },
  })
  const { files, folders, search } = q
  for (const c of [files, folders]) {
    await c.list({ limit: 1000, cursor: 'c', pathPrefix: '/a' })
    await c.list({ path: '/a' })
    await c.list({ parentId: 'dir_1' })
    await c.get('id_1')
    await c.rename('id_1', 'b')
    await c.move('id_1', 'dir_1')
    await c.move('id_1', null)
    await c.delete('id_1')
  }
  await folders.delete('dir_1', { recursive: true })
  await files.create({ path: '/a.md', content: '' })
  await files.create({ parentId: null, name: 'a.md', content: '' }, { idempotencyKey: 'mine' })
  await folders.create({ path: '/a' })
  await folders.create({ parentId: 'dir_1', name: 'a' })
  await files.setProtected('doc_1', true)
  await files.edit('doc_1', () => 'new')
  const params = { mode: 'passages', query: 'x', limit: 500, includeSources: false } as const
  for (const kind of ['semantic', 'keyword', 'hybrid'] as const) await search[kind]({ ...params, expandQuery: true })
  await search.regex(params)

  const missing = operations.map((o) => o.operation.operationId as string)
    .filter((id) => !used.has(id) && !/change/i.test(id))
  assert.deepEqual(missing, [], 'endpoints the client does not cover')
})
