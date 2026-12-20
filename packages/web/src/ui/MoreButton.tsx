import { useI18n } from '../i18n';
import { useLoadAtEnd } from '../lib/useLoadAtEnd';

/** What the button needs of an infinite query. */
interface MoreQuery {
  readonly isFetchingNextPage: boolean;
  readonly isError: boolean;
  readonly data: { readonly pages: readonly unknown[] } | undefined;
  readonly fetchNextPage: () => Promise<unknown>;
}

/**
 * The button under a list that has more rows. The rows also load by themselves when the button comes near the
 * window's lower edge, so a person who scrolls does not have to press it; after a failed load only a press tries again.
 * Render it only while the query has a next page.
 */
export function MoreButton({ query, label, className = 'btn', 'data-testid': testId }: { query: MoreQuery; label: string; className?: string; 'data-testid'?: string }) {
  const { t } = useI18n();
  const { isFetchingNextPage, fetchNextPage } = query;
  const ref = useLoadAtEnd<HTMLButtonElement>(!isFetchingNextPage && !query.isError, () => void fetchNextPage(), query.data?.pages.length ?? 0);
  return (
    <button ref={ref} type="button" className={className} disabled={isFetchingNextPage} onClick={() => void fetchNextPage()} data-testid={testId}>
      {isFetchingNextPage ? t('common.loading') : label}
    </button>
  );
}
