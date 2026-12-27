interface Props {
  /** Says what happens, such as "Play … now". */
  action: (title: string) => string;
  title: string;
}

/**
 * Title inside a button, with the action added for screen readers. An `aria-label` would replace the
 * other texts in the button, and then people who use speech input can't say what they see.
 */
export function ActionTitle({ action, title }: Props) {
  const [before, after] = action('\n').split('\n');
  return (
    <>
      {before && <span className="sr-only">{before}</span>}
      {title}
      {after && <span className="sr-only">{after}</span>}
    </>
  );
}
