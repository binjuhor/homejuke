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

[MPD](https://www.musicpd.org/) plays the music through your sound card, and HomeJuke does the rest. It all runs in Docker.

**Status:** early development.

## Start

You need a Linux computer with a sound card, and Docker with the Compose plugin. [Installing HomeJuke](docs/install.md) has the details, such as choosing the sound card.

```bash
cp .env.example .env
docker compose up -d --build
docker compose exec server homejuke-server user add <username>
```

Then open `http://<server-ip>:8085`.

HomeJuke is an independent project. It is not connected to MPD, myMPD, WebradioDB, YouTube or NhacCuaTui. The YouTube and NhacCuaTui integrations are unofficial and off unless you install them. Check that you are allowed to use a service this way where you live.

To reach it from elsewhere, see [using HomeJuke outside your home](docs/internet-access.md). For development, see [contributing](docs/CONTRIBUTING.md).
