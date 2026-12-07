import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Use the same Atomic App Key builds as Ponder Source's Marco app.
const release = 'https://raw.githubusercontent.com/pondersource/marco/c87e0009c5515626aeff3e82bd73c3e146d98665/vendor/';
const packages = [
  ['rs', 'remotestoragejs-2.0.0-beta.10-pondersource.10-atomic.1.tgz',
    'c8df2c900ec9d7d594654062b65c15c8775ba2890e7a3f137e8f2a43213009e8'],
  ['rs-widget', 'remotestorage-widget-1.8.2-pondersource.6-atomic.1.tgz',
    'b2ce6dcd8c7a6df99ea455c4a58a084df7de228d4900085f67188b4dc1ae7289'],
];
const vendor = new URL('../vendor-packages/', import.meta.url);

await Promise.all(packages.map(async ([name, filename, integrity]) => {
  const archive = new URL(filename, vendor);
  let bytes = await readFile(archive).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const downloaded = bytes === undefined;
  if (downloaded) {
    const response = await fetch(new URL(filename, release));
    if (!response.ok) throw new Error(`Could not download ${filename} (HTTP ${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== integrity) {
    throw new Error(`SHA-256 mismatch for ${filename}`);
  }
  if (downloaded) await writeFile(archive, bytes);
  const target = new URL(`${name}/`, vendor);
  await mkdir(target, { recursive: true });
  execFileSync('tar', ['-xzf', fileURLToPath(archive), '--strip-components=1', '-C', fileURLToPath(target)]);
}));
