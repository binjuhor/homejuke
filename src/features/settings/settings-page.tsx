import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useIsAdmin } from '../../api/account';
import { settingsQuery } from '../../api/queries';
import type { SettingValues } from '../../api/types';
import { AdminOnly } from '../../components/admin-only';
import { PageTabs } from '../../components/page-tabs';
import { QueryStatus } from '../../components/query-status';
import { t } from '../../i18n';
import { pathTo } from '../../lib/router';
import { About } from './about';
import { JukeboxSettings } from './jukebox-settings';
import { LibrarySettings } from './library-settings';
import { Outputs } from './outputs';
import { PlaybackSettings } from './playback-settings';
import { ServerSettings } from './server-settings';

const TABS = ['playback', 'jukebox', 'outputs', 'library', 'server', 'about'] as const;
type Tab = (typeof TABS)[number];

/** Loads the settings before showing a form, which can't change its starting values later. */
function WithSettings({ children }: { children: (values: SettingValues & { presets?: string[] }) => ReactNode }) {
  const settings = useQuery(settingsQuery);
  if (!settings.data) return <QueryStatus query={settings} isEmpty={false} />;
  return children(settings.data);
}

function renderTab(tab: Tab): ReactNode {
  switch (tab) {
    case 'playback':
      return <WithSettings key={tab}>{(values) => <PlaybackSettings values={values} />}</WithSettings>;
    case 'jukebox':
      return <WithSettings key={tab}>{(values) => <JukeboxSettings values={values} />}</WithSettings>;
    case 'outputs':
      return <Outputs />;
    case 'library':
      return <LibrarySettings />;
    case 'server':
      return (
        <AdminOnly>
          <WithSettings key={tab}>{(values) => <ServerSettings values={values} />}</WithSettings>
        </AdminOnly>
      );
    case 'about':
      return <About />;
  }
}

export function SettingsPage({ tab: requested }: { tab: string | undefined }) {
  const isAdmin = useIsAdmin();
  const tab = TABS.find((name) => name === requested) ?? 'playback';
  return (
    <>
      <h1 className="px-2 text-2xl font-bold">{t.settings.title}</h1>
      <PageTabs
        label={t.settings.title}
        tabs={TABS.filter((name) => name !== 'server' || isAdmin)}
        current={tab}
        names={t.settings.tabs}
        hrefOf={(name) => pathTo('settings', name)}
      />
      <div className="px-2">{renderTab(tab)}</div>
    </>
  );
}
