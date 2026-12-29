import { BoardConnection, FlapBoard } from '@solari/flap';

/** The page at /, for picking a board on a new screen. */
export async function showList(app: HTMLElement, query: URLSearchParams): Promise<void> {
  const token = query.get('token') ?? '';
  const page = document.createElement('div');
  page.className = 'list';
  const heading = document.createElement('h1');
  heading.textContent = 'Boards';
  page.append(heading);
  app.append(page);

  const say = (text: string) => {
    const p = document.createElement('p');
    p.textContent = text;
    page.append(p);
  };
  const response = await fetch(
    '/api/v1/boards',
    token ? { headers: { authorization: `Bearer ${token}` } } : {},
  ).catch(() => undefined);
  if (!response?.ok) {
    say(
      response?.status === 401
        ? 'This server needs a display token. Add ?token= and the token to this address.'
        : 'The server is not answering. Reload the page to try again.',
    );
    return;
  }
  const boards = (await response.json()) as { id: string; name: string; description: string }[];
  if (boards.length === 0) {
    say('There are no boards yet. Create one in the management interface at /admin/.');
    return;
  }
  const list = document.createElement('ul');
  page.append(list);
  for (const { id, name, description } of boards) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/b/${id}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const shot = document.createElement('div');
    shot.className = 'shot';
    const title = document.createElement('strong');
    title.textContent = name;
    link.append(shot, title);
    item.append(link);
    if (description) {
      const p = document.createElement('p');
      p.textContent = description;
      item.append(p);
    }
    list.append(item);
    const flap = new FlapBoard(shot, { renderer: 'canvas2d', still: true, maxPixelRatio: 2 });
    new BoardConnection(
      id,
      { board: (face) => void flap.setFace(face), frame: (frame) => flap.setFrame(frame) },
      { token, name: 'Board list' },
    );
  }
}
