import { BoardSchema } from '@solari/core';
import { useEffect, useState } from 'preact/hooks';
import { call, type Frame, type TemplateInfo, useDisplays, useResource } from '../api.ts';
import { LiveThumb, StillThumb } from '../thumb.tsx';
import { Button, Page, Problem, slug } from '../ui.tsx';

interface Summary {
  id: string;
  name: string;
  description: string;
}

export function BoardsPage() {
  const boards = useResource<Summary[]>('/boards', 'boards');
  const displays = useDisplays().filter((d) => d.name !== 'Management' && d.name !== 'Board list');
  const [adding, setAdding] = useState(false);
  const empty = boards.data?.length === 0;
  return (
    <Page
      title="Boards"
      actions={
        adding || empty ? null : (
          <Button kind="main" onClick={() => setAdding(true)}>
            New board
          </Button>
        )
      }
    >
      <Problem>{boards.error}</Problem>
      {adding || empty ? (
        <NewBoard
          taken={(boards.data ?? []).map((b) => b.id)}
          onCancel={empty ? undefined : () => setAdding(false)}
        />
      ) : null}
      <ul class="boards">
        {boards.data?.map((board) => {
          const count = displays.filter((d) => d.board === board.id).length;
          return (
            <li key={board.id}>
              <a href={`#/boards/${board.id}`} aria-label={`Edit ${board.name}`}>
                <LiveThumb id={board.id} />
              </a>
              <div class="under">
                <h2>
                  <a href={`#/boards/${board.id}`}>{board.name}</a>
                </h2>
                <a class="open" href={`/b/${board.id}`} target="_blank" rel="noreferrer">
                  Open
                </a>
              </div>
              <p class="hint">
                {count === 0 ? 'Not on any screen' : count === 1 ? 'On 1 screen' : `On ${count} screens`}
              </p>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}

function NewBoard({ taken, onCancel }: { taken: string[]; onCancel: (() => void) | undefined }) {
  const templates = useResource<TemplateInfo[]>('/templates');
  const [frames, setFrames] = useState<Record<string, Frame>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    for (const t of templates.data ?? []) {
      call<{ frame: Frame }>('POST', '/boards/preview', t.board).then(
        ({ frame }) => setFrames((old) => ({ ...old, [t.id]: frame })),
        () => {},
      );
    }
  }, [templates.data]);

  const free = (base: string) => {
    let id = base;
    for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
    return id;
  };
  const create = async (template: TemplateInfo | undefined) => {
    try {
      const id = free(template ? template.id : 'board');
      if (template) {
        const name = id === template.id ? template.name : `${template.name} ${id.split('-').at(-1)}`;
        await call('POST', `/templates/${template.id}/boards`, { id, name });
      } else {
        await call(
          'POST',
          '/boards',
          BoardSchema.parse({ id: slug(id), name: 'New board', pages: [{ id: 'main' }] }),
        );
      }
      location.hash = `#/boards/${id}`;
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="picker">
      <div class="under">
        <h2>Start from a template</h2>
        {onCancel ? (
          <Button kind="quiet" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      <Problem>{error || templates.error}</Problem>
      <ul class="boards small">
        {templates.data?.map((t) => (
          <li key={t.id}>
            <button type="button" class="pick" onClick={() => void create(t)}>
              <StillThumb face={t.board} frame={frames[t.id]} />
              <strong>{t.name}</strong>
              <span>{t.description}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" class="pick" onClick={() => void create(undefined)}>
            <div class="shot blank">40 × 10</div>
            <strong>Empty board</strong>
            <span>Every cell a character flap, and nothing written on it.</span>
          </button>
        </li>
      </ul>
    </section>
  );
}
