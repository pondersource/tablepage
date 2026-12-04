import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (subpath) => fileURLToPath(new URL(subpath, import.meta.url));
const root = path('../');
const modulePath = 'vendor-packages/atomic-table-page';
const browser = path(`../${modulePath}/browser/`);
const run = (command, args, cwd) => execFileSync(command, args, {
  cwd,
  stdio: 'inherit',
  env: { ...process.env, HUSKY: '0' },
});

if (!process.argv.includes('--reuse-build')) {
  run('git', ['submodule', 'update', '--init', '--', modulePath], root);
  run('pnpm', ['--filter', '@tomic/table-page...', 'install', '--frozen-lockfile'], browser);
  run('pnpm', ['--filter', '@tomic/table-page...', 'build'], browser);
  if (process.env.TABLEPAGE_WASM_CACHE_HIT !== 'true') {
    run('node', ['data-browser/scripts/build-wasm.mjs'], browser);
  }
}

mkdirSync(path('../node_modules/@tomic'), { recursive: true });
for (const name of ['lib', 'react', 'resource-ui', 'table', 'table-page', 'ui']) {
  try {
    symlinkSync(path(`../${modulePath}/browser/${name}`), path(`../node_modules/@tomic/${name}`), 'junction');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

mkdirSync(path('../public/atomic/'), { recursive: true });
for (const asset of ['atomic_wasm.js', 'atomic_wasm_bg.wasm']) {
  copyFileSync(`${browser}data-browser/public/wasm/${asset}`, path(`../public/atomic/${asset}`));
}
copyFileSync(`${browser}lib/dist/client-db.worker.js`, path('../public/atomic/client-db.worker.js'));
copyFileSync(path(`../${modulePath}/LICENSE`), path('../public/atomic/LICENSE'));
copyFileSync(`${browser}table-page/LICENSE`, path('../public/atomic/LICENSE-TablePage'));
