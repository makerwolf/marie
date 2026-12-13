/**
 * HTML to MARIE's rich-text structure (ADR-0054 section 9), for the sevdesk import and for text pasted from another program. A small tolerant reader: no DOM,
 * no regular expression that backtracks on its input, one pass over the string. It builds the structure directly, so nothing of the HTML survives as markup:
 * what the structure does not know (links, images, tables, fonts, scripts, unknown tags) is dropped, and `dropped` names the kinds, each once.
 *
 * Mapping: `b`/`strong`, `i`/`em`, `u`/`ins` and the same in `style` (`font-weight`, `font-style`, `text-decoration`); `p`, `div`, `blockquote`, `pre` and the
 * like start a paragraph, `br` is a soft line break, `h1` to `h6` are bold paragraphs; `ul`/`ol`/`li` are lists (a nested list is flattened into the list it
 * stands in); a font size (`style="font-size"`, `<font size>`, `<small>`, `<big>`) falls to the nearest of small, normal and large; a colour (`style="color"`,
 * `<font color>`) becomes `#rrggbb`; a link becomes its text; an image is dropped; a table becomes one paragraph per cell. White space collapses as in HTML.
 *
 * Size thresholds (CSS pixels, 1 pt = 4/3 px, 1 em = 16 px): below 13 px is small, 18 px and above is large, between is normal. `<font size>` 1 and 2 are
 * small, 3 normal, 4 to 7 large (`+n` and `-n` are relative to 3). Keywords: xx-small to small and smaller are small, medium is normal, large to xxx-large
 * and larger are large.
 */
import { RICH_TEXT_MAX_BLOCKS, RICH_TEXT_MAX_BYTES, RICH_TEXT_MAX_CHARS, blocksOf, normalizeRichText, richTextFromPlain, richTextToPlain, type Block, type ListItem, type RichText, type Run } from './richtext.js';

export interface RichTextFromHtml {
  readonly text: RichText;
  /** The kinds of things that were lost, each once: `link`, `image`, `table`, `font`, `strikethrough`, `unknown:<tag>`, `nesting`, `marks`. */
  readonly dropped: readonly string[];
  /** The text was longer than the limits of the structure and was cut. */
  readonly truncated: boolean;
}

interface Marks {
  readonly bold?: true;
  readonly italic?: true;
  readonly underline?: true;
  readonly size?: 'small' | 'large';
  readonly color?: string;
}

interface Frame {
  readonly tag: string;
  readonly marks: Marks;
}

const MAX_DEPTH = 100;
const MAX_STYLE = 2000;
const MAX_TAG_NAME = 32;

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr', 'area', 'base', 'col', 'embed', 'source', 'track', 'param']);
/** Content that is not text of the document at all. */
const REMOVED = new Set(['script', 'style', 'title', 'template']);
const BLOCK = new Set(['p', 'div', 'blockquote', 'pre', 'section', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'figure', 'figcaption', 'address', 'center', 'dl', 'dt', 'dd', 'details', 'summary', 'hr', 'fieldset', 'form']);
const HEADING = /^h[1-6]$/;
const TABLE = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup']);
const KNOWN_INLINE = new Set(['html', 'head', 'body', 'span', 'abbr', 'acronym', 'sub', 'sup', 'mark', 'code', 'kbd', 'samp', 'var', 'q', 'label', 'tt', 'cite', 'dfn', 'time', 'data', 'bdi', 'bdo', 'ruby', 'rt', 'rp', 'wbr', 'small', 'big', 'font', 'b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'a', 'ul', 'ol', 'li', 'img', 'br']);

const NAMED_COLORS: Readonly<Record<string, string>> = {
  black: '#000000', silver: '#c0c0c0', gray: '#808080', grey: '#808080', white: '#ffffff', maroon: '#800000', red: '#ff0000', purple: '#800080', fuchsia: '#ff00ff', magenta: '#ff00ff',
  green: '#008000', lime: '#00ff00', olive: '#808000', yellow: '#ffff00', navy: '#000080', blue: '#0000ff', teal: '#008080', aqua: '#00ffff', cyan: '#00ffff', orange: '#ffa500',
  brown: '#a52a2a', pink: '#ffc0cb', gold: '#ffd700', darkred: '#8b0000', darkgreen: '#006400', darkblue: '#00008b', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
};

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  euro: '€', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·', hellip: '…', ndash: '–', mdash: '—', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  sect: '§', deg: '°', times: '×', divide: '÷', plusmn: '±', micro: 'µ', para: '¶', pound: '£', yen: '¥', cent: '¢', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', ccedil: 'ç', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', acirc: 'â', ecirc: 'ê', ocirc: 'ô', ucirc: 'û',
};

const ENTITY_PATTERN = /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,9});/g;

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY_PATTERN, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    const found = ENTITIES[body];
    return found === undefined ? whole : found;
  });
}

/** The characters that never belong into a text: controls but tab, line feed and carriage return. */
// eslint-disable-next-line no-control-regex
const CONTROLS = new RegExp('[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200b-\\u200d\\u2028\\u2029\\u2060\\ufeff]', 'g');

function colorOf(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
  if (hex !== undefined) {
    if (hex.length === 3 || hex.length === 4) return `#${[...hex.slice(0, 3)].map((digit) => digit + digit).join('')}`;
    if (hex.length === 6 || hex.length === 8) return `#${hex.slice(0, 6)}`;
    return undefined;
  }
  const rgb = /^rgba?\(\s*(-?[0-9.]{1,7}%?)[\s,]+(-?[0-9.]{1,7}%?)[\s,]+(-?[0-9.]{1,7}%?)(?:[\s,/]+[0-9.]{1,7}%?)?\s*\)$/.exec(text);
  if (rgb !== null) {
    const parts = [rgb[1], rgb[2], rgb[3]].map((part) => {
      const raw = part as string;
      const number = parseFloat(raw);
      if (!Number.isFinite(number)) return null;
      const value255 = raw.endsWith('%') ? (number * 255) / 100 : number;
      return Math.min(255, Math.max(0, Math.round(value255)));
    });
    if (parts.some((part) => part === null)) return undefined;
    return `#${parts.map((part) => (part as number).toString(16).padStart(2, '0')).join('')}`;
  }
  if (/^[a-z]{3,12}$/.test(text)) return NAMED_COLORS[text];
  if (/^[0-9a-f]{6}$/.test(text)) return `#${text}`; // `<font color="ff0000">` is read by browsers as a colour
  return undefined;
}

/** `'small'`, `'large'`, `'normal'` (clears the size) or `undefined` (not understood: no change). */
function sizeOfCss(value: string): 'small' | 'large' | 'normal' | undefined {
  const text = value.trim().toLowerCase();
  switch (text) {
    case 'xx-small':
    case 'x-small':
    case 'small':
    case 'smaller':
      return 'small';
    case 'medium':
      return 'normal';
    case 'large':
    case 'x-large':
    case 'xx-large':
    case 'xxx-large':
    case 'larger':
      return 'large';
    default:
  }
  const match = /^([0-9]{0,6}\.?[0-9]{1,6})\s*(px|pt|em|rem|%)$/.exec(text);
  if (match === null) return undefined;
  const number = parseFloat(match[1] as string);
  const px = match[2] === 'px' ? number : match[2] === 'pt' ? (number * 4) / 3 : match[2] === '%' ? (number * 16) / 100 : number * 16;
  if (!Number.isFinite(px) || px <= 0) return undefined;
  return px < 13 ? 'small' : px >= 18 ? 'large' : 'normal';
}

function sizeOfFontAttribute(value: string): 'small' | 'large' | 'normal' | undefined {
  const match = /^\s*([+-]?)([0-9]{1,2})\s*$/.exec(value);
  if (match === null) return undefined;
  const n = match[1] === '' ? Number(match[2]) : 3 + (match[1] === '-' ? -1 : 1) * Number(match[2]);
  return n <= 2 ? 'small' : n === 3 ? 'normal' : 'large';
}

function withSize(marks: Marks, size: 'small' | 'large' | 'normal' | undefined): Marks {
  if (size === undefined) return marks;
  const { size: _old, ...rest } = marks;
  return size === 'normal' ? rest : { ...rest, size };
}

interface Attribute {
  readonly name: string;
  readonly value: string;
}

/** Parses attributes from `source[from..]` up to the closing `>`; `end` is the index after it (-1 when the input ends first). One pass. */
function readTag(source: string, from: number): { readonly attributes: Attribute[]; readonly end: number; readonly selfClosing: boolean } {
  const attributes: Attribute[] = [];
  let i = from;
  const n = source.length;
  let selfClosing = false;
  while (i < n) {
    const char = source.charCodeAt(i);
    if (char === 0x3e) return { attributes, end: i + 1, selfClosing };
    if (char <= 0x20 || char === 0x2f) {
      selfClosing = char === 0x2f;
      i += 1;
      continue;
    }
    selfClosing = false;
    let nameEnd = i;
    while (nameEnd < n) {
      const c = source.charCodeAt(nameEnd);
      if (c <= 0x20 || c === 0x3d || c === 0x3e || c === 0x2f) break;
      nameEnd += 1;
    }
    if (nameEnd === i) {
      i += 1; // a stray `=`
      continue;
    }
    const name = source.slice(i, nameEnd).toLowerCase();
    i = nameEnd;
    while (i < n && source.charCodeAt(i) <= 0x20) i += 1;
    let value = '';
    if (source.charCodeAt(i) === 0x3d) {
      i += 1;
      while (i < n && source.charCodeAt(i) <= 0x20) i += 1;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, i + 1);
        if (close === -1) return { attributes, end: -1, selfClosing };
        value = source.slice(i + 1, close);
        i = close + 1;
      } else {
        let valueEnd = i;
        while (valueEnd < n && source.charCodeAt(valueEnd) > 0x20 && source.charCodeAt(valueEnd) !== 0x3e) valueEnd += 1;
        value = source.slice(i, valueEnd);
        i = valueEnd;
      }
    }
    if (attributes.length < 32) attributes.push({ name, value: decodeEntities(value).slice(0, MAX_STYLE) });
  }
  return { attributes, end: -1, selfClosing };
}

class Builder {
  readonly dropped = new Set<string>();
  truncated = false;
  stopped = false;
  private readonly blocks: Block[] = [];
  private runs: Run[] = [];
  private items: ListItem[] | null = null;
  private listType: 'bulletList' | 'numberedList' = 'bulletList';
  private listDepth = 0;
  private itemOpen = false;
  private pendingBreak = false;
  private total = 0;
  private blockCount = 0;
  private readonly stack: Frame[] = [];

  constructor(private readonly maxChars: number, private readonly maxBlocks: number) {}

  get marks(): Marks {
    return this.stack[this.stack.length - 1]?.marks ?? {};
  }

  get depth(): number {
    return this.stack.length;
  }

  drop(kind: string): void {
    if (this.dropped.size < 64) this.dropped.add(kind);
  }

  push(frame: Frame): void {
    this.stack.push(frame);
  }

  /** `</tag>`: closes the nearest open element of that name and what was opened inside it; an end tag without a start tag changes nothing. */
  close(tag: string): void {
    for (let i = this.stack.length - 1; i >= 0; i -= 1) {
      if (this.stack[i]?.tag === tag) {
        this.stack.length = i;
        return;
      }
    }
  }

  private lastChar(): string {
    const last = this.runs[this.runs.length - 1];
    return last === undefined ? '' : last.text.charAt(last.text.length - 1);
  }

  private trimEnd(): void {
    while (this.runs.length > 0) {
      const last = this.runs[this.runs.length - 1] as Run;
      const trimmed = last.text.replace(/[ \n]+$/, '');
      if (trimmed === '') {
        this.runs.pop();
        continue;
      }
      if (trimmed !== last.text) this.runs[this.runs.length - 1] = { ...last, text: trimmed };
      return;
    }
  }

  private take(count: number): void {
    this.total += count;
    if (this.total > this.maxChars) {
      this.truncated = true;
      this.stopped = true;
    }
  }

  /** Text of the document, white space as in HTML. */
  text(raw: string): void {
    if (this.stopped) return;
    const collapsed = decodeEntities(raw).replace(CONTROLS, '').replace(/[ \t\r\n\f]+/g, ' ');
    if (collapsed === '') return;
    let value = collapsed;
    const atStart = this.pendingBreak || this.runs.length === 0 || this.lastChar() === ' ' || this.lastChar() === '\n';
    if (atStart && value.startsWith(' ')) value = value.slice(1);
    if (value === '') return;
    if (this.listDepth > 0 && !this.itemOpen) this.itemOpen = true;
    if (this.pendingBreak) {
      this.pendingBreak = false;
      if (this.runs.length > 0) this.runs.push({ text: '\n' });
    }
    const marks = this.marks;
    this.runs.push({ text: value, ...marks });
    this.take(value.length);
  }

  lineBreak(): void {
    if (this.stopped) return;
    if (this.runs.length === 0) return;
    const last = this.runs[this.runs.length - 1] as Run;
    const spaced = last.text.replace(/ +$/, '');
    if (spaced === '') this.runs.pop();
    else if (spaced !== last.text) this.runs[this.runs.length - 1] = { ...last, text: spaced };
    if (this.runs.length === 0) return;
    // at most one blank line in a row
    const tail = this.runs
      .slice(-2)
      .map((run) => run.text)
      .join('');
    if (tail.endsWith('\n\n')) return;
    this.runs.push({ text: '\n' });
    this.take(1);
  }

  private flushRuns(): Run[] {
    this.trimEnd();
    const runs = this.runs;
    this.runs = [];
    return runs;
  }

  private count(): void {
    this.blockCount += 1;
    if (this.blockCount > this.maxBlocks) {
      this.truncated = true;
      this.stopped = true;
    }
  }

  private flushItem(): void {
    const runs = this.flushRuns();
    this.pendingBreak = false;
    if (runs.length === 0) return;
    if (this.items === null) this.items = [];
    this.items.push({ runs });
    this.count();
  }

  private closeList(): void {
    if (this.items !== null && this.items.length > 0) this.blocks.push({ type: this.listType, items: this.items });
    this.items = null;
  }

  /** A block boundary (`p`, `div`, a table cell, ...): ends the paragraph; inside a list entry it is a soft line break instead. */
  boundary(bold = false): void {
    if (this.listDepth > 0) {
      if (this.itemOpen && this.runs.length > 0) this.pendingBreak = true;
      return;
    }
    const runs = this.flushRuns();
    if (runs.length > 0) {
      this.blocks.push({ type: 'paragraph', runs: bold ? runs.map((run) => ({ ...run, bold: true as const })) : runs });
      this.count();
    }
  }

  startList(type: 'bulletList' | 'numberedList'): void {
    if (this.listDepth === 0) {
      this.boundary();
      this.listType = type;
      this.items = [];
    } else {
      this.flushItem();
    }
    this.listDepth += 1;
    this.itemOpen = false;
  }

  endList(): void {
    if (this.listDepth === 0) return;
    this.flushItem();
    this.itemOpen = false;
    this.listDepth -= 1;
    if (this.listDepth === 0) this.closeList();
  }

  startItem(): void {
    if (this.listDepth === 0) {
      this.boundary();
      return;
    }
    this.flushItem();
    this.itemOpen = true;
  }

  endItem(): void {
    if (this.listDepth === 0) return;
    this.flushItem();
    this.itemOpen = false;
  }

  /** The blocks so far, open list and paragraph included, closed. */
  finish(): Block[] {
    while (this.listDepth > 0) this.endList();
    this.boundary();
    return this.blocks;
  }
}

/** The marks an element adds to those of its parent. */
function marksOf(tag: string, attributes: readonly Attribute[], parent: Marks, builder: Builder): Marks {
  let marks: Marks = parent;
  switch (tag) {
    case 'b':
    case 'strong':
      marks = { ...marks, bold: true };
      break;
    case 'i':
    case 'em':
    case 'cite':
    case 'dfn':
      marks = { ...marks, italic: true };
      break;
    case 'u':
    case 'ins':
      marks = { ...marks, underline: true };
      break;
    case 's':
    case 'strike':
    case 'del':
      builder.drop('strikethrough');
      break;
    case 'small':
      marks = withSize(marks, 'small');
      break;
    case 'big':
      marks = withSize(marks, 'large');
      break;
    case 'font':
      for (const attribute of attributes) {
        if (attribute.name === 'size') marks = withSize(marks, sizeOfFontAttribute(attribute.value));
        else if (attribute.name === 'color') {
          const color = colorOf(attribute.value);
          if (color !== undefined) marks = { ...marks, color };
        } else if (attribute.name === 'face') builder.drop('font');
      }
      break;
    default:
  }
  if (HEADING.test(tag)) marks = { ...marks, bold: true };
  const style = attributes.find((attribute) => attribute.name === 'style')?.value;
  if (style !== undefined && style !== '') marks = styleMarks(style, marks, builder);
  return marks;
}

function styleMarks(style: string, start: Marks, builder: Builder): Marks {
  let marks = start;
  for (const declaration of style.slice(0, MAX_STYLE).split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration
      .slice(colon + 1)
      .replace(/!important/gi, '')
      .trim()
      .toLowerCase();
    if (property === 'font-size') marks = withSize(marks, sizeOfCss(value));
    else if (property === 'color') {
      const color = colorOf(value);
      if (color !== undefined) marks = { ...marks, color };
    } else if (property === 'font-weight') {
      const weight = /^[0-9]{3}$/.test(value) ? Number(value) : value === 'bold' || value === 'bolder' ? 700 : value === 'normal' || value === 'lighter' ? 400 : null;
      if (weight !== null) {
        const { bold: _bold, ...rest } = marks;
        marks = weight >= 600 ? { ...rest, bold: true } : rest;
      }
    } else if (property === 'font-style') {
      const { italic: _italic, ...rest } = marks;
      if (value === 'italic' || value === 'oblique') marks = { ...rest, italic: true };
      else if (value === 'normal') marks = rest;
    } else if (property === 'text-decoration' || property === 'text-decoration-line') {
      if (value.includes('line-through')) builder.drop('strikethrough');
      const { underline: _underline, ...rest } = marks;
      if (value.includes('underline')) marks = { ...rest, underline: true };
      else if (value.includes('none')) marks = rest;
    } else if (property === 'font-family') builder.drop('font');
  }
  return marks;
}

const TAG_PATTERN = /<\/?[a-zA-Z!?]/;

/** Cuts the text to the limits of the structure (by default 4000 characters, 200 blocks and list entries) and normalises it; `cut` says whether anything was cut. */
export function clipRichText(text: RichText, maxChars: number = RICH_TEXT_MAX_CHARS, maxBlocks: number = RICH_TEXT_MAX_BLOCKS): { readonly text: RichText; readonly cut: boolean } {
  return clip(text, maxChars, maxBlocks);
}

function clip(text: RichText, maxChars: number, maxBlocks: number): { readonly text: RichText; readonly cut: boolean } {
  let cut = false;
  let chars = 0;
  let blocks = 0;
  const takeRuns = (runs: readonly Run[]): Run[] => {
    const kept: Run[] = [];
    for (const run of runs) {
      if (chars >= maxChars) {
        cut = true;
        break;
      }
      let value = run.text;
      if (chars + value.length > maxChars) {
        let end = maxChars - chars;
        const code = value.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end -= 1; // never half of a surrogate pair
        value = value.slice(0, end);
        cut = true;
      }
      chars += value.length;
      kept.push({ ...run, text: value });
    }
    return kept;
  };
  const out: Block[] = [];
  for (const block of text.blocks) {
    if (blocks >= maxBlocks || chars >= maxChars) {
      cut = true;
      break;
    }
    if (block.type === 'paragraph') {
      blocks += 1;
      out.push({ type: 'paragraph', runs: takeRuns(block.runs) });
    } else {
      const items: ListItem[] = [];
      for (const item of block.items) {
        if (blocks >= maxBlocks || chars >= maxChars) {
          cut = true;
          break;
        }
        blocks += 1;
        items.push({ runs: takeRuns(item.runs) });
      }
      out.push({ type: block.type, items });
    }
  }
  return { text: normalizeRichText({ blocks: out }), cut };
}

/**
 * HTML as a rich text. A string without any tag is plain text (`richTextFromPlain`, entities are not read). The result is normalised and cut at the limits of
 * the structure (4000 characters, 200 blocks and list entries, 32 KB: `truncated` says so; above 32 KB the marks go first and `marks` is added to `dropped`).
 */
export function richTextFromHtml(html: string): RichTextFromHtml {
  if (!TAG_PATTERN.test(html)) {
    const clipped = clip(richTextFromPlain(html), RICH_TEXT_MAX_CHARS, RICH_TEXT_MAX_BLOCKS);
    return { text: clipped.text, dropped: [], truncated: clipped.cut };
  }
  const builder = new Builder(RICH_TEXT_MAX_CHARS, RICH_TEXT_MAX_BLOCKS);
  const source = html;
  const lower = source.toLowerCase();
  const n = source.length;
  let i = 0;
  while (i < n && !builder.stopped) {
    const open = source.indexOf('<', i);
    if (open === -1) {
      builder.text(source.slice(i));
      break;
    }
    if (open > i) builder.text(source.slice(i, open));
    const next = source.charCodeAt(open + 1);
    // a comment swallows everything up to its end (the rest of the input if it has none)
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    // `<!doctype>`, `<?xml ?>`, `<![CDATA[`: up to the next `>`
    if (next === 0x21 || next === 0x3f) {
      const end = source.indexOf('>', open + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    const closing = next === 0x2f;
    const nameStart = open + (closing ? 2 : 1);
    let nameEnd = nameStart;
    while (nameEnd < n && nameEnd - nameStart <= MAX_TAG_NAME && /[a-zA-Z0-9:_-]/.test(source.charAt(nameEnd))) nameEnd += 1;
    if (nameEnd === nameStart) {
      // `<` followed by something that is no tag name: a character of the text
      builder.text('<');
      i = open + 1;
      continue;
    }
    const tag = lower.slice(nameStart, nameEnd);
    const { attributes, end, selfClosing } = readTag(source, nameEnd);
    if (end === -1) break; // the input ends inside the tag
    i = end;
    if (closing) {
      closeTag(builder, tag);
      continue;
    }
    if (REMOVED.has(tag)) {
      if (selfClosing) continue;
      const close = lower.indexOf(`</${tag}`, i);
      if (close === -1) break;
      const closeEnd = source.indexOf('>', close);
      i = closeEnd === -1 ? n : closeEnd + 1;
      continue;
    }
    openTag(builder, tag, attributes, selfClosing);
  }
  const blocks = builder.finish();
  const clipped = clip({ blocks }, RICH_TEXT_MAX_CHARS, RICH_TEXT_MAX_BLOCKS);
  let text = clipped.text;
  const dropped = [...builder.dropped];
  if (JSON.stringify(text).length > RICH_TEXT_MAX_BYTES) {
    text = normalizeRichText({
      blocks: text.blocks.map((block): Block => (block.type === 'paragraph' ? { type: 'paragraph', runs: [{ text: block.runs.map((run) => run.text).join('') }] } : { type: block.type, items: block.items.map((item) => ({ runs: [{ text: item.runs.map((run) => run.text).join('') }] })) })),
    });
    dropped.push('marks');
  }
  // `blocksOf` keeps the limit of blocks honest after normalising
  const final = blocksOf(text).length > RICH_TEXT_MAX_BLOCKS ? clip(text, RICH_TEXT_MAX_CHARS, RICH_TEXT_MAX_BLOCKS).text : text;
  return { text: final, dropped, truncated: builder.truncated || clipped.cut };
}

function openTag(builder: Builder, tag: string, attributes: readonly Attribute[], selfClosing: boolean): void {
  switch (tag) {
    case 'br':
      builder.lineBreak();
      return;
    case 'img':
      builder.drop('image');
      return;
    case 'ul':
    case 'ol':
      if (builder.depth < MAX_DEPTH) builder.push({ tag, marks: marksOf(tag, attributes, builder.marks, builder) });
      builder.startList(tag === 'ul' ? 'bulletList' : 'numberedList');
      return;
    case 'li':
      builder.startItem();
      if (builder.depth < MAX_DEPTH) builder.push({ tag, marks: marksOf(tag, attributes, builder.marks, builder) });
      return;
    default:
  }
  if (VOID.has(tag)) {
    if (tag === 'hr') builder.boundary();
    return;
  }
  if (tag === 'a') {
    if (attributes.some((attribute) => attribute.name === 'href' && attribute.value.trim() !== '')) builder.drop('link');
  } else if (TABLE.has(tag)) {
    builder.drop('table');
    builder.boundary();
  } else if (BLOCK.has(tag) || HEADING.test(tag)) {
    builder.boundary();
  } else if (!KNOWN_INLINE.has(tag)) {
    builder.drop(`unknown:${tag}`);
  }
  if (selfClosing) return;
  if (builder.depth >= MAX_DEPTH) {
    builder.drop('nesting');
    return;
  }
  builder.push({ tag, marks: marksOf(tag, attributes, builder.marks, builder) });
}

function closeTag(builder: Builder, tag: string): void {
  if (tag === 'ul' || tag === 'ol') {
    builder.close(tag);
    builder.endList();
    return;
  }
  if (tag === 'li') {
    builder.close(tag);
    builder.endItem();
    return;
  }
  if (VOID.has(tag)) {
    if (tag === 'br') builder.lineBreak(); // `</br>` is read as `<br>` by browsers
    return;
  }
  if (HEADING.test(tag)) {
    // the paragraph of a heading is bold as a whole: its runs carry the mark already (the frame), the boundary ends it
    builder.close(tag);
    builder.boundary();
    return;
  }
  if (BLOCK.has(tag) || TABLE.has(tag)) builder.boundary();
  builder.close(tag);
}

/** The text of HTML without any formatting: a paragraph or list entry per line (for a name that holds tags). */
export function plainTextFromHtml(html: string): string {
  return richTextToPlain(richTextFromHtml(html).text);
}
