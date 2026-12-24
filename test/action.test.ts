import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { startMock } from './mock.ts'

// Runs the committed bundle as a separate process, the way GitHub does.
const bundle = join(import.meta.dirname, '../action/dist/index.cjs')
let mock: Awaited<ReturnType<typeof startMock>>
let repo: string
const git = (...args: string[]) => execFileSync('git',
  ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim()
const write = (path: string, content: string) => writeFileSync(join(repo, path), content)
const commit = () => { git('add', '-A'); git('commit', '-qm', 'x'); return git('rev-parse', 'HEAD') }

function run(event: object, inputs: Record<string, string> = {}) {
  const eventPath = join(repo, '.git', 'event.json')
  const output = join(repo, '.git', 'output')
  writeFileSync(eventPath, JSON.stringify(event))
  writeFileSync(output, '')
  const all = { 'api-key': 'test-key', 'base-url': mock.baseUrl, 'github-token': 'gh', ...inputs }
  const env = {
    PATH: process.env.PATH, GITHUB_WORKSPACE: repo, GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output,
    GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: git('rev-parse', 'HEAD'), GITHUB_API_URL: `${mock.origin}/gh`,
    ...Object.fromEntries(Object.entries(all).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])),
  }
  return new Promise<{ code: number; stdout: string; output: string }>((resolve) =>
    execFile(process.execPath, [bundle], { env }, (error, stdout) =>
      resolve({ code: error ? 1 : 0, stdout, output: readFileSync(output, 'utf8') })))
}

beforeEach(async () => {
  mock = await startMock()
  repo = mkdtempSync(join(tmpdir(), 'qontext-'))
  mkdirSync(join(repo, 'docs/guides'), { recursive: true })
  git('init', '-q')
})
afterEach(() => { mock.close(); rmSync(repo, { recursive: true, force: true }) })

test('first run creates nested files and comments, second run does nothing', async () => {
  write('docs/a.md', 'A'); write('docs/guides/ü b.md', 'B'); write('docs/skip.txt', 'no')
  symlinkSync('/etc/hostname', join(repo, 'docs/link.md'))
  const sha = commit()
  const first = await run({ before: '0'.repeat(40) })
  assert.equal(first.code, 0, first.stdout)
  assert.match(first.output, /created=2/)
  assert.equal(mock.byPath('/docs/guides/ü b.md')?.content, 'B')
  assert.equal(mock.docs.size, 2)
  assert.equal(mock.comments.length, 1)
  const second = await run({ before: sha })
  assert.match(second.output, /created=0\nupdated=0/)
})

test('updates what the push changed, sends protected files to review, reuses one comment', async () => {
  write('docs/a.md', 'A1'); write('docs/b.md', 'B1')
  const before = commit()
  const a = mock.seed('/docs/a.md', 'A1')
  const b = mock.seed('/docs/b.md', 'B1', true)
  write('docs/a.md', 'A2'); write('docs/b.md', 'B2')
  commit()
  const preview = await run({ pull_request: { number: 7, base: { sha: before } } }, { 'dry-run': 'true' })
  assert.equal(preview.code, 0)
  assert.equal(a.content, 'A1')
  assert.match(mock.comments[0]!.body, /preview/)
  const result = await run({ before })
  assert.match(result.output, /updated=1\nin-review=1/)
  assert.equal(a.content, 'A2')
  assert.equal(b.content, 'B1')
  assert.equal(mock.comments.length, 1)
  assert.match(mock.comments[0]!.body, /Needs review .*b\.md/)
})

test('an edit made in Qontext is never overwritten unless asked', async () => {
  write('docs/a.md', 'A1')
  const before = commit()
  const a = mock.seed('/docs/a.md', 'edited in Qontext')
  write('docs/a.md', 'A2')
  commit()
  assert.match((await run({ before })).output, /drifted=1/)
  assert.equal(a.content, 'edited in Qontext')
  await run({ before }, { 'on-drift': 'overwrite' })
  assert.equal(a.content, 'A2')
})

test('deletes only when enabled, and only files the repo deleted', async () => {
  write('docs/a.md', 'A'); write('docs/b.md', 'B'); write('docs/keep.md', 'K')
  const before = commit()
  mock.seed('/docs/a.md', 'A'); mock.seed('/docs/b.md', 'newer in Qontext')
  mock.seed('/docs/keep.md', 'K'); mock.seed('/docs/qontext-only.md', 'Q')
  rmSync(join(repo, 'docs/a.md')); rmSync(join(repo, 'docs/b.md'))
  commit()
  await run({ before })
  assert.equal(mock.docs.size, 4)
  assert.match((await run({ before }, { delete: 'true' })).output, /drifted=1/)
  assert.deepEqual([...mock.docs.values()].map((d) => d.path).sort(),
    ['/docs/b.md', '/docs/keep.md', '/docs/qontext-only.md'])
})

test('a lost response is checked, not resent', async () => {
  write('docs/a.md', 'A1')
  const before = commit()
  const a = mock.seed('/docs/a.md', 'A1')
  write('docs/a.md', 'A2')
  commit()
  mock.faults.push({ match: `PUT /v1/files/${a.id}/content`, drop: 'after' })
  const result = await run({ before })
  assert.match(result.output, /updated=1/)
  assert.equal(mock.requests.filter((r) => r.method === 'PUT').length, 1)
})

test('one bad file fails the job without blocking the others, a bad key stops it', async () => {
  write('docs/a.md', 'x'.repeat(51_201)); write('docs/b.md', 'B')
  commit()
  const result = await run({})
  assert.equal(result.code, 1)
  assert.match(result.output, /created=1[\s\S]*failed=1/)
  const denied = await run({}, { 'api-key': 'wrong' })
  assert.equal(denied.code, 1)
  assert.match(denied.stdout, /::error::401 unauthenticated/)
  assert.ok(!denied.stdout.includes('wrong'))
})

test('the preview sees protection inherited from a folder', async () => {
  write('docs/guides/a.md', 'A1')
  const before = commit()
  mock.seed('/docs/guides/a.md', 'A1')
  mock.protectedFolders.add('/docs')
  write('docs/guides/a.md', 'A2')
  commit()
  const preview = await run({ pull_request: { number: 7, base: { sha: before } } }, { 'dry-run': 'true' })
  assert.match(preview.output, /updated=0\nin-review=1/)
  assert.match((await run({ before })).output, /updated=0\nin-review=1/)
})

test('a 500 on an update is checked against the live file', async () => {
  write('docs/a.md', 'A1')
  const before = commit()
  const a = mock.seed('/docs/a.md', 'A1')
  write('docs/a.md', 'A2')
  commit()
  mock.faults.push({ match: `PUT /v1/files/${a.id}/content`, status: 500, code: 'internal_error' })
  const result = await run({ before })
  assert.equal(result.code, 1)
  assert.match(result.stdout, /internal_error.*may be waiting for review/)
})
