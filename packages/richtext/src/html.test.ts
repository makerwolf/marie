import { describe, expect, it } from 'vitest';
import { plainTextFromHtml, richTextFromHtml } from './html.js';
import { RICH_TEXT_MAX_BLOCKS, RICH_TEXT_MAX_CHARS, richTextFromPlain, richTextLength, blocksOf, type RichText } from './richtext.js';
import { richTextSchema } from './schema.js';

const para = (...runs: { text: string; bold?: true; italic?: true; underline?: true; size?: 'small' | 'large'; color?: string }[]) => ({ type: 'paragraph' as const, runs });
const from = (html: string) => richTextFromHtml(html);

describe('richTextFromHtml: plain text', () => {
  it('sends a string without a tag through the plain path', () => {
    expect(from('Zeile 1\nZeile 2 & mehr < 5').text).toEqual(richTextFromPlain('Zeile 1\nZeile 2 & mehr < 5'));
    expect(from('  ').text).toEqual({ blocks: [] });
    expect(from('Tom &amp; Jerry').text).toEqual(richTextFromPlain('Tom &amp; Jerry'));
    expect(from('Zeile').dropped).toEqual([]);
  });
});

describe('richTextFromHtml: marks', () => {
  it('reads bold, italic and underline from tags', () => {
    expect(from('<p>a <b>b</b> <strong>c</strong> <i>d</i> <em>e</em> <u>f</u></p>').text.blocks).toEqual([
      para({ text: 'a ' }, { text: 'b', bold: true }, { text: ' ' }, { text: 'c', bold: true }, { text: ' ' }, { text: 'd', italic: true }, { text: ' ' }, { text: 'e', italic: true }, { text: ' ' }, { text: 'f', underline: true }),
    ]);
  });

  it('reads marks from style, and a style can take them back', () => {
    const { text } = from('<span style="font-weight:700">a</span><span style="font-weight: normal"> b</span><span style="font-style: italic; text-decoration: underline">c</span><b style="font-weight:400">d</b>');
    expect(text.blocks).toEqual([para({ text: 'a', bold: true }, { text: ' b' }, { text: 'c', italic: true, underline: true }, { text: 'd' })]);
  });

  it('nests marks', () => {
    expect(from('<b>a<i>b</i>c</b>').text.blocks).toEqual([para({ text: 'a', bold: true }, { text: 'b', bold: true, italic: true }, { text: 'c', bold: true })]);
  });

  it('makes headings bold paragraphs', () => {
    expect(from('<h1>Titel</h1><p>Text</p>').text.blocks).toEqual([para({ text: 'Titel', bold: true }), para({ text: 'Text' })]);
  });
});

describe('richTextFromHtml: sizes', () => {
  const sizeOf = (html: string) => (from(html).text.blocks[0] as unknown as { runs: { size?: string }[] }).runs[0]?.size;
  it('maps font sizes at the thresholds 13 px and 18 px', () => {
    expect(sizeOf('<span style="font-size:12px">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:12.9px">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:13px">a</span>')).toBeUndefined();
    expect(sizeOf('<span style="font-size:14px">a</span>')).toBeUndefined();
    expect(sizeOf('<span style="font-size:17.9px">a</span>')).toBeUndefined();
    expect(sizeOf('<span style="font-size:18px">a</span>')).toBe('large');
    expect(sizeOf('<span style="font-size:9pt">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:10pt">a</span>')).toBeUndefined();
    expect(sizeOf('<span style="font-size:14pt">a</span>')).toBe('large');
    expect(sizeOf('<span style="font-size:0.75em">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:1.5em">a</span>')).toBe('large');
    expect(sizeOf('<span style="font-size:80%">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:150%">a</span>')).toBe('large');
  });

  it('maps keywords, font size, small and big', () => {
    expect(sizeOf('<span style="font-size:x-small">a</span>')).toBe('small');
    expect(sizeOf('<span style="font-size:medium">a</span>')).toBeUndefined();
    expect(sizeOf('<span style="font-size:xx-large">a</span>')).toBe('large');
    expect(sizeOf('<font size="1">a</font>')).toBe('small');
    expect(sizeOf('<font size="2">a</font>')).toBe('small');
    expect(sizeOf('<font size="3">a</font>')).toBeUndefined();
    expect(sizeOf('<font size="4">a</font>')).toBe('large');
    expect(sizeOf('<font size="+2">a</font>')).toBe('large');
    expect(sizeOf('<font size="-1">a</font>')).toBe('small');
    expect(sizeOf('<small>a</small>')).toBe('small');
    expect(sizeOf('<big>a</big>')).toBe('large');
  });

  it('lets an inner size win and normal clear the size; unreadable sizes change nothing', () => {
    expect(sizeOf('<big><span style="font-size:14px">a</span></big>')).toBeUndefined();
    expect(sizeOf('<big><span style="font-size:calc(1px + 2px)">a</span></big>')).toBe('large');
    expect(sizeOf('<span style="font-size:-5px">a</span>')).toBeUndefined();
  });
});

describe('richTextFromHtml: colours', () => {
  const colorOf = (html: string) => (from(html).text.blocks[0] as unknown as { runs: { color?: string }[] }).runs[0]?.color;
  it('reads hex, rgb and names', () => {
    expect(colorOf('<span style="color:#F00">a</span>')).toBe('#ff0000');
    expect(colorOf('<span style="color:#1A2b3C">a</span>')).toBe('#1a2b3c');
    expect(colorOf('<span style="color: rgb(255, 128, 0)">a</span>')).toBe('#ff8000');
    expect(colorOf('<span style="color: rgba(0,0,255,0.5)">a</span>')).toBe('#0000ff');
    expect(colorOf('<span style="color: rgb(100%, 0%, 0%)">a</span>')).toBe('#ff0000');
    expect(colorOf('<span style="color: rgb(300, -5, 0)">a</span>')).toBe('#ff0000');
    expect(colorOf('<span style="color:Red">a</span>')).toBe('#ff0000');
    expect(colorOf('<font color="#00ff00">a</font>')).toBe('#00ff00');
    expect(colorOf('<font color="blue">a</font>')).toBe('#0000ff');
    expect(colorOf('<span style="color:#ff000080">a</span>')).toBe('#ff0000');
  });

  it('ignores what is no colour', () => {
    expect(colorOf('<span style="color:inherit">a</span>')).toBeUndefined();
    expect(colorOf('<span style="color:#12">a</span>')).toBeUndefined();
    expect(colorOf('<span style="color:notacolour">a</span>')).toBeUndefined();
    expect(colorOf('<span style="color:rgb(1,2)">a</span>')).toBeUndefined();
    expect(colorOf('<span style="color:var(--x)">a</span>')).toBeUndefined();
  });

  it('produces runs the schema accepts', () => {
    expect(richTextSchema.safeParse(from('<p style="color:RGB(1,2,3)"><b>x</b></p>').text).success).toBe(true);
  });
});

describe('richTextFromHtml: blocks and lists', () => {
  it('makes paragraphs of p, div and a line break of br', () => {
    expect(from('<p>a</p><div>b<br>c</div>text').text.blocks).toEqual([para({ text: 'a' }), para({ text: 'b\nc' }), para({ text: 'text' })]);
    expect(from('a<br/>b<br />c').text.blocks).toEqual([para({ text: 'a\nb\nc' })]);
    expect(from('<br><br>a<br><br><br><br>b<br>').text.blocks).toEqual([para({ text: 'a\n\nb' })]);
  });

  it('reads bulleted and numbered lists', () => {
    expect(from('<p>Intro</p><ul><li>eins</li><li><b>zwei</b></li></ul><ol><li>a</li><li>b</li></ol>').text.blocks).toEqual([
      para({ text: 'Intro' }),
      { type: 'bulletList', items: [{ runs: [{ text: 'eins' }] }, { runs: [{ text: 'zwei', bold: true }] }] },
      { type: 'numberedList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'b' }] }] },
    ]);
  });

  it('flattens a nested list into the list it stands in', () => {
    expect(from('<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>').text.blocks).toEqual([
      { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'a1' }] }, { runs: [{ text: 'a2' }] }, { runs: [{ text: 'b' }] }] },
    ]);
    expect(from('<ol><li>a<ul><li>x</li></ul></li></ol>').text.blocks).toEqual([{ type: 'numberedList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'x' }] }] }]);
  });

  it('keeps paragraphs of one list entry in one entry, and takes text outside li as an entry', () => {
    expect(from('<ul><li><p>a</p><p>b</p></li></ul>').text.blocks).toEqual([{ type: 'bulletList', items: [{ runs: [{ text: 'a\nb' }] }] }]);
    expect(from('<ul>x<li>y</li></ul>').text.blocks).toEqual([{ type: 'bulletList', items: [{ runs: [{ text: 'x' }] }, { runs: [{ text: 'y' }] }] }]);
  });

  it('survives an li outside a list and unclosed lists', () => {
    expect(from('<li>a</li><li>b').text.blocks).toEqual([para({ text: 'a' }), para({ text: 'b' })]);
    expect(from('<ul><li>a<li>b').text.blocks).toEqual([{ type: 'bulletList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'b' }] }] }]);
    expect(from('</ul></li>text').text.blocks).toEqual([para({ text: 'text' })]);
  });
});

describe('richTextFromHtml: what is dropped', () => {
  it('makes a link its text and names it once', () => {
    const result = from('<a href="https://example.org">eins</a> und <a href="/x" onclick="evil()">zwei</a>');
    expect(result.text.blocks).toEqual([para({ text: 'eins und zwei' })]);
    expect(result.dropped).toEqual(['link']);
    expect(from('<a name="x">anchor</a>').dropped).toEqual([]);
  });

  it('drops images, fonts and strikethrough', () => {
    const result = from('a<img src="x.png" alt="Bild">b<span style="font-family: Arial">c</span><font face="Arial">d</font><s>e</s>');
    expect(result.text.blocks).toEqual([para({ text: 'abcde' })]);
    expect([...result.dropped].sort()).toEqual(['font', 'image', 'strikethrough']);
  });

  it('turns a table into one paragraph per cell', () => {
    const result = from('<table><tr><td>a</td><td>b</td></tr><tr><th>c</th><td><b>d</b></td></tr></table>');
    expect(result.text.blocks).toEqual([para({ text: 'a' }), para({ text: 'b' }), para({ text: 'c' }), para({ text: 'd', bold: true })]);
    expect(result.dropped).toEqual(['table']);
  });

  it('keeps the text of an unknown tag and names the tag', () => {
    const result = from('<o:p>x</o:p><custom-tag>y</custom-tag><svg>z</svg>');
    expect(result.text.blocks).toEqual([para({ text: 'xyz' })]);
    expect(result.dropped).toEqual(['unknown:o:p', 'unknown:custom-tag', 'unknown:svg']);
  });

  it('names nothing for what it takes over', () => {
    expect(from('<p>a <b>b</b></p><ul><li>c</li></ul><br><span>d</span><small>e</small>').dropped).toEqual([]);
  });
});

describe('richTextFromHtml: white space and entities', () => {
  it('collapses white space as HTML does', () => {
    expect(from('<p>  a \n\t b  </p>\n\n<p> <b> c </b> d </p>').text.blocks).toEqual([para({ text: 'a b' }), para({ text: 'c ', bold: true }, { text: 'd' })]);
    expect(from('a <b> b</b>').text.blocks).toEqual([para({ text: 'a ' }, { text: 'b', bold: true })]);
    expect(from('<div>a</div>\n<div>b</div>').text.blocks).toEqual([para({ text: 'a' }), para({ text: 'b' })]);
  });

  it('decodes named and numeric entities, and leaves unknown ones', () => {
    expect(from('<p>M&uuml;ller &amp; S&ouml;hne &euro; 5 &#8211; &#x2013; &nbsp;&lt;b&gt; &unknown; &amp</p>').text.blocks).toEqual([para({ text: 'Müller & Söhne € 5 – – <b> &unknown; &amp' })]);
  });

  it('survives invalid numeric entities', () => {
    expect(from('<p>&#0;&#xD800;&#1114112;&#99999999;&#xZZ;</p>').text.blocks).toEqual([para({ text: '���&#99999999;&#xZZ;' })]);
  });

  it('reads attributes with entities, odd quoting and without values', () => {
    expect(from('<span style=\'color:&#35;f00\' data-x=1 hidden>a</span>').text.blocks).toEqual([para({ text: 'a', color: '#ff0000' })]);
    expect(from('<span style=color:red>a</span>').text.blocks).toEqual([para({ text: 'a', color: '#ff0000' })]);
  });

  it('drops control characters', () => {
    expect(from('<p>a\u0000b\u0007c​d</p>').text.blocks).toEqual([para({ text: 'abcd' })]);
  });
});

describe('richTextFromHtml: broken HTML', () => {
  it('ignores comments, doctype and processing instructions', () => {
    expect(from('<!DOCTYPE html><?xml version="1.0"?><!-- <b>x</b> -->a<![CDATA[b]]>c').text.blocks).toEqual([para({ text: 'ac' })]);
    expect(from('a<!-- never closed <b>b</b>').text.blocks).toEqual([para({ text: 'a' })]);
  });

  it('closes unclosed tags and ignores stray end tags', () => {
    expect(from('<p>a<b>b<i>c').text.blocks).toEqual([para({ text: 'a' }, { text: 'b', bold: true }, { text: 'c', bold: true, italic: true })]);
    expect(from('</b></p>a</i>').text.blocks).toEqual([para({ text: 'a' })]);
  });

  it('handles misnested tags: an end tag closes the nearest open element of its name', () => {
    expect(from('<b>a<i>b</b>c</i>d').text.blocks).toEqual([para({ text: 'a', bold: true }, { text: 'b', bold: true, italic: true }, { text: 'cd' })]);
  });

  it('takes a lone < as text and gives up quietly in an unfinished tag', () => {
    expect(from('<b>1 < 2 and 3 <= 4</b>').text.blocks).toEqual([para({ text: '1 < 2 and 3 <= 4', bold: true })]);
    expect(from('<b>a</b><span style="color:red').text.blocks).toEqual([para({ text: 'a', bold: true })]);
    expect(from('a<b').text.blocks).toEqual([para({ text: 'a' })]);
  });

  it('handles an empty tag name, uppercase tags and self-closing non-void tags', () => {
    expect(from('<>a</>b<B>c</B><SPAN/>d').text.blocks).toEqual([para({ text: '<>a</>b' }, { text: 'c', bold: true }, { text: 'd' })]);
  });
});

describe('richTextFromHtml: hostile input', () => {
  it('removes script and style with their content', () => {
    const result = from('a<script>alert("x")</script>b<style>p{color:red}</style>c<SCRIPT type="x">1</SCRIPT >d<title>t</title><template><b>e</b></template>');
    expect(result.text.blocks).toEqual([para({ text: 'abcd' })]);
    expect(from('a<script>never closed <b>b</b>').text.blocks).toEqual([para({ text: 'a' })]);
    expect(JSON.stringify(result.text)).not.toMatch(/alert|color:red/);
  });

  it('keeps no event handler, no javascript link and no tag in the result', () => {
    const result = from('<img src=x onerror=alert(1)><a href="javascript:alert(1)" onclick="x()">click</a><div onmouseover="y()">text</div><iframe src="javascript:1">frame</iframe>');
    const json = JSON.stringify(result.text);
    expect(json).not.toMatch(/alert|javascript|onerror|onclick|onmouseover|href|src/);
    expect(result.text.blocks).toEqual([para({ text: 'click' }), para({ text: 'text' }), para({ text: 'frame' })]);
    expect(result.dropped).toEqual(expect.arrayContaining(['image', 'link', 'unknown:iframe']));
  });

  it('keeps the text of a hostile string as text, never as structure', () => {
    const result = from('&lt;script&gt;alert(1)&lt;/script&gt;<b>&lt;img onerror=x&gt;</b>');
    expect(result.text.blocks).toEqual([para({ text: '<script>alert(1)</script>' }, { text: '<img onerror=x>', bold: true })]);
    expect(richTextSchema.safeParse(result.text).success).toBe(true);
  });

  it('survives very deep nesting in linear time', () => {
    const depth = 200_000;
    const started = performance.now();
    const result = from(`${'<b>'.repeat(depth)}deep${'</b>'.repeat(depth)}`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.text.blocks).toEqual([para({ text: 'deep', bold: true })]);
    expect(result.dropped).toContain('nesting');
    const lists = from(`${'<ul><li>'.repeat(50_000)}x${'</li></ul>'.repeat(50_000)}`);
    expect(lists.text.blocks.length).toBeLessThanOrEqual(2);
    expect(richTextSchema.safeParse(lists.text).success).toBe(true);
  });

  it('is linear on huge and on pathological input', () => {
    const inputs = [
      'a'.repeat(5_000_000),
      '<'.repeat(1_000_000),
      '<a '.repeat(500_000),
      '<!--'.repeat(300_000),
      '<script>'.repeat(300_000),
      '&amp'.repeat(500_000),
      '&#'.repeat(500_000),
      '<b'.repeat(500_000),
      `<p style="${'color:red;'.repeat(300_000)}">x</p>`,
      `<span ${'a="b" '.repeat(300_000)}>x</span>`,
      '<p>x</p>'.repeat(300_000),
      ' \n'.repeat(1_000_000) + 'x',
    ];
    for (const input of inputs) {
      const started = performance.now();
      const result = from(input);
      expect(performance.now() - started).toBeLessThan(3000);
      expect(richTextSchema.safeParse(result.text).success).toBe(true);
    }
  });
});

describe('richTextFromHtml: limits', () => {
  it('cuts the text at 4000 characters and says so', () => {
    const result = from(`<p>${'x'.repeat(4000)}</p>`);
    expect(richTextLength(result.text)).toBe(4000);
    expect(result.truncated).toBe(false);
    const over = from(`<p>${'x'.repeat(4001)}</p>`);
    expect(richTextLength(over.text)).toBe(4000);
    expect(over.truncated).toBe(true);
    const plain = richTextFromHtml('y'.repeat(4500));
    expect(richTextLength(plain.text)).toBe(4000);
    expect(plain.truncated).toBe(true);
  });

  it('never cuts a surrogate pair in half', () => {
    const result = from(`<p>${'a'.repeat(3999)}😀😀</p>`);
    expect(richTextLength(result.text)).toBe(3999);
    expect(result.truncated).toBe(true);
    expect(richTextSchema.safeParse(result.text).success).toBe(true);
  });

  it('cuts at 200 blocks and list entries', () => {
    const result = from('<p>x</p>'.repeat(300));
    expect(blocksOf(result.text).length).toBe(RICH_TEXT_MAX_BLOCKS);
    expect(result.truncated).toBe(true);
    const list = from(`<ul>${'<li>y</li>'.repeat(250)}</ul>`);
    expect(blocksOf(list.text).length).toBe(RICH_TEXT_MAX_BLOCKS);
    expect(list.truncated).toBe(true);
    expect(from('<p>x</p>'.repeat(200)).truncated).toBe(false);
  });

  it('gives the marks up before it breaks the 32 KB limit', () => {
    const html = Array.from({ length: 3900 }, (_, index) => `<span style="color:#${(index % 2 ? 'aa0000' : '00aa00')}">${index % 2 ? 'a' : 'b'}</span>`).join('');
    const result = from(html);
    expect(result.dropped).toContain('marks');
    expect(JSON.stringify(result.text).length).toBeLessThan(32 * 1024);
    expect(richTextLength(result.text)).toBeLessThanOrEqual(RICH_TEXT_MAX_CHARS);
    expect(richTextSchema.safeParse(result.text).success).toBe(true);
  });

  it('always returns a normalised text the schema accepts', () => {
    const samples = ['<p></p><p> </p>', '<ul></ul><ul><li></li></ul>', '<b></b>', '<p>a</p><p></p><p>b</p>', '<div><br></div>'];
    for (const sample of samples) {
      const { text } = from(sample);
      expect(richTextSchema.safeParse(text).success).toBe(true);
    }
    expect(from('<p></p><p> </p><b></b>').text).toEqual({ blocks: [] } satisfies RichText);
  });
});

describe('plainTextFromHtml', () => {
  it('gives the text of a name that holds tags', () => {
    expect(plainTextFromHtml('<b>Beratung</b> &amp; <i>Schulung</i>')).toBe('Beratung & Schulung');
    expect(plainTextFromHtml('Nur Text')).toBe('Nur Text');
    expect(plainTextFromHtml('<script>x</script>')).toBe('');
  });
});
