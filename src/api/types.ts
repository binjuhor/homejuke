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

export interface QueuePage {
  data: QueueSong[];
  offset: number;
  returnedEntities: number;
  totalEntities: number;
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
  partition: PlayerOptions;
}

/** Text with %{name} placeholders, filled from data. */
export interface ServerMessage {
  message: string;
  facility?: string;
  severity?: string;
  data?: Record<string, unknown>;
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
  /** Only starts the script. Its outcome arrives as a "notify" event. */
  SCRIPT_EXECUTE: { params: { script: string; arguments: Record<string, string> }; result: unknown };
}
