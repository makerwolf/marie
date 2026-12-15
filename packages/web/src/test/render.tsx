import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter, type RouterHistory } from '@tanstack/react-router';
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
export function renderIn(ui: ReactElement, options: { locale?: Locale; client?: QueryClient; router?: boolean } = {}): RenderResult & { client: QueryClient } {
  const client = options.client ?? createAppQueryClient();
  // `router`: the component holds a `Link`; a root route renders it (the router loads first, so look for things with `findBy`).
  const content = options.router === true ? <RouterProvider router={createRouter({ routeTree: createRootRoute({ component: () => ui }), history: createMemoryHistory({ initialEntries: ['/'] }) })} /> : ui;
  return {
    client,
    ...render(
      <I18nProvider initialLocale={options.locale ?? 'de-AT'}>
        <ThemeProvider>
          <QueryClientProvider client={client}>{content}</QueryClientProvider>
        </ThemeProvider>
      </I18nProvider>,
    ),
  };
}
