import { QontextApiError, QontextConnectionError, type File, type Qontext } from '../src/index.ts'

export type Outcome =
  | 'created' | 'updated' | 'merged' | 'in_review' | 'deleted' | 'drifted' | 'unchanged' | 'failed'

export interface Entry {
  path: string
  outcome: Outcome
  note?: string
}

export interface SyncOptions {
  /** Markdown files in the repo now, keyed by path relative to the source folder. */
  local: Map<string, string>
  /** The same folder before this push. Undefined when there is nothing to compare with. */
  base: Map<string, string> | undefined
  destination: string
  dryRun: boolean
  deleteRemoved: boolean
  onDrift: 'report' | 'overwrite'
}

const MAX_CONTENT = 51_200

/**
 * The safety rule: only overwrite live content that matches what the repo had before this push.
 * If it differs, someone edited it in Qontext. Sending the current lastChangeId would tell the
 * API we had seen that edit, and it would be lost without a conflict.
 */
export async function sync(client: Qontext, options: SyncOptions): Promise<Entry[]> {
  const { local, base, dryRun } = options
  const root = options.destination.replace(/\/+$/, '')
  const remote = new Map<string, File>()
  const listing = root ? { pathPrefix: root, limit: 1000 } : { limit: 1000 }
  for await (const file of client.files.iterate(listing)) remote.set(file.path, file)

  const folders = new Map<string, Promise<boolean>>()
  const entries: Entry[] = []

  const attempt = async (path: string, run: () => Promise<Omit<Entry, 'path'>>) => {
    try {
      entries.push({ path, ...(await run()) })
    } catch (error) {
      // A bad key fails every file the same way, so stop at the first.
      if (error instanceof QontextApiError && error.status === 401) throw error
      entries.push({ path, outcome: 'failed', note: describe(error) })
    }
  }

  for (const [relative, content] of [...local].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const path = `${root}/${relative}`
    await attempt(path, async () => {
      const file = remote.get(path)
      const before = base?.get(relative)
      if (file && before !== undefined && same(before, content)) return { outcome: 'unchanged' }
      if (content.length > MAX_CONTENT) {
        return { outcome: 'failed', note: `${content.length} characters, the limit is ${MAX_CONTENT}` }
      }
      if (!file) {
        if (!dryRun) await client.files.create({ path, content })
        return { outcome: 'created' }
      }

      const live = await client.files.get(file.id)
      if (same(live.content, content)) return { outcome: 'unchanged' }
      const drifted = before === undefined || !same(live.content, before)
      if (drifted && options.onDrift === 'report') {
        return {
          outcome: 'drifted',
          note: before === undefined
            ? 'Differs in Qontext, and there is no earlier repo version to compare with'
            : 'Qontext has a version this repo has not seen',
        }
      }
      if (dryRun) {
        return (await needsReview(client, live, folders))
          ? { outcome: 'in_review', note: 'Protected, will need review' }
          : { outcome: 'updated' }
      }

      try {
        const result = await client.files.replaceContent(file.id, {
          baseChangeId: live.lastChangeId, content,
        })
        if (result.status === 'in_review') {
          const why = result.change.reason === 'protected' ? 'Protected' : 'Conflicting edit'
          return { outcome: 'in_review', note: `${why}, change ${result.change.id}` }
        }
        return same(result.content, content)
          ? { outcome: 'updated' }
          : { outcome: 'merged', note: 'Combined with an edit made in Qontext at the same time' }
      } catch (error) {
        const unsure = error instanceof QontextConnectionError || error instanceof QontextApiError
        if (!unsure || !error.outcomeUnknown) throw error
        // The write may have landed. Read it back instead of sending it twice.
        if (same((await client.files.get(file.id)).content, content)) return { outcome: 'updated' }
        return {
          outcome: 'failed',
          note: `${describe(error)}. The change is not live, but it may be waiting for review`,
        }
      }
    })
  }

  if (options.deleteRemoved && base) {
    for (const [relative, before] of base) {
      const path = `${root}/${relative}`
      const file = remote.get(path)
      if (local.has(relative) || !file) continue
      await attempt(path, async () => {
        const live = await client.files.get(file.id)
        if (!same(live.content, before) && options.onDrift === 'report') {
          return { outcome: 'drifted', note: 'Deleted in the repo, but Qontext has a newer version' }
        }
        if (await needsReview(client, live, folders)) {
          return { outcome: 'failed', note: 'Protected files cannot be deleted' }
        }
        if (!dryRun) await client.files.delete(file.id)
        return { outcome: 'deleted' }
      })
    }
  }
  return entries
}

/** A file needs review if it, or any folder above it, is protected. Only the own flag is on the file. */
async function needsReview(
  client: Qontext, file: File, seen: Map<string, Promise<boolean>>,
): Promise<boolean> {
  if (file.protected) return true
  const parts = file.path.split('/').slice(1, -1)
  for (let depth = 1; depth <= parts.length; depth++) {
    const path = '/' + parts.slice(0, depth).join('/')
    let check = seen.get(path)
    if (!check) {
      check = client.folders.list({ path }).then((page) => page.data[0]?.protected === true)
      seen.set(path, check)
    }
    if (await check) return true
  }
  return false
}

/** Line endings and trailing blank lines are not edits. */
function same(a: string, b: string): boolean {
  const clean = (text: string) => text.replace(/\r\n/g, '\n').trimEnd()
  return clean(a) === clean(b)
}

function describe(error: unknown): string {
  if (error instanceof QontextApiError) {
    return `${error.code}: ${error.detail}${error.requestId ? ` (request ${error.requestId})` : ''}`
  }
  return error instanceof Error ? error.message : String(error)
}
