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

HomeJuke is the user interface, with a server of its own in the making. [MPD](https://www.musicpd.org/) plays the music, and [myMPD](https://github.com/jcorporation/myMPD) provides the API and runs the scripts. The new server can already run without myMPD, but this has not been used for long. HomeJuke needs a server with a login, such as the Docker setup it is developed with.

**Status:** early development. Made for myMPD 27.0.0.

HomeJuke is an independent project. It is not connected to MPD, myMPD, WebradioDB, YouTube or NhacCuaTui. The YouTube and NhacCuaTui integrations are unofficial and off unless you install them. Check that you are allowed to use a service this way where you live.

See [contributing](docs/CONTRIBUTING.md) for development.
