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

## Good to know

- **Text** goes into `src/i18n/en.ts`, never into components. A new language will be a second file with the same shape.
- **Requests** go through `call()` in `src/api/client.ts`. myMPD reports errors with HTTP 200, and `call()` turns them into exceptions.
- **Live updates** can get lost, so state is also fetched regularly. Don't rely on an event alone.
- **Nothing may load from another site.** The content security policy blocks it, and the player has to work without internet.
- **Accessibility:** everything works by keyboard and has a name that includes its visible text. Buttons are at least 40 px on phones. A test checks all pages.
- **Only admins** may change scripts, timers, triggers, the home page and settings. The server enforces this; the app only hides what isn't allowed.
