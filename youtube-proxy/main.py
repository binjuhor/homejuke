"""Lets MPD play the sound of YouTube videos without saving them.

YouTube's own addresses only work for a few hours, so the queue holds addresses of this helper instead:
    /stream?id=<video>    the sound, also from the middle
    /resolve?id=<video>   checks that a video can be played, and gets it ready
    /info?id=<video>      title and artist
    /cover?id=<video>     the picture; with &small=1 a smaller one

It has no login, so only other containers may reach it.
"""
import json
import re
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import NamedTuple
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
FORMAT = "bestaudio[ext=m4a][protocol=https]/bestaudio[protocol=https]"
YT_DLP = [
    "yt-dlp", "--ignore-config", "--quiet", "--no-warnings", "--no-playlist", "--format", FORMAT,
    "--extractor-args", "youtube:player-client=default,-tv,web_safari,web_embedded",
    "--print", "%(.{url,ext,title,channel,track,artist})j",
]
TYPES = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm"}
LOOKUP_SECONDS = 60
NETWORK_SECONDS = 15
# YouTube slows down long requests, so a song is fetched in parts. The first is small, to start soon.
FIRST_PART = 256 * 1024
PART = 1024 * 1024
MAX_PICTURE = 4 * 1024 * 1024
TRIES = 3
KEEP_AT_MOST = 2000
# A video that failed isn't asked for again right away.
FAILED_SECONDS = 60


class Problem(Exception):
    """A reason that people can read."""


class Source(NamedTuple):
    url: str
    content_type: str
    expires: float


class Memory:
    """Remembers answers until they expire, and asks only once if several people want the same."""

    def __init__(self, at_once: int) -> None:
        self.entries: dict[str, tuple[float, object]] = {}
        self.locks: dict[str, threading.Lock] = {}
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(at_once)

    def get(self, key: str):
        expires, value = self.entries.get(key, (0, None))
        return value if expires > time.time() else None

    def put(self, key: str, value: object, expires: float) -> None:
        with self.lock:
            self.entries.pop(key, None)
            while len(self.entries) >= KEEP_AT_MOST:
                self.entries.pop(next(iter(self.entries)))
            self.entries[key] = (expires, value)

    def forget(self, key: str, value: object) -> None:
        with self.lock:
            if self.entries.get(key, (0, None))[1] is value:
                del self.entries[key]

    def ask(self, key: str, find):
        """The remembered value, or a new one from find(), which returns it with its expiry time."""
        with self.lock:
            if len(self.locks) >= KEEP_AT_MOST:
                self.locks = {name: lock for name, lock in self.locks.items() if lock.locked()}
            lock = self.locks.setdefault(key, threading.Lock())
        with lock:
            value = self.get(key)
            if value is None:
                try:
                    with self.slots:
                        value, expires = find(key)
                except Problem as problem:
                    value, expires = problem, time.time() + FAILED_SECONDS
                self.put(key, value, expires)
        if isinstance(value, Problem):
            raise value
        return value


sources = Memory(at_once=2)
names = Memory(at_once=3)
A_DAY = 24 * 60 * 60


def is_youtube_sound(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and (parts.hostname or "").endswith(".googlevideo.com")


def name_of(video: dict) -> dict[str, str]:
    # Music from record companies has these, and its channel is called "<artist> - Topic".
    title = video.get("track") or video.get("title") or ""
    artist = video.get("artist") or (video.get("channel") or "").removesuffix(" - Topic")
    return {"title": str(title), "artist": str(artist)}


def find_source(video: str) -> tuple[Source, float]:
    link = f"https://www.youtube.com/watch?v={video}"
    try:
        done = subprocess.run([*YT_DLP, "--", link], capture_output=True, text=True, timeout=LOOKUP_SECONDS)
    except subprocess.TimeoutExpired:
        raise Problem("YouTube took too long to answer.") from None
    if done.returncode != 0:
        print(f"{video}: {done.stderr.strip()[-500:]}")
        reason = re.search(r"ERROR: (?:\[\w+\] )?(?:[\w-]{11}: )?([^\n]+)", done.stderr)
        raise Problem(reason[1][:300] if reason else "yt-dlp could not read this video.")
    found = json.loads(done.stdout.splitlines()[0])
    url = str(found.get("url"))
    if not is_youtube_sound(url):
        raise Problem("This video has no sound that can be streamed.")
    names.put(video, name_of(found), time.time() + A_DAY)
    expiry = re.search(r"[?&/]expire[=/](\d+)", url)
    # Early enough to finish a part.
    expires = int(expiry[1]) - 300 if expiry else time.time() + 3600
    return Source(url, TYPES.get(str(found.get("ext")), "application/octet-stream"), expires), expires


def find_name(video: str) -> tuple[dict[str, str], float]:
    """Asks for the name alone, which is much quicker than looking for the sound."""
    query = urlencode({"url": f"https://www.youtube.com/watch?v={video}", "format": "json"})
    try:
        with urlopen(f"https://www.youtube.com/oembed?{query}", timeout=NETWORK_SECONDS) as reply:
            found = json.loads(reply.read(65536))
    except HTTPError as error:
        # Some videos only tell their name to YouTube's own pages.
        if error.code in (401, 403):
            sources.ask(video, find_source)
            if name := names.get(video):
                return name, time.time() + A_DAY
        raise Problem("This video has no name.") from None
    except (OSError, ValueError):
        raise Problem("YouTube did not answer.") from None
    return name_of({"title": found.get("title"), "channel": found.get("author_name")}), time.time() + A_DAY


def read_part(video: str, start: int, length: int) -> tuple[bytes, int, str]:
    """Part of the sound, with the size of all of it and its type."""
    problem = "YouTube did not send the sound."
    for attempt in range(TRIES):
        source = sources.ask(video, find_source)
        request = Request(source.url, headers={"Range": f"bytes={start}-{start + length - 1}"})
        try:
            with urlopen(request, timeout=NETWORK_SECONDS) as reply:
                size = re.fullmatch(r"bytes (\d+)-\d+/(\d+)", reply.headers.get("Content-Range", ""))
                if not is_youtube_sound(reply.url) or not size or int(size[1]) != start:
                    raise Problem("YouTube sent something else than the sound.")
                if data := reply.read(length):
                    return data, int(size[2]), source.content_type
        except HTTPError as error:
            if error.code == 416:
                raise
            problem = f"YouTube refused the sound ({error.code})."
            # The address may have ended early. The next attempt gets a new one.
            sources.forget(video, source)
        except OSError:
            pass
        time.sleep(attempt)
    raise Problem(problem)


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def do_GET(self) -> None:
        parts = urlsplit(self.path)
        query = parse_qs(parts.query)
        video = query.get("id", [""])[0]
        if parts.path == "/health":
            self.reply(200, "ok")
        elif not VIDEO_ID.fullmatch(video):
            self.reply(400, "This is not a YouTube video.")
        else:
            try:
                if parts.path == "/stream":
                    self.stream(video)
                elif parts.path == "/resolve":
                    sources.ask(video, find_source)
                    self.reply(200, "ok")
                elif parts.path == "/info":
                    self.reply(200, json.dumps(names.ask(video, find_name)), "application/json")
                elif parts.path == "/cover":
                    self.cover(video, "small" in query)
                else:
                    self.reply(404, "Not found")
            except Problem as problem:
                self.reply(404, str(problem))

    def reply(self, status: int, body: str | bytes, content_type: str = "text/plain; charset=utf-8") -> None:
        data = body.encode() if isinstance(body, str) else body
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def stream(self, video: str) -> None:
        wanted = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        start = int(wanted[1]) if wanted else 0
        try:
            data, size, content_type = read_part(video, start, FIRST_PART)
        except HTTPError:
            self.reply(416, "")
            return
        end = min(int(wanted[2]) + 1, size) if wanted and wanted[2] else size
        self.send_response(206 if wanted else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(max(end - start, 0)))
        self.send_header("Accept-Ranges", "bytes")
        if wanted:
            self.send_header("Content-Range", f"bytes {start}-{end - 1}/{size}")
        self.end_headers()
        # MPD stops reading while it is paused, maybe for hours.
        self.connection.settimeout(None)
        position = start
        try:
            while True:
                data = data[: end - position]
                self.wfile.write(data)
                position += len(data)
                if position >= end:
                    return
                data, new_size, _ = read_part(video, position, PART)
                if new_size != size:
                    raise Problem("The sound changed while it was playing.")
        except (Problem, HTTPError) as problem:
            # Too late for an error reply. MPD notices that the end is missing.
            print(f"{video}: stopped at {position} of {size} bytes. {problem}")
        except OSError:
            pass  # MPD went on to something else.

    def cover(self, video: str, small: bool) -> None:
        # The largest one doesn't exist for every video.
        for name in ("mqdefault",) if small else ("maxresdefault", "mqdefault"):
            try:
                with urlopen(f"https://i.ytimg.com/vi/{video}/{name}.jpg", timeout=NETWORK_SECONDS) as picture:
                    self.reply(200, picture.read(MAX_PICTURE), "image/jpeg")
                    return
            except HTTPError:
                continue
            except OSError:
                break
        self.reply(404, "No cover")

    def log_request(self, code="-", size="-") -> None:
        pass  # Every jump within a song is a request.


if __name__ == "__main__":
    server = ThreadingHTTPServer(("", 5000), Handler)
    server.daemon_threads = True
    server.serve_forever()
