# Deployment

## Container

`docker compose up -d --build` uses [`docker-compose.yml`](../docker-compose.yml). The image runs as a
normal user, needs no capabilities, and works with a read-only root. Data is in `/data`. For a cluster see
[`examples/kubernetes.yaml`](../examples/kubernetes.yaml). Run exactly one copy per data folder.

Without a container: `npm ci && npm run build && npm start`.

## Settings

| Variable                     | Default                        |                                                                                             |
| ---------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------- |
| `SOLARI_PORT`, `SOLARI_HOST` | `8080`, `0.0.0.0`              | Where to listen                                                                             |
| `SOLARI_DATA_DIR`            | `./data`, `/data` in the image | Boards, sources, messages, sounds, saved data                                               |
| `TZ`                         | System                         | Time zone for clocks and schedules                                                          |
| `SOLARI_ADMIN_TOKEN`         | Made up on first start         | Management token. A made-up one is logged once and kept in `admin-token` in the data folder |
| `SOLARI_AUTH`                | on                             | `off` opens management to everyone who can reach the server                                 |
| `SOLARI_DISPLAY_TOKEN`       | None                           | If set, displays need it as well                                                            |
| `SOLARI_SECRET_...`          |                                | Values for `${env:SOLARI_SECRET_...}` in sources                                            |
| `SOLARI_SECRETS_DIR`         | `/run/secrets`                 | Folder for `${file:...}` in sources                                                         |
| `SOLARI_SEED`                | `none`                         | `demo` fills an empty data folder with six boards on simulated data                         |
| `SOLARI_TRUST_PROXY`         | `false`                        | `true` behind a reverse proxy                                                               |
| `SOLARI_LOG_LEVEL`           | `info`                         | `debug`, `info`, `warn`, `error` or `silent`                                                |

## Security

- **Anyone who can reach the server can read the boards**, unless you set `SOLARI_DISPLAY_TOKEN`. Set it if
  boards show anything private, such as a calendar.
- Whoever has the management token can make the server call any address it can reach, through REST sources
  and service checks. Treat it like an administrator's password.
- The server speaks plain HTTP. Put it behind a reverse proxy with HTTPS if the network is not trusted, and
  let the proxy pass WebSockets. Caddy does so by default:

  ```
  solari.example.com {
    reverse_proxy solari:8080
  }
  ```

- Tokens in display addresses end up in browser history and possibly proxy logs. The display token can only
  read boards and sounds.

## Kiosk

Open `/b/<board>?name=<where>` and press `F`, or start Chrome in kiosk mode:

```sh
chromium --kiosk --noerrdialogs --disable-session-crashed-bubble \
  --autoplay-policy=no-user-gesture-required \
  "http://solari.lan:8080/b/hall?name=hall&motion=full"
```

- The autoplay option lets sound start without a click.
- Browsers keep the screen awake only over HTTPS or on localhost. Otherwise turn off screen blanking in the
  operating system.
- If animation is not smooth on a small computer, add `&ratio=1`.
- _Displays_ in the management interface lists connected screens with their frame rate, and can make one
  identify itself.

## Backup and upgrade

Copy the data folder. Everything in it is a file you can read, except sounds. `cache/` can be left out.
Files edited by hand are read at the next start.

After an upgrade, displays reload by themselves when they reconnect.
