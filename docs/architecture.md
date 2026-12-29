# Architecture

```
 services ──poll/stream──▶ providers ─▶ SourceManager ─▶ FrameService ──WebSocket──▶ displays
 webhooks ────────────────▶    "             │                ▲                     (WebGL2)
                                         last data        boards, messages
                                         on disk          (JSON files) ◀──HTTP── management
```

1. A **provider** turns one kind of service into a list of plain items.
2. **SourceManager** runs providers. It owns timeouts, retries, freshness and the saved copy of the last
   data, so providers do not have to.
3. **FrameService** combines a board with data and the time into a **frame**: the text and ink of every
   cell. It runs when something changes, and once a second for things that depend on the clock.
4. **Displays** receive frames over a WebSocket and work out how the flaps get there.

## Decisions

**The server composes, the display animates.** A frame says what the board should read, never how to
move. Every screen showing a board agrees, a display needs no knowledge of data sources or credentials,
and a display that missed ten frames only needs the latest one.

**Frames are whole, not differences.** A 60 by 12 board is about 1.5 kB. Sending all of it removes a
class of bugs where the two sides disagree about what was there before. A frame equal to the last one is
not sent.

**Event driven, with one clock.** Data arriving, an edit or a message triggers new frames within about
30 ms (changes that close together become one frame). Home Assistant and MQTT hold connections open.
Linear and generic webhooks push. Polling is for services that offer nothing better. Page turns and
schedules use the time of day rather than counters, so two screens turn pages together and a restart does
not reset them.

**Clocks run in the display.** They keep going if the server is away. The display corrects its own clock
from the server's.

**Hardware is separate from content.** A board first says what is fitted where: character reels, word
flaps, lamps, printed panels. Pages then write on it. That is how real boards work, it means a page turn
moves flaps instead of redrawing a layout, and it keeps the case still.

**JSON files, no database.** There are a few dozen small records. Files can be read, copied, compared and
kept in Git. Each is written to a temporary name and renamed, so a power cut leaves the old or the new
one. The cost is that only one server may use a data folder.

**Templates cannot run code.** `{{path | filter}}` looks up properties and applies filters from a fixed
list. A board definition from a stranger cannot execute anything.

**TypeScript run directly.** Node removes the types itself, so there is no build step in development. For
deployment esbuild makes one file, and the container needs no `node_modules`.

## When things go wrong

| What happens                 | What the board does                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A service fails              | Keeps showing the last data and retries after 2, 4, 8... seconds, up to the refresh interval or 5 minutes   |
| It stays down                | After _Out of date after_, the source is marked stale. The board still shows the data                       |
| It stays down longer         | After _Unusable after_, that part of the board says NO SIGNAL. Other parts carry on                         |
| A held connection is quiet   | Counts as current for as long as the connection is up                                                       |
| A service hangs              | The request is abandoned, and no second one is started on top of it                                         |
| The server restarts          | Sources start from saved data, with its real age                                                            |
| The server is away           | Displays keep their board and their clocks and keep trying. After 30 seconds a small notice says since when |
| The server was upgraded      | Displays reload themselves                                                                                  |
| The graphics driver resets   | The display rebuilds its textures and carries on                                                            |
| A file is damaged            | It is reported, skipped and left untouched. Everything else loads                                           |
| One board cannot be composed | Its displays keep their last frame. Other boards carry on                                                   |

## Limits

- One server process per data folder. There is no clustering.
- One management token, no user accounts.
- A source keeps at most 500 items.
- Service checks run from the server, so they show what the server can reach.
