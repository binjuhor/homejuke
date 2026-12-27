import { ApiError, call } from '../../api/client';
import type { SettingValues } from '../../api/types';
import { t } from '../../i18n';
import type { SettingField } from './setting-fields';
import { SettingsForm } from './settings-form';

const text = t.settings.server;

const VOLUME: SettingField[] = [
  { kind: 'number', name: 'volumeMin', label: text.volumeMin, min: 0, max: 100 },
  { kind: 'number', name: 'volumeMax', label: text.volumeMax, min: 0, max: 100 },
  { kind: 'number', name: 'volumeStep', label: text.volumeStep, hint: text.volumeStepHint, min: 1, max: 25 },
];

const LIBRARY: SettingField[] = [
  { kind: 'number', name: 'lastPlayedCount', label: text.lastPlayedCount, min: 0, max: 8192 },
  { kind: 'text', name: 'tagList', label: text.tagList, hint: text.tagListHint },
  { kind: 'text', name: 'imageNamesSm', label: text.imageNamesSm, hint: text.imageNamesHint },
  { kind: 'text', name: 'imageNamesMd', label: text.imageNamesMd },
  { kind: 'text', name: 'imageNamesLg', label: text.imageNamesLg },
  { kind: 'text', name: 'bookletName', label: text.bookletName },
  { kind: 'text', name: 'infoTxtName', label: text.infoTxtName },
];

const LYRICS: SettingField[] = [
  { kind: 'text', name: 'lyricsUsltExt', label: text.lyricsUsltExt },
  { kind: 'text', name: 'lyricsSyltExt', label: text.lyricsSyltExt },
  { kind: 'text', name: 'lyricsVorbisUslt', label: text.lyricsVorbisUslt },
  { kind: 'text', name: 'lyricsVorbisSylt', label: text.lyricsVorbisSylt },
];

const SMART: SettingField[] = [
  { kind: 'switch', name: 'smartpls', label: text.smartpls },
  { kind: 'number', name: 'smartplsInterval', label: text.smartplsInterval, min: 0, max: 7_257_600 },
  { kind: 'text', name: 'smartplsPrefix', label: text.smartplsPrefix, hint: text.smartplsPrefixHint },
  { kind: 'text', name: 'smartplsGenerateTagList', label: text.smartplsTags, hint: text.smartplsTagsHint },
];

const CONNECTION: SettingField[] = [
  { kind: 'text', name: 'mpdHost', label: text.host },
  { kind: 'number', name: 'mpdPort', label: text.port, min: 1024, max: 65_535 },
  { kind: 'password', name: 'mpdPass', label: text.password, hint: text.passwordHint },
  { kind: 'number', name: 'mpdTimeout', label: text.timeout, min: 10_000, max: 1_000_000 },
  { kind: 'switch', name: 'mpdKeepalive', label: text.keepalive },
  { kind: 'text', name: 'musicDirectory', label: text.musicDirectory, hint: text.directoryHint },
  { kind: 'text', name: 'playlistDirectory', label: text.playlistDirectory },
];

const STICKERS: SettingField[] = [
  { kind: 'text', name: 'stickerdbMpdHost', label: text.host },
  { kind: 'number', name: 'stickerdbMpdPort', label: text.port, min: 1024, max: 65_535 },
  { kind: 'password', name: 'stickerdbMpdPass', label: text.password, hint: text.passwordHint },
  { kind: 'number', name: 'stickerdbMpdTimeout', label: text.timeout, min: 10_000, max: 1_000_000 },
  { kind: 'switch', name: 'stickerdbMpdKeepalive', label: text.keepalive },
];

/** Lists arrive as arrays, but are saved as text with commas. */
const withLists = (values: SettingValues): SettingValues =>
  Object.fromEntries(
    Object.entries(values as Record<string, unknown>).map(([name, value]) => [
      name,
      Array.isArray(value) ? [...new Set(value)].join(',') : value,
    ]),
  ) as SettingValues;

interface GroupProps {
  title: string;
  fields: SettingField[];
  values: SettingValues;
  save: (changes: SettingValues) => Promise<unknown>;
  hint?: string;
}

/** Without myMPD, the server has fewer settings. Those it doesn't know are left out. */
function Group({ fields, values, hint, ...props }: GroupProps) {
  const known = fields.filter(({ name }) => name in values);
  if (known.length === 0) return null;
  return (
    <SettingsForm fields={known} values={values} {...props}>
      {hint && <p className="mb-4 text-sm text-muted">{hint}</p>}
    </SettingsForm>
  );
}

/** Settings that affect everyone. */
export function ServerSettings({ values: loaded }: { values: SettingValues }) {
  const values = withLists(loaded);
  const saveSettings = (changes: SettingValues) => call('SETTINGS_SET', changes);
  const saveConnection = (changes: SettingValues) => call('CONNECTION_SAVE', changes);
  return (
    <>
      <Group
        title={text.volume}
        fields={VOLUME}
        values={values}
        save={async (changes) => {
          const { volumeMin, volumeMax } = { ...values, ...changes };
          // myMPD would accept it, and then no volume would be allowed.
          if (Number(volumeMin) >= Number(volumeMax)) throw new ApiError(text.volumeOrder);
          await saveSettings(changes);
        }}
      />
      <Group title={text.library} fields={LIBRARY} values={values} save={saveSettings} />
      <Group title={text.lyrics} fields={LYRICS} values={values} save={saveSettings} hint={text.lyricsHint} />
      <Group title={text.smart} fields={SMART} values={values} save={saveSettings} />
      <Group title={text.connection} fields={CONNECTION} values={values} save={saveConnection} hint={text.connectionHint} />
      <Group title={text.stickers} fields={STICKERS} values={values} save={saveConnection} hint={text.stickersHint} />
    </>
  );
}
