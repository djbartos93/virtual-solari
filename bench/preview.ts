import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-ext-500.css';
import '@fontsource/barlow-condensed/latin-ext-600.css';
import { FlapBoard } from '@solari/flap';
import { demo } from './fixtures.ts';

const q = new URLSearchParams(location.search);
const { board, frame } = demo(q.get('t') ?? 'departures');
if (q.get('finish')) board.appearance.finish = q.get('finish') as 'graphite';
const flap = new FlapBoard(document.getElementById('b')!, {
  renderer: (q.get('r') ?? 'auto') as 'auto',
  still: q.has('still'),
});
await flap.setFace(board);
Object.assign(window, {
  flap,
  go: () => flap.setFrame({ ...frame, clocks: frame.clocks.map((c) => ({ ...c })) }),
  ready: true,
});
if (!q.has('hold')) flap.setFrame(frame);
