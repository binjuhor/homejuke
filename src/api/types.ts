export type PlayState = 'play' | 'pause' | 'stop' | 'unknown';

export interface PlayerState {
  state: PlayState;
  /** 0-100, or -1 when the output has no volume control. */
  volume: number;
  elapsedTime: number;
  /** 0 when nothing is playing or the length is unknown, such as live radio. */
  totalTime: number;
  /** -1 when there is no current song. */
  currentSongId: number;
  queueLength: number;
  queueVersion: number;
  lastError: string;
}

/** Player state plus the local time it arrived, to work out progress between updates. */
export interface TimedPlayerState extends PlayerState {
  receivedAt: number;
}

export interface Song {
  uri: string;
  Title: string;
  Artist: string[];
  Album: string;
  Duration: number;
}

/** myMPD returns no song fields at all when nothing is playing. */
export type CurrentSong = Partial<Song>;

export interface QueueSong extends Song {
  id: number;
  Pos: number;
}

export interface QueuePage extends Page<QueueSong> {
  totalTime: number;
}

export interface PlayerOptions {
  mpdConnected: boolean;
  /** Missing while MPD is disconnected. */
  random?: boolean;
  repeat?: boolean;
  single?: '0' | '1' | 'oneshot';
}

export interface Settings {
  partition: PlayerOptions & { presets?: string[] };
  /** Event names and the numbers that stand for them. Missing while MPD is disconnected. */
  triggerEvents?: Record<string, number>;
  /** Web page and download address of the official script collection. */
  scriptsUri: string;
  scriptsImportUri: string;
}

/** Text with %{name} placeholders, filled from data. */
export interface ServerMessage {
  message: string;
  facility?: string;
  severity?: string;
  data?: Record<string, unknown>;
}

export interface Album {
  AlbumId: string;
  Album: string;
  AlbumArtist: string[];
  FirstSongUri: string;
  SongCount: number;
}

export interface AlbumDetail extends Page<Song> {
  Album: string;
  AlbumArtist: string[];
}

export interface Playlist {
  /** myMPD fills smart playlists itself, so their songs can't be edited. */
  Type: 'plist' | 'smartpls';
  uri: string;
  Name: string;
}

export interface PlaylistSong extends Song {
  Pos: number;
}

export interface Folder {
  Type: 'dir';
  uri: string;
  name: string;
}

export type FolderEntry = Folder | (Song & { Type: 'song' }) | { Type: 'plist' | 'smartpls'; uri: string; name: string };

export interface PlayedSong extends Song {
  LastPlayed: number;
}

export interface Script {
  name: string;
  /** `arguments` describe the inputs, such as "Room|select;Kitchen;Bath". */
  metadata: ScriptMetadata;
}

/** Scripts copied in by hand may only have an order. */
export interface ScriptMetadata {
  /** 0 hides the script from classic myMPD's menu. */
  order: number;
  arguments?: string[];
  /** Where an imported script comes from. Empty and 0 for scripts written here. */
  file?: string;
  version?: number;
}

export interface ScriptVariable {
  key: string;
  value: string;
}

export interface Trigger {
  /** Position in the list, so it changes when other triggers do. */
  id: number;
  name: string;
  event: number;
  partition: string;
  script: string;
  arguments: Record<string, string>;
}

export interface Timer {
  /** 0 for a new timer. */
  timerid: number;
  name: string;
  enabled: boolean;
  /** Seconds between runs. 0 runs once and turns the timer off, -1 runs once and deletes it. */
  interval: number;
  startHour: number;
  startMinute: number;
  /** Monday first. */
  weekdays: boolean[];
  action: string;
  /** "startplay", "stopplay" or the name of a script. */
  subaction: string;
  volume: number;
  playlist: string;
  preset: string;
  arguments: Record<string, string>;
}

/** One tile of myMPD's home screen. Widgets have no command. */
export interface HomeIcon {
  type: string;
  name: string;
  cmd?: string;
  options?: string[];
  /** Widgets only. */
  size?: string;
  refresh?: number;
  script?: string;
  arguments?: Record<string, string>;
  uri?: string;
}

export type BrowseTag = 'Artist' | 'Genre';

export interface Page<T> {
  data: T[];
  offset: number;
  returnedEntities: number;
  /** -1 when myMPD doesn't know. */
  totalEntities: number;
}

interface PageParams {
  offset: number;
  limit: number;
}

type NoParams = Record<string, never>;

/** The myMPD methods in use, without their MYMPD_API_ prefix. */
export interface Methods {
  PLAYER_STATE: { params: NoParams; result: PlayerState };
  PLAYER_CURRENT_SONG: { params: NoParams; result: CurrentSong };
  PLAYER_PLAY: { params: NoParams; result: unknown };
  PLAYER_PAUSE: { params: NoParams; result: unknown };
  PLAYER_RESUME: { params: NoParams; result: unknown };
  PLAYER_NEXT: { params: NoParams; result: unknown };
  PLAYER_PREV: { params: NoParams; result: unknown };
  PLAYER_PLAY_SONG: { params: { songId: number }; result: unknown };
  PLAYER_SEEK_CURRENT: { params: { seek: number; relative: boolean }; result: unknown };
  PLAYER_VOLUME_SET: { params: { volume: number }; result: unknown };
  PLAYER_OPTIONS_SET: { params: Partial<Pick<PlayerOptions, 'random' | 'repeat' | 'single'>>; result: unknown };
  SETTINGS_GET: { params: NoParams; result: Settings };
  QUEUE_SEARCH: {
    params: { offset: number; limit: number; sort: string; sortdesc: boolean; expression: string; fields: string[] };
    result: QueuePage;
  };
  QUEUE_RM_IDS: { params: { songIds: number[] }; result: unknown };
  QUEUE_MOVE_POSITION: { params: { from: number; to: number }; result: unknown };
  QUEUE_MOVE_RELATIVE: { params: { songIds: number[]; to: number; whence: number }; result: unknown };
  QUEUE_PRIO_SET_HIGHEST: { params: { songIds: number[] }; result: unknown };
  QUEUE_SAVE: { params: { plist: string; mode: 'create' | 'replace' | 'append' }; result: unknown };
  QUEUE_SHUFFLE: { params: NoParams; result: unknown };
  QUEUE_CROP: { params: NoParams; result: unknown };
  QUEUE_CLEAR: { params: NoParams; result: unknown };
  QUEUE_APPEND_URIS: { params: { uris: string[]; play: boolean }; result: unknown };
  QUEUE_APPEND_ALBUMS: { params: { albumids: string[]; play: boolean }; result: unknown };
  QUEUE_APPEND_PLAYLISTS: { params: { plists: string[]; play: boolean }; result: unknown };
  QUEUE_APPEND_SEARCH: {
    params: { expression: string; sort: string; sortdesc: boolean; play: boolean };
    result: unknown;
  };
  DATABASE_SEARCH: {
    params: PageParams & { expression: string; sort: string; sortdesc: boolean; fields: string[] };
    result: Page<Song>;
  };
  DATABASE_ALBUM_LIST: {
    params: PageParams & { expression: string; sort: string; sortdesc: boolean; fields: string[] };
    result: Page<Album>;
  };
  DATABASE_ALBUM_DETAIL: { params: { albumid: string; fields: string[] }; result: AlbumDetail };
  DATABASE_TAG_LIST: {
    params: PageParams & { searchstr: string; tag: BrowseTag; sortdesc: boolean };
    result: Page<{ Value: string }>;
  };
  DATABASE_FILESYSTEM_LIST: {
    params: PageParams & { path: string; searchstr: string; type: 'dir'; fields: string[] };
    result: Page<FolderEntry>;
  };
  LAST_PLAYED_LIST: { params: PageParams & { expression: string; fields: string[] }; result: Page<PlayedSong> };
  PLAYLIST_LIST: {
    params: PageParams & { searchstr: string; type: 0; sort: string; sortdesc: boolean; fields: string[] };
    result: Page<Playlist>;
  };
  PLAYLIST_CONTENT_LIST: {
    params: PageParams & { plist: string; expression: string; sort: string; sortdesc: boolean; fields: string[] };
    result: Page<PlaylistSong> & { smartpls: boolean };
  };
  PLAYLIST_CONTENT_APPEND_URIS: { params: { plist: string; uris: string[] }; result: unknown };
  PLAYLIST_CONTENT_RM_POSITIONS: { params: { plist: string; positions: number[] }; result: unknown };
  PLAYLIST_RENAME: { params: { plist: string; newName: string }; result: unknown };
  PLAYLIST_RM: { params: { plists: string[] }; result: unknown };
  QUEUE_REPLACE_URIS: { params: { uris: string[]; play: boolean }; result: unknown };
  QUEUE_REPLACE_ALBUMS: { params: { albumids: string[]; play: boolean }; result: unknown };
  QUEUE_REPLACE_PLAYLISTS: { params: { plists: string[]; play: boolean }; result: unknown };
  HOME_ICON_LIST: { params: PageParams; result: { data: HomeIcon[] } };
  HOME_ICON_SAVE: {
    params: {
      replace: boolean;
      oldpos: number;
      name: string;
      ligature: string;
      bgcolor: string;
      color: string;
      image: string;
      cmd: string;
      options: string[];
    };
    result: unknown;
  };
  HOME_ICON_RM: { params: { pos: number }; result: unknown };
  /** Moves an icon in front of the one now at `to`. */
  HOME_ICON_MOVE: { params: { from: number; to: number }; result: unknown };
  HOME_WIDGET_SCRIPT_SAVE: {
    params: {
      replace: boolean;
      oldpos: number;
      name: string;
      size: string;
      refresh: number;
      script: string;
      arguments: Record<string, string>;
    };
    result: unknown;
  };
  SCRIPT_GET: { params: { script: string }; result: { script: string; metadata: ScriptMetadata; content: string } };
  /** Replaces any script that already has this name. */
  SCRIPT_SAVE: {
    params: { script: string; oldscript: string; content: string } & Required<ScriptMetadata>;
    result: unknown;
  };
  SCRIPT_VALIDATE: { params: { script: string; content: string }; result: unknown };
  SCRIPT_RM: { params: { script: string }; result: unknown };
  SCRIPT_VAR_LIST: { params: PageParams; result: Page<ScriptVariable> };
  SCRIPT_VAR_SET: { params: ScriptVariable; result: unknown };
  SCRIPT_VAR_DELETE: { params: { key: string }; result: unknown };
  TRIGGER_LIST: { params: PageParams; result: { data: Trigger[] } };
  /** An id of -1 adds a trigger. */
  TRIGGER_SAVE: { params: Trigger; result: unknown };
  TRIGGER_RM: { params: { id: number }; result: unknown };
  TIMER_LIST: { params: PageParams; result: { data: Timer[] } };
  TIMER_SAVE: { params: Timer; result: unknown };
  TIMER_RM: { params: { timerid: number }; result: unknown };
  SCRIPT_LIST: { params: PageParams & { all: boolean }; result: { data: Script[] } };
  /** Only starts the script. Its outcome arrives as a "notify" event. */
  SCRIPT_EXECUTE: { params: { script: string; arguments: Record<string, string> }; result: unknown };
}
