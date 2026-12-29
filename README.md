# Virtual Solari

A self-hosted information board that behaves like an electromechanical split-flap display. Each cell is a
reel of printed flaps that turns forwards, one flap at a time, until it reaches the character it needs.
Boards show whatever you connect: calendars, weather, Home Assistant, MQTT, Linear, agent swarms, service
checks, maintenance windows, any JSON API, webhooks, and messages you type.

![Railway arrivals, with a few flaps still turning](docs/images/turning.jpg)

|                                                       |                                                         |
| ----------------------------------------------------- | ------------------------------------------------------- |
| ![Airport departures](docs/images/departures.jpg)     | ![Agent tasks](docs/images/agents.jpg)                  |
| ![Household announcements](docs/images/household.jpg) | ![The management interface](docs/images/management.jpg) |

## What it does

- **Moves like the real thing.** Reels only turn forwards, flaps accelerate as they fall, and modules
  finish slightly out of step. WebGL2 draws it, with Canvas 2D as a fallback.
- **Six templates**: airport departures, railway arrivals, homelab operations, agent tasks, daily agenda and
  household announcements. Change them, or lay out your own reels, word flaps, lamps and printed panels.
- **Fifteen kinds of data source.** Those that contact a service can be simulated until you have
  credentials.
- **Keeps going when things fail.** Boards show the last data while a service is down, and displays keep
  their board and clocks while the server is away.
- **Small to run.** One server process and a folder of JSON files. No database.

## Try it

Needs Node 22.18 or later. No accounts or credentials: the demo uses simulated data.

```sh
git clone https://github.com/djbartos93/virtual-solari.git
cd virtual-solari
npm ci
npm run demo
```

Boards are at http://localhost:8080/ and management is at http://localhost:8080/admin/. The demo has no
password, so it only answers on this computer. Its data goes into `./data`.

## Run it

Set `TZ` in [`docker-compose.yml`](docker-compose.yml) to your time zone first: clocks and schedules use it.

```sh
docker compose up -d --build
docker compose logs solari     # shows the management token made on first start
```

Open `http://your-server:8080/admin/`, make a board from a template, and open `/b/<board>` on the screen
that should show it. Press `F` for full screen. [docs/deployment.md](docs/deployment.md) covers kiosk
setup, HTTPS, tokens, secrets and backups.

Anyone who can reach the server can read its boards unless you set `SOLARI_DISPLAY_TOKEN`. It speaks plain
HTTP, so put it behind an HTTPS proxy on a network you do not trust.

## Status

Version 0.1.0. Weather has been checked against the live Open-Meteo service. The other sources that contact
a service were tested against stand-ins that speak the same protocol, not the live services. Speed on small
computers such as a Raspberry Pi has not been measured. There is one management token and no user accounts,
and only one server may use a data folder.

## Documentation

|                                                         |                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------- |
| [Boards](docs/boards.md)                                | Hardware, pages, templates, colours, motion, hours, messages, sound |
| [Data sources and writing providers](docs/providers.md) | What is built in, and how to add your own                           |
| [API](docs/api.md)                                      | HTTP, webhooks and WebSocket                                        |
| [Deployment](docs/deployment.md)                        | Containers, kiosks, security, settings                              |
| [Architecture](docs/architecture.md)                    | How it fits together, and why it was built this way                 |
| [Rendering](docs/rendering.md)                          | How the flaps are drawn, and measurements                           |
| [Examples](examples/README.md)                          | Complete configurations to start from                               |

## Develop

```sh
npm run dev         # server and both web apps, with reload: ports 8080, 5173 and 5174
npm run check       # lint, types, unit and integration tests
npm run build && npm run test:e2e    # tests in Chrome
npm run bench       # compares renderers on this machine
```

`packages/core` holds the board format and turns data into text. `packages/flap` draws and moves the
flaps. `apps/server`, `apps/display` and `apps/admin` are the three programs built on them. [AGENTS.md](AGENTS.md) has the conventions and the rules that are easy to break, for
people and coding agents alike. `CLAUDE.md` points to it.

## Credits

Letters are set in Barlow Condensed, under the SIL Open Font License. "Solari" is a trademark of Solari di
Udine S.p.A., which has no connection with this project.
