import { type Message, scheduleActive } from '@solari/core';
import { useState } from 'preact/hooks';
import { call, useResource } from '../api.ts';
import { ScheduleEditor } from '../form.tsx';
import { Button, DeleteButton, Lamp, Page, Problem } from '../ui.tsx';

type Draft = Omit<Message, 'id'> & { id?: string };
const NEW: Draft = { text: '', level: 'info', boards: [], mode: 'feed', enabled: true, priority: 50 };

export function MessagesPage() {
  const messages = useResource<Message[]>('/messages', 'messages');
  const boards = useResource<{ id: string; name: string }[]>('/boards', 'boards');
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const names = (ids: string[]) =>
    ids.length === 0
      ? 'Every board'
      : ids.map((id) => boards.data?.find((b) => b.id === id)?.name ?? id).join(', ');
  const done = () => {
    setDraft(undefined);
    setError('');
  };
  const send = (work: Promise<unknown>) => work.then(done, (e: Error) => setError(e.message));

  const state = (m: Message): [string, string] => {
    if (!m.enabled) return ['off', 'Off'];
    if (scheduleActive(m.schedule, Date.now()))
      return ['ok', m.mode === 'takeover' ? 'Covering the board' : 'Showing'];
    return m.schedule?.end && Date.parse(m.schedule.end) < Date.now() ? ['off', 'Over'] : ['info', 'Waiting'];
  };

  return (
    <Page
      title="Messages"
      actions={
        draft ? null : (
          <Button kind="main" onClick={() => setDraft(NEW)}>
            New message
          </Button>
        )
      }
    >
      {draft ? (
        <form
          class="panel composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(
              draft.id ? call('PUT', `/messages/${draft.id}`, draft) : call('POST', '/messages', draft),
            );
          }}
        >
          <label for="text">Message</label>
          <textarea
            id="text"
            class="flaps"
            rows={4}
            value={draft.text}
            onInput={(e) => setDraft({ ...draft, text: (e.target as HTMLTextAreaElement).value })}
          />
          <p class="hint">Colour flaps: {'{red} {orange} {yellow} {green} {blue} {violet} {white}'}</p>
          <div class="split even">
            <div>
              <fieldset>
                <legend>How to show it</legend>
                <label class="choice">
                  <input
                    type="radio"
                    name="mode"
                    checked={draft.mode === 'feed'}
                    onChange={() => setDraft({ ...draft, mode: 'feed' })}
                  />
                  <span>
                    <strong>In its place</strong>
                    Wherever a board shows the Messages source.
                  </span>
                </label>
                <label class="choice">
                  <input
                    type="radio"
                    name="mode"
                    checked={draft.mode === 'takeover'}
                    onChange={() => setDraft({ ...draft, mode: 'takeover' })}
                  />
                  <span>
                    <strong>Over everything</strong>
                    Covers the board, with a chime if there is a recording of one.
                  </span>
                </label>
                {draft.mode === 'takeover' ? (
                  <>
                    <Num
                      name="Seconds on the board"
                      hint="Empty keeps it up as long as the schedule lasts."
                      value={draft.durationSec}
                      onChange={(durationSec) => setDraft({ ...draft, durationSec })}
                    />
                    <Num
                      name="Repeat every (seconds)"
                      value={draft.repeatSec}
                      onChange={(repeatSec) => setDraft({ ...draft, repeatSec })}
                    />
                  </>
                ) : null}
              </fieldset>
              <fieldset>
                <legend>Boards</legend>
                <p class="hint">None selected means every board.</p>
                <div class="choices">
                  {boards.data?.map((b) => (
                    <label key={b.id}>
                      <input
                        type="checkbox"
                        checked={draft.boards.includes(b.id)}
                        onChange={() =>
                          setDraft({
                            ...draft,
                            boards: draft.boards.includes(b.id)
                              ? draft.boards.filter((x) => x !== b.id)
                              : [...draft.boards, b.id],
                          })
                        }
                      />
                      {b.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div class="field">
                <label for="level">Importance</label>
                <div>
                  <select
                    id="level"
                    value={draft.level}
                    onChange={(e) =>
                      setDraft({ ...draft, level: (e.target as HTMLSelectElement).value as Message['level'] })
                    }
                  >
                    <option value="info">Normal</option>
                    <option value="ok">Good news</option>
                    <option value="warn">Warning</option>
                    <option value="error">Urgent</option>
                  </select>
                </div>
              </div>
            </div>
            <fieldset>
              <legend>When</legend>
              <ScheduleEditor
                value={draft.schedule}
                onChange={(v) => {
                  const { schedule: _, ...rest } = draft;
                  setDraft(v ? { ...rest, schedule: v as Message['schedule'] } : rest);
                }}
              />
            </fieldset>
          </div>
          <Problem>{error}</Problem>
          <div class="actions">
            <Button kind="main" type="submit" disabled={!draft.text.trim()}>
              {draft.id ? 'Save message' : 'Post message'}
            </Button>
            <Button kind="quiet" onClick={done}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Problem>{error}</Problem>
      )}
      <Problem>{messages.error}</Problem>
      {messages.data?.length ? (
        <table class="list">
          <thead>
            <tr>
              <th>Message</th>
              <th>Boards</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {messages.data.map((m) => {
              const [level, text] = state(m);
              return (
                <tr key={m.id}>
                  <td class="flaps">{m.text.replace(/\{\w+\}/g, '■')}</td>
                  <td>{names(m.boards)}</td>
                  <td>
                    <span class="health">
                      <Lamp level={level} />
                      {text}
                    </span>
                  </td>
                  <td class="row-actions">
                    <Button
                      kind="quiet"
                      onClick={() =>
                        void send(call('PUT', `/messages/${m.id}`, { ...m, enabled: !m.enabled }))
                      }
                    >
                      {m.enabled ? 'Turn off' : 'Turn on'}
                    </Button>
                    <Button kind="quiet" onClick={() => setDraft(m)}>
                      Edit
                    </Button>
                    <DeleteButton onDelete={() => void send(call('DELETE', `/messages/${m.id}`))} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : messages.data && !draft ? (
        <p class="empty">No messages yet. Post one and it is on the boards within a second.</p>
      ) : null}
    </Page>
  );
}

function Num({
  name,
  hint,
  value,
  onChange,
}: {
  name: string;
  hint?: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
}) {
  return (
    <div class="field">
      <label for={name}>{name}</label>
      <div>
        <input
          id={name}
          type="number"
          class="short"
          min={5}
          value={value ?? ''}
          onInput={(e) => {
            const v = (e.target as HTMLInputElement).value;
            onChange(v === '' ? undefined : Number(v));
          }}
        />
        {hint ? <p class="hint">{hint}</p> : null}
      </div>
    </div>
  );
}
