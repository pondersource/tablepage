import { Component, useEffect, useMemo, useRef, useState, type FormEvent, type PropsWithChildren } from 'react';
import { createRoot } from 'react-dom/client';
import Widget from '@pondersource/rs-widget';
import { configureAtomicDriveLink } from './atomicWidget';
import { StoreContext, core, dataBrowser, useResource } from '@tomic/react';
import { TablePage } from '@tomic/table-page';
import { LocaleProvider, ResourceUIHostProvider, type ResourceUIHost } from '@tomic/resource-ui';
import { CustomContextItemsProvider } from '@tomic/resource-ui/components/ResourceContextMenu/CustomContextItemsContext';
import { FormValidationContextProvider } from '@tomic/resource-ui/components/forms/formValidation/FormValidationContextProvider';
import { loadAtomicWasm } from '@tomic/resource-ui/helpers/loadAtomicWasm';
import AllProps from '@tomic/resource-ui/components/AllProps';
import { defaultUITheme } from '@tomic/ui';
import { DialogGlobalContextProvider } from '@tomic/ui/components/Dialog/DialogGlobalContextProvider';
import { DropdownContainer } from '@tomic/ui/components/Dropdown/DropdownContainer';
import { PopoverContainer } from '@tomic/ui/components/Popover';
import { CalculatedPageHeight } from '@tomic/ui/globalCssVars';
import { ThemeProvider, createGlobalStyle } from 'styled-components';
import { Toaster } from 'react-hot-toast';
import { atomicAsset, currentConnection, openWorkspace, remoteStorage, storageKey, type StorageConnection, type Table, type Workspace } from './storage';
import './style.css';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

class TableBoundary extends Component<PropsWithChildren, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    return this.state.error
      ? <p role="alert">Could not open this resource. {message(this.state.error)}</p>
      : this.props.children;
  }
}

const GlobalStyle = createGlobalStyle`
  :root { ${CalculatedPageHeight.raw}: calc(100dvh - var(--toolbar-height)); }
`;
const theme = {
  ...defaultUITheme,
  darkMode: false,
  fontFamilyHeader: 'var(--app-font)',
  fontSizeH1: 1.65,
  colors: { ...defaultUITheme.colors, main: '#23644b', mainDark: '#174532' },
};

function readSearch() {
  return Object.fromEntries(new URLSearchParams(location.search));
}

function resourceURL(subject: string, extra?: Record<string, string>) {
  const url = new URL(location.pathname, location.origin);
  url.search = new URLSearchParams({ subject, ...extra }).toString();
  return url.href;
}

function App() {
  const [connection, setConnection] = useState(currentConnection);
  const [legacyAtomic, setLegacyAtomic] = useState(false);
  const [error, setError] = useState('');
  const widgetTarget = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = widgetTarget.current;
    if (!target) return;

    const widget = new Widget(remoteStorage, { skipInitial: true, modalBackdrop: false });
    widget.attach(target);
    configureAtomicDriveLink(target);

    const updateConnection = () => {
      const next = currentConnection();
      if (next?.backend !== 'atomic') setLegacyAtomic(false);
      setConnection(previous => previous?.remote === next?.remote &&
        previous?.address === next?.address && previous?.backend === next?.backend ? previous : next);
      setError('');
    };
    const reportError = (failure: unknown) => setError(message(failure));
    remoteStorage.on('ready', updateConnection);
    remoteStorage.on('connected', updateConnection);
    remoteStorage.on('disconnected', updateConnection);
    remoteStorage.on('error', reportError);
    return () => {
      remoteStorage.removeEventListener('ready', updateConnection);
      remoteStorage.removeEventListener('connected', updateConnection);
      remoteStorage.removeEventListener('disconnected', updateConnection);
      remoteStorage.removeEventListener('error', reportError);
      widget.destroy();
    };
  }, []);

  return <div className={connection ? 'app-shell' : 'welcome'}>
    <section className={connection ? 'storage-toolbar' : 'welcome-card'} aria-label="Storage connection">
      {!connection && <>
        <span className="brand"><span className="mark" aria-hidden="true">▦</span> Ponder Source</span>
        <h1 id="welcome-title">TablePage</h1>
        <p>Connect your storage to create tables and edit them across devices.</p>
      </>}
      <div ref={widgetTarget} />
      {connection?.backend === 'atomic' && <button type="button" onClick={() => {
        history.replaceState(null, '', location.pathname);
        setLegacyAtomic(value => !value);
      }}>{legacyAtomic ? 'Open native Atomic tables' : 'Open legacy TablePage tables'}</button>}
      {!connection && error && <p className="notice" role="alert">{error}</p>}
    </section>
    {connection && <Connected key={storageKey(connection) + String(legacyAtomic)} connection={connection} authError={error} legacyAtomic={legacyAtomic} />}
  </div>;
}

function Connected({ connection, authError, legacyAtomic }: {
  connection: StorageConnection;
  authError: string;
  legacyAtomic: boolean;
}) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [tables, setTables] = useState<Table[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState(readSearch);
  const [creating, setCreating] = useState(false);
  const [tableName, setTableName] = useState('');

  useEffect(() => {
    const onPopState = () => setSearch(readSearch());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const report = (failure: unknown) => { if (active) setError(message(failure)); };
    const load = async () => {
      const session = await openWorkspace(connection, report, legacyAtomic);
      if (!active) return session.close();
      close = session.close;
      const update = async () => {
        await session.refresh();
        const list = await session.listTables();
        if (active) setTables(list);
      };
      await update();
      if (!active) return;
      setWorkspace(session);
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') void update().catch(report);
      }, 10_000);
    };
    void load().catch(report);
    return () => {
      active = false;
      clearInterval(timer);
      close?.();
    };
  }, [connection, attempt, legacyAtomic]);

  const subject = search.subject || tables[0]?.subject;
  const table = tables.find(candidate => candidate.subject === subject);
  const navigate = (url: string, replace = false) => {
    if (new URL(url, location.href).origin !== location.origin) {
      location.assign(url);
      return;
    }
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    setSearch(readSearch());
  };

  async function createTable(event: FormEvent) {
    event.preventDefault();
    if (!workspace || !tableName.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const id = await workspace.createTable(tableName.trim());
      setTables(await workspace.listTables());
      setTableName('');
      navigate(resourceURL(id));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setCreating(false);
    }
  }

  return <>
    <header className="toolbar">
      <a className="brand" href={location.pathname} onClick={event => {
        event.preventDefault();
        navigate(location.pathname);
      }}><span className="mark" aria-hidden="true">▦</span> TablePage</a>
      {tables.length > 0 && <select aria-label="Open table" value={table?.subject ?? ''}
        onChange={event => navigate(resourceURL(event.target.value))}>
        {!table && <option value="">Open table…</option>}
        {tables.map(item => <option value={item.subject} key={item.subject}>
          {String(item.get(core.properties.name) ?? 'Untitled table')}
        </option>)}
      </select>}
      {workspace && <form className="new-table" onSubmit={createTable}>
        <input aria-label="New table name" placeholder="Table name" value={tableName}
          onChange={event => setTableName(event.target.value)} required />
        <button className="primary" disabled={creating}>{creating ? 'Creating…' : 'New table'}</button>
      </form>}
    </header>
    {(authError || error) && <div className="notice status" role="alert">
      {authError || error}
      {!workspace && <button onClick={() => { setError(''); setAttempt(value => value + 1); }}>Retry</button>}
    </div>}
    {!workspace && !error && <p className="status" role="status">Opening your tables…</p>}
    {workspace && !subject && <main className="empty">
      <h1>Your tables</h1>
      <p>Enter a name above to create a table.</p>
    </main>}
    {workspace && subject && <TableBoundary key={subject}>
      <Editor workspace={workspace} subject={subject} search={search} navigate={navigate} />
    </TableBoundary>}
  </>;
}

function Editor({ workspace, subject, search, navigate }: {
  workspace: Workspace;
  subject: string;
  search: Record<string, string>;
  navigate: (url: string, replace?: boolean) => void;
}) {
  const [drive, setDrive] = useState<string>();
  const [error, setError] = useState('');
  const { store } = workspace;

  useEffect(() => {
    let active = true;
    void (async () => {
      const resource = await store.getResource(subject);
      const ancestry = resource.error ? [] : await store.getResourceAncestry(resource);
      if (!active) return;
      const root = ancestry.at(-1) ?? '';
      store.setDrive(root);
      setDrive(root);
    })().catch(failure => { if (active) setError(message(failure)); });
    return () => { active = false; };
  }, [store, subject]);

  const host = useMemo<ResourceUIHost>(() => {
    const navigateTo: ResourceUIHost['navigate'] = options => {
      if (options.to !== '.') return navigate(options.to, options.replace);
      const values = typeof options.search === 'function' ? options.search(search) : options.search ?? search;
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(values)) {
        if (typeof value === 'string') query.set(key, value);
      }
      navigate(`${location.pathname}?${query}`, options.replace);
    };
    const unsupported = () => <p role="status">This action requires an AtomicServer connection.</p>;
    return {
      settings: { drive: drive ?? '', contentLanguage: 'en', setContentLanguage: () => {}, agent: store.getAgent() },
      search: { ...search, subject },
      navigate: navigateTo,
      navigateWithTransition: options => typeof options === 'string' ? navigate(options) : navigateTo(options),
      links: { constructOpenURL: resourceURL, pathToURL: path => new URL(path, location.href).href },
      isRunningInTauri: () => false,
      reportError: failure => setError(message(failure)),
      loadAtomicWasm: () => loadAtomicWasm({
        jsUrl: () => atomicAsset('atomic_wasm.js'),
        wasmSource: async () => atomicAsset('atomic_wasm_bg.wasm'),
      }),
      DriveApps: ({ children }) => children({ apps: [], refresh: () => {} }),
      AppFrame: unsupported,
      WorkspaceControls: unsupported,
      ResourceCard: ({ subject: item }) => <a href={resourceURL(item)}>{item}</a>,
      errorFallback: ({ error: failure }) => <p role="alert">{failure.message}</p>,
    };
  }, [navigate, search, store, subject, drive]);

  return <>
    {error && <p className="notice status" role="alert">{error}</p>}
    {drive !== undefined && <StoreContext.Provider value={store}>
      <ResourceUIHostProvider value={host}>
        <DropdownContainer>
          <DialogGlobalContextProvider>
            <PopoverContainer>
              <FormValidationContextProvider onValidationChange={() => {}}>
                <CustomContextItemsProvider>
                  <ResourceEditor subject={subject} />
                </CustomContextItemsProvider>
              </FormValidationContextProvider>
            </PopoverContainer>
          </DialogGlobalContextProvider>
        </DropdownContainer>
      </ResourceUIHostProvider>
    </StoreContext.Provider>}
  </>;
}

function ResourceEditor({ subject }: { subject: string }) {
  const resource = useResource(subject);
  if (resource.loading) return <p className="status" role="status">Loading…</p>;
  if (resource.error) return <p className="status" role="alert">This resource is unavailable in your remoteStorage account.</p>;
  if (resource.hasClasses(dataBrowser.classes.table)) return <main><TablePage resource={resource as Parameters<typeof TablePage>[0]['resource']} /></main>;
  return <main className="record">
    <h1>{String(resource.get(core.properties.name) ?? 'Record')}</h1>
    <AllProps resource={resource} editable columns labelByName except={[core.properties.parent, core.properties.isA]} />
  </main>;
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider theme={theme}>
    <GlobalStyle />
    <Toaster />
    <LocaleProvider>
      <App />
    </LocaleProvider>
  </ThemeProvider>,
);
