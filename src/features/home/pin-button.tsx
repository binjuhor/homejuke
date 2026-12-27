import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { useIsAdmin } from '../../api/account';
import { call } from '../../api/client';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { homeIconsQuery } from './home-icons';

interface Props {
  name: string;
  cmd: 'execScriptFromOptions' | 'appendPlayQueue';
  options: string[];
}

/** Adds a shortcut to the home page. Hidden once it is there, and from people who can't change the page. */
export function PinButton({ name, cmd, options }: Props) {
  const client = useQueryClient();
  const isAdmin = useIsAdmin();
  const { data: icons } = useQuery(homeIconsQuery);
  const pin = useMutation({
    mutationFn: () =>
      call('HOME_ICON_SAVE', {
        replace: false,
        oldpos: 0,
        name,
        // Also shown on classic myMPD's home screen, in its default colours.
        ligature: cmd === 'execScriptFromOptions' ? 'code' : 'list',
        bgcolor: '#28a745',
        color: '#f8f9fa',
        image: '',
        cmd,
        options,
      }),
    onSuccess: () => showToast(t.shortcuts.pinned(name)),
    onSettled: () => client.invalidateQueries({ queryKey: homeIconsQuery.queryKey }),
  });
  const pinned = icons?.some((icon) =>
    // The last part of a script shortcut lists its inputs, which may have changed since.
    cmd === 'execScriptFromOptions'
      ? icon.cmd === cmd && icon.options?.[0] === options[0]
      : icon.cmd?.endsWith('Queue') && icon.options?.join('\n') === options.join('\n'),
  );
  if (!isAdmin || !icons || pinned) return null;
  return (
    <IconButton
      icon={Pin}
      size={18}
      label={t.shortcuts.pin(name)}
      disabled={pin.isPending}
      onClick={() => pin.mutate()}
    />
  );
}
