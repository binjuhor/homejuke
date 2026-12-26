import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Volume1, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call } from '../../api/client';
import { playerStateQuery } from '../../api/queries';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { Slider } from './slider';

const SEND_EVERY_MS = 200;
/** Ignore the server for this long after a change, or late replies move the slider back. */
const SETTLE_MS = 800;

export function VolumeControl({ className = '' }: { className?: string }) {
  const client = useQueryClient();
  const { data: state } = useQuery(playerStateQuery);
  const [local, setLocal] = useState<number | null>(null);
  const pending = useRef<number | null>(null);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const beforeMute = useRef(50);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const server = state?.volume ?? -1;
  if (server < 0) return null;
  const volume = local ?? server;

  function flush(): void {
    sendTimer.current = undefined;
    if (pending.current === null) return;
    const value = pending.current;
    pending.current = null;
    call('PLAYER_VOLUME_SET', { volume: value }).then(
      () => client.setQueryData(playerStateQuery.queryKey, (known) => known && { ...known, volume: value }),
      (error: Error) => showToast(error.message, 'error'),
    );
    sendTimer.current = setTimeout(flush, SEND_EVERY_MS);
  }

  function change(value: number): void {
    setLocal(value);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setLocal(null), SETTLE_MS);
    pending.current = value;
    if (sendTimer.current === undefined) flush();
  }

  function toggleMute(): void {
    if (volume > 0) {
      beforeMute.current = volume;
      change(0);
    } else {
      change(beforeMute.current);
    }
  }

  return (
    <div className={`items-center ${className}`}>
      <IconButton
        icon={volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2}
        label={volume === 0 ? t.player.unmute : t.player.mute}
        onClick={toggleMute}
      />
      <Slider
        aria-label={t.player.volume}
        aria-valuetext={`${volume}%`}
        className="w-full min-w-24"
        value={volume}
        max={100}
        onSlide={change}
        onCommit={change}
      />
    </div>
  );
}
