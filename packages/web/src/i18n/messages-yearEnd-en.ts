/** The page "Year-end" (ADR-0051, slice 1: the report E 1a). English. */
import type { yearEndDe } from './messages-yearEnd-de';

export const yearEndEn: Record<keyof typeof yearEndDe, string> = {
  'nav.yearEnd': 'Year-end',
  'yearEnd.title': 'Profit calculation E 1a {year}',
  'yearEnd.title.noForm': 'Income and expenses {year}',
  'yearEnd.lead': 'The figures for your tax return, as you type them into FinanzOnline. The day of payment counts.',
  'yearEnd.tabs.label': 'Parts of the year-end',
  'yearEnd.tabs.report': 'Report E 1a',
  'yearEnd.year': 'Year',
  'yearEnd.year.prev': 'Previous year',
  'yearEnd.year.next': 'Next year',
  'yearEnd.loading': 'The report is being prepared …',
  'yearEnd.empty': 'There are no bookings on income or expense accounts for {year}.',

  'yearEnd.export.label': 'Download the report {year}',
  'yearEnd.export.pdf': 'PDF',
  'yearEnd.export.csv': 'CSV',
  'yearEnd.export.note': 'The file is for typing the figures in. MARIE transmits nothing to the tax office.',

  'yearEnd.note.figures_for_typing': 'These figures are for typing into FinanzOnline. MARIE transmits nothing to the tax office.',
  'yearEnd.note.form_assumed':
    'The form E 1a {version} is not published yet. MARIE assumes the lines of {assumedFrom}. Compare the lines with the form once it appears.',
  'yearEnd.note.no_form_for_year': 'MARIE does not know a form E 1a for {year}. All accounts are therefore under "Not in any line", and the amounts show the profit only.',
  'yearEnd.note.previous_year_without_form': 'MARIE does not know a form E 1a for the previous year. The column "Previous year" can therefore be incomplete.',
  'yearEnd.note.planned_depreciation':
    'The planned depreciation of {amount} ({count, plural, one {# asset} other {# assets}}) is not posted yet and is not in these figures. Post it in the asset register.',
  'yearEnd.note.planned_depreciation.link': 'Open the asset register {year}',
  'yearEnd.note.gross_method':
    'You count VAT inside income and expenses (gross method). The amounts therefore stand without VAT; the VAT appears in lines of its own.',
  'yearEnd.note.non_deductible_input_tax_in_line': 'Input tax that you may not deduct stays in the line of the expense it belongs to.',
  'yearEnd.note.non_deductible_without_correction_line':
    'This form has no correction line for an expense that is only partly deductible. The part that is not deductible is not taken out.',
  'yearEnd.note.unassigned_accounts':
    'Some accounts are in no line. They count in the profit; assign them to a category below so that they stand in the right line.',

  'yearEnd.col.line': 'Line',
  'yearEnd.col.label': 'Description',
  'yearEnd.col.amount': 'Amount',
  'yearEnd.col.previous': 'Previous year',
  'yearEnd.col.difference': 'Difference',
  'yearEnd.table.caption': '{section} {year}',
  'yearEnd.section.income': 'Income',
  'yearEnd.section.expense': 'Expenses',
  'yearEnd.section.result': 'Result',
  'yearEnd.section.correction': 'Corrections',
  'yearEnd.section.afterCorrections': 'Result after corrections',
  'yearEnd.total.income': 'Total income',
  'yearEnd.total.expenses': 'Total expenses',
  'yearEnd.total.result': 'Result (income minus expenses)',
  'yearEnd.total.corrections': 'Total corrections',
  'yearEnd.total.afterCorrections': 'Result after corrections',
  'yearEnd.line.mandatory': 'Mandatory: 0 when nothing applies.',

  'yearEnd.part.category': 'Account',
  'yearEnd.part.non_deductible_share': 'part that is not deductible',
  'yearEnd.part.vat_received': 'VAT received',
  'yearEnd.part.vat_paid': 'input tax paid',
  'yearEnd.part.tax_office_payment': 'payment to the tax office',
  'yearEnd.part.tax_office_credit': 'credit from the tax office',
  'yearEnd.account.countsAs': 'Counts as {category}',
  'yearEnd.account.takeBack': 'Take the assignment back',
  'yearEnd.account.takeBackFor': 'Take the assignment back: {name}',

  'yearEnd.lines.caption': 'Ledger lines of {name}',
  'yearEnd.lines.loading': 'The bookings are loading …',
  'yearEnd.lines.empty': 'No ledger lines.',
  'yearEnd.lines.more': 'Load more',
  'yearEnd.lines.count': '{shown} of {count} ledger lines',
  'yearEnd.lines.shareNote': 'The whole lines of the account are shown. The part that is not deductible is only a share of them.',
  'yearEnd.lines.receipt': 'Open receipt',
  'yearEnd.lines.invoice': 'Open invoice',
  'yearEnd.lines.entry': 'Open booking',

  'yearEnd.unassigned.title': 'Not in any line',
  'yearEnd.unassigned.lead':
    'These accounts have amounts but no line, because they do not come from the list of categories (made by you or taken over from a closed year). Their amounts count in the profit but stand in no line above.',
  'yearEnd.unassigned.caption': 'Accounts without a line {year}',
  'yearEnd.unassigned.kind.income': 'Income',
  'yearEnd.unassigned.kind.expense': 'Expense',
  'yearEnd.unassigned.imported': 'imported',
  'yearEnd.unassigned.archived': 'archived',
  'yearEnd.unassigned.countsAs': 'Counts as',
  'yearEnd.unassigned.choose': 'Please choose',
  'yearEnd.unassigned.usual': 'the usual choice',
  'yearEnd.unassigned.assign': 'Assign',
  'yearEnd.unassigned.assignFor': 'Assign: {name}',

  'yearEnd.notKept.title': 'Not kept in MARIE ({count})',
  'yearEnd.notKept.lead': 'MARIE has no figures for these lines. If they apply to you, enter them in the form yourself.',

  'yearEnd.allowance.title': 'Suggestion: basic allowance',
  'yearEnd.allowance.amount': 'Line {line}: {amount}',
  'yearEnd.allowance.note':
    'The basic allowance is granted once per person and year. MARIE knows only this one business and cannot know whether you already use it elsewhere. The amount is a suggestion and is not part of the result.',
  'yearEnd.allowance.none': 'MARIE suggests no basic allowance when the profit is 0 or less.',
};
