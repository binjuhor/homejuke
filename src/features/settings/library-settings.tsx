import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { useIsAdmin } from '../../api/account';
import { call } from '../../api/client';
import { QueryStatus } from '../../components/query-status';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { formatDuration, formatTimestamp } from '../../lib/format-time';
import { Facts } from './facts';

const text = t.settings.library;

export const statsQuery = queryOptions({ queryKey: ['library', 'stats'], queryFn: () => call('STATS'), staleTime: 0 });

/** Jobs that run in the background. myMPD tells when they are done. */
const JOBS = {
  update: () => call('DATABASE_UPDATE', { uri: '' }),
  rescan: () => call('DATABASE_RESCAN', { uri: '' }),
  albums: () => call('CACHES_CREATE', { force: true }),
  smart: () => call('SMARTPLS_UPDATE_ALL', { force: true }),
  stations: () => call('WEBRADIODB_UPDATE', { force: true }),
};
type Job = keyof typeof JOBS;

function Jobs() {
  const start = useMutation({
    mutationFn: (job: Job) => JOBS[job](),
    onSuccess: (_result, job) => showToast(text.started(text.jobs[job].name)),
  });
  return (
    <section aria-label={text.maintenance}>
      <h2 className="mb-3 text-lg font-semibold">{text.maintenance}</h2>
      <ul className="flex flex-col gap-4">
        {(Object.keys(JOBS) as Job[]).map((job) => (
          <li key={job} className="flex items-center gap-4 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{text.jobs[job].name}</span>
              <span className="block text-muted">{text.jobs[job].hint}</span>
            </span>
            <button
              type="button"
              aria-label={text.startJob(text.jobs[job].name)}
              disabled={start.isPending}
              onClick={() => start.mutate(job)}
              className="h-10 shrink-0 rounded-full border border-line px-4 font-semibold disabled:opacity-50"
            >
              {text.start}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LibrarySettings() {
  const isAdmin = useIsAdmin();
  const stats = useQuery(statsQuery);
  if (!stats.data) return <QueryStatus query={stats} isEmpty={false} />;
  const { songs, albums, artists, dbPlaytime, dbUpdated, playtime, uptime } = stats.data;
  return (
    <>
      <Facts
        facts={[
          [text.songs, songs],
          [text.albums, albums],
          [text.artists, artists],
          [text.length, formatDuration(dbPlaytime)],
          [text.updated, dbUpdated > 0 ? formatTimestamp(dbUpdated) : text.never],
          [text.played, formatDuration(playtime)],
          [text.uptime, formatDuration(uptime)],
        ]}
      />
      {isAdmin && <Jobs />}
    </>
  );
}
