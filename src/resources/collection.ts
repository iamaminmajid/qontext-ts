import { QontextError } from '../errors.ts'
import type { Http } from '../http.ts'
import type { ListParams, ListQuery, Page, RequestOptions } from '../types.ts'

/** What files and folders have in common. */
export abstract class Collection<T> {
  protected readonly http: Http
  protected readonly root: string

  constructor(http: Http, root: string) {
    this.http = http
    this.root = root
  }

  /** One page. Use `iterate` to walk all of them. */
  async list(params: ListParams = {}, options: RequestOptions = {}): Promise<Page<T>> {
    const { body } = await this.http.request<Page<T>>({
      method: 'GET', path: this.root, safety: 'read', signal: options.signal,
      query: {
        limit: params.limit, cursor: params.cursor, path: params.path,
        path_prefix: params.pathPrefix, parent_id: params.parentId,
      } satisfies ListQuery,
    })
    return body
  }

  /** Every item across all pages, fetched as you go. */
  async *iterate(params: ListParams = {}, options: RequestOptions = {}): AsyncGenerator<T, void> {
    let cursor = params.cursor
    while (true) {
      const page = await this.list({ ...params, cursor }, options)
      yield* page.data
      // A page can be short or empty while more remain, so hasMore decides.
      if (!page.hasMore) return
      // Stopping quietly here would pass off a partial list as a complete one.
      if (!page.nextCursor || page.nextCursor === cursor) {
        throw new QontextError(`${this.root} reported more results without a new cursor`)
      }
      cursor = page.nextCursor
    }
  }

  async delete(id: string, options: RequestOptions = {}): Promise<void> {
    await this.http.request({
      method: 'DELETE', path: this.at(id), safety: 'write', signal: options.signal,
    })
  }

  rename(id: string, name: string, options: RequestOptions = {}): Promise<T> {
    return this.patch(id, { name }, options)
  }

  /** Pass `null` to move to the root. */
  move(id: string, parentId: string | null, options: RequestOptions = {}): Promise<T> {
    return this.patch(id, { parentId }, options)
  }

  /** An empty id would address the whole collection, and `..` would climb out of it. */
  protected at(id: string): string {
    if (typeof id !== 'string' || id.trim() === '' || id === '.' || id === '..') {
      throw new QontextError(`Invalid id for ${this.root}: ${JSON.stringify(id)}`)
    }
    return `${this.root}/${encodeURIComponent(id)}`
  }

  protected async patch(id: string, body: object, options: RequestOptions): Promise<T> {
    const response = await this.http.request<T>({
      method: 'PATCH', path: this.at(id), safety: 'write', body, signal: options.signal,
    })
    return response.body
  }
}
