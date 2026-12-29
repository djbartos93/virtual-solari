# Boards

A board has **hardware** (what is fitted where), **pages** (what is written on it), a look, motion, sound
and hours. Everything can be set in the management interface. Its _File_ tab shows the same board as JSON.

## Templates

|                         | Data                                                |
| ----------------------- | --------------------------------------------------- |
| Airport departures      | Simulated flights, messages                         |
| Railway arrivals        | Simulated trains                                    |
| Homelab operations      | Service checks, Home Assistant, maintenance windows |
| AI agent task status    | Agent Swarm                                         |
| Personal daily agenda   | Calendar, weather, countdowns                       |
| Household announcements | Messages, weather                                   |

Making a board from a template also makes the sources it needs, with _Simulate_ on where credentials are
needed. Fill in the settings, turn _Simulate_ off, and the board shows your data.

## Hardware

Every cell is a character flap unless something else is fitted there.

|               |                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| Special reel  | Other characters for some cells. Digits turn faster on a `numeric` reel                                              |
| Word flaps    | Whole words on wide flaps, each with its own ink and background. `match` lists other texts that select the same flap |
| Printed panel | Fixed lettering, such as column headings                                                                             |
| Lamp          | off, ok, info, warn or error                                                                                         |

Character sets: `standard`, `compact` (letters, digits and a few signs), `numeric`, `european` (adds
accented letters) and `chips` (colours only), or type the characters you want. Order matters: a reel only
turns forwards. A letter that is not fitted falls back to its plain form, such as Ü to U, or to a blank.

`{red}`, `{orange}`, `{yellow}`, `{green}`, `{blue}`, `{violet}` and `{white}` are solid colour flaps on
the `standard`, `european` and `chips` sets.

## Pages and regions

A page has regions. If a board has several pages it turns between them, each for its own time and
optionally only on a schedule.

- **Text**: one text, or one per item of a source, taking turns.
- **Table**: one row per item, with columns. Turns pages when items do not fit. Can filter and sort.
- **Clock**: time or date in any format and time zone.
- **Lamp**: one lamp for a whole source, lit by its worst item unless you say otherwise.

### Field templates

`{{title}}` inserts a field, `{{a.b.0}}` reaches inside. Also available: `{{meta.total}}` for totals a
source provides. Filters follow a bar:

| Filter                                                 | Example                                                  | Result                                  |
| ------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------- |
| `time`, `date`                                         | `{{start \| time:HH:mm}}`, `{{start \| date:ddd D MMM}}` | `09:30`, `Thu 18 Jun`                   |
| `relative`                                             | `{{start \| relative}}`, `{{start \| relative:short}}`   | `IN 5 MIN`, `5M`                        |
| `countdown`, `minutes`                                 | `{{start \| countdown}}`, `{{start \| minutes}}`         | `1D 01H`, `90`                          |
| `round`, `pad`                                         | `{{t \| round:1}}`, `{{n \| pad:3}}`                     | `21.4`, `007`                           |
| `prefix`, `suffix`                                     | `{{t \| suffix:°}}`                                      | `21°`, and nothing if there is no value |
| `map`                                                  | `{{state \| map:on=OPEN,off=SHUT,*=?}}`                  | `OPEN`                                  |
| `above`                                                | `{{load \| above:80=error,60=warn,0=ok}}`                | `warn`                                  |
| `upper`, `lower`, `trim`, `left`, `replace`, `default` | `{{room \| default:TBA}}`                                | `TBA`                                   |

Date parts: `YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A`, with `[literal text]` in brackets.

An ink can be a name (`default accent ok warn error info dim highlight`) or a template. Status levels work
as inks, so `{{level}}` colours a row by its status.

## Look and motion

Finishes are `graphite`, `petrol`, `signal`, `bakelite` and `alpine`. Single colours can be changed.

|                  |                                                                           |
| ---------------- | ------------------------------------------------------------------------- |
| Flaps per second | 15 is close to the real thing                                             |
| Fall time        | How long one flap takes to drop                                           |
| Stagger          | How start times are spread: `sweep` from the left, `random` or `none`     |
| Longest run      | 0 turns the whole way. A number skips flaps so that changes finish sooner |

People who have asked their system for less motion see changes without animation. `?motion=full` overrides
that for a kiosk.

## Hours

Outside its hours a board goes blank or dim. An end earlier than the start runs past midnight.

## Messages

A message is either _in its place_, appearing where a board shows the Messages source, or _over
everything_, covering the board for as long as you say, once or repeatedly. Both can have days, times and
dates, and can be limited to some boards.

## Sound

Off by default. With no recordings, clicks are synthesised. To use your own, upload a pack under _Sounds_.
Names say what a file is for:

|                               |                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `flap-1.wav`, `flap-2.wav`... | One landing. Several different ones sound much better. Trim silence at the start |
| `motor.ogg`                   | Loops while anything turns                                                       |
| `chime.mp3`                   | Plays when a message covers the board                                            |

WAV, MP3, OGG, M4A and FLAC work. Browsers block sound until someone clicks, unless the kiosk is started
as described in [deployment](deployment.md#kiosk).

## Display address

`/b/<board>` takes these options, as in `/b/hall?name=kitchen&sound=off`:

|            |                                                        |
| ---------- | ------------------------------------------------------ |
| `name`     | What the display is called in the management interface |
| `token`    | The display token, if one is set                       |
| `renderer` | `webgl2` or `canvas2d`                                 |
| `ratio`    | Most device pixels per CSS pixel. 1 is lightest        |
| `sound`    | `off` silences this screen only                        |
| `motion`   | `full` or `still`                                      |
