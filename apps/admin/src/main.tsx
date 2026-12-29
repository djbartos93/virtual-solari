import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-ext-500.css';
import '@fontsource/barlow-condensed/latin-ext-600.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { call, connectEvents, setToken, signedOut } from './api.ts';
import { BoardsPage } from './pages/boards.tsx';
import { EditorPage } from './pages/editor.tsx';
import { DisplaysPage, SoundsPage } from './pages/equipment.tsx';
import { MessagesPage } from './pages/messages.tsx';
import { SourcePage, SourcesPage } from './pages/sources.tsx';
import { Button, Problem } from './ui.tsx';

const NAV: [string, string][] = [
  ['boards', 'Boards'],
  ['sources', 'Data sources'],
  ['messages', 'Messages'],
  ['displays', 'Displays'],
  ['sounds', 'Sounds'],
];

const route = (): string[] =>
  (location.hash.replace(/^#\/?/, '') || 'boards').split('/').map(decodeURIComponent);

function App() {
  const [session, setSession] = useState<'checking' | 'out' | 'in' | 'unreachable'>('checking');
  const [path, setPath] = useState(route);

  const check = () => {
    call('GET', '/session').then(
      () => setSession('in'),
      (e) => setSession(e.status === 401 ? 'out' : 'unreachable'),
    );
  };
  useEffect(() => {
    check();
    const changed = () => setPath(route());
    addEventListener('hashchange', changed);
    const off = signedOut(() => setSession('out'));
    return () => {
      removeEventListener('hashchange', changed);
      off();
    };
  }, []);
  useEffect(() => (session === 'in' ? connectEvents() : undefined), [session]);

  if (session === 'checking') return null;
  if (session === 'unreachable') {
    return (
      <div class="sign-in">
        <h1>Virtual Solari</h1>
        <p>The server is not answering.</p>
        <Button kind="main" onClick={check}>
          Try again
        </Button>
      </div>
    );
  }
  if (session === 'out') return <SignIn onDone={check} />;

  const [section, id] = path;
  const page = () => {
    switch (section) {
      case 'sources':
        return id ? <SourcePage key={id} id={id} /> : <SourcesPage />;
      case 'messages':
        return <MessagesPage />;
      case 'displays':
        return <DisplaysPage />;
      case 'sounds':
        return <SoundsPage />;
      default:
        return id ? <EditorPage key={id} id={id} /> : <BoardsPage />;
    }
  };
  return (
    <div class="shell">
      <nav>
        <a class="brand" href="#/boards">
          <span aria-hidden="true">
            <i>V</i>
            <i>S</i>
          </span>
          Virtual Solari
        </a>
        {NAV.map(([key, text]) => (
          <a key={key} href={`#/${key}`} aria-current={key === section ? 'page' : undefined}>
            {text}
          </a>
        ))}
      </nav>
      <main>{page()}</main>
    </div>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  return (
    <form
      class="sign-in"
      onSubmit={(e) => {
        e.preventDefault();
        setToken(value.trim());
        call('GET', '/session').then(onDone, (x: Error & { status?: number }) =>
          setError(x.status === 401 ? 'That token is not right.' : x.message),
        );
      }}
    >
      <h1>Virtual Solari</h1>
      <label for="token">Management token</label>
      <input
        id="token"
        type="password"
        autocomplete="current-password"
        value={value}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
      />
      <p class="hint">
        It is in the server log from the first start, and in the file admin-token in the data folder.
      </p>
      <Problem>{error}</Problem>
      <Button kind="main" type="submit">
        Sign in
      </Button>
    </form>
  );
}

render(<App />, document.getElementById('app')!);
