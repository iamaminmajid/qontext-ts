import type { components } from './generated.ts'

export type FieldError = components['schemas']['FieldError']

export type ErrorCode =
  | 'change_conflict'
  | 'content_too_large'
  | 'file_not_found'
  | 'file_protected'
  | 'folder_not_empty'
  | 'folder_not_found'
  | 'forbidden'
  | 'idempotency_conflict'
  | 'idempotency_mismatch'
  | 'internal_error'
  | 'invalid_base_change'
  | 'invalid_cursor'
  | 'invalid_id'
  | 'invalid_request'
  | 'not_found'
  | 'path_already_exists'
  | 'service_unavailable'
  | 'too_many_edits'
  | 'type_mismatch'
  | 'unauthenticated'
  | 'workspace_not_found'
  | (string & {})

export class QontextError extends Error {
  override name = 'QontextError'
}

export interface FailedRequest {
  outcomeUnknown: boolean
  idempotencyKey?: string
  retryAfterMs?: number
}

/** The API answered with an error. */
export class QontextApiError extends QontextError {
  override name = 'QontextApiError'
  readonly status: number
  readonly code: ErrorCode
  readonly detail: string
  /** Quote this when contacting Qontext support. */
  readonly requestId: string | undefined
  readonly errors: FieldError[]
  /** True when a write may have been applied anyway. Read the live state before trying again. */
  readonly outcomeUnknown: boolean
  /** The key sent with a create. Pass it back to retry the same action without duplicating it. */
  readonly idempotencyKey: string | undefined
  /** How long the API asked to wait, if it said. */
  readonly retryAfterMs: number | undefined

  constructor(status: number, body: unknown, request: FailedRequest = { outcomeUnknown: false }) {
    const p = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
    const code = typeof p.code === 'string' ? p.code : 'unknown'
    const detail = typeof p.detail === 'string' ? p.detail : `Request failed with status ${status}`
    super(`${status} ${code}: ${detail}`)
    this.status = status
    this.code = code
    this.detail = detail
    this.requestId = typeof p.requestId === 'string' ? p.requestId : undefined
    this.errors = Array.isArray(p.errors) ? (p.errors as FieldError[]) : []
    this.outcomeUnknown = request.outcomeUnknown
    this.idempotencyKey = request.idempotencyKey
    this.retryAfterMs = request.retryAfterMs
  }
}

/** No usable response arrived: network failure or timeout. */
export class QontextConnectionError extends QontextError {
  override name = 'QontextConnectionError'
  /** True for writes. The server may have applied it, so read the live state before trying again. */
  readonly outcomeUnknown: boolean
  /** The key sent with a create. Pass it back to retry the same action without duplicating it. */
  readonly idempotencyKey: string | undefined

  constructor(message: string, request: FailedRequest, cause?: unknown) {
    super(message, { cause })
    this.outcomeUnknown = request.outcomeUnknown
    this.idempotencyKey = request.idempotencyKey
  }
}
