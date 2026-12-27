import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { syncState } from './api/live-updates';
import { App } from './app';
import { showToast } from './components/toasts';
import { applyTheme, savedTheme } from './lib/theme';
import { rememberScrollPositions } from './lib/scroll-memory';
import './styles.css';

applyTheme(savedTheme());

const client: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  mutationCache: new MutationCache({
    onSuccess: () => {
      void syncState(client);
      // Some results show up later, such as a stream that turns out to be unplayable.
      setTimeout(() => void syncState(client), 1_000);
    },
    onError: (error, _variables, _result, mutation) => {
      if (!mutation.meta?.shownInPlace) showToast(error.message, 'error');
    },
  }),
});

rememberScrollPositions();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
