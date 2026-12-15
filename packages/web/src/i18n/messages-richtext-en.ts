import type { richtextDe } from './messages-richtext-de';

/** English; typed against the German table. */
export const richtextEn: Record<keyof typeof richtextDe, string> = {
  'richtext.toolbar': 'Text formatting',
  'richtext.bold': 'Bold',
  'richtext.italic': 'Italic',
  'richtext.underline': 'Underline',
  'richtext.bulletList': 'Bulleted list',
  'richtext.numberedList': 'Numbered list',
  'richtext.size.small': 'Small',
  'richtext.size.normal': 'Normal size',
  'richtext.size.large': 'Large',
  'richtext.color': 'Text colour',
  'richtext.color.panel': 'Choose a text colour',
  'richtext.color.default': 'Default',
  'richtext.color.custom': 'Own colour',
  'richtext.color.layout': 'Colour of the layout',
  'richtext.color.gray': 'Dark grey',
  'richtext.color.red': 'Red',
  'richtext.color.orange': 'Orange',
  'richtext.color.green': 'Green',
  'richtext.color.blue': 'Blue',
  'richtext.color.violet': 'Violet',
  'richtext.color.lowContrast': 'This colour is hard to read on white paper (contrast {ratio} : 1, at least 4.5 : 1 is recommended). You can still use it.',
  'richtext.count': '{count} of {max} characters',
  'richtext.tooLong': 'The text is longer than {max} characters. Please shorten it.',
  'richtext.loading': 'The editor is loading …',
};
