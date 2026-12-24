# Qontext docs sync

A GitHub Action that copies a repo's Markdown docs into Qontext whenever they change. Unofficial. You don't need it to use the [client](../README.md).

Add your Qontext API key as a repository secret named `QONTEXT_API_KEY`, then create `.github/workflows/qontext.yml`:

```yaml
name: Sync docs to Qontext
on:
  push:
    branches: [main]
    paths: ['docs/**']
  pull_request:
    paths: ['docs/**']

permissions:
  contents: read
  pull-requests: write

concurrency: qontext-sync-${{ github.ref }}

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: iamaminmajid/qontext-ts@main
        with:
          api-key: ${{ secrets.QONTEXT_API_KEY }}
          source: docs
          destination: /docs
          dry-run: ${{ github.event_name == 'pull_request' }}
```

Pull requests get a comment previewing the changes. On merge the files are synced and the same comment is updated with the result, including anything Qontext is holding for review.

**It won't overwrite edits made in Qontext.** A file is only updated if its live content matches what the repo had before the push. Otherwise it is reported and left alone. Set `on-drift: overwrite` if the repo should always win.

| Input | Default | |
| --- | --- | --- |
| `source` | `docs` | Folder to sync. Only `.md` files. |
| `destination` | `/docs` | Folder in Qontext. |
| `dry-run` | `false` | Report without writing. |
| `delete` | `false` | Also delete files that the push deleted. |
| `on-drift` | `report` | Or `overwrite`. |

Good to know:

- A renamed file is a new file in Qontext, with a new ID. The old one stays unless `delete` is on.
- Pull requests from forks can't read secrets, so the preview fails there.
