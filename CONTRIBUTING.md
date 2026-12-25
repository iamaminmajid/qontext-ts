# Contributing

For people changing this repo. To use the client, see the [README](README.md).

## Setup

Use Node 22.18 or later. The tests run TypeScript directly.

```sh
npm install
npm run typecheck
npm test
```

Tests run against `test/mock.ts`, a local copy of the documented API behaviour. They can't show that the real API behaves that way. To check against it, copy `.env.example` to `.env`, add a key and run `npm run smoke`. It works in its own folder and deletes it afterwards.

## Layout

| Path | |
| --- | --- |
| `src/http.ts` | Sending requests, timeouts, turning failures into errors |
| `src/retry.ts` | What gets retried, and after how long |
| `src/client.ts` | The `Qontext` class, which ties it together |
| `src/resources/` | Public methods, one file per resource |
| `openapi.json` | Qontext's own spec, unedited |
| `src/generated.ts` | Types generated from the spec. Don't edit it. |
| `src/types.ts` | Public type names, built on the generated ones |
| `action/` | The GitHub Action, built on the client |

After changing `src/` or `action/`, run `npm run build:action` and commit `action/dist`. GitHub runs that file directly, and CI fails if it is out of date.

## When Qontext changes its API

A daily workflow compares `openapi.json` with the published spec and opens an issue if they differ. To update:

```sh
npm run spec:update
npm run typecheck
npm test
```

The typecheck fails if a type the client uses changed. `test/spec.test.ts` fails if the client sends something the spec doesn't allow. New endpoints don't fail anything, so read the diff.

GitHub pauses scheduled workflows in public repos after 60 days without activity.

## Decisions worth keeping

**The types are generated, the client is not.** A generator can't know which requests are safe to retry, or that a 202 is not live yet.

**Retries depend on the request.**

| Request | Retried | Why |
| --- | --- | --- |
| Reads and search | Network errors, 429, 5xx | No side effects |
| Creates | Network errors, 429, 503, `idempotency_conflict` | Always with the same key. Not on 500: Qontext stores that response, so a retry only replays it. |
| Updates, moves, deletes | Never | The API has no idempotency key for them |

**Search sends no idempotency key.** It is a POST, but it changes nothing, and a key could replay a stored failure.

**Updates return a union.** Qontext answers 200 for live and 202 for in review. Keep them distinct in the types.

**Bad ids are rejected before the request.** An empty id would address the whole collection.

**The Action never sends the newest `lastChangeId` with older content.** That tells Qontext we saw an edit we didn't, and the edit is lost. It compares the live file with the previous commit first.

## Release

1. Bump `version` in `package.json`.
2. Publish a GitHub release tagged `v<version>`.

CI then tests, builds and publishes to npm. It uses npm trusted publishing, set up in the package's settings on npm for `release.yml`.
