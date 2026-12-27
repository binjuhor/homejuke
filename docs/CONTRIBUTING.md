# Contributing to HomeJuke

## Set up

You need Node.js 24 and a running HomeJuke. See [installing](install.md).

```bash
npm install
HOMEJUKE_SERVER=http://<server-ip>:8085 npm run dev
```

Open `http://localhost:5173/app/`. If the server is another machine, log in at `http://localhost:5173/login?next=app`.

## Before a pull request

```bash
npm run typecheck
npm test
```

The browser tests use a separate, silent copy of HomeJuke, so they never touch your music:

```bash
npx playwright install --only-shell chromium
e2e/run.sh                  # three copies share the tests
e2e/run.sh 1 -g "timer"     # one copy, only some tests
```

## The server

`server/` is written in Rust. It listens on two ports:

- **8000 for browsers**, with the login and the web app. `gate.rs` checks every request: everything needs a session, and calls that aren't in its list of calls for everyone are refused to people who aren't admins. It needs `ACCOUNTS_FOLDER`, and only works without myMPD.
- **8080 for the scripts container**, without a login. Never publish it.

`compose.yml` runs the server without myMPD. It can also run next to myMPD: then it takes over more with each of the settings below and passes on the rest.

```bash
cd server
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

MPD reads the covers, so the server needs no access to your music. Only lyrics and booklets come from the music folder. To let the server read them, mount the folder read-only and set `MUSIC_FOLDER` to its path in the container. Without it, myMPD keeps looking for them.

With `DATA_FOLDER`, the server also runs the jukebox, smart playlists, radio stations and presets, and keeps their data in an SQLite file in that folder. Without it, myMPD does all of this. For a player in use, import the data from myMPD first.

With `SCRIPTS_ADDRESS` as well, the server takes over scripts, timers, triggers, ratings and the home page. Scripts can run any command, so they run in a container of their own, which is built from the same `Dockerfile` with `--target scripts`:

- `SCRIPTS_ADDRESS` is the address of that container, such as `scripts:8080`, and `SERVER_ADDRESS` in that container is the address of the server.
- Mount the music folder at `/var/lib/mpd/music`, where scripts save downloads. The container needs a writable `/tmp` and nothing else. Never give it the data of the server, the accounts or a token.
- Scripts are files in the `scripts` folder of `DATA_FOLDER`, in the same format as myMPD's.
- Timers follow the clock of the server. Set `TZ`, such as `TZ=Asia/Ho_Chi_Minh`.

With `MYMPD_ADDRESS=none`, the server runs without myMPD. It then also keeps the settings, counts plays, lists recently played songs, and finds small covers and the pictures of radio stations. It needs `DATA_FOLDER` and `SCRIPTS_ADDRESS`, and `MUSIC_FOLDER` for lyrics, booklets and covers with other names than MPD knows. Pictures of your own go into the `pics` folder of `DATA_FOLDER`.

Stop myMPD before the switch, or both would run the timers, and make a copy of its data folder. This command imports the data, and only reads myMPD's folder:

```bash
homejuke-server import <data folder of myMPD>
```

`DATA_FOLDER` says where the data goes. If there is data already, the command stops. `--replace` replaces it and keeps a copy. Ratings, play counts and playlists are in MPD, so they stay as they are.

`server/src/runner.lua` has the functions that scripts can use, after [myMPD's documentation](https://jcorporation.github.io/myMPD/luadoc/). Those for GPIO pins are missing.

`tests/compare.py` runs the same steps on myMPD and on the server and shows every difference. It checks every song and album of the library. A few differences are expected where myMPD is wrong, such as songs missing from an album whose parts have different names. It empties the queue, so only use it with the test server. Write the server from what myMPD does and from its public documentation, and never copy its source, which has another license.

## Good to know

- **Text** goes into `src/i18n/en.ts`, never into components. A new language will be a second file with the same shape.
- **Requests** go through `call()` in `src/api/client.ts`. myMPD reports errors with HTTP 200, and `call()` turns them into exceptions.
- **Live updates** can get lost, so state is also fetched regularly. Don't rely on an event alone.
- **Nothing may load from another site.** The content security policy blocks it, and the player has to work without internet.
- **Accessibility:** everything works by keyboard and has a name that includes its visible text. Buttons are at least 40 px on phones. A test checks all pages.
- **Only admins** may change scripts, timers, triggers, the home page and settings. The server enforces this; the app only hides what isn't allowed.
