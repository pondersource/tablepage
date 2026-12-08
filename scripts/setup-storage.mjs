import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The widget remains the hash-verified build used by Marco. Build rs.js from
// the immutable source revision containing its public native session API.
const release = 'https://raw.githubusercontent.com/pondersource/marco/c87e0009c5515626aeff3e82bd73c3e146d98665/vendor/';
const packages = [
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

const rsRevision = 'dedc58658e5470f366e4eecb63d4f53afc6a2065';
const source = await mkdtemp(join(tmpdir(), 'tablepage-rs-'));
const run = (command, args) => execFileSync(command, args, { cwd: source, stdio: 'inherit' });
try {
  run('git', ['init', '-q']);
  run('git', ['fetch', '--depth=1', 'https://github.com/pondersource/remotestorage.js.git', rsRevision]);
  run('git', ['checkout', '--detach', 'FETCH_HEAD']);
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  if (actual !== rsRevision) throw new Error('Unexpected rs.js source revision');
  run('npm', ['ci', '--no-audit', '--no-fund']);
  run('npm', ['run', 'build:js']);
  run('npm', ['exec', '--', 'mocha', 'test/unit/atomic.test.mjs', '--exit']);
  run('npm', ['run', 'build:all']);
  const target = new URL('rs/', vendor);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  await cp(join(source, 'release'), new URL('release/', target), { recursive: true });
  await cp(join(source, 'package.json'), new URL('package.json', target));
} finally {
  await rm(source, { recursive: true, force: true });
}
