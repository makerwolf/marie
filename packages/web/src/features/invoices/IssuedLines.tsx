import { useI18n } from '../../i18n';
import { LineText } from './LineText';
import type { Doc } from './model';
import { useUnitText } from './UnitField';

/**
 * The lines of an issued invoice or estimate with the three number columns the document prints (ADR-0050): quantity with its unit, unit price, total price, net or
 * gross as the document states its prices. The tax stands with the totals; only with several rates does each line name its own.
 */
export function IssuedLines({ doc }: { doc: Pick<Doc, 'lines' | 'priceMode' | 'currency'> }) {
  const { t, money, percentBp } = useI18n();
  const unitText = useUnitText();
  const gross = doc.priceMode === 'gross';
  const severalRates = new Set(doc.lines.map((line) => line.rateBp)).size > 1;
  return (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={t('invoice.lines')}>
      <table data-testid="issued-lines">
        <thead>
          <tr>
            <th scope="col">{t('invoice.view.pos')}</th>
            <th scope="col">{t('invoice.line.name')}</th>
            <th scope="col" className="num">{t('invoice.line.quantity')}</th>
            <th scope="col" className="num">{t(gross ? 'invoice.line.price.gross' : 'invoice.line.price.net')}</th>
            <th scope="col" className="num">{t(gross ? 'invoice.line.total.gross' : 'invoice.line.total.net')}</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((line) => (
            <tr key={line.position}>
              <td>{line.position}</td>
              <th scope="row">
                <LineText name={line.name} description={line.description} />
                {(line.discountBp !== null || line.discountAmount !== null) && (
                  <div className="muted">
                    {t('invoice.line.discount')} {line.discountBp !== null ? percentBp(line.discountBp) : money(line.discountAmount ?? 0, doc.currency)}
                  </div>
                )}
                {severalRates && <div className="muted">{t('invoice.totals.rateOnly', { rate: percentBp(line.rateBp) })}</div>}
              </th>
              <td className="num">{line.quantity} {unitText(line)}</td>
              <td className="num">{money(line.unitPrice, doc.currency)}</td>
              <td className="num">{money(gross ? line.gross : line.net, doc.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
