import RemoteStorage from 'remotestoragejs';
import {
  Agent,
  ClientDbWorker,
  Store,
  StoreEvents,
  core,
  dataBrowser,
  decodeB64,
  enableLoro,
  instances,
  server,
  type Resource,
} from '@tomic/lib';
import { buildTableFromSpec } from '@tomic/table-page/TablePage/createTableFromSpec';
import { parseRevision, revisionFor } from './revision';

declare const __ATOMIC_ASSETS_VERSION__: string;

export function atomicAsset(name: string) {
  const url = new URL(`atomic/${name}`, document.baseURI);
  url.searchParams.set('v', __ATOMIC_ASSETS_VERSION__);
  return url.href;
}

export const remoteStorage = new RemoteStorage({ cache: false });
remoteStorage.access.claim('tablepage', 'rw');

const revisionFolder = 'v1/revisions/';

export async function openWorkspace(account: string, onError: (error: unknown) => void) {
  const [agent, hash] = await Promise.all([
    Agent.generateNonExtractable(),
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(account)),
    enableLoro(),
  ]);
  const dbId = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const db = new ClientDbWorker(atomicAsset('atomic_wasm.js'), atomicAsset('client-db.worker.js'), {
    dbName: `tablepage-${dbId}.redb`,
  });
  const client = remoteStorage.scope('/tablepage/');
  const seen = new Set<string>();
  let closed = false;
  const assertActive = () => {
    if (closed || !remoteStorage.connected || remoteStorage.remote.userAddress !== account) {
      throw new Error('The remoteStorage account was disconnected.');
    }
  };
  const store = new Store({
    agent,
    noServer: true,
    serverUrl: location.origin,
    commitTransport: async commit => {
      assertActive();
      const id = encodeURIComponent(commit.signature);
      const revision = revisionFor(commit, store.resources.get(commit.subject)?.getLoroDoc());
      await client.storeFile('application/json', `${revisionFolder}${id}`, JSON.stringify(revision));
      assertActive();
      seen.add(id);
      return commit;
    },
  });
  // The SDK restores the last selected drive from origin-wide localStorage.
  // This account's drive is selected after reading its remote revisions.
  store.setDrive('');
  const stopErrors = store.on(StoreEvents.Error, onError);
  const close = () => {
    closed = true;
    stopErrors();
    store.setClientDb(undefined);
    db.destroy();
  };

  let refreshInFlight: Promise<void> | undefined;
  const readRevisions = async () => {
    assertActive();
    const listing = await client.getListing(revisionFolder) as Record<string, unknown> | undefined;
    const pending = Object.keys(listing ?? {}).filter(id => !seen.has(id) && !id.endsWith('/'));
    for (let offset = 0; offset < pending.length; offset += 24) {
      const revisions = await Promise.all(pending.slice(offset, offset + 24).map(async id => {
        const file = await client.getFile(`${revisionFolder}${id}`) as { data?: unknown } | undefined;
        const body = typeof file?.data === 'string' ? JSON.parse(file.data) : file?.data;
        return { id, revision: body === undefined ? undefined : parseRevision(body) };
      }));
      assertActive();
      for (const { id, revision } of revisions) {
        if (!revision) continue;
        if ('destroy' in revision) {
          store.removeResource(revision.subject);
          await db.removeResource(revision.subject);
        } else {
          const outcome = store.applyIncoming({
            subject: revision.subject,
            loroBytes: decodeB64(revision.snapshot),
            source: 'peer-sync',
            replaceLoroDocsFromRemote: true,
          });
          if (outcome === 'invalid') throw new Error('TablePage could not read a saved revision.');
          if (outcome === 'applied') {
            const resource = await store.getResource(revision.subject);
            const snapshot = resource.getLoroDoc()?.export({ mode: 'snapshot' });
            if (snapshot) await db.putLoroSnapshot(resource.subject, snapshot, resource.getLastCommitForChain());
            await store.notifyResourceSaved(resource);
          }
        }
        seen.add(id);
      }
    }
  };
  const refresh = () => {
    refreshInFlight ??= readRevisions().finally(() => { refreshInFlight = undefined; });
    return refreshInFlight;
  };
  try {
    assertActive();
    await db.init(location.origin);
    if (!await db.waitForInit()) throw db.initError ?? new Error('Could not open the table index.');
    store.setClientDb(db);
    await refresh();
  } catch (error) {
    close();
    throw error;
  }

  async function list(classSubject: string) {
    const result = await store.queryLocalDb({ property: core.properties.isA, value: classSubject });
    if (!result) throw new Error('Could not read the table index.');
    return Promise.all(result.subjects.map(subject => store.getResource(subject)));
  }

  async function createTable(name: string) {
    let drive = (await list(server.classes.drive))[0];
    if (!drive) {
      // The private remoteStorage scope controls access. Within that scope
      // any browser connected to the same account can edit using its own key.
      drive = await store.newResource({
        noParent: true,
        isA: server.classes.drive,
        propVals: {
          [core.properties.name]: 'TablePage',
          [core.properties.read]: [instances.publicAgent],
          [core.properties.write]: [instances.publicAgent],
        },
      });
      await drive.save();
    }
    store.setDrive(drive.subject);
    if (!drive.get(server.properties.defaultOntology)) await store.createDefaultOntology(drive);
    const result = await buildTableFromSpec(store, { name, rowName: 'Row', columns: [] }, {
      parent: drive.subject,
      driveSubject: drive.subject,
      addToOntology: async resource => { await resource.save(); },
    });
    return result.tableSubject;
  }

  return { store, close, refresh, listTables: () => list(dataBrowser.classes.table), createTable };
}

export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
export type Table = Resource;
