import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** Markdown files under `source`. Symlinks and dot folders are skipped. */
export async function readLocal(workspace: string, source: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(join(workspace, source, relative), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = posix.join(relative, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && path.endsWith('.md')) {
        files.set(path, await readFile(join(workspace, source, path), 'utf8'))
      }
    }
  }
  await walk('')
  return files
}

/** The same files at an earlier commit, or undefined if that commit is not available. */
export async function readBase(
  workspace: string, source: string, sha: string | undefined,
): Promise<Map<string, string> | undefined> {
  if (!sha || !/^[0-9a-f]{40,64}$/.test(sha) || /^0+$/.test(sha)) return undefined
  const git = async (...args: string[]) =>
    (await exec('git', args, { cwd: workspace, maxBuffer: 64 * 1024 * 1024 })).stdout
  try {
    await git('cat-file', '-e', `${sha}^{commit}`)
  } catch {
    return undefined
  }
  const files = new Map<string, string>()
  const prefix = source === '.' ? '' : `${source}/`
  const tree = await git('ls-tree', '-r', '-z', sha, '--', source === '.' ? '.' : prefix)
  for (const line of tree.split('\0')) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const [mode, , blob] = line.slice(0, tab).split(' ')
    const path = line.slice(tab + 1)
    const relative = path.slice(prefix.length)
    const hidden = relative.split('/').some((p) => p.startsWith('.') || p === 'node_modules')
    if (!mode?.startsWith('100') || !relative.endsWith('.md') || hidden) continue
    files.set(relative, await git('cat-file', 'blob', blob!))
  }
  return files
}
