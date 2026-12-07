# TablePage

A static Ponder Source app that renders Atomic's complete TablePage component and
stores tables through remoteStorage.js. Use the storage widget to connect an
account or an Atomic drive, then create a table and use the standard TablePage
controls to add rows, columns and views.

For Atomic, choose **Atomic** in the widget, provide your Atomic Server's HTTPS
origin and a private drive DID or link, then open the approval page and grant
**Read and edit** access. TablePage stores its revisions as app-scoped data in
that drive. It opens the tables created through this app connection.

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

remoteStorage.js reads and writes the private `tablepage` module, using one
immutable revision file per saved edit. Revisions carry Loro snapshots and
merge on each device. Deletions carry a tombstone. The browser's Atomic WASM
database indexes the materialized resources for TablePage queries. A fresh
browser can rebuild this index from the remoteStorage account.

Edits require an active connection to your storage provider. Server-hosted
Atomic features, including public form submissions, uploads, workspace
integrations and Atomic sharing, are outside this standalone host.
