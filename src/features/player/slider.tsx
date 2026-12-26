import { type ComponentProps, type CSSProperties, useEffect, useRef } from 'react';

interface Props extends Omit<ComponentProps<'input'>, 'onChange' | 'value' | 'max'> {
  value: number;
  max: number;
  /** Every movement. */
  onSlide: (value: number) => void;
  /** Once per change, when the user lets go of the pointer or key. */
  onCommit: (value: number) => void;
}

export function Slider({ value, max, onSlide, onCommit, className = '', ...rest }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const held = useRef(false);

  function hold(): void {
    held.current = true;
  }

  function commit(): void {
    held.current = false;
    if (!moved.current || !ref.current) return;
    moved.current = false;
    onCommit(ref.current.valueAsNumber);
  }
  const latestCommit = useRef(commit);
  useEffect(() => {
    latestCommit.current = commit;
  });
  // Screen readers change the value without pointer or key events, only the native
  // "change". React has no prop for it: its onChange fires on every movement.
  // A held key fires it on every repeat, so then the key release commits instead.
  useEffect(() => {
    const input = ref.current!;
    const listener = () => {
      if (!held.current) latestCommit.current();
    };
    input.addEventListener('change', listener);
    return () => input.removeEventListener('change', listener);
  }, []);

  const fill = max > 0 ? (Math.min(value, max) / max) * 100 : 0;
  return (
    <input
      ref={ref}
      type="range"
      min={0}
      max={max}
      value={value}
      onChange={(event) => {
        moved.current = true;
        onSlide(event.target.valueAsNumber);
      }}
      onPointerDown={hold}
      onKeyDown={hold}
      onPointerUp={commit}
      onPointerCancel={commit}
      onKeyUp={commit}
      onBlur={commit}
      style={{ '--fill': `${fill}%` } as CSSProperties}
      className={`slider ${className}`}
      {...rest}
    />
  );
}
