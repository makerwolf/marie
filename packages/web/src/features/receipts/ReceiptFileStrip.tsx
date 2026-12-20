import { useI18n } from '../../i18n';
import { labelFiles, pageRangeOf, rangeLabelOf, type FileLabel } from './receiptFilesModel';
import type { ReceiptDetail } from './receiptModel';
import styles from './ReceiptFiles.module.css';

/** "Seite 2", "Anlage 1": the short name of a file in the strip; the file name is its title and part of its accessible name. */
export function useFileName(): (label: FileLabel) => string {
  const { t } = useI18n();
  return (label) =>
    t(label.role === 'page' ? 'rfiles.page' : 'rfiles.attachment', {
      number: label.number,
    });
}

/**
 * The files of a receipt with more than one file, as a compact strip above the viewer (ADR-0065): one button per file, the shown one marked. A file that
 * was handed in after the booking says when. Reachable by keyboard; the arrow keys move between the buttons. Without the right to see documents the strip
 * still names the files (the viewer is not there).
 */
export function ReceiptFileStrip({
  files,
  shownId,
  onShow,
  canView,
  pageCounts = {},
}: {
  files: ReceiptDetail['files'];
  shownId: string;
  onShow: (fileId: string) => void;
  canView: boolean;
  /** The pages each PDF has in all, as far as the viewer counted them (file id to count). */ pageCounts?: Readonly<Record<string, number>>;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const name = useFileName();
  const labels = labelFiles(files);
  const move = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    buttons[(at + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  return (
    <nav aria-label={t('rfiles.strip.label')} className={styles['strip']} data-testid="file-strip">
      <ul className={styles['stripList']} onKeyDown={move}>
        {labels.map((label) => {
          const shown = label.file.id === shownId;
          const late =
            label.file.addedLate && label.file.addedAt !== null
              ? t('rfiles.late', {
                  date: i18n.date(label.file.addedAt.slice(0, 10)),
                })
              : label.file.addedLate
                ? t('rfiles.late.undated')
                : undefined;
          const range = pageRangeOf(label.file);
          const pages = range === undefined ? undefined : rangeLabelOf(range, pageCounts[label.file.id]);
          const pagesText = pages === undefined ? undefined : t(pages.key, pages.values);
          return (
            <li key={label.file.id} className={styles['stripItem']}>
              <button
                type="button"
                className={`btn btn-sm ${styles['stripButton']}`}
                aria-pressed={canView ? shown : undefined}
                aria-label={`${name(label)}: ${label.file.originalName}${pagesText === undefined ? '' : `, ${pagesText}`}${late === undefined ? '' : `, ${late}`}`}
                title={label.file.originalName}
                data-testid={`file-${label.file.id}`}
                data-role={label.role}
                onClick={() => onShow(label.file.id)}
              >
                {name(label)}
              </button>
              {pagesText !== undefined && (
                <span className={`muted ${styles['late']}`} data-testid="file-range">
                  {pagesText}
                </span>
              )}
              {late !== undefined && (
                <span className={`muted ${styles['late']}`} data-testid="file-late">
                  {late}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
