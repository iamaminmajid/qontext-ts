import { QontextApiError, QontextConnectionError, QontextError } from './errors.ts'
import { parseRetryAfter, retryDelay, type Safety } from './retry.ts'

export interface ClientOptions {
  /** Workspace API key. Defaults to `process.env.QONTEXT_API_KEY`. */
  apiKey?: string
  baseUrl?: string
  /** Retries after the first attempt. Default 3. */
  maxRetries?: number
  /** Per attempt, in milliseconds. Default 30000. */
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

export interface RequestSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  safety: Safety
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
}

export class Http {
  readonly #apiKey: string
  readonly #baseUrl: string
  readonly #maxRetries: number
  readonly #timeoutMs: number
  readonly #fetch: typeof globalThis.fetch

  constructor(options: ClientOptions) {
    const apiKey = (options.apiKey ?? globalThis.process?.env?.QONTEXT_API_KEY)?.trim()
    if (!apiKey) throw new QontextError('Missing API key. Pass { apiKey } or set QONTEXT_API_KEY.')
    // Checked here because fetch would put the whole key in its error message.
    if (!/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new QontextError('The API key contains spaces, line breaks or other invalid characters.')
    }
    this.#apiKey = apiKey
    this.#baseUrl = (options.baseUrl ?? 'https://api.qontext.ai/v1').replace(/\/+$/, '')
    this.#maxRetries = options.maxRetries ?? 3
    this.#timeoutMs = options.timeoutMs ?? 30_000
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  }

  async request<T>(spec: RequestSpec): Promise<{ status: number; body: T }> {
    const url = new URL(this.#baseUrl + spec.path)
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: 'application/json',
    }
    if (spec.body !== undefined) headers['Content-Type'] = 'application/json'
    const idempotencyKey =
      spec.safety === 'keyed' ? (spec.idempotencyKey ?? crypto.randomUUID()) : undefined
    if (idempotencyKey !== undefined) headers['Idempotency-Key'] = quoteKey(idempotencyKey)
    const lost = { outcomeUnknown: spec.safety !== 'read', idempotencyKey }
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body)

    for (let attempt = 0; ; attempt++) {
      spec.signal?.throwIfAborted()
      const timeout = AbortSignal.timeout(this.#timeoutMs)
      const signal = spec.signal ? AbortSignal.any([spec.signal, timeout]) : timeout
      const canRetry = attempt < this.#maxRetries

      let response: Response
      let text: string
      try {
        response = await this.#fetch(url, {
          method: spec.method, headers, body, signal,
          redirect: 'manual', // following one can turn a POST into a GET that looks successful
        })
        text = await response.text()
      } catch (cause) {
        spec.signal?.throwIfAborted()
        const wait = canRetry ? retryDelay(spec.safety, attempt) : undefined
        if (wait !== undefined) {
          await sleep(wait, spec.signal)
          continue
        }
        const reason = timeout.aborted ? `timed out after ${this.#timeoutMs}ms` : 'failed'
        throw new QontextConnectionError(`${spec.method} ${spec.path} ${reason}`, lost, cause)
      }

      if (response.ok) {
        if (response.status === 204) return { status: 204, body: undefined as T }
        const parsed = parseJson(text)
        if (parsed === undefined) {
          throw new QontextConnectionError(
            `${spec.method} ${spec.path} returned ${response.status} without valid JSON`,
            lost,
          )
        }
        return { status: response.status, body: parsed as T }
      }

      const problem = parseJson(text)
      const code = (problem as { code?: unknown } | undefined)?.code
      const error = new QontextApiError(response.status, problem, {
        outcomeUnknown:
          spec.safety !== 'read' && (response.status >= 500 || code === 'idempotency_conflict'),
        idempotencyKey,
        retryAfterMs: parseRetryAfter(response.headers.get('Retry-After')),
      })
      const wait = canRetry ? retryDelay(spec.safety, attempt, error) : undefined
      if (wait === undefined) throw error
      await sleep(wait, spec.signal)
    }
  }
}

function quoteKey(key: string): string {
  if (!/^[\x20-\x7e]{1,255}$/.test(key) || /["\\]/.test(key)) {
    throw new QontextError(
      'idempotencyKey must be 1 to 255 printable ASCII characters, without quotes or backslashes.',
    )
  }
  return `"${key}"`
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
