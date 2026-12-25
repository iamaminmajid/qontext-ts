import type { Http } from '../http.ts'
import type {
  CreateFileParams, CreateOptions, File, FileWithContent, RequestOptions, UpdateParams,
  UpdateResponse, UpdateResult,
} from '../types.ts'
import { Collection } from './collection.ts'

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
      method: 'POST', path: this.root, safety: 'keyed', body: params,
      idempotencyKey: options.idempotencyKey, signal: options.signal,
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
