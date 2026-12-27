# Installing HomeJuke

You need a Linux computer with a sound card, `git`, and Docker with the Compose plugin (2.23.1 or newer). It runs on PCs (x86-64). 64-bit ARM, such as a Raspberry Pi 4, is not tested yet.

## 1. Get the files

```bash
git clone https://github.com/binjuhor/homejuke.git
cd homejuke
cp .env.example .env
```

## 2. Choose the sound card

```bash
aplay -l                  # shows card and device numbers (package alsa-utils)
getent group audio        # shows the group number, e.g. audio:x:29:
```

Enter both in `.env`, as `SOUND_DEVICE=plughw:<card>,<device>` and `AUDIO_GID`. If your music is in another folder, enter that as `MUSIC_DIR`.

## 3. Prepare the folders

HomeJuke runs as user 1000 and must be able to write to these folders. If `id -u` shows 1000, skip this step.

```bash
sudo chown 1000:1000 music data/accounts data/homejuke data/nct
```

## 4. Start, and create your account

```bash
docker compose up -d --build
docker compose exec server homejuke-server user add <username>
```

It asks for a password of at least 10 characters. The first account is an administrator.

## 5. Check it works

Copy a song into `music/`, open `http://<server-ip>:8085` and log in. Select **Settings > Library > Look for new music**, then play the song from **Library > Folders**. You should hear it on the speakers.

## YouTube and NhacCuaTui links (optional)

Each needs a helper service and a script. In `.env`, set `COMPOSE_PROFILES=youtube`, `nct`, or `nct,youtube` for both. Then install the scripts you want, since HomeJuke only offers the services whose script is there:

```bash
sudo install -d -o 1000 -g 1000 data/homejuke/scripts
sudo install -o 1000 -g 1000 -m 600 scripts/PlayYouTube.lua data/homejuke/scripts/
sudo install -o 1000 -g 1000 -m 600 scripts/PlayNCT.lua data/homejuke/scripts/
```

Then run `docker compose up -d --build`. Songs are streamed and not saved, so they need the internet every time. These integrations are unofficial. Check that you are allowed to use the services this way.

NhacCuaTui (NCT) also needs a token:

1. Log in to NCT in a browser, and look at the site's requests in DevTools → Network. Copy the value of the `X-NCT-Token` request header.
2. Save it in `data/nct/token.txt`, which Git ignores, and start the helper:

```bash
nano data/nct/token.txt
sudo chown 1000 data/nct/token.txt && sudo chmod 600 data/nct/token.txt
docker compose up -d --build
```

After changing the token, run `docker compose restart nct-proxy`.

## Users

```bash
docker compose exec server homejuke-server user list
docker compose exec server homejuke-server user add <username>          # add, or change the password
docker compose exec server homejuke-server user role <username> admin   # or: user
docker compose exec server homejuke-server user remove <username>
```

Changes apply immediately. Changing a password or removing a user also ends their sessions.

| Role | Can do |
|---|---|
| `admin` | Everything |
| `user` | Play music, change the queue and playlists, and run scripts. Can't change scripts, names of songs, timers, triggers, the home page or settings |

The first account is an admin and later ones are users, unless you add `admin` at the end of the `add` command.

Only make people admins if you trust them: scripts run commands inside the `scripts` container, and can change your music folder.

## Update

```bash
git pull
docker compose pull --ignore-buildable
docker compose build --pull
docker compose up -d --remove-orphans
```

If YouTube links fail, `yt-dlp` is probably outdated: run `docker compose build --pull --no-cache youtube-proxy`, then `docker compose up -d`.

## Back up, or move to another computer

Everything of yours is in `music/`, `data/` and `.env`.

```bash
docker compose stop
sudo tar czf ../homejuke-backup.tar.gz music data .env
docker compose start
```

On the new computer, do step 1, run `sudo tar xzf /path/to/homejuke-backup.tar.gz` inside `homejuke`, then do step 2 and start it. If you set `MUSIC_DIR`, copy that folder yourself. The backup contains password hashes and the NCT token, so keep it private.

## Move from myMPD

Stop myMPD, and do steps 1 to 3 without starting HomeJuke. Then import myMPD's data folder, which is only read:

```bash
docker compose run --rm --no-deps -v /path/to/mympd-data:/old:ro server homejuke-server import /old
```

Ratings, play counts and playlists are in MPD. To keep them, stop your old MPD and copy its playlists into `data/playlists/`, and its `state` file, database and sticker file into `data/mpd/`, with the names that `mpd.conf` lists.

## Problems

| Problem | Fix |
|---|---|
| No sound, or `Failed to open ALSA device` | Recheck step 2, then run `docker compose up -d`. Check the volume of the computer with `alsamixer`. |
| `Device or resource busy` | Another program is using the sound card. Find it with `sudo fuser -v /dev/snd/*`. |
| Permission errors in the logs, or `server` keeps restarting | Repeat step 3, then run `docker compose restart`. |
| NCT links fail | The token may have expired, or the link is unavailable. Replace the token and look at `docker compose logs nct-proxy`. |
| YouTube links fail | Update `yt-dlp` as described in [Update](#update), and look at `docker compose logs youtube-proxy`. |
| Login says 429 | Too many attempts. Wait a minute and try again. |
| `Failed to create Avahi client` in the `mpd` logs | Harmless. |

Never publish port 8080 of `server`, or any port of `scripts`, `mpd`, `nct-proxy` or `youtube-proxy`. They have no login.
