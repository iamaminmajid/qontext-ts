// Runs against the real API in its own folder, then deletes it.
// node --env-file=.env scripts/smoke.ts
import assert from 'node:assert/strict'
import { Qontext } from '../src/index.ts'

const q = new Qontext()
const path = `/qontext-ts-smoke-${Date.now()}`
const folder = await q.folders.create({ path })
console.log('created folder', folder.path)
try {
  const file = await q.files.create({ path: `${path}/hello.md`, content: '# Hello\n\nfirst\n' })
  const read = await q.files.get(file.id)
  console.log('created file, content round-trips exactly:', read.content === '# Hello\n\nfirst\n')

  const update = await q.files.edit(file.id, (text) => text.replace('first', 'second'))
  console.log('update:', update?.status)

  const listed: string[] = []
  for await (const f of q.files.iterate({ pathPrefix: path })) listed.push(f.path)
  assert.deepEqual(listed, [`${path}/hello.md`])
  assert.equal((await q.files.findByPath(`${path}/hello.md`))?.id, file.id)
  console.log('list and findByPath ok')

  const again = await q.folders.create({ path }).then(() => 'succeeds', (e) => e.code)
  console.log('creating an existing folder:', again)
  await q.search.hybrid({ mode: 'passages', query: 'hello', limit: 1 })
  console.log('search ok')
} finally {
  await q.folders.delete(folder.id, { recursive: true })
  console.log('cleaned up')
}
