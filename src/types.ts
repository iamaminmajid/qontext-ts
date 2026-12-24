import type { components, operations } from './generated.ts'

// Everything the API defines comes from generated.ts, so a change in Qontext's spec that
// affects this client fails the typecheck. Only names and docs are added here.
type Schemas = components['schemas']

/**
 * `protected` is the file's own setting. A file in a protected folder needs review even when
 * it is false. Send `lastChangeId` back as `baseChangeId` when you replace content you read.
 */
export type File = Schemas['File']
export type FileWithContent = Schemas['FileWithContent']
export type Folder = Schemas['Folder']

/** `reason` is `protected` if the file needs review, `conflict` if the edits could not be merged. */
export type ChangeInReview = Schemas['ChangeInReview']

export interface Page<T> extends Omit<Schemas['FileList'], 'data'> {
  data: T[]
}

/** A content update is either live or waiting for review. Check `status` before assuming it landed. */
export type UpdateResult =
  | { status: 'live'; file: File; content: string }
  | { status: 'in_review'; change: ChangeInReview }

/** The raw response bodies behind `UpdateResult`, by status code. */
export type UpdateResponse = {
  [Status in 200 | 202]:
    operations['replaceFileContent']['responses'][Status]['content']['application/json']
}

export type UpdateParams = Schemas['EditFileRequest']

export type ListParams = {
  /** Page size, 1 to 1000. The API defaults to 100. */
  limit?: number
  cursor?: string
} & Selector

/** The API accepts at most one. Without any, files lists everything and folders lists the root. */
type Selector =
  /** Exact path. */
  | { path?: string; pathPrefix?: undefined; parentId?: undefined }
  /** Everything below this folder path, recursively. */
  | { pathPrefix?: string; path?: undefined; parentId?: undefined }
  /** Direct children of this folder. */
  | { parentId?: string; path?: undefined; pathPrefix?: undefined }

/** Query parameters shared by the file and folder lists. */
export type ListQuery = NonNullable<operations['listFiles']['parameters']['query']> &
  NonNullable<operations['listFolders']['parameters']['query']>

export type CreateFileParams =
  | Schemas['CreateFileByPathRequest']
  | Schemas['CreateFileInFolderRequest']

export type CreateFolderParams =
  | Schemas['CreateFolderByPathRequest']
  | Schemas['CreateFolderInParentRequest']

/** `mode: 'passages'` returns matching excerpts, `mode: 'files'` returns whole files. */
export type RegexSearchParams = Schemas['RegexSearchRequest']

/** `expandQuery` is off by default for semantic and keyword search, and on for hybrid. */
export type SearchParams = Schemas['SearchRequest'] &
  Schemas['SemanticSearchRequest'] &
  Schemas['KeywordSearchRequest']

export type SearchResult = Schemas['SearchResultItem']

export interface RequestOptions {
  signal?: AbortSignal
}

export interface CreateOptions extends RequestOptions {
  /** Reuse a key to retry the same action across processes. One is generated if omitted. */
  idempotencyKey?: string
}
