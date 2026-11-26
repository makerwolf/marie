import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, type RouterHistory } from '@tanstack/react-router';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { App, createAppQueryClient } from '../app/App';
import { ThemeProvider } from '../app/theme';
import { I18nProvider, type Locale } from '../i18n';

/** The whole app (router, providers, screens) at a path, with a memory history. `fetch` is whatever the test installed. */
export function renderApp(path: string, options: { locale?: Locale } = {}): RenderResult & { history: RouterHistory; queryClient: QueryClient } {
  const history = createMemoryHistory({ initialEntries: [path] });
  const queryClient = createAppQueryClient();
  const view = render(<App history={history} queryClient={queryClient} locale={options.locale ?? 'de-AT'} />);
  return { ...view, history, queryClient };
}

/** One component with the providers it needs but no router. */
export function renderIn(ui: ReactElement, options: { locale?: Locale; client?: QueryClient } = {}): RenderResult & { client: QueryClient } {
  const client = options.client ?? createAppQueryClient();
  return {
    client,
    ...render(
      <I18nProvider initialLocale={options.locale ?? 'de-AT'}>
        <ThemeProvider>
          <QueryClientProvider client={client}>{ui}</QueryClientProvider>
        </ThemeProvider>
      </I18nProvider>,
    ),
  };
}
