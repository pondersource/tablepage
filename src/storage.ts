import RemoteStorage from '@pondersource/rs';
import {
  Agent,
  Client,
  ClientDbWorker,
  LoroLoader,
  Store,
  StoreEvents,
  agentSubjectFromPublicKey,
  connectAgentUrl,
  core,
  dataBrowser,
  decodeB64,
  decodeGenesisCert,
  enableLoro,
  genesisSignerDid,
  instances,
  server,
  signRequest,
  verifyGenesisCert,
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

// The fork declares a structural SDK boundary with non-null agent subjects.
type AtomicSDK = Awaited<ReturnType<NonNullable<typeof RemoteStorage.Atomic.loadSDK>>>;
const atomicSDK = {
  Agent, Client, LoroLoader, Store, agentSubjectFromPublicKey, connectAgentUrl,
  decodeB64, decodeGenesisCert, genesisSignerDid, server, signRequest, verifyGenesisCert,
};
RemoteStorage.Atomic.loadSDK = async () => atomicSDK as unknown as AtomicSDK;

export const remoteStorage = new RemoteStorage({
  cache: false,
  disableFeatures: ['Solid', 'LWS', 'OneDrive', 'NextGraph'],
});
remoteStorage.access.claim('tablepage', 'rw');

const revisionFolder = 'v1/revisions/';

export type StorageConnection = {
  address: string;
  backend: typeof remoteStorage.backend;
  remote: typeof remoteStorage.remote;
};

export function currentConnection(): StorageConnection | undefined {
  const { backend, remote } = remoteStorage;
  if (remote?.connected && remote.userAddress) {
    return { address: remote.userAddress, backend, remote };
  }
}

export function storageKey({ address, backend }: StorageConnection) {
  // Keep the index for accounts connected before the widget was introduced.
  return !backend || backend === 'remotestorage' ? address : JSON.stringify([backend, address]);
}

function revisionNames(listing: unknown): string[] {
  if (!listing || typeof listing !== 'object') return [];
  // The wire client unwraps listings. The Atomic adapter returns the folder
  // description itself when rs.js is running without a local write cache.
  if ('@context' in listing && 'items' in listing && listing.items && typeof listing.items === 'object') {
    return Object.keys(listing.items);
  }
  return Object.keys(listing);
}

export async function openWorkspace(connection: StorageConnection, onError: (error: unknown) => void, legacyAtomic = false) {
  if (connection.backend === 'atomic' && !legacyAtomic) return openNativeAtomicWorkspace(connection, onError);
  return openRevisionWorkspace(connection, onError);
}

// Compatibility bridge to the pinned rs.js Atomic adapter. Reuse its approved,
// non-extractable app key and resolved node, without copying the key to storage.
// Replace this narrow runtime dependency with a public rs.js session API.
type NativeAtomicSession = { drive: string; node: string; agent: string; keyPair: CryptoKeyPair };
function atomicSession(remote: StorageConnection['remote']) {
  return (remote as unknown as { connection?: NativeAtomicSession }).connection;
}

async function openNativeAtomicWorkspace(connection: StorageConnection, onError: (error: unknown) => void) {
  const session = atomicSession(connection.remote);
  if (!session || session.drive !== connection.address || !session.keyPair || !session.agent) {
    throw new Error('The Atomic app key session is unavailable. Reconnect your drive.');
  }
  const { drive, node } = session;
  const agent = Agent.fromCryptoKeyPair(session.keyPair, session.agent);
  if (agentSubjectFromPublicKey(await agent.getPublicKey()).subject !== agent.subject) {
    throw new Error('The Atomic app key does not match its saved identity.');
  }
  await enableLoro();
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
    JSON.stringify(['native-atomic-v1', node, drive, session.agent]),
  ));
  const dbId = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const db = new ClientDbWorker(atomicAsset('atomic_wasm.js'), atomicAsset('client-db.worker.js'), {
    dbName: `tablepage-native-${dbId}.redb`,
  });
  const lifetime = new AbortController();
  const assertActive = () => {
    const current = currentConnection();
    if (lifetime.signal.aborted || current?.remote !== connection.remote ||
        current?.address !== drive || atomicSession(connection.remote) !== session) {
      throw new Error('The Atomic drive was disconnected.');
    }
  };
  const request: typeof fetch = async (input, init = {}) => {
    assertActive();
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== node && (init.method ?? 'GET') !== 'GET') {
      throw new Error('Atomic writes must stay on the selected server.');
    }
    const signal = init.signal
      ? AbortSignal.any([lifetime.signal, init.signal])
      : lifetime.signal;
    return fetch(input, { ...init, signal, credentials: 'omit', redirect: 'error' });
  };
  const client = new Client(request);
  const store = new Store({
    agent, serverUrl: node, connect: false, requireOnlineWrites: true,
    // Normal signed Atomic commits, never remoteStorage revision files.
    commitTransport: async commit => {
      assertActive();
      const saved = await client.postCommit(commit, new URL('/commit', node).href);
      assertActive();
      return saved;
    },
  });
  store.injectFetch(request);
  store.setDrive(drive);
  const stopErrors = store.on(StoreEvents.Error, onError);
  const close = () => {
    lifetime.abort();
    stopErrors();
    store.setCommitTransport(undefined);
    store.disconnect();
    store.setClientDb(undefined);
    db.destroy();
  };

  const refresh = async () => {
    assertActive();
    const root = await store.fetchResourceFromServer(drive, { noWebSocket: true });
    if (root.error) throw root.error;
    if (!root.hasClasses(server.classes.drive) || root.subject !== drive ||
        !root.getSubjects(core.properties.read).includes(session.agent) ||
        !root.getSubjects(core.properties.write).includes(session.agent)) {
      throw new Error('The Atomic app key no longer has read and edit access to this drive.');
    }
  };
  try {
    assertActive();
    await db.init(location.origin);
    if (!await db.waitForInit()) throw db.initError ?? new Error('Could not open the native Atomic index.');
    store.setClientDb(db);
    await refresh();
    // Ordinary Atomic subscriptions and drive sync for native TablePage queries.
    await store.reconnect();
    assertActive();
  } catch (error) {
    close();
    throw error;
  }

  async function listTables(): Promise<Resource[]> {
    assertActive();
    const subjects = new Set<string>();
    const pageSize = 100;
    let total: number | undefined;
    // Query the actual drive, not the revision ledger or a partial local index.
    for (let page = 0; ; page++) {
      const query = new URL('/query', node);
      query.search = new URLSearchParams({
        drive, property: core.properties.isA, value: dataBrowser.classes.table,
        page_size: String(pageSize), current_page: String(page),
      }).toString();
      const { resource } = await client.fetchResourceHTTP(query.href, {
        serverURL: node, signInfo: { agent, serverURL: node },
      });
      if (resource.error) throw resource.error;
      const ids = resource.getSubjects('https://atomicdata.dev/properties/collection/members');
      const count = resource.get('https://atomicdata.dev/properties/collection/totalMembers');
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
          (total !== undefined && count !== total) ||
          ids.length !== Math.min(pageSize, Math.max(0, count - page * pageSize))) {
        throw new Error('The Atomic table listing changed during refresh. Try again.');
      }
      total = count;
      for (const id of ids) {
        if (subjects.has(id)) throw new Error('The Atomic table listing contained a duplicate.');
        subjects.add(id);
      }
      if (subjects.size === total) break;
    }
    const tables: Resource[] = [];
    const ids = [...subjects];
    for (let offset = 0; offset < ids.length; offset += 24) {
      const batch = await Promise.all(ids.slice(offset, offset + 24).map(id => store.getResource(id)));
      for (const table of batch) {
        if (table.error) throw table.error;
        tables.push(table);
      }
    }
    assertActive();
    return tables;
  }

  async function createTable(name: string) {
    await refresh();
    const root = await store.getResource(drive);
    if (!root.get(server.properties.defaultOntology)) await store.createDefaultOntology(root);
    const ontology = await store.getResource(String(root.get(server.properties.defaultOntology)));
    if (ontology.error) throw ontology.error;
    const result = await buildTableFromSpec(store, { name, rowName: 'Row', columns: [] }, {
      parent: drive,
      driveSubject: drive,
      addToOntology: async resource => {
        if (await resource.save() !== 'persisted') throw new Error('The Atomic row class was not saved.');
        await ontology.push(core.properties.classes, [resource.subject], true);
        if (await ontology.save() !== 'persisted') throw new Error('The Atomic ontology was not saved.');
      },
    });
    return result.tableSubject;
  }

  return { store, close, refresh, listTables, createTable };
}

async function openRevisionWorkspace(connection: StorageConnection, onError: (error: unknown) => void) {
  const [agent, hash] = await Promise.all([
    Agent.generateNonExtractable(),
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(storageKey(connection))),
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
    const current = currentConnection();
    if (closed || current?.remote !== connection.remote || current.address !== connection.address) {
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
    const listing = await client.getListing(revisionFolder);
    const pending = revisionNames(listing).filter(id => !seen.has(id) && !id.endsWith('/'));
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
