import { type Board, type BoardFace, type BoardInput, BoardSchema, type Frame } from '@solari/core';
import { cellRect, FlapBoard } from '@solari/flap';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { z } from 'zod';
import {
  call,
  type FieldError,
  type JsonSchema,
  type ProviderInfo,
  RequestError,
  type Source,
  useResource,
} from '../api.ts';
import { branch, Fields, FormSettings, TextField } from '../form.tsx';
import { Button, DeleteButton, Page, Problem, slug, useLatest } from '../ui.tsx';

const SCHEMA = z.toJSONSchema(BoardSchema, { io: 'input' }) as JsonSchema;
const at = (...keys: string[]): JsonSchema =>
  keys.reduce<JsonSchema>((s, k) => (k === '[]' ? s.items! : s.properties![k]!), SCHEMA);
const PAGE = at('pages', '[]');
const REGION = PAGE.properties!.regions!.items!;
const ZONE = at('hardware', 'zones', '[]');

type Tab = 'content' | 'hardware' | 'look' | 'running' | 'file';
const TABS: [Tab, string][] = [
  ['content', 'Content'],
  ['hardware', 'Hardware'],
  ['look', 'Look and motion'],
  ['running', 'Hours'],
  ['file', 'File'],
];

interface Area {
  row: number;
  col: number;
  rows: number;
  cols: number;
}
type Part = Area & Record<string, any>;

const REGION_NAMES: Record<string, string> = { text: 'Text', table: 'Table', clock: 'Clock', lamp: 'Lamp' };
const ZONE_NAMES: Record<string, string> = {
  charset: 'Special reel',
  words: 'Word flaps',
  label: 'Printed panel',
  lamp: 'Lamp',
};

const faceFor = (board: Board): BoardFace => ({
  id: board.id,
  name: board.name,
  hardware: board.hardware,
  appearance: board.appearance,
  // While editing nobody wants to wait for the drums to go round. The open board shows the real thing.
  motion: { ...board.motion, maxFlaps: 5, staggerMs: Math.min(board.motion.staggerMs, 120) },
  sound: { ...board.sound, enabled: false },
});

export function EditorPage({ id }: { id: string }) {
  const [draft, setDraft] = useState<Board>();
  const [saved, setSaved] = useState('');
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [tab, setTab] = useState<Tab>('content');
  const [pageIndex, setPageIndex] = useState(0);
  const [selected, setSelected] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState(0);
  const sources = useResource<Source[]>('/sources', 'sources');
  const providers = useResource<ProviderInfo[]>('/providers');

  useEffect(() => {
    call<Board>('GET', `/boards/${id}`).then(
      (board) => {
        setDraft(board);
        setSaved(JSON.stringify(board));
      },
      (e: Error) => setProblem(e.message),
    );
  }, [id]);

  const parsed = useMemo(() => (draft ? BoardSchema.safeParse(draft) : undefined), [draft]);
  const localErrors = useMemo(
    () =>
      parsed && !parsed.success
        ? parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
        : [],
    [parsed],
  );
  const dirty = draft !== undefined && JSON.stringify(draft) !== saved;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const board = await call<Board>('PUT', `/boards/${id}`, draft);
      setDraft(board);
      setSaved(JSON.stringify(board));
      setProblem('');
      setErrors([]);
    } catch (e) {
      setProblem((e as Error).message);
      if (e instanceof RequestError) setErrors(e.details);
    } finally {
      setBusy(false);
    }
  };

  if (!draft) return <Problem>{problem}</Problem>;

  const page = Math.min(pageIndex, draft.pages.length - 1);
  const current = draft.pages[page]!;
  const parts = (tab === 'hardware' ? draft.hardware.zones : current.regions) as Part[];
  const setParts = (next: Part[]) => {
    if (tab === 'hardware')
      setDraft({ ...draft, hardware: { ...draft.hardware, zones: next as Board['hardware']['zones'] } });
    else
      setDraft({
        ...draft,
        pages: draft.pages.map((p, i) => (i === page ? { ...p, regions: next as never } : p)),
      });
  };
  const allErrors = [...localErrors, ...errors];
  const chosen = selected !== undefined && selected < parts.length ? selected : undefined;
  const showOverlay = tab === 'content' || tab === 'hardware';

  return (
    <FormSettings.Provider value={{ errors: allErrors, sources: sources.data ?? [], secrets: [] }}>
      <Page
        title={
          <>
            <a href="#/boards">Boards</a>
            <span aria-hidden="true"> / </span>
            {draft.name}
          </>
        }
        actions={
          <>
            {dirty ? (
              <Button kind="quiet" onClick={() => setDraft(JSON.parse(saved))}>
                Undo all changes
              </Button>
            ) : null}
            <a class="button plain" href={`/b/${id}`} target="_blank" rel="noreferrer">
              Open board
            </a>
            <Button kind="main" onClick={() => void save()} disabled={!dirty || busy || !parsed?.success}>
              {dirty ? 'Save' : 'Saved'}
            </Button>
          </>
        }
      >
        <Problem>
          {problem ||
            (localErrors[0] ? `${localErrors[0].path.replaceAll('.', ' ')}: ${localErrors[0].message}` : '')}
        </Problem>
        <Preview
          turns={turns}
          board={parsed?.success ? parsed.data : undefined}
          pageId={current.id}
          parts={showOverlay ? parts : []}
          names={tab === 'hardware' ? ZONE_NAMES : REGION_NAMES}
          selected={chosen}
          onSelect={setSelected}
          onMove={(i, area) => setParts(parts.map((p, j) => (j === i ? { ...p, ...area } : p)))}
        />
        <div class="tabs" role="tablist">
          {TABS.map(([key, text]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === tab}
              onClick={() => {
                setTab(key);
                setSelected(undefined);
              }}
            >
              {text}
            </button>
          ))}
          <span class="play">
            <Button onClick={() => setTurns(turns + 1)}>Turn all flaps</Button>
          </span>
        </div>

        {tab === 'content' ? (
          <div class="split">
            <div>
              <PagesPanel
                draft={draft}
                page={page}
                setDraft={setDraft}
                choose={(i) => {
                  setPageIndex(i);
                  setSelected(undefined);
                }}
              />
              <PartList
                parts={parts}
                names={REGION_NAMES}
                selected={chosen}
                onSelect={setSelected}
                onAdd={(type) => {
                  const source = sources.data?.[0]?.id ?? 'source';
                  const base = { row: 0, col: 0, rows: 1, cols: Math.min(12, draft.hardware.cols) };
                  const made: Record<string, object> = {
                    text: { type, ...base, text: 'HELLO' },
                    table: {
                      type,
                      ...base,
                      rows: Math.min(4, draft.hardware.rows),
                      cols: draft.hardware.cols,
                      source,
                      columns: [{ template: '{{title}}', cols: draft.hardware.cols }],
                    },
                    clock: { type, ...base, cols: 5, format: 'HH:mm' },
                    lamp: { type, ...base, cols: 1, source },
                  };
                  setParts([...parts, made[type] as Part]);
                  setSelected(parts.length);
                }}
              />
            </div>
            <PartForm
              key={`${page}-${chosen}`}
              schema={REGION}
              parts={parts}
              selected={chosen}
              setParts={setParts}
              setSelected={setSelected}
              path={`pages.${page}.regions`}
              names={REGION_NAMES}
              empty="Choose something on the board to change what it shows."
              providers={providers.data ?? []}
              sources={sources.data ?? []}
            />
          </div>
        ) : null}

        {tab === 'hardware' ? (
          <div class="split">
            <div>
              <section class="panel">
                <h2>Flap field</h2>
                <Fields
                  schema={at('hardware')}
                  value={draft.hardware}
                  only={['cols', 'rows', 'charset']}
                  path="hardware"
                  onChange={(v) => setDraft({ ...draft, hardware: v as Board['hardware'] })}
                />
              </section>
              <PartList
                parts={parts}
                names={ZONE_NAMES}
                selected={chosen}
                onSelect={setSelected}
                onAdd={(kind) => {
                  const base = { row: 0, col: 0, rows: 1 };
                  const made: Record<string, object> = {
                    charset: { kind, ...base, cols: 5, charset: 'numeric' },
                    words: {
                      kind,
                      ...base,
                      cols: 8,
                      words: [{ text: 'ON TIME' }, { text: 'DELAYED', ink: 'warn' }],
                    },
                    label: { kind, ...base, cols: 10, text: 'Label' },
                    lamp: { kind, ...base, cols: 1 },
                  };
                  setParts([...parts, made[kind] as Part]);
                  setSelected(parts.length);
                }}
              />
            </div>
            <PartForm
              key={`z-${chosen}`}
              schema={ZONE}
              parts={parts}
              selected={chosen}
              setParts={setParts}
              setSelected={setSelected}
              path="hardware.zones"
              names={ZONE_NAMES}
              empty="Every cell is a character flap unless something else is fitted there. Choose a fitting on the board, or add one."
              providers={[]}
              sources={[]}
            />
          </div>
        ) : null}

        {tab === 'look' ? (
          <div class="split even">
            <section class="panel">
              <h2>Look</h2>
              <Fields
                schema={at('appearance')}
                value={draft.appearance}
                path="appearance"
                onChange={(v) => setDraft({ ...draft, appearance: v as Board['appearance'] })}
              />
            </section>
            <div>
              <section class="panel">
                <h2>Motion</h2>
                <Fields
                  schema={at('motion')}
                  value={draft.motion}
                  path="motion"
                  onChange={(v) => setDraft({ ...draft, motion: v as Board['motion'] })}
                />
              </section>
              <section class="panel">
                <h2>Sound</h2>
                <Fields
                  schema={at('sound')}
                  value={draft.sound}
                  path="sound"
                  onChange={(v) => setDraft({ ...draft, sound: v as Board['sound'] })}
                />
              </section>
            </div>
          </div>
        ) : null}

        {tab === 'running' ? (
          <div class="split even">
            <section class="panel">
              <h2>Running hours</h2>
              <Fields
                schema={at('hours')}
                value={draft.hours}
                path="hours"
                onChange={(v) => setDraft({ ...draft, hours: v as Board['hours'] })}
              />
            </section>
            <section class="panel">
              <h2>Announcements</h2>
              <Fields
                schema={at('announcements')}
                value={draft.announcements}
                path="announcements"
                onChange={(v) => setDraft({ ...draft, announcements: v as Board['announcements'] })}
              />
            </section>
          </div>
        ) : null}

        {tab === 'file' ? <FilePanel id={id} draft={draft} setDraft={setDraft} /> : null}
      </Page>
    </FormSettings.Provider>
  );
}

function PagesPanel({
  draft,
  page,
  setDraft,
  choose,
}: {
  draft: Board;
  page: number;
  setDraft: (b: Board) => void;
  choose: (i: number) => void;
}) {
  const current = draft.pages[page]!;
  const set = (pages: Board['pages']) => setDraft({ ...draft, pages });
  return (
    <section class="panel">
      <h2>{draft.pages.length > 1 ? 'Pages' : 'Page'}</h2>
      {draft.pages.length > 1 ? (
        <div class="chips">
          {draft.pages.map((p, i) => (
            <button key={p.id} type="button" aria-pressed={i === page} onClick={() => choose(i)}>
              {p.name || p.id}
            </button>
          ))}
        </div>
      ) : null}
      {draft.pages.length > 1 ? (
        <details>
          <summary>Page settings</summary>
          <Fields
            schema={PAGE}
            value={current}
            hide={['regions', 'id']}
            path={`pages.${page}`}
            onChange={(v) => set(draft.pages.map((p, i) => (i === page ? (v as typeof p) : p)))}
          />
          <DeleteButton
            label="Delete page"
            onDelete={() => {
              set(draft.pages.filter((_, i) => i !== page));
              choose(0);
            }}
          />
        </details>
      ) : (
        <p class="hint">A board can turn through several pages, each with its own schedule.</p>
      )}
      <Button
        onClick={() => {
          let n = draft.pages.length + 1;
          while (draft.pages.some((p) => p.id === `page-${n}`)) n++;
          set([...draft.pages, { ...structuredClone(current), id: `page-${n}`, name: `Page ${n}` }]);
          choose(draft.pages.length);
        }}
      >
        Copy to a new page
      </Button>
    </section>
  );
}

const describe = (part: Part): string => {
  const text =
    part.text ??
    part.source ??
    part.format ??
    part.charset ??
    part.words?.map((w: { text: string }) => w.text).join(', ') ??
    '';
  return String(text).replace(/\s+/g, ' ');
};

function PartList({
  parts,
  names,
  selected,
  onSelect,
  onAdd,
}: {
  parts: Part[];
  names: Record<string, string>;
  selected: number | undefined;
  onSelect: (i: number) => void;
  onAdd: (type: string) => void;
}) {
  // Bare metal between columns is on the board to click on, but would only clutter a list.
  const listed = parts
    .map((part, i) => ({ part, i }))
    .filter(({ part, i }) => part.kind !== 'label' || part.text || i === selected);
  return (
    <section class="panel">
      <h2>On this board</h2>
      <ul class="parts">
        {listed.map(({ part, i }) => (
          <li key={i}>
            <button type="button" aria-pressed={i === selected} onClick={() => onSelect(i)}>
              <strong>{names[part.type ?? part.kind]}</strong>
              <span>{describe(part)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div class="adders">
        {Object.entries(names).map(([type, name]) => (
          <Button key={type} onClick={() => onAdd(type)}>
            Add {name.toLowerCase()}
          </Button>
        ))}
      </div>
    </section>
  );
}

function PartForm({
  schema,
  parts,
  selected,
  setParts,
  setSelected,
  path,
  names,
  empty,
  providers,
  sources,
}: {
  schema: JsonSchema;
  parts: Part[];
  selected: number | undefined;
  setParts: (p: Part[]) => void;
  setSelected: (i: number | undefined) => void;
  path: string;
  names: Record<string, string>;
  empty: string;
  providers: ProviderInfo[];
  sources: Source[];
}) {
  const part = selected === undefined ? undefined : parts[selected];
  if (!part || selected === undefined) {
    return (
      <section class="panel">
        <p class="hint">{empty}</p>
      </section>
    );
  }
  const fields = providers.find((p) => p.type === sources.find((s) => s.id === part.source)?.type)?.fields;
  return (
    <section class="panel">
      <div class="under">
        <h2>{names[part.type ?? part.kind]}</h2>
        <DeleteButton
          label="Remove"
          onDelete={() => {
            setParts(parts.filter((_, i) => i !== selected));
            setSelected(undefined);
          }}
        />
      </div>
      {fields ? (
        <details class="fields">
          <summary>Fields you can use from this source</summary>
          <dl>
            {Object.entries(fields).map(([k, v]) => (
              <div key={k}>
                <dt>{`{{${k}}}`}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      <Fields
        schema={branch(schema, part)}
        value={part}
        hide={['id']}
        path={`${path}.${selected}`}
        onChange={(v) => setParts(parts.map((p, i) => (i === selected ? (v as Part) : p)))}
      />
    </section>
  );
}

function FilePanel({ id, draft, setDraft }: { id: string; draft: Board; setDraft: (b: Board) => void }) {
  const [text, setText] = useState(() => JSON.stringify(draft, null, 2));
  const [error, setError] = useState('');
  const [copyName, setCopyName] = useState(`${draft.name} copy`);
  const failed = (e: Error) => setError(e.message);
  return (
    <div class="split even">
      <section class="panel">
        <h2>Definition</h2>
        <p class="hint">This is the file in the data folder. Paste a definition here to import one.</p>
        <textarea
          class="code tall"
          aria-label="Board definition"
          spellcheck={false}
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <Problem>{error}</Problem>
        <Button
          onClick={() => {
            try {
              const result = BoardSchema.safeParse({ ...(JSON.parse(text) as BoardInput), id });
              if (!result.success) {
                const issue = result.error.issues[0]!;
                throw new Error(`${issue.path.join(' ')}: ${issue.message}`);
              }
              setDraft(result.data);
              setError('');
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Use this definition
        </Button>
      </section>
      <div>
        <section class="panel">
          <h2>Name</h2>
          <TextField name="Name" value={draft.name} onInput={(name) => setDraft({ ...draft, name })} />
          <TextField
            name="Description"
            value={draft.description}
            onInput={(description) => setDraft({ ...draft, description })}
          />
          <TextField
            name="Time zone"
            value={draft.timezone ?? ''}
            hint="Such as Europe/Rome. Empty uses the server's."
            onInput={(v) => {
              const { timezone: _, ...rest } = draft;
              setDraft(v ? { ...rest, timezone: v } : rest);
            }}
          />
        </section>
        <section class="panel">
          <h2>Copy</h2>
          <TextField name="Name of the copy" value={copyName} onInput={setCopyName} />
          <Button
            disabled={!slug(copyName)}
            onClick={() => {
              const copy = slug(copyName);
              call('POST', '/boards', { ...draft, id: copy, name: copyName }).then(() => {
                location.hash = `#/boards/${copy}`;
              }, failed);
            }}
          >
            Make a copy
          </Button>
        </section>
        <section class="panel">
          <h2>Delete</h2>
          <p class="hint">Screens showing this board will say that it is gone.</p>
          <DeleteButton
            label="Delete board"
            onDelete={() =>
              call('DELETE', `/boards/${id}`).then(() => {
                location.hash = '#/boards';
              }, failed)
            }
          />
        </section>
      </div>
    </div>
  );
}

/** The real board, drawn by the real renderer with live data, and handles to move things about on it. */
function Preview({
  board,
  pageId,
  parts,
  names,
  selected,
  onSelect,
  onMove,
  turns,
}: {
  turns: number;
  board: Board | undefined;
  pageId: string;
  parts: Part[];
  names: Record<string, string>;
  selected: number | undefined;
  onSelect: (i: number | undefined) => void;
  onMove: (i: number, area: Partial<Area>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const flap = useRef<FlapBoard>(undefined);
  const [size, setSize] = useState(0);
  const lastFace = useRef('');
  const latest = useLatest(board);

  useEffect(() => {
    flap.current = new FlapBoard(host.current!);
    const observer = new ResizeObserver(() => setTimeout(() => setSize((n) => n + 1), 30));
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      flap.current?.dispose();
    };
  }, []);

  const refresh = useCallback(async () => {
    const wanted = latest.current;
    if (!wanted) return;
    const face = faceFor(wanted);
    const key = JSON.stringify(face);
    if (key !== lastFace.current) {
      lastFace.current = key;
      await flap.current?.setFace(face);
      setSize((n) => n + 1);
    }
    // Show the page being edited, whatever the time says.
    const pages = wanted.pages.filter((p) => p.id === pageId).map(({ schedule: _, ...p }) => p);
    const only = { ...wanted, pages, hours: { outside: 'blank' as const } };
    const { frame } = await call<{ frame: Frame }>('POST', '/boards/preview', only);
    if (latest.current === wanted) flap.current?.setFrame(frame);
  }, [pageId, latest]);

  useEffect(() => {
    const soon = setTimeout(() => void refresh().catch(() => {}), 200);
    const timer = setInterval(() => void refresh().catch(() => {}), 3000);
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [board, refresh]);

  const g = size >= 0 ? flap.current?.geometry : undefined;
  const ratio = g && host.current ? g.width / host.current.clientWidth : 1;

  const drag = (i: number, mode: 'move' | 'size') => (down: PointerEvent) => {
    if (!g || !board) return;
    down.preventDefault();
    down.stopPropagation();
    onSelect(i);
    const start = parts[i]!;
    const { cols, rows } = board.hardware;
    const height = start.rows ?? 1;
    const width = start.cols ?? 1;
    const target = down.currentTarget as HTMLElement;
    target.setPointerCapture(down.pointerId);
    const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), Math.max(low, high));
    const move = (e: PointerEvent) => {
      const dc = Math.round(((e.clientX - down.clientX) * ratio) / g.cellW);
      const dr = Math.round(((e.clientY - down.clientY) * ratio) / g.pitchY);
      onMove(
        i,
        mode === 'move'
          ? { row: clamp(start.row + dr, 0, rows - height), col: clamp(start.col + dc, 0, cols - width) }
          : { rows: clamp(height + dr, 1, rows - start.row), cols: clamp(width + dc, 1, cols - start.col) },
      );
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  useEffect(() => {
    if (turns > 0) flap.current?.exercise();
  }, [turns]);

  const nudge = (i: number) => (e: KeyboardEvent) => {
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (!step || !board) return;
    e.preventDefault();
    const p = parts[i]!;
    const [dr, dc] = step as [number, number];
    const { cols, rows } = board.hardware;
    if (e.shiftKey) {
      onMove(i, {
        rows: Math.min(Math.max((p.rows ?? 1) + dr, 1), rows - p.row),
        cols: Math.min(Math.max((p.cols ?? 1) + dc, 1), cols - p.col),
      });
    } else {
      onMove(i, {
        row: Math.min(Math.max(p.row + dr, 0), rows - (p.rows ?? 1)),
        col: Math.min(Math.max(p.col + dc, 0), cols - (p.cols ?? 1)),
      });
    }
  };

  return (
    <div class="preview">
      <div class="surface" ref={host} />
      <div class="overlay" onPointerDown={() => onSelect(undefined)}>
        {g
          ? parts.map((part, i) => {
              const r = cellRect(g, part.row, part.col, part.cols ?? 1, part.rows ?? 1);
              const name = names[part.type ?? part.kind] ?? '';
              return (
                // biome-ignore lint/a11y/useSemanticElements: a button may not contain the resize grip
                <div
                  key={i}
                  class={`part${i === selected ? ' chosen' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${name} at row ${part.row}, column ${part.col}. Arrow keys move it, with shift they change its size.`}
                  style={{
                    left: `${r.x / ratio}px`,
                    top: `${r.y / ratio}px`,
                    width: `${r.w / ratio}px`,
                    height: `${r.h / ratio}px`,
                  }}
                  onPointerDown={drag(i, 'move')}
                  onFocus={() => onSelect(i)}
                  onKeyDown={nudge(i)}
                >
                  {i === selected ? <span class="grip" onPointerDown={drag(i, 'size')} /> : null}
                </div>
              );
            })
          : null}
      </div>
    </div>
  );
}
