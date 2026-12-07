import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const hash = createHash('sha256');
for (const asset of ['atomic_wasm.js', 'atomic_wasm_bg.wasm', 'client-db.worker.js']) {
  hash.update(readFileSync(new URL(`./public/atomic/${asset}`, import.meta.url)));
}

export default defineConfig({
  base: './',
  define: { __ATOMIC_ASSETS_VERSION__: JSON.stringify(hash.digest('hex').slice(0, 16)) },
  resolve: {
    alias: [
      { find: /^loro-crdt$/, replacement: 'loro-crdt/web' },
      { find: '@pondersource/rs', replacement: fileURLToPath(new URL('./vendor-packages/rs/release/remotestorage-all.js', import.meta.url)) },
      { find: '@pondersource/rs-widget', replacement: fileURLToPath(new URL('./vendor-packages/rs-widget/build/widget.js', import.meta.url)) },
    ],
    dedupe: ['react', 'react-dom', 'styled-components', 'react-hot-toast', 'loro-crdt'],
  },
  optimizeDeps: {
    exclude: ['loro-crdt/web', '@tomic/lib', '@tomic/react', '@tomic/resource-ui', '@tomic/ui', '@tomic/table', '@tomic/table-page'],
  },
  build: { target: 'es2022', license: { fileName: 'THIRD-PARTY-NOTICES.md' } },
});
