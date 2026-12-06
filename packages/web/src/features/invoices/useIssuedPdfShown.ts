import { useCallback, useState } from 'react';
import { readStored, writeStored } from '../../lib/storage';

// One key for issued invoices and issued estimates: a person who folds the PDF away wants it away on both pages.
const KEY = 'marie.issued.pdf';

/** Whether the PDF of an issued document is shown; shown by default, the choice is remembered in this browser. */
export function useIssuedPdfShown(): readonly [boolean, (shown: boolean) => void] {
  const [shown, setShownState] = useState<boolean>(() => readStored(KEY) !== 'off');
  const setShown = useCallback((next: boolean) => {
    setShownState(next);
    writeStored(KEY, next ? 'on' : 'off');
  }, []);
  return [shown, setShown];
}
