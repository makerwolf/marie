import type { notesDe } from './messages-notes-de';

export const notesEn: Record<keyof typeof notesDe, string> = {
  'note.title': 'Note',
  'note.add': 'Add note',
  'note.change': 'Change',
  'note.remove': 'Remove note',
  'note.hint': 'Visible in MARIE only, to everyone with access, your tax advisor too. Never printed on a document.',
  'note.updated': 'Last changed {date}',
  'note.newer': 'The newer note:',
  'note.removedMeanwhile': 'The note was removed meanwhile.',
  'note.replaceHint': 'If you save now, your text replaces the newer note.',
  'note.receipt': 'Note on the receipt',
  'note.receiptOf': 'Note on the receipt: {name}',
  'note.receipt.change': 'Change on the receipt',
  'note.receipt.open': 'Open the receipt',
  'note.mark': 'Note: {text}',
  'note.mark.receipt': 'Note on the receipt',
  'journal.search': 'Search bookings',
  'journal.search.placeholder': 'Text, number, amount, note',
  'members.activity.do.journal.set_note': 'Changed the note on a booking',
  'members.activity.do.receipt.set_note': 'Changed the note on a receipt',
  'members.activity.do.bank_transaction.set_note': 'Changed the note on a bank booking',
};
