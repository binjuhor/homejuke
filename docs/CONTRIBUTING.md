# Contributing to HomeJuke

## Set up

You need Node.js 24 and a running server with a login in front of myMPD.

```bash
npm install
HOMEJUKE_GATEWAY=http://<server-ip>:8085 npm run dev
```

Open `http://localhost:5173/app/`. If the server is another machine, log in at `http://localhost:5173/login?next=app`.

## Before a pull request

```bash
npm run typecheck
npm test
```

The browser tests in `e2e/` need the test server of the Docker setup, which starts them with `e2e/run.sh`. It has its own silent player, so it never touches your music.

## The server

`server/` is written in Rust and will replace myMPD step by step. So far it answers the methods for the player, the queue, the library and playlists, sends the live updates about the first two, and serves full-size covers. It passes everything else on to myMPD, such as small covers and the list of recently played songs. It has no login, so it must stay behind the gateway.

```bash
cd server
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

MPD reads the covers, so the server needs no access to your music. Only lyrics and booklets come from the music folder. To let the server read them, mount the folder read-only and set `MUSIC_FOLDER` to its path in the container. Without it, myMPD keeps looking for them.

With `DATA_FOLDER`, the server also runs the jukebox, smart playlists, radio stations and presets, and keeps their data in an SQLite file in that folder. Don't set it for a player in use yet: nothing copies the existing data from myMPD so far. Without it, myMPD does all of this.

With `SCRIPTS_ADDRESS` as well, the server takes over scripts, timers, triggers, ratings and the home page. Scripts can run any command, so they run in a container of their own, which is built from the same `Dockerfile` with `--target scripts`:

- `SCRIPTS_ADDRESS` is the address of that container, such as `scripts:8080`, and `SERVER_ADDRESS` in that container is the address of the server.
- Mount the music folder at `/var/lib/mpd/music`, where scripts save downloads. The container needs a writable `/tmp` and nothing else. Never give it the data of the server, the accounts or a token.
- Scripts are files in the `scripts` folder of `DATA_FOLDER`, in the same format as myMPD's.
- Timers follow the clock of the server. Set `TZ`, such as `TZ=Asia/Ho_Chi_Minh`.

`server/src/runner.lua` has the functions that scripts can use, after [myMPD's documentation](https://jcorporation.github.io/myMPD/luadoc/). Those for GPIO pins are missing.

`tests/compare.py` runs the same steps on myMPD and on the server and shows every difference. It checks every song and album of the library. A few differences are expected where myMPD is wrong, such as songs missing from an album whose parts have different names. It empties the queue, so only use it with the test server. Write the server from what myMPD does and from its public documentation, and never copy its source, which has another license.

## Good to know

- **Text** goes into `src/i18n/en.ts`, never into components. A new language will be a second file with the same shape.
- **Requests** go through `call()` in `src/api/client.ts`. myMPD reports errors with HTTP 200, and `call()` turns them into exceptions.
- **Live updates** can get lost, so state is also fetched regularly. Don't rely on an event alone.
- **Nothing may load from another site.** The content security policy blocks it, and the player has to work without internet.
- **Accessibility:** everything works by keyboard and has a name that includes its visible text. Buttons are at least 40 px on phones. A test checks all pages.
- **Only admins** may change scripts, timers, triggers, the home page and settings. The server enforces this; the app only hides what isn't allowed.
