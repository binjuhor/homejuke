import { t } from '../i18n';
import { ApiError, goToLogin } from './client';

/** The server has the same limit. */
export const MAX_SONG_BYTES = 500 * 1024 * 1024;

function problemOf(request: XMLHttpRequest): string {
  switch (request.status) {
    case 401:
      goToLogin();
      return t.errors.sessionEnded;
    case 403:
      return t.errors.adminOnly;
    case 413:
      return t.upload.tooLargeForProxy;
    case 422:
      return request.responseText;
    default:
      return t.errors.http(request.status);
  }
}

/** Adds a song to a folder of the library. Uses XMLHttpRequest, since fetch can't tell how much has been sent. */
export function uploadSong(
  file: File,
  folder: string,
  onProgress: (sent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_SONG_BYTES) {
      reject(new ApiError(t.upload.tooLarge));
      return;
    }
    const request = new XMLHttpRequest();
    request.open('POST', `/upload?${new URLSearchParams({ folder, name: file.name })}`);
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = ({ loaded, total }) => onProgress(total > 0 ? loaded / total : 0);
    request.onload = () => (request.status === 200 ? resolve() : reject(new ApiError(problemOf(request))));
    request.onerror = () => reject(new ApiError(t.errors.unreachable));
    request.onabort = () => reject(signal.reason);
    signal.addEventListener('abort', () => request.abort());
    request.send(file);
  });
}
