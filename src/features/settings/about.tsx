import { useQuery } from '@tanstack/react-query';
import { APP_NAME } from '../../config';
import { t } from '../../i18n';
import { Facts } from './facts';
import { statsQuery } from './library-settings';

const text = t.settings.about;
const PROJECTS = [
  ['MPD', 'https://www.musicpd.org/', text.mpd],
  ['myMPD', 'https://jcorporation.github.io/myMPD/', text.mympd],
  ['WebradioDB', 'https://jcorporation.github.io/webradiodb/', text.webradiodb],
  ['Lucide', 'https://lucide.dev/', text.lucide],
] as const;

export function About() {
  const { data: stats } = useQuery(statsQuery);
  return (
    <>
      <p className="mb-6 text-sm">{text.intro(APP_NAME)}</p>
      <Facts
        facts={[
          [APP_NAME, __APP_VERSION__],
          // Not needed any more in newer setups.
          ...(stats?.mympdVersion ? [['myMPD', stats.mympdVersion] as const] : []),
          [text.protocol, stats?.mpdProtocolVersion ?? '…'],
        ]}
      />
      <p className="mb-6 text-sm text-muted">{text.unofficial(APP_NAME)}</p>
      <h2 className="mb-3 text-lg font-semibold">{text.thanks}</h2>
      <ul className="flex flex-col gap-2 text-sm">
        {PROJECTS.map(([name, href, what]) => (
          <li key={name}>
            <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">
              {name}
            </a>
            : {what}
          </li>
        ))}
      </ul>
    </>
  );
}
