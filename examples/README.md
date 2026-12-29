# Example configurations

`homelab` and `family` are complete data folders. Copy the contents of one into your data folder while the
server is stopped, change the addresses, provide the secrets it names, and start the server.

```sh
cp -R examples/homelab/. data/
SOLARI_SECRET_HOME_ASSISTANT=... SOLARI_SECRET_SWARM=... npm start
```

To look at a board before you have any credentials, add `"mock": true` to its files in `sources/`.

|                   | Shows how to                                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `homelab/`        | Use service checks, Home Assistant, MQTT, Agent Swarm, Linear, maintenance windows and a signed webhook on one board; add lamps and word flaps by hand; turn to a second page during working hours; dim at night |
| `family/`         | Combine a private calendar, weather, countdowns and scheduled messages; use the light finish, European letters and sound                                                                                         |
| `kubernetes.yaml` | Run it in a cluster, with secrets mounted as files                                                                                                                                                               |
| `push.sh`         | Send data from a shell script or cron job                                                                                                                                                                        |

`npm test` checks every file here against the current settings, so they cannot go out of date unnoticed.
