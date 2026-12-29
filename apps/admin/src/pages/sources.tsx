import type { Item } from '@solari/core';
import { useEffect, useState } from 'preact/hooks';
import {
  call,
  type FieldError,
  type ProviderInfo,
  RequestError,
  type Source,
  type SourceState,
  type TestResult,
  useResource,
  useStatus,
} from '../api.ts';
import { Fields, FormSettings, TextField } from '../form.tsx';
import { ago, Button, DeleteButton, Health, Page, Problem, slug, useTicker } from '../ui.tsx';

export function SourcesPage() {
  const sources = useResource<Source[]>('/sources', 'sources');
  const providers = useResource<ProviderInfo[]>('/providers');
  const [adding, setAdding] = useState(false);
  useTicker(5000);
  const nameOf = (type: string) => providers.data?.find((p) => p.type === type)?.name ?? type;
  return (
    <Page
      title="Data sources"
      actions={
        adding ? null : (
          <Button kind="main" onClick={() => setAdding(true)}>
            Add data source
          </Button>
        )
      }
    >
      <Problem>{sources.error}</Problem>
      {adding ? (
        <section class="picker">
          <div class="under">
            <h2>What kind?</h2>
            <Button kind="quiet" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
          <ul class="kinds">
            {providers.data?.map((p) => (
              <li key={p.type}>
                <a href={`#/sources/new:${p.type}`}>
                  <strong>{p.name}</strong>
                  <span>{p.description}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {sources.data?.length ? (
        <table class="list">
          <thead>
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th>Health</th>
              <th>Updated</th>
              <th class="number">Items</th>
            </tr>
          </thead>
          <tbody>
            {sources.data.map((source) => (
              <SourceRow key={source.id} source={source} kind={nameOf(source.type)} />
            ))}
          </tbody>
        </table>
      ) : sources.data && !adding ? (
        <p class="empty">
          Boards need something to show. Add a data source, or start a board from a template and get simulated
          ones.
        </p>
      ) : null}
    </Page>
  );
}

function SourceRow({ source, kind }: { source: Source; kind: string }) {
  const status = useStatus(source.id, source.status);
  return (
    <tr>
      <td>
        <a href={`#/sources/${source.id}`}>{source.name}</a>
      </td>
      <td>
        {kind}
        {source.mock ? <span class="tag">Simulated</span> : null}
      </td>
      <td>
        <Health health={status?.health} />
        {status?.error ? <p class="error">{status.error}</p> : null}
      </td>
      <td>{ago(status?.updatedAt)}</td>
      <td class="number">{status?.itemCount ?? 0}</td>
    </tr>
  );
}

export function SourcePage({ id }: { id: string }) {
  const fresh = id.startsWith('new:');
  const providers = useResource<ProviderInfo[]>('/providers');
  const [draft, setDraft] = useState<Source>();
  const [saved, setSaved] = useState('');
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [result, setResult] = useState<TestResult>();
  const [busy, setBusy] = useState(false);
  const type = fresh ? id.slice(4) : draft?.type;
  const provider = providers.data?.find((p) => p.type === type);

  useEffect(() => {
    if (fresh) return;
    call<Source>('GET', `/sources/${id}`).then(
      ({ status: _, ...source }) => {
        setDraft(source);
        setSaved(JSON.stringify(source));
      },
      (e: Error) => setProblem(e.message),
    );
  }, [id, fresh]);
  useEffect(() => {
    if (!fresh || !provider || draft) return;
    setDraft({
      id: slug(provider.name),
      name: provider.name,
      type: provider.type,
      enabled: true,
      mock: false,
      config: {},
    } as Source);
  }, [fresh, provider, draft]);

  if (!draft || !provider) return <Problem>{problem || providers.error}</Problem>;
  const dirty = fresh || JSON.stringify(draft) !== saved;
  const failed = (e: unknown) => {
    setProblem((e as Error).message);
    if (e instanceof RequestError) setErrors(e.details);
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem('');
    setErrors([]);
    try {
      await work();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const { status: _, ...source } = await call<Source>(
        fresh ? 'POST' : 'PUT',
        fresh ? '/sources' : `/sources/${id}`,
        draft,
      );
      if (fresh) location.hash = `#/sources/${source.id}`;
      else {
        setDraft(source);
        setSaved(JSON.stringify(source));
      }
    });
  const test = () => run(async () => setResult(await call<TestResult>('POST', '/sources/test', draft)));
  const has = (key: string) => errors.find((e) => e.path === key)?.message;

  return (
    <FormSettings.Provider value={{ errors, sources: [], secrets: provider.secrets }}>
      <Page
        title={
          <>
            <a href="#/sources">Data sources</a>
            <span aria-hidden="true"> / </span>
            {fresh ? `New ${provider.name}` : draft.name}
          </>
        }
        actions={
          <>
            {provider.type === 'webhook' || provider.type === 'messages' ? null : (
              <Button onClick={() => void test()} disabled={busy}>
                Test
              </Button>
            )}
            <Button kind="main" onClick={() => void save()} disabled={!dirty || busy}>
              {dirty ? 'Save' : 'Saved'}
            </Button>
          </>
        }
      >
        <Problem>{problem}</Problem>
        <div class="split even">
          <div>
            <section class="panel">
              <h2>{provider.name}</h2>
              <p class="hint">{provider.description}</p>
              <TextField
                name="Name"
                value={draft.name}
                error={has('name')}
                onInput={(name) => setDraft({ ...draft, name, ...(fresh ? { id: slug(name) } : {}) })}
              />
              {fresh ? (
                <TextField
                  name="Id"
                  value={draft.id}
                  error={has('id')}
                  hint="Boards refer to it by this. It cannot be changed later."
                  onInput={(v) => setDraft({ ...draft, id: v })}
                />
              ) : null}
              <Toggle
                name="On"
                value={draft.enabled}
                onChange={(enabled) => setDraft({ ...draft, enabled })}
              />
              {provider.mock ? (
                <Toggle
                  name="Simulate"
                  hint="Made-up data, without contacting the service."
                  value={draft.mock}
                  onChange={(mock) => setDraft({ ...draft, mock })}
                />
              ) : null}
            </section>
            <section class="panel">
              <h2>Settings</h2>
              <Fields
                schema={provider.config}
                value={draft.config}
                path="config"
                onChange={(config) => setDraft({ ...draft, config })}
              />
              {Object.keys(provider.config.properties ?? {}).length === 0 ? (
                <p class="hint">There is nothing to set.</p>
              ) : null}
              {provider.secrets.length > 0 ? (
                <p class="hint">
                  Secrets can also be references: <code>{'${env:SOLARI_SECRET_NAME}'}</code> or{' '}
                  <code>{'${file:name}'}</code>.
                </p>
              ) : null}
            </section>
            <section class="panel">
              <h2>Timing</h2>
              <Seconds
                name="Refresh every"
                value={draft.refreshSec}
                usual={provider.defaults.refreshSec}
                hint={provider.live ? 'This source sends changes by itself.' : undefined}
                onChange={(refreshSec) => setDraft(clean({ ...draft, refreshSec }))}
              />
              <Seconds
                name="Out of date after"
                value={draft.staleAfterSec}
                usual={provider.defaults.staleAfterSec}
                hint="Boards keep showing it."
                onChange={(staleAfterSec) => setDraft(clean({ ...draft, staleAfterSec }))}
              />
              <Seconds
                name="Unusable after"
                value={draft.expireAfterSec}
                usual={provider.defaults.expireAfterSec}
                hint="Boards say NO SIGNAL instead."
                onChange={(expireAfterSec) => setDraft(clean({ ...draft, expireAfterSec }))}
              />
            </section>
            {fresh ? null : (
              <section class="panel">
                <h2>Delete</h2>
                <p class="hint">Boards that use it will say NO SIGNAL.</p>
                <DeleteButton
                  label="Delete source"
                  onDelete={() =>
                    call('DELETE', `/sources/${id}`).then(() => {
                      location.hash = '#/sources';
                    }, failed)
                  }
                />
              </section>
            )}
          </div>
          <div>
            {result ? (
              <section class="panel">
                <h2>Test</h2>
                {result.ok ? <DataTable items={result.data.items} /> : <Problem>{result.error}</Problem>}
              </section>
            ) : null}
            {fresh ? null : <Current id={id} webhook={provider.webhook} />}
          </div>
        </div>
      </Page>
    </FormSettings.Provider>
  );
}

const clean = (source: Source): Source =>
  Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined)) as unknown as Source;

function Toggle({
  name,
  value,
  hint,
  onChange,
}: {
  name: string;
  value: boolean;
  hint?: string;
  onChange: (v: boolean) => void;
}) {
  const id = `toggle-${slug(name)}`;
  return (
    <div class="field">
      <label for={id}>{name}</label>
      <div>
        <input
          id={id}
          type="checkbox"
          checked={value}
          onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
        />
        {hint ? <p class="hint">{hint}</p> : null}
      </div>
    </div>
  );
}

function Seconds({
  name,
  value,
  usual,
  hint,
  onChange,
}: {
  name: string;
  value: number | undefined;
  usual: number | undefined;
  hint?: string | undefined;
  onChange: (v: number | undefined) => void;
}) {
  const id = `seconds-${slug(name)}`;
  return (
    <div class="field">
      <label for={id}>{name}</label>
      <div>
        <div class="line">
          <input
            id={id}
            type="number"
            class="short"
            min={1}
            value={value ?? ''}
            placeholder={usual ? String(usual) : 'auto'}
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              onChange(v === '' ? undefined : Number(v));
            }}
          />
          seconds
        </div>
        {hint ? <p class="hint">{hint}</p> : null}
      </div>
    </div>
  );
}

function Current({ id, webhook }: { id: string; webhook: boolean }) {
  const status = useStatus(id);
  const [state, setState] = useState<SourceState>();
  useTicker(2000);
  useEffect(() => {
    call<SourceState>('GET', `/sources/${id}/data`).then(setState, () => {});
  }, [id, status]);
  return (
    <section class="panel">
      <div class="under">
        <h2>Now</h2>
        <Button kind="quiet" onClick={() => void call('POST', `/sources/${id}/refresh`)}>
          Fetch now
        </Button>
      </div>
      <p>
        <Health health={status?.health ?? state?.health} />, updated{' '}
        {ago(status?.updatedAt ?? state?.updatedAt)}
      </p>
      <Problem>{status?.error}</Problem>
      {webhook ? (
        <p class="hint">
          Webhook address: <code>{`${location.origin}/api/v1/hooks/${id}`}</code>
        </p>
      ) : null}
      {state?.data ? <DataTable items={state.data.items} /> : null}
    </section>
  );
}

function DataTable({ items }: { items: Item[] }) {
  if (items.length === 0) return <p class="hint">No items.</p>;
  const keys = [...new Set(items.slice(0, 20).flatMap((i) => Object.keys(i)))].slice(0, 14);
  const show = (v: unknown) =>
    v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return (
    <div class="scroll">
      <table class="data">
        <thead>
          <tr>
            {keys.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.slice(0, 50).map((item, i) => (
            <tr key={i}>
              {keys.map((k) => (
                <td key={k}>{show(item[k]).slice(0, 80)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
