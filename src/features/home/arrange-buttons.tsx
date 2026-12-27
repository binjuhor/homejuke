import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import type { HomeEntry } from './use-arrange';

interface Props {
  entries: HomeEntry[];
  index: number;
  move: (entry: HomeEntry, to: number | null, focus: string) => void;
  /** ID of the element to focus once the entry is gone. */
  editId: string;
  labels: Record<'earlier' | 'later' | 'remove', (name: string) => string>;
}

/** Moves or removes something on the home page. */
export function ArrangeButtons({ entries, index, move, editId, labels }: Props) {
  const entry = entries[index]!;
  const previous = entries[index - 1];
  const next = entries[index + 1];
  const { name } = entry.icon;
  return (
    <>
      <IconButton
        id={`${entry.id}-earlier`}
        icon={ArrowLeft}
        size={16}
        label={labels.earlier(name)}
        aria-disabled={!previous}
        onClick={() => previous && move(entry, previous.position, `${previous.id}-earlier`)}
        className="aria-disabled:opacity-40"
      />
      <IconButton
        id={`${entry.id}-later`}
        icon={ArrowRight}
        size={16}
        label={labels.later(name)}
        aria-disabled={!next}
        onClick={() => next && move(entry, next.position + 1, `${next.id}-later`)}
        className="aria-disabled:opacity-40"
      />
      <IconButton icon={X} size={16} label={labels.remove(name)} onClick={() => move(entry, null, editId)} />
    </>
  );
}
