import { useMutation } from '@tanstack/react-query';
import { ClipboardPaste, Link, ListPlus, LoaderCircle, Play } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { call } from '../../api/client';
import { onScriptEnd } from '../../api/script-results';
import { IconButton } from '../../components/icon-button';
import { showToast } from '../../components/toasts';
import { t } from '../../i18n';
import { type LinkProblem, parseLink, type Provider } from './parse-link';
import { useLinkServices } from './use-link-services';

const SLOW_MS = 3 * 60_000;

function runScript(provider: Provider, url: string, play: boolean): Promise<unknown> {
  const Play = play ? '1' : '0';
  return provider === 'nct'
    ? call('SCRIPT_EXECUTE', { script: 'PlayNCT', arguments: { NctLink: url, Play } })
    : call('SCRIPT_EXECUTE', { script: 'PlayYouTube', arguments: { YoutubeLink: url, Play } });
}

export function AddLink() {
  const services = useLinkServices();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<LinkProblem | null>(null);
  const [working, setWorking] = useState<Provider | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const start = useMutation({
    mutationFn: ({ provider, url, play }: { provider: Provider; url: string; play: boolean }) =>
      runScript(provider, url, play),
    // Before the request, since a quick script can end before its reply arrives.
    onMutate: ({ provider }) => setWorking(provider),
    onError: () => setWorking(null),
  });

  useEffect(() => {
    if (!working) return;
    const stopListening = onScriptEnd((succeeded) => {
      setWorking(null);
      // Keep a link that failed, so it can be corrected or tried again.
      if (succeeded) setText('');
    });
    const timer = setTimeout(() => {
      setWorking(null);
      showToast(t.addLink.slow);
    }, SLOW_MS);
    return () => {
      stopListening();
      clearTimeout(timer);
    };
  }, [working]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (working) return;
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const link = parseLink(text);
    if ('problem' in link) {
      setProblem(link.problem);
      input.current?.focus();
      return;
    }
    if (!services.includes(link.provider)) {
      setProblem('unsupported');
      input.current?.focus();
      return;
    }
    start.mutate({ ...link, play: button?.value !== 'queue' });
  }

  async function paste(): Promise<void> {
    // Rejected when the user declines the browser's permission prompt.
    const copied = await navigator.clipboard.readText().catch(() => '');
    if (copied) {
      setText(copied.trim());
      setProblem(null);
    }
    input.current?.focus();
  }

  if (services.length === 0) return null;
  const status = working ? t.addLink.working[working] : problem ? t.addLink.problems[problem] : '';
  const buttonClass =
    'flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold whitespace-nowrap disabled:opacity-50 max-sm:flex-1';
  return (
    <form onSubmit={submit} noValidate aria-label={t.addLink.label} className="px-4 py-3 md:px-0 md:py-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-line bg-surface pr-1 pl-4 focus-within:border-accent max-sm:basis-full">
          <Link size={18} className="shrink-0 text-muted" aria-hidden />
          <input
            ref={input}
            type="url"
            inputMode="url"
            autoComplete="off"
            aria-label={t.addLink.label}
            aria-describedby="add-link-status"
            aria-invalid={problem !== null}
            placeholder={t.addLink.placeholder(services.map((service) => t.addLink.services[service]))}
            value={text}
            readOnly={working !== null}
            onChange={(event) => {
              setText(event.target.value);
              setProblem(null);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
          />
          {/* Browsers only offer the clipboard over HTTPS or on localhost. */}
          {'clipboard' in navigator && !text && (
            <IconButton icon={ClipboardPaste} size={18} label={t.addLink.paste} onClick={() => void paste()} />
          )}
        </div>
        <button value="play" disabled={working !== null || !text} className={`${buttonClass} bg-accent text-on-accent`}>
          <Play size={16} fill="currentColor" aria-hidden /> {t.addLink.play}
        </button>
        <button value="queue" disabled={working !== null || !text} className={`${buttonClass} border border-line`}>
          <ListPlus size={18} aria-hidden /> {t.addLink.queue}
        </button>
      </div>
      <p
        id="add-link-status"
        role="status"
        className={`flex items-center gap-2 text-sm ${status ? 'mt-2 px-4' : ''} ${problem && !working ? 'text-accent' : 'text-muted'}`}
      >
        {working && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
        {status}
      </p>
    </form>
  );
}
