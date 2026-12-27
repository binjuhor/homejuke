import { Component, type ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  /** Going to another page tries again. */
  page: string;
  children: ReactNode;
}

interface State {
  failed: boolean;
  page: string;
}

/** Keeps the player and navigation usable when a page fails to draw. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, page: this.props.page };

  static getDerivedStateFromProps({ page }: Props, state: State): State | null {
    return page === state.page ? null : { failed: false, page };
  }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <p role="alert" className="px-4 py-12 text-center text-muted">
        {t.errors.page}{' '}
        <button type="button" className="text-accent underline" onClick={() => window.location.reload()}>
          {t.errors.reload}
        </button>
      </p>
    );
  }
}
