import type { Entry, Outcome } from './sync.ts'

const LABELS: [Outcome, string][] = [
  ['failed', 'Failed'],
  ['in_review', 'Needs review'],
  ['drifted', 'Edited in Qontext, left alone'],
  ['merged', 'Merged'],
  ['created', 'Created'],
  ['updated', 'Updated'],
  ['deleted', 'Deleted'],
]

export const MARKER = '<!-- qontext-ts:sync -->'
const MAX_ROWS = 200

export function render(entries: Entry[], dryRun: boolean): string {
  const lines = [MARKER, `### Qontext sync${dryRun ? ' preview' : ''}`, '']
  const rows = LABELS.flatMap(([outcome, label]) =>
    entries.filter((e) => e.outcome === outcome).map((e) =>
      `| ${label} | ${cell(e.path)} | ${e.note ? cell(e.note) : ''} |`),
  )
  if (rows.length === 0) lines.push('Everything is up to date.')
  else {
    if (dryRun) lines.push('Nothing has been written yet. On merge:', '')
    lines.push('| Result | File | Note |', '| --- | --- | --- |', ...rows.slice(0, MAX_ROWS))
    if (rows.length > MAX_ROWS) lines.push('', `And ${rows.length - MAX_ROWS} more.`)
  }
  return lines.join('\n') + '\n'
}

/** File names and API messages are not ours, so keep them from becoming markup or mentions. */
function cell(text: string): string {
  return '`' + text.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").replace(/\|/g, '\\|') + '`'
}

export interface GitHubTarget {
  apiUrl: string
  repository: string
  token: string
}

export async function comment(
  target: GitHubTarget, pr: number | undefined, sha: string | undefined, body: string,
): Promise<boolean> {
  const call = async <T>(method: string, path: string, payload?: object): Promise<T> => {
    const response = await fetch(`${target.apiUrl}/repos/${target.repository}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${target.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: payload && JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error(`GitHub ${method} ${path} returned ${response.status}`)
    return (await response.json()) as T
  }

  // A push has no pull request in its event, so look up the one that produced the commit.
  const number = pr ?? (sha
    ? (await call<{ number: number }[]>('GET', `/commits/${sha}/pulls`))[0]?.number
    : undefined)
  if (!number) return false

  for (let page = 1; ; page++) {
    const comments = await call<{ id: number; body?: string }[]>(
      'GET', `/issues/${number}/comments?per_page=100&page=${page}`)
    const ours = comments.find((c) => c.body?.startsWith(MARKER))
    if (ours) {
      await call('PATCH', `/issues/comments/${ours.id}`, { body })
      return true
    }
    if (comments.length < 100) break
  }
  await call('POST', `/issues/${number}/comments`, { body })
  return true
}
