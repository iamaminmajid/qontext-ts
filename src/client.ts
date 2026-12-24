import { QontextError } from './errors.ts'
import { Http, type ClientOptions } from './http.ts'
import type {
  CreateFileParams, CreateFolderParams, CreateOptions, File, FileWithContent,
  Folder, ListParams, ListQuery, Page, RegexSearchParams, RequestOptions, SearchParams, SearchResult,
  UpdateParams, UpdateResponse, UpdateResult,
} from './types.ts'

export class Qontext {
  readonly files: Files
  readonly folders: Folders
  readonly search: Search

  constructor(options: ClientOptions = {}) {
    const http = new Http(options)
    this.files = new Files(http)
    this.folders = new Folders(http)
    this.search = new Search(http)
  }
}

abstract class Collection<T> {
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

export class Files extends Collection<File> {
  constructor(http: Http) {
    super(http, '/files')
  }

  async get(id: string, options: RequestOptions = {}): Promise<FileWithContent> {
    const { body } = await this.http.request<FileWithContent>({
      method: 'GET', path: this.at(id), safety: 'read', signal: options.signal,
    })
    return body
  }

  /** The file at an exact path, or undefined if there is none this key can read. */
  async findByPath(path: string, options: RequestOptions = {}): Promise<File | undefined> {
    for await (const file of this.iterate({ path }, options)) return file
    return undefined
  }

  /** With a `path`, missing parent folders are created too. Fails if the path already exists. */
  async create(params: CreateFileParams, options: CreateOptions = {}): Promise<File> {
    const { body } = await this.http.request<File>({
      method: 'POST', path: this.root, safety: 'keyed', body: params, ...options,
    })
    return body
  }

  /**
   * Replace a file's full content. `baseChangeId` must be the `lastChangeId` of the version
   * your content is based on, otherwise you can overwrite someone else's edit.
   */
  async replaceContent(
    id: string,
    params: UpdateParams,
    options: RequestOptions = {},
  ): Promise<UpdateResult> {
    const { status, body } = await this.http.request<UpdateResponse[200 | 202]>({
      method: 'PUT', path: `${this.at(id)}/content`, safety: 'write', body: params,
      signal: options.signal,
    })
    if (status === 202) return { status: 'in_review', change: body as UpdateResponse[202] }
    const live = body as UpdateResponse[200]
    return { status: 'live', file: live.file, content: live.content }
  }

  /**
   * Read, transform, write back against the version that was read.
   * Returns undefined, without writing, if the content did not change.
   */
  async edit(
    id: string,
    transform: (content: string, file: FileWithContent) => string | Promise<string>,
    options: RequestOptions = {},
  ): Promise<UpdateResult | undefined> {
    const file = await this.get(id, options)
    const content = await transform(file.content, file)
    if (content === file.content) return undefined
    return this.replaceContent(id, { baseChangeId: file.lastChangeId, content }, options)
  }

  setProtected(id: string, value: boolean, options: RequestOptions = {}): Promise<File> {
    return this.patch(id, { protected: value }, options)
  }
}

export class Folders extends Collection<Folder> {
  constructor(http: Http) {
    super(http, '/folders')
  }

  async get(id: string, options: RequestOptions = {}): Promise<Folder> {
    const { body } = await this.http.request<Folder>({
      method: 'GET', path: this.at(id), safety: 'read', signal: options.signal,
    })
    return body
  }

  /** With a `path`, missing parent folders are created too. Fails if the path already exists. */
  async create(params: CreateFolderParams, options: CreateOptions = {}): Promise<Folder> {
    const { body } = await this.http.request<Folder>({
      method: 'POST', path: this.root, safety: 'keyed', body: params, ...options,
    })
    return body
  }

  /** Refuses a folder that is not empty unless `recursive` is set. */
  override async delete(
    id: string,
    options: RequestOptions & { recursive?: boolean } = {},
  ): Promise<void> {
    await this.http.request({
      method: 'DELETE', path: this.at(id), safety: 'write',
      query: { recursive: options.recursive }, signal: options.signal,
    })
  }
}

export class Search {
  readonly #http: Http

  constructor(http: Http) {
    this.#http = http
  }

  /** By meaning. */
  semantic(params: SearchParams, options?: RequestOptions): Promise<SearchResult[]> {
    return this.#run('semantic', params, options)
  }

  /** By word match. */
  keyword(params: SearchParams, options?: RequestOptions): Promise<SearchResult[]> {
    return this.#run('keyword', params, options)
  }

  /** Meaning and words combined. */
  hybrid(params: SearchParams, options?: RequestOptions): Promise<SearchResult[]> {
    return this.#run('hybrid', params, options)
  }

  /** Case-sensitive RE2 pattern. Results are not ranked. */
  regex(params: RegexSearchParams, options?: RequestOptions): Promise<SearchResult[]> {
    return this.#run('regex', params, options)
  }

  async #run(kind: string, params: object, options: RequestOptions = {}): Promise<SearchResult[]> {
    // Search is a POST with no side effects. Leaving the idempotency key off lets a retry
    // reach the search engine again instead of replaying a stored failure.
    const { body } = await this.#http.request<Page<SearchResult>>({
      method: 'POST', path: `/search/${kind}`, safety: 'read', body: params,
      signal: options.signal,
    })
    return body.data
  }
}
