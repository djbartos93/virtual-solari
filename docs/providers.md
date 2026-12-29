# Data sources

A **provider** is a kind of source, such as MQTT. A **source** is one configured use of it.

| Provider         | How it gets data | Notes                                                                                      |
| ---------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `messages`       | Events           | Messages written in the management interface                                               |
| `calendar`       | Poll             | iCalendar addresses: Google (secret address), iCloud, Nextcloud, Outlook. Repeating events |
| `countdown`      | Clock            | One-off or yearly dates                                                                    |
| `weather`        | Poll             | Open-Meteo, no key needed. Alerts from the US National Weather Service, optional           |
| `home-assistant` | WebSocket        | Needs a long-lived access token                                                            |
| `mqtt`           | Subscription     | Wildcards, plain or JSON payloads                                                          |
| `linear`         | Poll and webhook | Needs a personal API key. The webhook makes it fetch at once                               |
| `agent-swarm`    | Poll             | Agents and tasks from the Agent Swarm API                                                  |
| `uptime`         | Poll             | Checks HTTP addresses and TCP ports itself                                                 |
| `uptime-kuma`    | Poll             | A public status page of Uptime Kuma                                                        |
| `maintenance`    | Clock            | One-off or weekly windows                                                                  |
| `rest`           | Poll             | Any JSON API                                                                               |
| `webhook`        | Push             | Anything that can send JSON                                                                |
| `static`         | None             | Fixed text                                                                                 |
| `timetable`      | Clock            | Simulated flights or trains                                                                |

`calendar`, `weather`, `home-assistant`, `mqtt`, `linear`, `agent-swarm`, `uptime`, `uptime-kuma`, `rest`
and `webhook` have a **Simulate** switch, which makes up data and contacts nothing.

Weather has been checked against the live Open-Meteo service. The others were tested against stand-ins that
speak the same protocol, not against the live services.

## Secrets

Any setting can refer to a secret instead of containing it:

- `${env:SOLARI_SECRET_NAME}` reads an environment variable. Only names starting with `SOLARI_SECRET_` work.
- `${file:name}` reads a file in `/run/secrets` (or `SOLARI_SECRETS_DIR`), as Docker and Kubernetes provide.

They are read on every attempt, so a changed file is picked up without a restart. Secrets typed in
directly are stored in the source's file, readable only by the server's user, and are never sent back to
the browser. References are shown, since they are not secret themselves.

## REST and webhooks

Both turn JSON into items the same way:

|                        |                                                                            |
| ---------------------- | -------------------------------------------------------------------------- |
| `itemsPath`            | Where the list is, such as `data.rows`. Empty means the whole answer       |
| `fields`               | Extra fields made with templates, such as `{"title": "{{name \| upper}}"}` |
| `levelField`, `levels` | Field and rules for the status level                                       |

Level rules are read from left to right: `>80=error,>60=warn,*=ok` or `locked=ok,*=warn`.

## Writing a provider

A provider fetches and translates. Timeouts, retries, freshness, saving and the settings form are taken
care of. [`examples/provider/printer.ts`](../examples/provider/printer.ts) is a complete one, for an
imaginary 3D printer. It is type-checked and tested with the rest.

1. Copy it into `apps/server/src/providers/` and change its imports to `'../http.ts'`, `'./provider.ts'`
   and `'./util.ts'`.
2. Add it to the list in `apps/server/src/providers/index.ts`.

It then appears in the management interface with a form built from `config`, and in the API.

### Settings

`config` is a zod object. `.describe()` becomes the help text. Give everything a default that can have
one, so that a source can be simulated before it is configured. List settings that hold credentials in
`secrets`, using `*` for "each": `['token', 'headers.*']`.

### Items

Return `{ items, meta }`. Items are plain objects. Boards refer to their fields by name, so list the
fields with examples in `fields`: the board editor shows them. By convention:

|                |                                                                      |
| -------------- | -------------------------------------------------------------------- |
| `id`           | Stable identity                                                      |
| `title`        | The main text                                                        |
| `level`        | `off`, `ok`, `info`, `warn` or `error`. Lamps and inks understand it |
| `start`, `end` | ISO date and time. Leave formatting to the board                     |

`meta` holds totals, which boards read as `{{meta.name}}`.

### Getting data

Implement one or more:

- **`poll(ctx)`** fetches once. Throw if something is wrong. The message is shown in the management
  interface, so make it useful and leave credentials out of it. `requestJson` does both for HTTP.
- **`stream(ctx)`** holds a connection. Call `ctx.online(true)` when connected, `ctx.emit(data)` with the
  complete data on every change, and return or throw when it ends. It is started again with a growing
  delay. Stop when `ctx.signal` aborts.
- **`webhook(ctx, request, current)`** handles `POST /api/v1/hooks/<source>`. The address is public, so
  check the sender first with `requireToken` or `requireSignature`. Return the new data, or `'refresh'` to
  poll at once.
- **`mock(ctx)`** returns believable data without contacting anything. Derive it from `ctx.now()` so that
  it changes over time and can be tested.

Always pass `ctx.signal` on. Use `ctx.now()` instead of `Date.now()`. Do not log settings.

### Testing

`apps/server/test/helpers.ts` has `contextFor` to build a context and `fakeHttp` for a local web server.
`apps/server/test/providers.test.ts` has examples for polling, WebSocket, MQTT and webhooks, and checks
some general rules on every provider in the list.
