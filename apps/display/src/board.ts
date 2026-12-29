import type { BoardFace, Frame } from '@solari/core';
import { BoardConnection, FlapBoard, type FlapBoardOptions, FlapSound, type SoundPack } from '@solari/flap';

/** How long the server may be silent before the board says so. Restarts should pass unnoticed. */
const LOST_AFTER_MS = 30_000;

/**
 * Full screen board. Address options:
 *   name      shown in the management interface
 *   token     display token, if the server needs one
 *   renderer  webgl2 or canvas2d
 *   ratio     most device pixels per CSS pixel, 1 for weak hardware
 *   sound     off to silence this one screen
 *   motion    still for no animation, full to animate even if the system asks for less motion
 */
export function showBoard(app: HTMLElement, id: string, query: URLSearchParams): void {
  const token = query.get('token') ?? '';
  const name = query.get('name') ?? '';
  const stage = document.createElement('div');
  stage.className = 'stage';
  const surface = document.createElement('div');
  surface.className = 'surface';
  surface.setAttribute('role', 'img');
  const notice = document.createElement('div');
  notice.className = 'notice';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  stage.append(surface, notice);
  app.append(stage);

  const motion = query.get('motion');
  const still =
    motion === 'still' || (motion !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const sound = new FlapSound();
  let connection: BoardConnection;
  const flap = new FlapBoard(surface, {
    renderer: (query.get('renderer') as FlapBoardOptions['renderer']) ?? 'auto',
    maxPixelRatio: Number(query.get('ratio')) || 2,
    still,
    sound,
    clockOffset: () => connection.clockOffset,
  });

  let face: BoardFace | undefined;
  let version = '';
  let lastAlert = '';
  let lostTimer: ReturnType<typeof setTimeout> | undefined;

  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = text === '';
  };

  connection = new BoardConnection(
    id,
    {
      board(next, serverVersion) {
        // The server was upgraded. Pick up the new display code too.
        if (version && version !== serverVersion) {
          location.reload();
          return;
        }
        version = serverVersion;
        face = next;
        document.title = next.name;
        say('');
        void flap.setFace(next);
        void setUpSound(next);
      },
      frame(frame: Frame) {
        flap.setFrame(frame);
        surface.setAttribute(
          'aria-label',
          frame.text
            .map((row) => row.trim())
            .filter(Boolean)
            .join('. '),
        );
        const alert = frame.alert?.id ?? '';
        if (alert && alert !== lastAlert) sound.chime();
        lastAlert = alert;
      },
      command(command) {
        if (command === 'reload') location.reload();
        else if (command === 'exercise') flap.exercise();
        else identify();
      },
      problem(_code, message) {
        say(message);
      },
      link(up) {
        clearTimeout(lostTimer);
        if (up) say('');
        else {
          const since = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          lostTimer = setTimeout(
            () => say(`No connection since ${since}. Showing the last known information.`),
            LOST_AFTER_MS,
          );
        }
      },
    },
    { name, token },
  );
  // The first connection may fail too, and then there is no "down" to report.
  lostTimer = setTimeout(() => {
    if (!face) say('Waiting for the server');
  }, 5000);

  function identify(): void {
    stage.querySelector('.identify')?.remove();
    const sign = document.createElement('div');
    sign.className = 'identify';
    sign.textContent = name || face?.name || id;
    const small = document.createElement('small');
    small.textContent = `${id}, ${surface.clientWidth} × ${surface.clientHeight}, ${flap.rendererName}`;
    sign.append(small);
    stage.append(sign);
    setTimeout(() => sign.remove(), 6000);
  }

  let soundButton: HTMLButtonElement | undefined;
  async function setUpSound(board: BoardFace): Promise<void> {
    soundButton?.remove();
    if (!board.sound.enabled || query.get('sound') === 'off') {
      sound.disable();
      return;
    }
    let pack: SoundPack | undefined;
    if (board.sound.pack !== 'builtin') {
      const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
      const base = `/api/v1/sounds/${encodeURIComponent(board.sound.pack)}`;
      const response = await fetch(base + suffix).catch(() => undefined);
      if (response?.ok) {
        const { files } = (await response.json()) as { files: { file: string; kind: keyof SoundPack }[] };
        pack = { flap: [], chime: [], motor: [] };
        for (const { file, kind } of files) pack[kind].push(`${base}/${file}${suffix}`);
      }
    }
    await sound.enable(board.sound.volume, pack);
    setTimeout(() => {
      if (sound.running || !face?.sound.enabled) return;
      soundButton = document.createElement('button');
      soundButton.className = 'sound';
      soundButton.textContent = 'Turn sound on';
      stage.append(soundButton);
      // Nobody may be there to press it. Any later click or key also works.
      setTimeout(() => soundButton?.remove(), 10_000);
    }, 500);
  }
  const allowSound = () => {
    soundButton?.remove();
    if (face?.sound.enabled && query.get('sound') !== 'off' && !sound.running) void setUpSound(face);
  };

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  stage.addEventListener('dblclick', fullscreen);
  addEventListener('keydown', (event) => {
    allowSound();
    if (event.key === 'f') fullscreen();
  });
  stage.addEventListener('click', allowSound);

  let idle: ReturnType<typeof setTimeout>;
  const wake = () => {
    stage.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => stage.classList.add('idle'), 2500);
  };
  addEventListener('pointermove', wake);
  wake();

  // Keep the screen on, where the browser allows it (HTTPS or localhost). Released whenever hidden.
  const stayAwake = async () => {
    if (document.visibilityState === 'visible') await navigator.wakeLock?.request('screen').catch(() => {});
  };
  document.addEventListener('visibilitychange', () => void stayAwake());
  void stayAwake();

  setInterval(() => {
    const { fps, renderer, frames } = flap.stats();
    if (frames < 30) return;
    connection.send({
      type: 'report',
      renderer,
      fps,
      width: Math.round(surface.clientWidth * devicePixelRatio),
      height: Math.round(surface.clientHeight * devicePixelRatio),
    });
  }, 30_000);
  setTimeout(() => {
    const { fps, renderer } = flap.stats();
    connection.send({
      type: 'report',
      renderer,
      fps,
      width: innerWidth * devicePixelRatio,
      height: innerHeight * devicePixelRatio,
    });
  }, 6000);
}
