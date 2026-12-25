import type { Http } from '../http.ts'
import type { CreateFolderParams, CreateOptions, Folder, RequestOptions } from '../types.ts'
import { Collection } from './collection.ts'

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
      method: 'POST', path: this.root, safety: 'keyed', body: params,
      idempotencyKey: options.idempotencyKey, signal: options.signal,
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
