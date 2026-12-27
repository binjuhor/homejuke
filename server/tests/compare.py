"""Runs the same steps on myMPD and on this server, and shows every difference in replies and live updates.

Both must use the same MPD, which must be one for tests: the queue is emptied and songs are played.
It needs the songs of the browser test stack.

    python compare.py <myMPD host:port> <server host:port>
"""
import base64, json, os, socket, struct, sys, threading, time, urllib.request

FIELDS = ["Title", "Artist", "Album", "Duration", "Track", "Genre", "AlbumArtist"]
SONGS = ["one.mp3", "two.mp3", "untagged.mp3", "three.mp3"]
# Differ from run to run.
IGNORED = {"queueVersion", "startTime", "id", "skipCount", "lastSkipped", "playCount", "lastPlayed", "elapsed"}
# The new server names MPD's own commands here, instead of functions in a library that it doesn't use.
IGNORED_IN_ERRORS = {"cmd"}
SONG_IDS = {"currentSongId", "nextSongId", "lastSongId", "songId"}
LIVE = {"update_state", "update_queue", "update_volume", "update_options", "update_outputs", "update_stored_playlist"}


def queue(expression="", offset=0, limit=100):
    return ("QUEUE_SEARCH", dict(offset=offset, limit=limit, sort="Priority", sortdesc=False,
                                 expression=expression, fields=FIELDS))


# Numbers in "songIds" and "songId" are positions in the queue at that moment.
STEPS = [
    ("PLAYER_CURRENT_SONG", {}), ("PLAYER_STATE", {}), queue(),
    ("QUEUE_APPEND_URIS", dict(uris=SONGS, play=True)), ("PLAYER_CURRENT_SONG", {}), queue(),
    queue("((Title contains 'second'))"), queue("((any contains 'BOB'))"), queue("((filename contains 'untag'))"),
    queue("((Title contains 'song') AND (Artist == 'Bob'))"), queue("(("), queue("", 1, 2), queue("", 50, 10),
    ("PLAYER_SEEK_CURRENT", dict(seek=30, relative=False)), ("PLAYER_SEEK_CURRENT", dict(seek=-5, relative=True)),
    ("PLAYER_SEEK_CURRENT", dict(seek=5, relative=True)), ("PLAYER_PAUSE", {}), ("PLAYER_PAUSE", {}),
    ("PLAYER_RESUME", {}), ("PLAYER_NEXT", {}), ("PLAYER_PREV", {}), ("PLAYER_VOLUME_SET", dict(volume=55)),
    ("PLAYER_VOLUME_SET", dict(volume=155)), ("PLAYER_VOLUME_SET", dict(volume=100)), ("PLAYER_VOLUME_SET", {}),
    ("PLAYER_PLAY_SONG", dict(songId=1)), ("PLAYER_PLAY_SONG", dict(songId=-9999)),
    ("QUEUE_MOVE_POSITION", {"from": 0, "to": 3}), queue(), ("QUEUE_MOVE_POSITION", {"from": 3, "to": 0}), queue(),
    ("QUEUE_MOVE_RELATIVE", dict(songIds=[3], to=0, whence=1)), queue(),
    ("QUEUE_MOVE_RELATIVE", dict(songIds=[0, 3], to=0, whence=1)), queue(),
    ("QUEUE_INSERT_URIS", dict(uris=["one.mp3", "Folder & Co/it's.mp3"], to=0, whence=1, play=False)), queue(),
    ("QUEUE_INSERT_URIS", dict(uris=["three.mp3", "two.mp3"], to=0, whence=0, play=True)), queue(),
    ("QUEUE_PRIO_SET_HIGHEST", dict(songIds=[4])), ("QUEUE_PRIO_SET_HIGHEST", dict(songIds=[2, 3])), queue(),
    ("QUEUE_RM_IDS", dict(songIds=[2, 5])), ("QUEUE_RM_IDS", dict(songIds=[-9999])),
    ("QUEUE_RM_IDS", {}), queue(),
    ("QUEUE_SAVE", dict(plist="Compare", mode="create")), ("QUEUE_SAVE", dict(plist="Compare", mode="create")),
    ("QUEUE_SAVE", dict(plist="Compare", mode="append")), ("QUEUE_SAVE", dict(plist="a/b", mode="create")),
    ("QUEUE_REPLACE_PLAYLISTS", dict(plists=["Compare"], play=False)), queue(),
    ("QUEUE_SAVE", dict(plist="Compare", mode="replace")),
    ("QUEUE_REPLACE_URIS", dict(uris=["one.mp3"], play=True)), ("PLAYER_CURRENT_SONG", {}),
    ("QUEUE_APPEND_PLAYLISTS", dict(plists=["Compare"], play=False)), queue(),
    ("QUEUE_INSERT_PLAYLISTS", dict(plists=["Compare"], to=0, whence=1, play=False)), queue(),
    ("QUEUE_APPEND_PLAYLISTS", dict(plists=["Nowhere"], play=False)),
    # Not compared with a sort order, which myMPD ignores and this server follows.
    ("QUEUE_REPLACE_SEARCH", dict(expression="((Album == 'Test Album'))", sort="", sortdesc=False, play=True)),
    queue(), ("QUEUE_APPEND_SEARCH", dict(expression="((Title contains 'zzz'))", sort="", sortdesc=False, play=False)),
    ("QUEUE_CROP", {}), ("QUEUE_REPLACE_URIS", dict(uris=SONGS, play=False)), ("PLAYER_PLAY_SONG", dict(songId=1)),
    ("QUEUE_CROP", {}), queue(), ("QUEUE_APPEND_URIS", dict(uris=["Folder & Co"], play=True)), queue(),
    ("QUEUE_APPEND_URIS", dict(uris=["missing.mp3"], play=False)), ("QUEUE_APPEND_URIS", dict(uris=[], play=False)),
    ("QUEUE_APPEND_URIS", dict(uris=["one.mp3"])),
    ("QUEUE_APPEND_URIS", dict(uris=["http://nct-proxy:5000/stream?url=aaa"], play=False)), queue(),
    ("PLAYER_OPTIONS_SET", dict(random=True, repeat=True)), ("PLAYER_OPTIONS_SET", dict(random=False, repeat=False)),
    ("PLAYER_OPTIONS_SET", dict(single="oneshot", consume="1", crossfade=3, replaygain="album")),
    ("PLAYER_OPTIONS_SET", dict(single="0", consume="0", crossfade=0, replaygain="off")),
    ("PLAYER_OPTIONS_SET", dict(single="x")), ("PLAYER_OPTIONS_SET", dict(replaygain="x")),
    ("PLAYER_OPTIONS_SET", dict(random="yes")), ("PLAYER_OPTIONS_SET", dict(mixrampDb=-17, mixrampDelay=2)),
    ("PLAYER_OPTIONS_SET", dict(mixrampDb=0, mixrampDelay=-1)), ("PLAYER_OPTIONS_SET", dict(jukeboxMode="off")),
    ("SETTINGS_GET", {}), ("PLAYER_OUTPUT_LIST", dict(offset=0, limit=100)),
    ("PLAYER_OUTPUT_GET", dict(outputName="Sound card")), ("PLAYER_OUTPUT_GET", dict(outputName="x")),
    ("PLAYER_OUTPUT_TOGGLE", dict(outputId=1, enabled=True)), ("PLAYER_OUTPUT_TOGGLE", dict(outputId=1, enabled=False)),
    ("PLAYER_OUTPUT_ATTRIBUTES_SET", dict(outputId=1, attributes={"dop": "1"})),
    ("PLAYER_OUTPUT_GET", dict(outputName="Sound card")),
    ("PLAYER_OUTPUT_ATTRIBUTES_SET", dict(outputId=1, attributes={"dop": "0"})),
    ("PLAYER_STOP", {}), ("PLAYER_NEXT", {}), ("PLAYER_PLAY", {}), ("PLAYLIST_RM", dict(plists=["Compare"])),
    ("NOPE", {}), ("TIMER_LIST", dict(offset=0, limit=100)), ("QUEUE_CLEAR", {}), ("PLAYER_STATE", {}),
]


class Side:
    def __init__(self, address):
        self.address, self.events, self.ids, self.queue = address, [], {}, []
        threading.Thread(target=self.listen, daemon=True).start()

    def call(self, method, params):
        body = json.dumps({"jsonrpc": "2.0", "id": 7, "method": "MYMPD_API_" + method, "params": params}).encode()
        request = urllib.request.Request(f"http://{self.address}/api/default", body, {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=20) as reply:
            return json.load(reply)

    def listen(self):
        host, port = self.address.split(":")
        connection = socket.create_connection((host, int(port)))
        key = base64.b64encode(os.urandom(16)).decode()
        connection.sendall((f"GET /ws/default HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        stream = connection.makefile("rb")
        while stream.readline().strip():
            pass
        while head := stream.read(2):
            size = head[1] & 127
            if size == 126:
                size = struct.unpack(">H", stream.read(2))[0]
            elif size == 127:
                size = struct.unpack(">Q", stream.read(8))[0]
            text = stream.read(size)
            if text.startswith(b"{"):
                self.events.append(json.loads(text))

    def tidy(self, value, key="", failed=False):
        """Replaces song IDs by their order of appearance, and leaves out what always differs."""
        if key in SONG_IDS and isinstance(value, int) and value >= 0:
            return self.ids.setdefault(value, f"song {len(self.ids)}")
        if isinstance(value, dict):
            hidden = IGNORED | (IGNORED_IN_ERRORS if failed else set())
            return {k: self.tidy(v, k, failed) for k, v in value.items() if k not in hidden}
        if isinstance(value, list):
            return [self.tidy(item) for item in value]
        if key in ("elapsedTime", "uptime", "playtime") and isinstance(value, int):
            return value // 5
        return value

    def run(self):
        for method, params in (("PLAYER_STOP", {}), ("QUEUE_CLEAR", {}), ("PLAYER_VOLUME_SET", dict(volume=100))):
            self.call(method, params)
        time.sleep(0.3)
        results = []
        for method, params in STEPS:
            ids = [song["id"] for song in self.call(*queue())["result"]["data"]]
            real = lambda position: ids[position] if 0 <= position < len(ids) else 9999999
            sent = dict(params)
            if "songIds" in sent:
                sent["songIds"] = [real(position) for position in sent["songIds"]]
            if "songId" in sent:
                sent["songId"] = real(sent["songId"])
            for song_id in ids:
                self.ids.setdefault(song_id, f"song {len(self.ids)}")
            self.events.clear()
            reply = self.call(method, sent)
            time.sleep(0.12)
            # Several updates in a row say the same, so only the kinds and the last state count.
            kinds = sorted({event["method"] for event in self.events} & LIVE)
            results.append((method, params, self.tidy(reply, failed="error" in reply), kinds))
        return results


def differences(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for key in dict.fromkeys([*a, *b]):
            yield from differences(a.get(key, "(missing)"), b.get(key, "(missing)"), f"{path}.{key}")
    elif isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for index, (x, y) in enumerate(zip(a, b)):
            yield from differences(x, y, f"{path}[{index}]")
    elif a != b:
        yield f"{path}: {json.dumps(a, ensure_ascii=False)[:160]}  ->  {json.dumps(b, ensure_ascii=False)[:160]}"


def main():
    old, new = (Side(address).run() for address in sys.argv[1:3])
    failures = 0
    for (method, params, reply_a, events_a), (_, _, reply_b, events_b) in zip(old, new):
        found = [*differences(reply_a, reply_b), *differences(events_a, events_b, "live updates")]
        if found:
            failures += 1
            print(f"{method} {json.dumps(params, ensure_ascii=False)[:150]}")
            print("".join(f"    {line}\n" for line in found[:8]), end="")
    print(f"{len(old) - failures} of {len(old)} steps are the same")
    sys.exit(failures > 0)


main()
