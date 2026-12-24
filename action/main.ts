import { appendFile, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { Qontext } from '../src/index.ts'
import { readBase, readLocal } from './repo.ts'
import { comment, render } from './report.ts'
import { sync, type Outcome } from './sync.ts'

const env = process.env
const input = (name: string) => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim()

function flag(name: string): boolean {
  const value = input(name).toLowerCase() || 'false'
  if (value !== 'true' && value !== 'false') throw new Error(`${name} must be true or false`)
  return value === 'true'
}

/** Workflow commands are line based, so escape anything that came from outside. */
function log(level: 'error' | 'warning', message: string): void {
  const safe = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  console.log(`::${level}::${safe}`)
}

async function main(): Promise<void> {
  const apiKey = input('api-key')
  if (!apiKey) throw new Error('api-key is empty. Secrets are not available to pull requests from forks.')
  const source = posix.normalize(input('source') || 'docs').replace(/\/+$/, '')
  if (source.startsWith('/') || source.split('/').includes('..')) {
    throw new Error('source must be a folder inside the repository')
  }
  const destination = posix.normalize(input('destination') || '/docs')
  if (!destination.startsWith('/')) throw new Error('destination must start with /')
  const onDrift = input('on-drift') || 'report'
  if (onDrift !== 'report' && onDrift !== 'overwrite') {
    throw new Error('on-drift must be report or overwrite')
  }
  const dryRun = flag('dry-run')
  const deleteRemoved = flag('delete')

  const event = env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8')) : {}
  const workspace = env.GITHUB_WORKSPACE ?? process.cwd()
  const baseSha: string | undefined = event.pull_request?.base?.sha ?? event.before
  const local = await readLocal(workspace, source)
  const base = await readBase(workspace, source, baseSha)
  if (baseSha && !/^0+$/.test(baseSha) && !base) {
    log('warning', 'The previous commit is not in this checkout, so changed files will be reported ' +
      'instead of updated. Set fetch-depth: 0 on actions/checkout.')
  }

  const client = new Qontext({ apiKey, baseUrl: input('base-url') || undefined })
  const entries = await sync(client, { local, base, destination, dryRun, deleteRemoved, onDrift })

  const report = render(entries, dryRun)
  console.log(report)
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, report)

  const count = (...outcomes: Outcome[]) => entries.filter((e) => outcomes.includes(e.outcome)).length
  if (env.GITHUB_OUTPUT) {
    await appendFile(env.GITHUB_OUTPUT, [
      `created=${count('created')}`, `updated=${count('updated', 'merged')}`,
      `in-review=${count('in_review')}`, `drifted=${count('drifted')}`, `failed=${count('failed')}`,
    ].join('\n') + '\n')
  }

  const token = input('github-token')
  if (token && env.GITHUB_REPOSITORY && entries.some((e) => e.outcome !== 'unchanged')) {
    try {
      await comment(
        { apiUrl: env.GITHUB_API_URL ?? 'https://api.github.com', repository: env.GITHUB_REPOSITORY, token },
        event.pull_request?.number, env.GITHUB_SHA, report,
      )
    } catch (error) {
      log('warning', `Could not comment on the pull request: ${(error as Error).message}`)
    }
  }
  if (count('failed') > 0) {
    log('error', `${count('failed')} file(s) failed to sync`)
    process.exitCode = 1
  }
}

main().catch((error: unknown) => {
  log('error', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
