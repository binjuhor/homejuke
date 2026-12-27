import { Download } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { isFromLink } from '../../lib/song-text';

/** Radio never ends, so there is nothing to save. */
export const canDownload = (uri: string | undefined) => Boolean(uri) && (!uri!.includes('://') || isFromLink(uri!));

export function download(uri: string): void {
  const link = document.createElement('a');
  link.href = `/download?uri=${encodeURIComponent(uri)}`;
  // Keeps this page open even if the song is gone. The server decides the name of the file.
  link.download = '';
  link.click();
  // Browsers show nothing until the first part arrives.
  if (isFromLink(uri)) showToast(t.song.preparingDownload);
}

interface Props {
  uri: string | undefined;
  title: string;
  className?: string;
}

export function DownloadButton({ uri, title, className = 'text-muted' }: Props) {
  if (!uri || !canDownload(uri)) return null;
  return (
    <IconButton
      icon={Download}
      size={18}
      label={t.song.download(title)}
      onClick={() => download(uri)}
      className={className}
    />
  );
}
