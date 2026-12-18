import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BUILTIN_THEME_KEYS, THEMES_PER_PERSON, THEME_FILE_MAX_BYTES, THEME_NAME_MAX, type ContrastProblem } from '@marie/shared-ui/browser';
import { useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { THEMES_QUERY_KEY, themesApi, type FileProblem, type ThemeList, type ThemeView } from '../../api/themes';
import { useTheme } from '../../app/theme';
import { themesQuery } from '../../app/themeSync';
import { useI18n, type Translator } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { LanguageSelect, ThemeSelect } from '../../ui/Preferences';
import styles from './Settings.module.css';

/** Built-in themes have German and English names by key; an own theme has the name of its file. */
function displayName(theme: ThemeView, t: Translator['t']): string {
  return theme.builtin ? t(`themes.builtin.${theme.id.slice('builtin:'.length)}` as 'themes.builtin.standard') : theme.name;
}

function ContrastList({ problems }: { problems: readonly ContrastProblem[] }) {
  const { t } = useI18n();
  return (
    <ul className={styles['problems']}>
      {problems.map((problem) => (
        <li key={`${problem.mode}-${problem.foreground}-${problem.background}`}>
          {t('themes.contrast.pair', {
            mode: t(`prefs.theme.${problem.mode}`),
            foreground: problem.foreground,
            background: problem.background,
            ratio: problem.ratio,
            needed: problem.needed,
          })}
        </li>
      ))}
    </ul>
  );
}

type Outcome = { kind: 'done'; name: string } | { kind: 'text'; text: string } | { kind: 'invalid'; problems: readonly FileProblem[] } | { kind: 'contrast'; problems: readonly ContrastProblem[] } | { kind: 'error'; error: unknown };

function OutcomeView({ outcome }: { outcome: Outcome }) {
  const { t } = useI18n();
  switch (outcome.kind) {
    case 'done':
      return (
        <Alert kind="ok">
          <span>{t('themes.upload.done', { name: outcome.name })}</span>
        </Alert>
      );
    case 'text':
      return (
        <Alert kind="error">
          <span>{outcome.text}</span>
        </Alert>
      );
    case 'invalid':
      return (
        <Alert kind="error" title={t('themes.upload.invalid')}>
          <ul className={styles['problems']}>
            {outcome.problems.map((problem, index) => (
              <li key={`${problem.code}-${problem.path}-${index}`}>{problemText(problem, t)}</li>
            ))}
          </ul>
        </Alert>
      );
    case 'contrast':
      return (
        <Alert kind="error" title={t('themes.upload.contrast')}>
          <span>{t('themes.upload.contrastLead')}</span>
          <ContrastList problems={outcome.problems} />
        </Alert>
      );
    case 'error':
      return <ErrorNotice error={outcome.error} />;
  }
}

const PROBLEM_CODES = ['not_object', 'format', 'version', 'name', 'no_palette', 'palette_not_object', 'unknown_key', 'bad_color'];

function problemText(problem: FileProblem, t: Translator['t']): string {
  return PROBLEM_CODES.includes(problem.code) ? t(`themes.problem.${problem.code}` as 'themes.problem.format', { path: problem.path }) : problem.message;
}

function isProblems<T>(value: unknown): value is readonly T[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'object' && item !== null);
}

function useThemeMutations() {
  const client = useQueryClient();
  const update = (change: (list: ThemeList) => ThemeList): void => {
    client.setQueryData<ThemeList>(THEMES_QUERY_KEY, (list) => (list === undefined ? list : change(list)));
  };
  const choose = useMutation({
    mutationFn: (choice: string | null) => themesApi.choose(choice),
    // Applies at once: the choice is in the cache before the server answers, and the shell applies the colours of the cache.
    onMutate: (choice) => {
      const previous = client.getQueryData<ThemeList>(THEMES_QUERY_KEY);
      update((list) => ({ ...list, choice }));
      return { previous };
    },
    onError: (_error, _choice, context) => {
      if (context?.previous !== undefined) client.setQueryData(THEMES_QUERY_KEY, context.previous);
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => themesApi.rename(id, name),
    onSuccess: ({ theme }) => update((list) => ({ ...list, themes: list.themes.map((item) => (item.id === theme.id ? theme : item)) })),
  });
  const remove = useMutation({
    mutationFn: (id: string) => themesApi.remove(id),
    onSuccess: ({ choice }, id) => update((list) => ({ themes: list.themes.filter((item) => item.id !== id), choice })),
  });
  return { choose, rename, remove, update };
}

function OwnThemeRow({ theme, chosen, mutations }: { theme: ThemeView; chosen: boolean; mutations: ReturnType<typeof useThemeMutations> }) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(theme.name);
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const next = name.trim();
    if (next === '' || next === theme.name) {
      setRenaming(false);
      return;
    }
    mutations.rename.mutate({ id: theme.id, name: next }, { onSuccess: () => setRenaming(false) });
  };
  return (
    <li className={styles['themeRow']} data-testid="own-theme">
      {renaming ? (
        <form className={styles['renameForm']} onSubmit={submit}>
          <TextField label={t('themes.rename.name')} value={name} maxLength={THEME_NAME_MAX} onChange={(event) => setName(event.target.value)} autoFocus />
          <div className="cluster">
            <button type="submit" className="btn btn-primary btn-sm" disabled={mutations.rename.isPending}>
              {t('themes.rename.save')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setRenaming(false)}>
              {t('themes.rename.cancel')}
            </button>
          </div>
          {mutations.rename.isError && <ErrorNotice error={mutations.rename.error} />}
        </form>
      ) : (
        <>
          <span className={styles['themeName']}>
            {theme.name}
            {chosen && <span className={styles['current']}>{t('themes.chosen')}</span>}
          </span>
          <span className="cluster">
            <button
              type="button"
              className="btn btn-sm"
              aria-label={t('themes.rename.aria', { name: theme.name })}
              onClick={() => {
                setName(theme.name);
                setRenaming(true);
              }}
            >
              {t('themes.rename')}
            </button>
            <a className="btn btn-sm" href={themesApi.exportUrl(theme.id)} download aria-label={t('themes.download.aria', { name: theme.name })}>
              {t('themes.download')}
            </a>
            <button type="button" className="btn btn-sm btn-danger" aria-label={t('themes.delete.aria', { name: theme.name })} onClick={() => setConfirming(true)}>
              {t('themes.delete')}
            </button>
          </span>
        </>
      )}
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        labelledBy={titleId}
        footer={
          <div className="cluster">
            <button
              type="button"
              className="btn btn-danger"
              disabled={mutations.remove.isPending}
              onClick={() => mutations.remove.mutate(theme.id, { onSuccess: () => setConfirming(false) })}
            >
              {t('themes.delete.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              {t('themes.delete.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack-sm">
          <h2 id={titleId} className="h3">
            {t('themes.delete.title', { name: theme.name })}
          </h2>
          <p>{t('themes.delete.body')}</p>
          {chosen && <p>{t('themes.delete.chosen')}</p>}
          {mutations.remove.isError && <ErrorNotice error={mutations.remove.error} />}
        </div>
      </Dialog>
    </li>
  );
}

function OwnThemes({ list, mutations }: { list: ThemeList; mutations: ReturnType<typeof useThemeMutations> }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  const own = list.themes.filter((theme) => !theme.builtin);
  const full = own.length >= THEMES_PER_PERSON;
  const upload = useMutation({
    mutationFn: (file: unknown) => themesApi.create(file),
    onSuccess: ({ theme, choice }) => {
      client.setQueryData<ThemeList>(THEMES_QUERY_KEY, (current) => (current === undefined ? current : { themes: [...current.themes, theme], choice }));
      setOutcome({ kind: 'done', name: theme.name });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'theme_invalid' && isProblems<FileProblem>(error.problems)) setOutcome({ kind: 'invalid', problems: error.problems });
      else if (error instanceof ApiError && error.code === 'theme_contrast' && isProblems<ContrastProblem>(error.problems)) setOutcome({ kind: 'contrast', problems: error.problems });
      else if (error instanceof ApiError && error.code === 'theme_limit') setOutcome({ kind: 'text', text: t('themes.upload.limit', { limit: THEMES_PER_PERSON }) });
      else setOutcome({ kind: 'error', error });
    },
  });
  const onFile = async (file: File): Promise<void> => {
    setOutcome(undefined);
    if (file.size > THEME_FILE_MAX_BYTES) {
      setOutcome({ kind: 'text', text: t('themes.upload.tooBig') });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setOutcome({ kind: 'text', text: t('themes.upload.notJson') });
      return;
    }
    upload.mutate(parsed);
  };
  return (
    <div className="stack">
      <div className="stack-sm">
        <h3>{t('themes.own.title')}</h3>
        <p className="muted">{t('themes.own.lead')}</p>
      </div>
      <Field label={t('themes.upload.label')} hint={full ? t('themes.upload.limit', { limit: THEMES_PER_PERSON }) : t('themes.upload.hint')}>
        {(aria) => (
          <input
            type="file"
            className="input"
            accept=".json,application/json"
            disabled={full || upload.isPending}
            {...aria}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file !== undefined) void onFile(file);
            }}
          />
        )}
      </Field>
      {outcome !== undefined && <OutcomeView outcome={outcome} />}
      <p className="muted" role="status">
        {t('themes.count', { count: own.length, limit: THEMES_PER_PERSON })}
      </p>
      {own.length === 0 ? (
        <p className="muted">{t('themes.empty')}</p>
      ) : (
        <ul className={styles['themeList']} aria-label={t('themes.list')}>
          {own.map((theme) => (
            <OwnThemeRow key={theme.id} theme={theme} chosen={list.choice === theme.id} mutations={mutations} />
          ))}
        </ul>
      )}
      <div className="stack-sm">
        <h3>{t('themes.templates.title')}</h3>
        <p className="muted">{t('themes.templates.lead')}</p>
        <ul className={styles['templateList']}>
          {BUILTIN_THEME_KEYS.map((key) => {
            const name = t(`themes.builtin.${key}`);
            return (
              <li key={key}>
                <a className="btn btn-sm" href={themesApi.exportUrl(`builtin:${key}`)} download>
                  {t('themes.templates.download', { name })}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** The section "Erscheinungsbild" (ADR-0061): language, the colour theme of the person, light or dark of this browser, own themes. */
export function AppearanceBody() {
  const { t } = useI18n();
  const { fixedMode } = useTheme();
  const themes = useQuery(themesQuery);
  const mutations = useThemeMutations();
  const themeId = useId();
  const fixedId = useId();
  if (themes.isError) return <ErrorNotice error={themes.error} />;
  const list = themes.data;
  const chosen = list?.themes.find((theme) => theme.id === list.choice);
  const builtins = list?.themes.filter((theme) => theme.builtin) ?? [];
  const own = list?.themes.filter((theme) => !theme.builtin) ?? [];
  return (
    <div className="stack">
      <div className={styles['pair']}>
        <LanguageSelect />
        <div className="field">
          <label htmlFor={themeId}>{t('themes.label')}</label>
          <select
            id={themeId}
            className="select"
            disabled={list === undefined}
            value={chosen?.id ?? ''}
            onChange={(event) => mutations.choose.mutate(event.target.value === '' ? null : event.target.value)}
          >
            <option value="">{t('themes.none')}</option>
            <optgroup label={t('themes.group.builtin')}>
              {builtins.map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {displayName(theme, t)}
                </option>
              ))}
            </optgroup>
            {own.length > 0 && (
              <optgroup label={t('themes.group.own')}>
                {own.map((theme) => (
                  <option key={theme.id} value={theme.id}>
                    {theme.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <div className="hint">{t('themes.hint')}</div>
        </div>
        <ThemeSelect explainFixed {...(fixedMode !== undefined && { describedBy: fixedId })} />
      </div>
      {mutations.choose.isError && <ErrorNotice error={mutations.choose.error} />}
      {fixedMode !== undefined && (
        <p className="muted" id={fixedId}>
          {t('themes.mode.fixed', { mode: t(`prefs.theme.${fixedMode}`) })}
        </p>
      )}
      {chosen !== undefined && chosen.contrastProblems.length > 0 && (
        <Alert kind="warn" title={t('themes.contrast.title')}>
          <span>{t('themes.contrast.lead')}</span>
          <ContrastList problems={chosen.contrastProblems} />
        </Alert>
      )}
      {list !== undefined && <OwnThemes list={list} mutations={mutations} />}
    </div>
  );
}
