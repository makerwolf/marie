import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { THEMES_QUERY_KEY, themesApi, type ThemeList } from '../api/themes';
import { useTheme } from './theme';
import type { ThemeCopy } from './themeColors';

/** The colours the person's choice stands for. A choice that is not in the list (an unknown built-in key, a deleted theme) counts as nothing chosen. */
export function copyOfChoice(list: ThemeList): ThemeCopy {
  if (list.choice === null) return undefined;
  const chosen = list.themes.find((theme) => theme.id === list.choice);
  if (chosen === undefined) return undefined;
  if (chosen.id === 'builtin:standard') return 'standard';
  const { light, dark } = chosen.resolved;
  return { ...(light !== undefined && { light }), ...(dark !== undefined && { dark }) };
}

export const themesQuery = { queryKey: THEMES_QUERY_KEY, queryFn: themesApi.list, staleTime: Infinity } as const;

/** Behind the sign-in: loads the person's themes once and applies the chosen one; a change of the list or the choice applies again. A failed load leaves the browser's copy as it is. */
export function useThemeSync(): void {
  const { setThemeCopy } = useTheme();
  const { data } = useQuery(themesQuery);
  useEffect(() => {
    if (data !== undefined) setThemeCopy(copyOfChoice(data));
  }, [data, setThemeCopy]);
}
