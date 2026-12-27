# HomeJuke

A web player for a home music box: control the music playing on your own machine from any browser on your network.

![HomeJuke on a computer](docs/images/desktop.png)

- **Player:** queue, seek, volume, random and repeat, kept in sync on every device
- **Library:** search, playlists, favourites, ratings, albums, artists, genres, folders and lyrics
- **More music:** web radio, and optional YouTube and NhacCuaTui links
- **Automatic:** jukebox, smart playlists, timers, triggers and Lua scripts
- **Phones:** works from 360 px, and can be added to the home screen
- **At home:** needs no cloud service and loads nothing from other sites

<img src="docs/images/phone.png" alt="HomeJuke on a phone" width="300">

**Status:** early development.

## What gets installed

Everything runs in Docker, and one command starts it. You don't need to install MPD, `yt-dlp` or a database yourself.

| Container | What it does | Needed |
|---|---|---|
| `mpd` | [MPD](https://www.musicpd.org/), which plays the music through your sound card | Yes |
| `server` | The web app, the login and the library | Yes |
| `scripts` | Runs Lua scripts, such as those that add music by link | Yes |
| `youtube-proxy` | Streams the sound of YouTube links with `yt-dlp` | Optional |
| `nct-proxy` | Streams NhacCuaTui (NCT) links | Optional |

Only the web page can be reached from your network. It asks for a login.

## Install

You need a Linux PC (x86-64) with a sound card, `git`, and [Docker](https://docs.docker.com/engine/install/) with the Compose plugin 2.23.1 or newer.

**1. Get HomeJuke**

```bash
git clone https://github.com/binjuhor/homejuke.git
cd homejuke
cp .env.example .env
```

**2. Choose the sound card**

```bash
aplay -l               # card and device numbers (package alsa-utils)
getent group audio     # group number, for example 29 in audio:x:29:
```

Enter them in `.env`:

```ini
SOUND_DEVICE=plughw:0,0    # plughw:<card>,<device>
AUDIO_GID=29
#MUSIC_DIR=/path/to/music  # only if your music is in another folder
```

If MPD is already installed on this computer, stop it, since it can keep the sound card busy: `sudo systemctl disable --now mpd.socket mpd.service`.

**3. Start it, and create your account**

If `id -u` doesn't show 1000, first run `sudo chown 1000:1000 music data/accounts data/homejuke data/nct`.

```bash
docker compose up -d --build
docker compose exec server homejuke-server user add <username>
```

The first build takes a few minutes. The password needs at least 10 characters, and the first account is an administrator.

**4. Open it**

Go to `http://<server-ip>:8085` and log in. `hostname -I` shows the address of the computer.

## Add your music

Administrators can add songs in the app: open **Library**, press **Upload music** and choose files from your computer or phone. The songs show up right away. To add them to a subfolder, open it under **Library > Folders** first.

For whole albums and large collections, copy the files instead:

1. Copy MP3, FLAC, M4A, OGG or WAV files into the `music` folder. Subfolders are fine. From another computer:

   ```bash
   scp -r MyAlbum <user>@<server-ip>:/path/to/homejuke/music/
   ```

2. In the app, start **Settings > Library > Look for new music**. Only administrators can do this.
3. Play the songs from **Library**.

Titles, artists and covers come from the tags in the files. A `cover.jpg` next to the songs works too. Administrators can correct the title and artist with the pencil next to a song. Everyone who can log in can download songs.

## YouTube links (optional)

1. Turn on the helper in `.env`:

   ```ini
   COMPOSE_PROFILES=youtube
   ```

2. Install the script, and start the helper:

   ```bash
   sudo install -d -o 1000 -g 1000 data/homejuke/scripts
   sudo install -o 1000 -g 1000 -m 600 scripts/PlayYouTube.lua data/homejuke/scripts/
   docker compose up -d --build
   ```

3. Reload the app, and paste a link to a video on the home page.

Songs are streamed and not saved. Playlists, channels and live streams don't work. If links stop working after a while, [update `yt-dlp`](docs/install.md#update).

## NhacCuaTui links (optional)

These work the same way, with `COMPOSE_PROFILES=nct` (or `nct,youtube` for both) and `scripts/PlayNCT.lua`. They also need a token from your NCT login: see [YouTube and NhacCuaTui links](docs/install.md#youtube-and-nhaccuatui-links-optional).

## More

- [Installation guide](docs/install.md): users, updates, backups, moving from myMPD, and solving problems
- [Using HomeJuke outside your home](docs/internet-access.md)
- [Contributing](docs/CONTRIBUTING.md)

HomeJuke is an independent project. It is not connected to MPD, myMPD, WebradioDB, YouTube or NhacCuaTui. The YouTube and NhacCuaTui integrations are unofficial and off unless you install them. Check that you are allowed to use a service this way where you live.

## Contact

Found a bug or have an idea? Open an [issue](https://github.com/binjuhor/homejuke/issues). For anything private, such as a security problem, write to [hi@binjuhor.com](mailto:hi@binjuhor.com).

## License and credits

HomeJuke is free to use, change and share under the [MIT License](LICENSE).

- [MPD](https://www.musicpd.org/) plays the music.
- [myMPD](https://github.com/jcorporation/myMPD) inspired many of the features. HomeJuke contains none of its code.
- The list of radio stations comes from [WebradioDB](https://github.com/jcorporation/webradiodb) (GPL-3.0). HomeJuke downloads it and doesn't include it.
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) finds the sound of YouTube links.
