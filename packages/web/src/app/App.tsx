import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, type RouterHistory } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { setUnauthenticatedHandler } from '../api/client';
import { retryPolicy } from '../api/hooks';
import { I18nProvider, type Locale } from '../i18n';
import { createAppRouter } from './router';
import { ThemeProvider } from './theme';

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: retryPolicy, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

/** Providers and router. Tests pass a memory history, a query client and a locale; the page passes nothing. */
export function App({ history, queryClient, locale }: { history?: RouterHistory; queryClient?: QueryClient; locale?: Locale }) {
  const [client] = useState(() => queryClient ?? createAppQueryClient());
  const [router] = useState(() => createAppRouter(client, history));

  // A request that came back 401 means the session ended (idle, absolute lifetime, ended from another device):
  // back to the sign-in page, remembering where the person was so he returns there afterwards.
  useEffect(() => {
    setUnauthenticatedHandler(() => {
      const { pathname, href } = router.state.location;
      if (pathname === '/sign-in' || pathname === '/setup' || pathname.startsWith('/invitation/')) return;
      client.clear();
      void router.navigate({ to: '/sign-in', search: { redirect: href } });
    });
    return () => setUnauthenticatedHandler(undefined);
  }, [router, client]);

  return (
    <I18nProvider {...(locale !== undefined && { initialLocale: locale })}>
      <ThemeProvider>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
