import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { I18nProvider, type Locale } from '../../i18n';
import { MESSAGES } from '../../i18n/translator';
import { createTranslator } from '../../i18n/translator';
import { MonitorsSection } from './MonitorsSection';
import { monitorValues, sortMonitors, textKey, type Monitor } from './monitorModel';

/**
 * The keys the country module can send, read from its source (the web app does not depend on a country module): the lists `MONITOR_VOCABULARY` of
 * packages/country-at/src/monitors.ts, which a test of that module keeps equal to the keys the code uses.
 */
function vocabulary(): Record<'messageKeys' | 'factKeys' | 'unknownCodes' | 'consequenceKeys', readonly string[]> {
  const source = readFileSync(join(__dirname, '../../../../country-at/src/monitors.ts'), 'utf8');
  const block = source.slice(source.indexOf('export const MONITOR_VOCABULARY'), source.indexOf('} as const;', source.indexOf('export const MONITOR_VOCABULARY')));
  const list = (name: string): string[] => {
    const start = block.indexOf(`${name}: [`);
    const end = block.indexOf(']', start);
    return [...block.slice(start, end).matchAll(/'([^']+)'/gu)].map((match) => match[1] as string);
  };
  const found = { messageKeys: list('messageKeys'), factKeys: list('factKeys'), unknownCodes: list('unknownCodes'), consequenceKeys: list('consequenceKeys') };
  for (const [name, keys] of Object.entries(found)) if (keys.length === 0) throw new Error(`No keys read for ${name}.`);
  return found;
}
const MONITOR_VOCABULARY = vocabulary();

const SOURCE = { citation: '§ 6 Abs 1 Z 27 UStG', url: 'https://www.ris.bka.gv.at/x', checkedOn: '2026-12-12', reviewedByTaxAdvisor: false };

const monitor = (extra: Partial<Monitor> = {}): Monitor => ({
  key: 'AT:small_business_turnover',
  labels: { 'de-AT': 'Kleinunternehmergrenze', en: 'Small-business limit' },
  state: 'ok',
  amount: 2_000_000,
  limit: 5_500_000,
  distance: 3_500_000,
  currency: 'EUR',
  messageKey: 'AT:small_business.ok',
  facts: [
    { key: 'previous_year_amount', value: 1_000_000 },
    { key: 'current_year_amount', value: 2_000_000 },
    { key: 'tolerance_limit', value: 6_050_000 },
  ],
  unknowns: [],
  consequence: null,
  sources: [SOURCE],
  ...extra,
});

function show(monitors: Monitor[] | null, locale: Locale = 'de-AT') {
  return render(
    <I18nProvider initialLocale={locale}>
      <MonitorsSection monitors={monitors} />
    </I18nProvider>,
  );
}

describe('the vocabulary of the monitors', () => {
  const lists: Array<['msg' | 'consequence' | 'unknown', readonly string[]]> = [
    ['msg', MONITOR_VOCABULARY.messageKeys],
    ['consequence', MONITOR_VOCABULARY.consequenceKeys],
    ['unknown', MONITOR_VOCABULARY.unknownCodes],
  ];
  for (const locale of ['de-AT', 'en'] as const) {
    it(`has a text in ${locale} for every message, consequence and unknown key of the country module`, () => {
      const translator = createTranslator(locale);
      const missing = lists.flatMap(([kind, keys]) => keys.filter((key) => textKey(translator, kind, key) === undefined).map((key) => `${kind}:${key}`));
      expect(missing).toEqual([]);
    });
  }

  it('formats every sentence without raw placeholders, with all facts of the module (German and English)', () => {
    for (const locale of ['de-AT', 'en'] as const) {
      const translator = createTranslator(locale);
      const facts = MONITOR_VOCABULARY.factKeys.map((key) => ({ key, value: key.endsWith('_month') || key === 'both_exceeded_in' ? '2026-03' : /(amount|limit|net|turnover_)/u.test(key) && !/_passed|within|above/u.test(key) ? 123_456 : /frequency/u.test(key) ? 'monthly' : /period/u.test(key) ? 'month' : true }));
      for (const [kind, keys] of lists) {
        for (const key of keys) {
          const full = textKey(translator, kind, key);
          if (full === undefined) continue;
          const base = monitor({ facts, consequence: { key, from: '2027-01-01' } });
          const text = translator.t(full, monitorValues(translator, base, '2027-01-01'));
          expect(text, `${locale} ${full}`).not.toMatch(/[{}]|undefined|AT:/u);
          expect(MESSAGES[locale][full]).toBeTruthy();
        }
      }
    }
  });

  it('walks every fact key of the module through the formatter', () => {
    const translator = createTranslator('de-AT');
    const values = monitorValues(translator, monitor({ facts: MONITOR_VOCABULARY.factKeys.map((key) => ({ key, value: true })) }));
    for (const key of MONITOR_VOCABULARY.factKeys) expect(values[key], key).toBeDefined();
  });
});

describe('the section "Grenzen im Blick"', () => {
  it('is not there without monitors', () => {
    expect(show(null).container).toBeEmptyDOMElement();
    expect(show([]).container).toBeEmptyDOMElement();
  });

  it('puts exceeded and tolerance first, then near, then ok and info', () => {
    const order = sortMonitors([
      monitor({ key: 'a', state: 'info' }),
      monitor({ key: 'b', state: 'ok' }),
      monitor({ key: 'c', state: 'near' }),
      monitor({ key: 'd', state: 'tolerance' }),
      monitor({ key: 'e', state: 'exceeded' }),
    ]).map((entry) => entry.key);
    expect(order).toEqual(['d', 'e', 'c', 'a', 'b']);
  });

  it('shows the state in words, the figure, the distance, a meter capped at 100 %, one sentence and the sources', () => {
    show([monitor()]);
    const card = screen.getByTestId('monitor-AT:small_business_turnover');
    expect(within(card).getByRole('heading', { level: 3, name: 'Kleinunternehmergrenze' })).toBeInTheDocument();
    expect(within(card).getByText('Unauffällig')).toBeInTheDocument();
    expect(within(card).getByText(/Stand 20\.000,00\s€ von 55\.000,00\s€/u)).toBeInTheDocument();
    expect(within(card).getByText(/noch 35\.000,00\s€ bis zur Grenze/u)).toBeInTheDocument();
    expect(within(card).getByRole('meter')).toHaveAttribute('aria-valuenow', '36');
    expect(within(card).getByText(/Ihr Bruttoumsatz in diesem Jahr beträgt 20\.000,00\s€/u)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: '§ 6 Abs 1 Z 27 UStG' })).toHaveAttribute('href', 'https://www.ris.bka.gv.at/x');
    expect(screen.getByText(/keine Feststellung/u)).toBeInTheDocument();
  });

  it('says each state in its own words and caps the meter above the limit', () => {
    const words: Array<[Monitor['state'], string]> = [
      ['ok', 'Unauffällig'],
      ['near', 'Nahe an der Grenze'],
      ['tolerance', 'Über der Grenze, in der Toleranz'],
      ['exceeded', 'Grenze überschritten'],
      ['info', 'Zur Information'],
    ];
    show(words.map(([state], index) => monitor({ key: `m${index}`, state, amount: 6_000_000, distance: -500_000, ...(state === 'ok' || state === 'near' ? { amount: 5_400_000, distance: 100_000 } : {}) })));
    for (const [index, [, text]] of words.entries()) {
      const card = screen.getByTestId(`monitor-m${index}`);
      expect(within(card).getByText(text)).toBeInTheDocument();
      expect(within(card).getByRole('meter')).toHaveAttribute('aria-valuenow', ['ok', 'near'].includes(words[index]?.[0] ?? '') ? '98' : '100');
    }
  });

  it('shows neither distance nor meter for an ok monitor whose figure is over one of two limits', () => {
    show([monitor({ state: 'ok', amount: 5_600_000, distance: -100_000 })]);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.queryByText(/über der Grenze/u)).not.toBeInTheDocument();
  });

  it('shows no meter for an info monitor without a limit at stake', () => {
    show([monitor({ state: 'info', messageKey: 'AT:vat_return_period.small_business', facts: [{ key: 'previous_year_net', value: 100_000 }] })]);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.getByText(/Kleinunternehmer geben Sie eine Umsatzsteuervoranmeldung/u)).toBeInTheDocument();
  });

  it('names the consequence with its date and says where the tax profile stands', () => {
    show([
      monitor({
        state: 'exceeded',
        messageKey: 'AT:small_business.previous_year_exceeded',
        facts: [{ key: 'previous_year_amount', value: 5_600_000 }],
        consequence: { key: 'AT:small_business.taxable_from_year_start', from: '2027-01-01' },
      }),
    ]);
    const consequence = screen.getByTestId('monitor-consequence');
    expect(within(consequence).getByText('Was das bedeutet')).toBeInTheDocument();
    expect(within(consequence).getByText(/ab 1\. J[aä]nner 2027 umsatzsteuerpflichtig/u)).toBeInTheDocument();
    expect(screen.getByText(/Wo Ihr Steuerprofil steht/u)).toBeInTheDocument();
  });

  it('says the month of a crossing as "März 2026"', () => {
    show([
      monitor({
        state: 'tolerance',
        messageKey: 'AT:small_business.tolerance',
        facts: [
          { key: 'current_year_amount', value: 5_700_000 },
          { key: 'tolerance_limit', value: 6_050_000 },
          { key: 'limit_crossed_in_month', value: '2026-03' },
        ],
        consequence: { key: 'AT:small_business.taxable_next_year', from: '2027-01-01' },
      }),
    ]);
    expect(screen.getByText(/überschritten im März 2026/u)).toBeInTheDocument();
  });

  it('keeps the unknowns collapsed and lists them in plain sentences', () => {
    show([monitor({ unknowns: ['foreign_currency_documents', 'other_activities_of_the_person'] })]);
    const summary = screen.getByText('Was diese Zahl nicht weiß und woher die Grenze kommt');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('Rechnungen und Belege in fremder Währung sind nicht eingerechnet.')).toBeInTheDocument();
    expect(screen.getByText(/Umsätze aus anderen Tätigkeiten/u)).toBeInTheDocument();
  });

  it('keeps the sources inside the collapsed disclosure, also when the figure has no unknowns', () => {
    show([monitor({ unknowns: [] })]);
    const details = screen.getByText('Was diese Zahl nicht weiß und woher die Grenze kommt').closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(within(details as HTMLElement).getByRole('link', { name: '§ 6 Abs 1 Z 27 UStG' })).toBeInTheDocument();
  });

  it('falls back to the label and the figures for a key it has no words for, never a raw key', () => {
    const { container } = show([monitor({ messageKey: 'XX:new.thing', unknowns: ['brand_new_code'], consequence: { key: 'XX:new.consequence', from: '2027-01-01' } })]);
    expect(screen.getByRole('heading', { level: 3, name: 'Kleinunternehmergrenze' })).toBeInTheDocument();
    expect(screen.getByText(/Stand 20\.000,00\s€ von 55\.000,00\s€/u)).toBeInTheDocument();
    expect(screen.getByText(/noch keinen erklärenden Text/u)).toBeInTheDocument();
    expect(screen.getByText(/^Ab 1\. J[aä]nner 2027\.$/u)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/XX:|brand_new_code/u);
  });

  it('speaks English', () => {
    show([monitor({ state: 'near' })], 'en');
    expect(screen.getByRole('heading', { level: 2, name: 'Limits to watch' })).toBeInTheDocument();
    expect(screen.getByText('Close to the limit')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Small-business limit' })).toBeInTheDocument();
  });
});
