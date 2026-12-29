# API

Everything the management interface does goes through this API. The complete description, with the schema
of every body, is served as OpenAPI at **`/api/v1/openapi.json`**. It is generated from the code that
checks requests.

## Access

Send `Authorization: Bearer <token>`.

|            |                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Public     | `/health`, `/openapi.json`, and `/hooks/:id`, which has its own check                                                                   |
| Display    | Reading board names, frames and sounds. Open to everyone unless `SOLARI_DISPLAY_TOKEN` is set. The token may also be given as `?token=` |
| Management | Everything else. Needs the management token, unless `SOLARI_AUTH=off`                                                                   |

Errors look like `{"error": "Some settings are not valid", "details": [{"path": "hardware.cols", "message": "..."}]}`.
Status 401 means the token is missing or wrong, 404 not found, 409 the id is taken, 422 not valid.

## Requests

All paths start with `/api/v1`.

|                                                                  |                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /boards`, `POST /boards`                                    | List, create                                                   |
| `GET`, `PUT`, `DELETE /boards/:id`                               | Read, replace, delete. Displays follow at once                 |
| `GET /boards/:id/frame`                                          | What the board shows now, as text                              |
| `POST /boards/preview`                                           | Compose a board without saving it                              |
| `POST /boards/:id/command`                                       | `{"command": "identify"}`, `"exercise"` or `"reload"`          |
| `GET /templates`, `POST /templates/:id/boards`                   | List templates. Make a board: `{"id": "hall", "name": "Hall"}` |
| `GET /providers`                                                 | Kinds of source, with a JSON Schema of their settings          |
| `GET /sources`, `POST /sources`                                  | List with health, create                                       |
| `GET`, `PUT`, `DELETE /sources/:id`                              | Read, change, remove                                           |
| `GET /sources/:id/data`, `POST /sources/:id/refresh`             | Latest data. Fetch now                                         |
| `POST /sources/test`                                             | Try settings once without saving                               |
| `GET /messages`, `POST /messages`, `PUT`, `DELETE /messages/:id` | Messages                                                       |
| `POST /hooks/:id`                                                | Send data to a source                                          |
| `GET /displays`                                                  | Connected displays                                             |
| `GET /sounds`, `GET`, `PUT`, `DELETE /sounds/:pack/:file`        | Sound packs                                                    |
| `GET /health`                                                    | Whether the server is up                                       |

Secrets come back as `••••••••`. Send that back unchanged to keep the stored value.

## Recipes

Cover every board for 30 seconds:

```sh
curl -X POST http://solari.lan:8080/api/v1/messages \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text": "DINNER IS READY", "mode": "takeover", "durationSec": 30}'
```

Push data. Make a `webhook` source called `builds` with a token first:

```sh
curl -X POST http://solari.lan:8080/api/v1/hooks/builds \
  -H "X-Webhook-Token: $HOOK_TOKEN" -H 'Content-Type: application/json' \
  -d '[{"id": "web", "title": "Web", "level": "ok"}, {"id": "api", "title": "API", "level": "error"}]'
```

Instead of the header, senders can use `Authorization: Bearer`, or sign the body with HMAC SHA-256 as
GitHub does. For Linear, point a webhook at `/api/v1/hooks/<source>` and enter its signing secret.

## WebSocket for displays

Connect to `/ws/display`. All messages are JSON.

Send `{"type": "subscribe", "board": "hall", "display": "kitchen", "token": "..."}`. `display` and `token`
are optional.

| Received  |                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| `board`   | Hardware, look, motion and sound. Again whenever they change                                                       |
| `frame`   | What to show. Always complete, so only the latest matters                                                          |
| `command` | `reload`, `identify` or `exercise`                                                                                 |
| `beat`    | Regular sign of life. Reconnect if they stop                                                                       |
| `error`   | `not-found`, `unauthorized` or `bad-request`. After `not-found` stay connected: the board arrives if it is created |

A frame:

```json
{
  "text": ["DEPARTURES  ", "LX 1170 A14 "],
  "ink": ["111111111111", "000000003330"],
  "lamps": [{ "row": 1, "col": 11, "level": "warn" }],
  "clocks": [{ "row": 0, "col": 7, "cols": 5, "format": "HH:mm", "align": "right" }],
  "power": "on",
  "page": "main"
}
```

`ink` has one digit per cell: 0 default, 1 accent, 2 ok, 3 warn, 4 error, 5 info, 6 dim, 7 highlight.
`clocks` are filled in by the display. `packages/flap` has a ready client, `BoardConnection`.
