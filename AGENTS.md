# Working on Virtual Solari

A self-hosted split-flap information board. The server collects data and composes the text of each board.
Browsers receive that text over a WebSocket and animate the flaps. Read
[docs/architecture.md](docs/architecture.md) before changing how the parts fit together.

## Commands

Node 22.18 or later. Install with `npm ci`.

| Command              | What it does                                                                 |
| -------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`        | Server on 8080, display on 5173, management on 5174 (`/admin/`), with reload |
| `npm run check`      | Lint, types, unit and integration tests. Run it before every commit          |
| `npm test -- <path>` | One test file, such as `packages/core/test/compose.test.ts`                  |
| `npm run format`     | Applies Biome formatting and safe fixes                                      |
| `npm run build`      | Builds both web apps and the server into `apps/server/dist`                  |
| `npm run test:e2e`   | Browser tests. They run the **built** server, so run `npm run build` first   |
| `npm run bench`      | Compares renderers on this machine                                           |

Browser tests use installed Chrome, or the Chromium from `npx playwright install chromium`. Run them after
changing `apps/display`, `apps/admin`, `packages/flap` or the WebSocket protocol.

## Layout

| Path            | Contents                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------- |
| `packages/core` | Schemas, templates, time, and `compose.ts`, which turns a board and its data into a frame |
| `packages/flap` | Motion, WebGL2 and Canvas 2D renderers, sound, and the display's WebSocket connection     |
| `apps/server`   | Fastify server: API, WebSocket, storage, sources and `src/providers/`                     |
| `apps/display`  | The page a screen shows                                                                   |
| `apps/admin`    | Management interface, in Preact                                                           |
| `e2e`, `bench`  | Browser tests and renderer measurements                                                   |
| `examples`      | Complete configurations and a sample provider. Unit tests check them                      |

## Rules that are easy to break

- **The server composes, the display animates.** A frame holds what the board should read, never how to
  move. Displays must not learn about data sources or credentials.
- **Frames are sent whole.** Do not add differences between frames.
- **Motion formulas exist twice**: in `packages/flap/src/motion.ts` and in the shader in
  `packages/flap/src/webgl.ts`. Change both. A browser test compares them.
- **Motion is a function of time.** Do not add per-frame simulation state. A board at rest must draw
  nothing.
- **Reels only turn forwards**, and a flap that is already falling is never moved by a new target.
- **Page turns and schedules follow the time of day**, not counters, so screens agree and restarts do not
  matter.
- **Board templates cannot run code.** New filters go in the fixed list in `packages/core`.
- **Storage is JSON files**, written to a temporary name and renamed. One server process per data folder.
- **Never return or log secrets.** List credential settings in a provider's `secrets`.

## TypeScript

Node runs the server's `.ts` files directly by removing the types, so:

- Write import paths with their `.ts` or `.tsx` extension.
- Use `import type` for types.
- Do not use enums, namespaces or constructor parameter properties. `tsc` rejects them.

`tsc` only checks types. Vite and esbuild do the building. Biome sets the formatting: two spaces, single
quotes, 110 columns.

## Adding a provider

Follow [Writing a provider](docs/providers.md#writing-a-provider). In short: add the file in
`apps/server/src/providers/`, add it to the list in `index.ts`, pass `ctx.signal` to everything that waits,
use `ctx.now()` instead of `Date.now()`, and give it a `mock` that never uses the network. Leave retries,
timeouts and caching to `SourceManager`. Add tests in `apps/server/test/providers.test.ts` and a row to the
table in `docs/providers.md`.

## Tests and documentation

- Tests must not contact real services. Use `fakeHttp` and `contextFor` from `apps/server/test/helpers.ts`.
- When behaviour, settings or the API change, update the matching file in `docs/` in the same commit.
- Write plainly and briefly. Do not claim something was tested against a live service, or give a
  measurement, unless it was.
- `data/` holds local boards and possibly secrets. It is ignored by Git and must stay that way.
