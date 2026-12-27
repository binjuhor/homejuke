export interface LyricsLine {
  /** Seconds from the start of the song. */
  time: number;
  text: string;
}

const TIME = /\[(\d+):(\d{1,2}(?:[.:]\d+)?)\]/g;

/** Reads lyrics in LRC format. A line can have several times, such as a chorus. */
export function parseSyncedLyrics(text: string): LyricsLine[] {
  const offset = Number(/^\[offset:\s*([+-]?\d+)\s*\]/im.exec(text)?.[1] ?? 0) / 1000;
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      // Times of single words, as in "<00:12.00>", are not shown.
      const words = line.replace(TIME, '').replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').trim();
      return [...line.matchAll(TIME)].map(([, minutes, seconds]) => ({
        // A positive offset shows the lyrics earlier.
        time: Math.max(0, Number(minutes) * 60 + Number(seconds!.replace(':', '.')) - offset),
        text: words,
      }));
    })
    .sort((a, b) => a.time - b.time);
}

/** Position of the line being sung, or -1 before the first one. */
export function currentLine(lines: LyricsLine[], elapsed: number): number {
  return lines.findLastIndex(({ time }) => time <= elapsed);
}
