import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-ext-500.css';
import '@fontsource/barlow-condensed/latin-ext-600.css';
import './style.css';
import { showBoard } from './board.ts';
import { showList } from './list.ts';

const app = document.getElementById('app')!;
const board = /^\/b\/([a-z0-9-]+)\/?$/.exec(location.pathname)?.[1];
const query = new URLSearchParams(location.search);

if (board) showBoard(app, board, query);
else void showList(app, query);
