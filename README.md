# TablePage

A static Ponder Source app that renders Atomic's complete TablePage component and
stores tables through remoteStorage.js. Use the storage widget to connect an
account or an Atomic drive, then create a table and use the standard TablePage
controls to add rows, columns and views.

Choose **Atomic** in the widget and paste your private drive’s URL. Make sure the
drive is synced to the server in that URL. Open the approval page and grant
**Read and edit** access. TablePage opens and creates native Atomic tables in
that drive using the approved app key. They can also be opened in Atomic Place.
Old app-scoped tables remain accessible via **Open legacy TablePage tables**;
this release does not automatically migrate or delete them.

The Atomic Server submodule follows `develop-tablepage`. Builds use its committed
revision, as ELFA TablePage does. Update the gitlink to adopt a newer revision.

## Run locally

Use Node.js 24, pnpm 11 and Rustup.

```sh
git clone --recurse-submodules https://github.com/pondersource/tablepage.git
cd tablepage
(cd vendor-packages/atomic-table-page && rustup target add wasm32-unknown-unknown)
pnpm install --frozen-lockfile
pnpm run setup
pnpm test
pnpm build
pnpm preview
```

Serve `dist/` on static HTTPS hosting. GitHub Pages builds and publishes it
from the repository's `main` branch.

## Storage

For an Atomic connection, the app uses the native Atomic Store, signed commits,
drive queries and synchronization. The generic file-based backends (and optional
legacy Atomic mode) use remoteStorage.js to read and write the private `tablepage` module, using one
immutable revision file per saved edit. Revisions carry Loro snapshots and
merge on each device. Deletions carry a tombstone. The browser's Atomic WASM
database indexes the materialized resources for TablePage queries. A fresh
browser can rebuild this index from the remoteStorage account.

Edits require an active connection to your storage provider. Server-hosted
Atomic features, including public form submissions, uploads, workspace
integrations and Atomic sharing, are outside this standalone host.

The Atomic connection uses the public `rs.atomic.getNativeSession()` API. The
build pins rs.js by Git commit, compiles its all-backend bundle and runs its
Atomic unit tests; the widget remains a SHA-256-verified release archive.
