# TypeScript SDK for Qontext.ai (Unofficial)

[![npm](https://img.shields.io/npm/v/qontext-ts)](https://www.npmjs.com/package/qontext-ts)
[![downloads](https://img.shields.io/npm/dm/qontext-ts?style=flat-square&color=%23007a1f)](https://npmcharts.com/compare/qontext-ts)
[![CI](https://github.com/iamaminmajid/qontext-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/iamaminmajid/qontext-ts/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/qontext-ts)](https://github.com/iamaminmajid/qontext-ts/blob/main/LICENSE)

A TypeScript client for the [Qontext](https://qontext.ai) API. Read, search and update your company context from code.

Unofficial. Not affiliated with Qontext.

## Install

```sh
npm install qontext-ts
```

Needs Node 20.3 or later and ES modules. No dependencies. Types are included.

## Quick start

[Create an API key](https://docs.qontext.ai/api-docs/authentication) in your Qontext workspace, then:

```ts
import { Qontext } from 'qontext-ts'

const qontext = new Qontext({ apiKey: process.env.QONTEXT_API_KEY })

const results = await qontext.search.hybrid({ mode: 'passages', query: 'refund policy' })

for (const result of results) {
  console.log(result.file.path, result.text)
}
```

Keep the key on your server. Anyone who has it can use your workspace with the key's permissions.

## Search

```ts
await qontext.search.hybrid({ mode: 'passages', query: 'refund policy' }) // meaning and words
await qontext.search.semantic({ mode: 'files', query: 'refund policy' }) // meaning
await qontext.search.keyword({ mode: 'passages', query: 'refund', limit: 5 }) // words
await qontext.search.regex({ mode: 'passages', query: 'SKU-[0-9]+' }) // RE2 pattern, case-sensitive
```

`passages` returns matching excerpts, `files` returns whole files. New and edited files can take a moment to show up.

## Files

```ts
const file = await qontext.files.create({ path: '/support/refunds.md', content: '# Refunds' })

const { content } = await qontext.files.get(file.id)
const found = await qontext.files.findByPath('/support/refunds.md') // undefined if there is none

for await (const item of qontext.files.iterate({ pathPrefix: '/support' })) {
  console.log(item.path)
}

await qontext.files.rename(file.id, 'refund-policy.md')
await qontext.files.setProtected(file.id, true) // edits now need review
await qontext.files.setProtected(file.id, false)
await qontext.files.delete(file.id) // permanent
```

`create` also makes any missing folders. Paths end in `.md`, and a file holds up to 51,200 characters. `iterate` fetches every page for you. Use `list` if you want one page at a time.

## Update a file

```ts
const result = await qontext.files.edit('doc_123', (text) => text.replace('14 days', '30 days'))

if (result?.status === 'live') console.log('Published')
if (result?.status === 'in_review') console.log('Waiting for review:', result.change.reason)
```

**An update that succeeds isn't always live.** Protected files, and edits that clash with someone else's, wait for review in Qontext. Don't send the same edit again.

`edit` reads the file, runs your function and saves the result. It returns `undefined` if nothing changed. To handle the reading yourself, use `replaceContent` with the `lastChangeId` of the version you read.

## Folders

```ts
const folder = await qontext.folders.create({ path: '/support/billing' })

await qontext.folders.move(folder.id, null) // to the root
await qontext.folders.delete(folder.id, { recursive: true }) // deletes everything inside
```

`get`, `list`, `iterate` and `rename` work as they do for files.

## Errors

```ts
import { QontextApiError, QontextConnectionError } from 'qontext-ts'

try {
  await qontext.files.create({ path: '/support/refunds.md', content: '# Refunds' })
} catch (error) {
  if (error instanceof QontextApiError && error.code === 'path_already_exists') {
    console.log('Already there')
  } else if (error instanceof QontextConnectionError) {
    console.log('No response from Qontext')
  } else {
    throw error
  }
}
```

`QontextApiError` also has `status`, `detail` and `requestId`, which Qontext support will ask for.

Temporary failures are retried for you on reads, searches and creates. Updates, moves and deletes are never retried, because the first attempt may already have gone through.

If a write fails with `error.outcomeUnknown` set to `true`, it may have gone through, so check before trying again. For a create, you can retry safely by passing the same key back:

```ts
const params = { path: '/support/refunds.md', content: '# Refunds' }

try {
  await qontext.files.create(params)
} catch (error) {
  if (!(error instanceof QontextConnectionError)) throw error
  await qontext.files.create(params, { idempotencyKey: error.idempotencyKey })
}
```

## Options

| Option | Default | |
| --- | --- | --- |
| `apiKey` | `QONTEXT_API_KEY` from the environment | |
| `timeoutMs` | `30000` | Per attempt |
| `maxRetries` | `3` | |
| `baseUrl` | `https://api.qontext.ai/v1` | |
| `fetch` | built-in `fetch` | For proxies or tests |

Every method also takes a `signal` to cancel it.

## Not included

Approving or rejecting changes in review. That part of the API is in early access, so use the Qontext app for now.

## Also in this repo

- [GitHub Action](https://github.com/iamaminmajid/qontext-ts/blob/main/action/README.md) that syncs a Markdown folder to Qontext
- [Contributing](https://github.com/iamaminmajid/qontext-ts/blob/main/CONTRIBUTING.md)

MIT licensed.
