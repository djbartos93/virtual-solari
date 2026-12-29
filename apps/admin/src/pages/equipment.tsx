import { useState } from 'preact/hooks';
import { call, type PackInfo, useDisplays, useResource } from '../api.ts';
import { ago, Button, DeleteButton, Page, Problem, slug, useTicker } from '../ui.tsx';

export function DisplaysPage() {
  const displays = useDisplays().filter((d) => d.name !== 'Management' && d.name !== 'Board list');
  const [error, setError] = useState('');
  useTicker(10_000);
  const command = (board: string, display: string, name: string) =>
    call('POST', `/boards/${board}/command`, { command: name, display }).then(
      () => setError(''),
      (e: Error) => setError(e.message),
    );
  return (
    <Page title="Displays">
      <Problem>{error}</Problem>
      {displays.length > 0 ? (
        <table class="list">
          <thead>
            <tr>
              <th>Display</th>
              <th>Board</th>
              <th>Screen</th>
              <th>Connected</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {displays.map((d) => (
              <tr key={d.id}>
                <td>{d.name || d.address}</td>
                <td>{d.board}</td>
                <td>
                  {d.renderer
                    ? `${d.width} × ${d.height}, ${d.renderer}${d.fps ? `, ${d.fps} fps` : ''}`
                    : ''}
                </td>
                <td>{ago(d.connectedAt)}</td>
                <td class="row-actions">
                  <Button kind="quiet" onClick={() => void command(d.board, d.id, 'identify')}>
                    Identify
                  </Button>
                  <Button kind="quiet" onClick={() => void command(d.board, d.id, 'exercise')}>
                    Turn flaps
                  </Button>
                  <Button kind="quiet" onClick={() => void command(d.board, d.id, 'reload')}>
                    Reload
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="empty">
          No screens are connected. On the screen, open a board and press F for full screen. Add{' '}
          <code>?name=kitchen</code> to its address to recognise it here.
        </p>
      )}
    </Page>
  );
}

const KINDS: [string, string, string][] = [
  ['flap', 'Flap', 'One flap landing. Add several and they are mixed.'],
  ['chime', 'Chime', 'Before an announcement that covers the board.'],
  ['motor', 'Motor', 'Loops while flaps are turning.'],
];

export function SoundsPage() {
  const packs = useResource<PackInfo[]>('/sounds');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [fresh, setFresh] = useState<string[]>([]);
  const upload = async (pack: PackInfo, kind: string, files: FileList | null) => {
    setError('');
    let n = pack.files.filter((f) => f.kind === kind).length;
    try {
      for (const file of files ?? []) {
        const extension = file.name.split('.').pop()?.toLowerCase();
        while (pack.files.some((f) => f.file.startsWith(`${kind}-${n + 1}.`))) n++;
        await call('PUT', `/sounds/${pack.name}/${kind}-${++n}.${extension}`, file);
      }
    } catch (e) {
      setError((e as Error).message);
    }
    packs.reload();
  };
  const all: PackInfo[] = [
    ...(packs.data ?? []),
    ...fresh.filter((f) => !packs.data?.some((p) => p.name === f)).map((f) => ({ name: f, files: [] })),
  ];
  return (
    <Page title="Sounds">
      <p class="lede">
        A board can use its built-in clicks or your own recordings. Make a sound pack here, then choose it
        under Look and motion on the board.
      </p>
      <Problem>{error || packs.error}</Problem>
      {all.map((pack) => (
        <section class="panel" key={pack.name}>
          <h2>{pack.name}</h2>
          <div class="kinds-row">
            {KINDS.map(([kind, title, hint]) => (
              <div key={kind}>
                <h3>{title}</h3>
                <p class="hint">{hint}</p>
                <ul class="files">
                  {pack.files
                    .filter((f) => f.kind === kind)
                    .map((f) => (
                      <li key={f.file}>
                        <span>
                          {f.file}, {Math.max(1, Math.round(f.bytes / 1024))} kB
                        </span>
                        <DeleteButton
                          onDelete={() =>
                            call('DELETE', `/sounds/${pack.name}/${f.file}`).then(packs.reload, (e: Error) =>
                              setError(e.message),
                            )
                          }
                        />
                      </li>
                    ))}
                </ul>
                <label class="button plain">
                  Add files
                  <input
                    type="file"
                    multiple
                    accept=".wav,.mp3,.ogg,.m4a,.flac"
                    onChange={(e) => void upload(pack, kind, (e.target as HTMLInputElement).files)}
                  />
                </label>
              </div>
            ))}
          </div>
        </section>
      ))}
      <form
        class="line"
        onSubmit={(e) => {
          e.preventDefault();
          const id = slug(name);
          if (id && id !== 'builtin') setFresh([...fresh, id]);
          setName('');
        }}
      >
        <input
          aria-label="Name of the new sound pack"
          placeholder="Name of a new pack"
          value={name}
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
        />
        <Button type="submit" disabled={!slug(name)}>
          Make a sound pack
        </Button>
      </form>
    </Page>
  );
}
