import type { Http } from '../http.ts'
import type {
  Page, RegexSearchParams, RequestOptions, SearchParams, SearchResult,
} from '../types.ts'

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
