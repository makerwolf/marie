import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { uploadLogo } from '../../api/files';
import { ErrorNotice } from '../../ui/Alert';
import styles from './Layouts.module.css';

/** The pictures of files uploaded and not saved yet, by file id (the server names them only once a saved version holds them). */
export type UploadedPictures = Map<string, string>;

/** Made once by the owner of the controls, so a control that is taken out of the page and put back keeps its picture; the URLs are freed when the owner goes. */
export function useUploadedPictures(): UploadedPictures {
  const pictures = useRef<UploadedPictures | undefined>(undefined);
  if (pictures.current === undefined) pictures.current = new Map();
  useEffect(() => {
    const own = pictures.current;
    return () => {
      own?.forEach((url) => URL.revokeObjectURL(url));
      own?.clear();
    };
  }, []);
  return pictures.current;
}

export const UploadedPicturesContext = createContext<UploadedPictures | null>(null);

/**
 * An image of the layout: its logo or its letter paper. Shown, uploaded (stored as a file first, as on "Meine Firma"), removed. An image is part of the
 * working copy until "Übernehmen".
 */
export function ImageControl({ fileId, disabled, onFileId, purpose, testId, labels }: { fileId: string | null; disabled: boolean; onFileId: (fileId: string | null) => void; purpose: 'logo' | 'letter_paper'; testId: string; labels: { title: string; none: string; alt: string; upload: string; remove: string; uploading: string } }) {
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  // A file that was just uploaded is not named by any saved version yet, so the server would not show it: show the chosen file itself.
  const shared = useContext(UploadedPicturesContext);
  const alone = useUploadedPictures();
  const pictures = shared ?? alone;
  const [, setUploads] = useState(0);
  // The upload ends later than the render that started it: hand the file to the working copy as it is then, not as it was.
  const latest = useRef(onFileId);
  latest.current = onFileId;
  // An image element that was removed while its file was still uploading must not come back with it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const source = fileId === null ? undefined : pictures.get(fileId) ?? `/api/organization/logo/${encodeURIComponent(fileId)}`;
  return (
    <div className="stack-sm">
      <span className={styles['label']}>{labels.title}</span>
      {error !== undefined && <ErrorNotice error={error} />}
      {source === undefined ? (
        <p data-testid={`${testId}-none`} className="muted">
          {labels.none}
        </p>
      ) : (
        <img src={source} alt={labels.alt} data-testid={testId} className={purpose === 'letter_paper' ? styles['paperThumb'] : styles['logo']} />
      )}
      {!disabled && (
        <div className="cluster">
          <label htmlFor={inputId}>{labels.upload}</label>
          <input
            id={inputId}
            type="file"
            accept="image/png,image/jpeg"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file === undefined) return;
              setBusy(true);
              setError(undefined);
              uploadLogo(file, purpose).then(
                (id) => {
                  if (!mounted.current) return;
                  setBusy(false);
                  pictures.set(id, URL.createObjectURL(file));
                  setUploads((count) => count + 1);
                  latest.current(id);
                },
                (failure: unknown) => {
                  setBusy(false);
                  setError(failure);
                },
              );
            }}
          />
          {fileId !== null && (
            <button type="button" className="btn" disabled={busy} onClick={() => onFileId(null)}>
              {labels.remove}
            </button>
          )}
          {busy && (
            <span role="status" className="muted">
              {labels.uploading}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
