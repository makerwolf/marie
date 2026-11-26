/**
 * Style and script of the review page. Plain browser JavaScript (no build step),
 * kept as strings: this package has no DOM typings. The scripts avoid template
 * literals so the strings below stay free of backticks and `${`.
 */
import { KIT_SOURCE } from './derive.js';

export const CLIENT_STYLE = String.raw`
:root {
  color-scheme: light dark;
  --bg: #f6f6f4; --panel: #ffffff; --text: #1d1d1b; --muted: #66665f; --line: #d9d9d2;
  --accent: #1f5fbf; --accent-text: #ffffff; --ok: #1d7a3c; --warn: #9a5b00; --bad: #b3261e;
  --bad-bg: #fdecea; --warn-bg: #fff4e0; --dim: #8a8a82; --viewer: #ececE8; --derived-bg: #e3eefc; --derived-fg: #1f4f94;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161615; --panel: #1f1f1d; --text: #ececE6; --muted: #a2a29a; --line: #3a3a36;
    --accent: #6ea2ee; --accent-text: #0d1b30; --ok: #6fcf8d; --warn: #f0b45a; --bad: #ff8a80;
    --bad-bg: #3a1d1b; --warn-bg: #35290f; --dim: #77776f; --viewer: #101010; --derived-bg: #1b2c45; --derived-fg: #9cc2f5;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { background: var(--bg); color: var(--text); font: 15px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
#app { display: flex; flex-direction: column; height: 100vh; }
header.top { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; padding: 8px 14px; background: var(--panel); border-bottom: 1px solid var(--line); }
header.top h1 { font-size: 16px; margin: 0; }
.progress { display: flex; align-items: center; gap: 8px; color: var(--muted); }
.bar { width: 160px; height: 8px; background: var(--line); border-radius: 4px; overflow: hidden; }
.bar > div { height: 100%; background: var(--ok); }
.spacer { flex: 1; }
a, .linklike { color: var(--accent); cursor: pointer; text-decoration: underline; background: none; border: 0; font: inherit; padding: 0; }
main.split { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(420px, 0.9fr); flex: 1; min-height: 0; }
.viewer { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--viewer); border-right: 1px solid var(--line); }
.viewer .tools { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px; background: var(--panel); border-bottom: 1px solid var(--line); }
.viewer .tools button { padding: 3px 9px; }
.viewer .tools button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.viewer .pageno { color: var(--muted); font-variant-numeric: tabular-nums; min-width: 4.5em; text-align: center; }
.viewer iframe { flex: 1; width: 100%; border: 0; min-height: 0; }
.viewer .note { padding: 6px 10px; background: var(--warn-bg); color: var(--warn); font-size: 13px; }
.viewer .scroller { flex: 1; min-height: 0; display: flex; overflow: auto; scrollbar-gutter: stable; padding: 12px; cursor: grab; }
.viewer .scroller.dragging { cursor: grabbing; user-select: none; }
.viewer .sheet { position: relative; flex: none; margin: auto; }
.viewer .sheet img { position: absolute; max-width: none; user-select: none; -webkit-user-drag: none; box-shadow: 0 1px 6px rgba(0, 0, 0, 0.35); background: #fff; }
.formpane { display: flex; flex-direction: column; min-height: 0; }
.fields { flex: 1; overflow: auto; padding: 12px 14px; }
.docmeta { color: var(--muted); font-size: 13px; margin-bottom: 8px; }
.field { padding: 8px 0; border-bottom: 1px solid var(--line); }
.field .head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; }
.field label.name { font-weight: 600; }
.states { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.states button { border: 0; border-right: 1px solid var(--line); border-radius: 0; padding: 2px 8px; font-size: 12px; background: var(--panel); color: var(--muted); }
.states button:last-child { border-right: 0; }
.states button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); }
.field.state-null .inputs, .field.state-unchecked .inputs { opacity: 0.55; }
.help, .booked { font-size: 12px; color: var(--muted); margin-top: 2px; }
.booked b { color: var(--text); font-weight: 600; }
.error { color: var(--bad); font-size: 13px; margin-top: 3px; }
.hints { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: var(--warn-bg); color: var(--warn); font-size: 13px; }
.hints.okay { background: transparent; color: var(--ok); padding-left: 0; }
.hints ul { margin: 2px 0 0 18px; padding: 0; }
input[type=text], textarea, select { width: 100%; padding: 5px 7px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: var(--text); font: inherit; }
input.invalid { border-color: var(--bad); background: var(--bad-bg); }
.amounts.off .abody { display: none; }
.amounts .name { font-weight: 600; }
.aline { padding: 6px 0 4px; }
.aline + .aline { border-top: 1px dashed var(--line); }
.arow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.cellbox { position: relative; display: inline-block; }
.cellbox .lab { position: absolute; top: 2px; left: 8px; right: 6px; overflow: hidden; white-space: nowrap; text-overflow: clip; font-size: 10px; line-height: 14px; color: var(--muted); pointer-events: none; }
.cellbox input { padding: 15px 7px 3px; text-align: right; font-variant-numeric: tabular-nums; }
.cellbox.amt { width: 7.6em; }
.cellbox.rate { width: 7.2em; }
.cellbox.tax { width: 7.6em; }
.cellbox.calc input { background: var(--derived-bg); font-style: italic; }
.cellbox.calc .lab { color: var(--derived-fg); }
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.seg button { border: 0; border-right: 1px solid var(--line); border-radius: 0; padding: 5px 9px; font-size: 12px; background: var(--panel); color: var(--muted); }
.seg button:last-child { border-right: 0; }
.seg button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); }
.pairbox { display: inline-flex; align-items: center; gap: 3px; }
.linkglyph { display: inline-flex; color: var(--muted); }
.chips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.chips button { padding: 2px 8px; font-size: 12px; border-radius: 11px; color: var(--muted); }
.chips button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
.arow .rm { padding: 2px 8px; color: var(--muted); }
.aresult { min-height: 1.4em; margin: 3px 0 0 2px; font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
.aresult .v { color: var(--text); }
.aresult .calc { color: var(--derived-fg); font-style: italic; }
.arowtools { margin: 4px 0 0; }
.arowtools kbd { font: 11px ui-monospace, monospace; padding: 0 4px; border: 1px solid var(--line); border-radius: 3px; margin-left: 6px; }
.totals { display: grid; grid-template-columns: auto auto; justify-content: start; gap: 1px 28px; margin: 10px 0 4px 2px; font-variant-numeric: tabular-nums; }
.totals .n { text-align: right; }
.totals .big { font-weight: 700; border-top: 1px solid var(--line); margin-top: 2px; padding-top: 2px; }
.adiff { color: var(--warn); font-size: 12.5px; }
.adiff:empty { display: none; }
.override { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 6px 0; }
.override input { text-align: right; }
textarea { min-height: 60px; resize: vertical; }
.inputs { margin-top: 4px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
table.rows { width: 100%; border-collapse: collapse; }
table.rows th { font-size: 12px; text-align: left; color: var(--muted); font-weight: 500; }
table.rows td { padding: 2px 3px 2px 0; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: var(--text); cursor: pointer; }
button.primary { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
button.danger { color: var(--bad); }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
details.optional { margin-top: 12px; }
details.optional > summary { cursor: pointer; color: var(--muted); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 14px; background: var(--panel); border-top: 1px solid var(--line); }
.actions kbd, .help kbd { font: 11px ui-monospace, monospace; padding: 0 4px; border: 1px solid var(--line); border-radius: 3px; margin-left: 4px; }
.message { color: var(--muted); }
.message.bad { color: var(--bad); }
.excludepanel { padding: 10px 14px; background: var(--warn-bg); border-top: 1px solid var(--line); }
.excludepanel .reasons { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.shortcuts { font-size: 12px; color: var(--muted); padding: 4px 14px 8px; background: var(--panel); }
.page { padding: 16px 20px; overflow: auto; flex: 1; }
.page table { border-collapse: collapse; margin: 6px 0 18px; }
.page th, .page td { text-align: left; padding: 3px 14px 3px 0; border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums; }
.page td.num, .page th.num { text-align: right; }
.empty { padding: 30px; color: var(--muted); }
@media (max-width: 900px) { main.split { grid-template-columns: 1fr; grid-template-rows: 55vh 1fr; } .viewer { border-right: 0; } }
`;

const CLIENT_SCRIPT_TEMPLATE = String.raw`
(function () {
  'use strict';
  // The same amount parsing and calculation code the server uses (review/derive.ts).
  var KIT = __KIT_SOURCE__;
  var cfg = JSON.parse(document.getElementById('config').textContent);
  var S = cfg.strings;
  var TOKEN = document.querySelector('meta[name="marie-token"]').getAttribute('content');
  var app = document.getElementById('app');

  var DEFS = {
    supplierName: { k: 'text' }, supplierVatId: { k: 'text' }, supplierAddress: { k: 'area' }, documentNumber: { k: 'text' },
    issueDate: { k: 'date' }, serviceDate: { k: 'period' }, dueDate: { k: 'date' }, currency: { k: 'text', max: 3 },
    iban: { k: 'text' }, paymentReference: { k: 'text' }, documentKind: { k: 'kind' },
    lines: { k: 'rows', cols: ['description', 'amount', 'rate', 'basis'], labels: S.linesTable }
  };
  // Replaced by the one amount block ("Beträge"); never sent as single fields.
  var AMOUNT_NAMES = { net: 1, tax: 1, gross: 1, taxBreakdown: 1 };
  var NON_NULL = { supplierName: 1, issueDate: 1, currency: 1, documentKind: 1 };

  function loadFit() { try { var v = window.sessionStorage.getItem('marie.fit'); return v === 'width' ? 'width' : 'height'; } catch (e) { return 'height'; } }
  function saveFit(v) { try { window.sessionStorage.setItem('marie.fit', v); } catch (e) { /* no storage: fine */ } }
  // How a typed amount is read (gross or net): the last choice is remembered across documents, the mode only, no values.
  function loadMode() { try { return window.sessionStorage.getItem('marie.amountMode') === 'net' ? 'net' : 'gross'; } catch (e) { return 'gross'; } }
  function saveMode(v) { try { window.sessionStorage.setItem('marie.amountMode', v); } catch (e) { /* no storage: fine */ } }

  var st = { meta: null, queue: [], index: -1, doc: null, form: null, note: '', errors: {}, hints: [], dirty: false,
             mult: 1, rot: 0, page: 1, fit: loadFit(), fallback: false, viewer: null,
             amounts: null, mode: loadMode(),
             message: '', bad: false, excluding: false, saving: false, includeReviewed: false };
  var slots = {};
  var drag = null;
  var checkTimer = null;
  var checkSeq = 0;

  function h(tag, props, kids) {
    var e = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === false || v === null || v === undefined) return;
        if (k === 'class') e.className = v;
        else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
        else if (v === true) e.setAttribute(k, '');
        else e.setAttribute(k, v);
      });
    }
    (function add(list) {
      if (list === undefined || list === null) return;
      if (Array.isArray(list)) { list.forEach(add); return; }
      e.appendChild(typeof list === 'string' || typeof list === 'number' ? document.createTextNode(String(list)) : list);
    })(kids);
    return e;
  }

  function api(method, path, body) {
    var opts = { method: method, headers: {} };
    if (method === 'POST') {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-Marie-Token'] = TOKEN;
      opts.body = JSON.stringify(body || {});
    }
    return fetch(path, opts).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, body: j }; }, function () { return { status: r.status, body: null }; });
    });
  }

  function pct(x) { return x === null ? '–' : (x * 100).toFixed(1).replace('.', ',') + ' %'; }
  function setMessage(text, bad) { st.message = text; st.bad = !!bad; var m = document.getElementById('message'); if (m) { m.textContent = text; m.className = 'message' + (bad ? ' bad' : ''); } }

  // ---------- review view ----------
  function reviewedCount() { return st.queue.filter(function (q) { return q.status !== null; }).length; }

  function header() {
    var done = reviewedCount();
    var total = st.queue.length;
    var bar = h('div', { class: 'bar' }, [h('div', {})]);
    bar.firstChild.style.width = (total === 0 ? 0 : (100 * done / total)) + '%';
    var cur = st.index >= 0 ? st.queue[st.index] : null;
    return h('header', { class: 'top' }, [
      h('h1', {}, S.title),
      h('span', { class: 'progress' }, [bar, done + ' / ' + total + ' ' + S.progress]),
      cur ? h('span', { class: 'progress' }, S.documentOf + ' ' + (st.index + 1) + ' ' + S.of + ' ' + total + ' · ' + cur.split + ' · ' + cur.tags.join(', ')) : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'progress' }, S.reviewer + ': ' + st.meta.reviewer),
      h('a', { href: '#summary' }, S.summaryLink)
    ]);
  }

  function viewer() {
    var d = st.doc;
    var enc = encodeURIComponent(d.id);
    var box = h('div', { class: 'viewer' });
    var isPdf = d.mime === 'application/pdf';
    var isImage = d.mime.indexOf('image/') === 0;
    var original = h('a', { href: '/api/file/' + enc, target: '_blank', rel: 'noopener' }, S.buttons.openOriginal);
    st.viewer = null;
    if (!isPdf && !isImage) { box.appendChild(h('div', { class: 'empty' }, S.fileMissing)); return box; }
    if (isPdf && (d.pages === null || st.fallback)) {
      box.appendChild(h('div', { class: 'tools' }, [original]));
      box.appendChild(h('div', { class: 'note' }, S.pdfFallback));
      box.appendChild(h('iframe', { src: '/api/file/' + enc + '#view=Fit', title: S.documentFrame }));
      return box;
    }
    var pages = isPdf ? d.pages : 1;
    var img = h('img', { alt: S.imageAlt, draggable: 'false' });
    var sheet = h('div', { class: 'sheet' }, [img]);
    var scroller = h('div', { class: 'scroller' }, [sheet]);
    var indicator = h('span', { class: 'pageno', 'aria-live': 'polite' });
    var btn = function (label, title, fn, extra) { return h('button', Object.assign({ type: 'button', title: title, onclick: fn }, extra || {}), label); };
    var fitH = btn(S.buttons.fitHeight, S.buttons.fitHeight, function () { setFit('height'); });
    var fitW = btn(S.buttons.fitWidth, S.buttons.fitWidth, function () { setFit('width'); });
    var prev = btn('‹', S.buttons.prevPage + ' ([ / Bild↑)', function () { turn(-1); }, { 'aria-label': S.buttons.prevPage });
    var next = btn('›', S.buttons.nextPage + ' (] / Bild↓)', function () { turn(1); }, { 'aria-label': S.buttons.nextPage });
    var tools = [fitH, fitW,
      btn('−', S.buttons.zoomOut + ' (-)', function () { zoom(1 / 1.25); }, { 'aria-label': S.buttons.zoomOut }),
      btn('+', S.buttons.zoomIn + ' (+)', function () { zoom(1.25); }, { 'aria-label': S.buttons.zoomIn }),
      btn('↻', S.buttons.rotate + ' (r)', function () { st.rot = (st.rot + 90) % 360; layout(); }, { 'aria-label': S.buttons.rotate })];
    if (pages > 1) tools.push(prev, indicator, next);
    tools.push(h('span', { class: 'spacer' }), original);
    box.appendChild(h('div', { class: 'tools', role: 'toolbar', 'aria-label': S.viewerTools }, tools));
    box.appendChild(scroller);

    function url() { return isPdf ? '/api/page/' + enc + '/' + st.page : '/api/file/' + enc; }
    function layout() {
      fitH.setAttribute('aria-pressed', st.fit === 'height' ? 'true' : 'false');
      fitW.setAttribute('aria-pressed', st.fit === 'width' ? 'true' : 'false');
      indicator.textContent = st.page + ' / ' + pages;
      prev.disabled = st.page <= 1; next.disabled = st.page >= pages;
      if (!img.naturalWidth) return;
      var turned = st.rot % 180 !== 0;
      var nw = turned ? img.naturalHeight : img.naturalWidth;
      var nh = turned ? img.naturalWidth : img.naturalHeight;
      var cs = window.getComputedStyle(scroller);
      var availW = scroller.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      var availH = scroller.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      var base = st.fit === 'width' ? availW / nw : availH / nh;
      if (!(base > 0)) return;
      var scale = base * st.mult;
      var dw = Math.max(1, Math.round(nw * scale)); var dh = Math.max(1, Math.round(nh * scale));
      var iw = Math.max(1, Math.round(img.naturalWidth * scale)); var ih = Math.max(1, Math.round(img.naturalHeight * scale));
      sheet.style.width = dw + 'px'; sheet.style.height = dh + 'px';
      img.style.width = iw + 'px'; img.style.height = ih + 'px';
      img.style.left = Math.round((dw - iw) / 2) + 'px'; img.style.top = Math.round((dh - ih) / 2) + 'px';
      img.style.transform = 'rotate(' + st.rot + 'deg)';
    }
    function setFit(mode) { st.fit = mode; st.mult = 1; saveFit(mode); layout(); scroller.scrollTop = 0; scroller.scrollLeft = 0; }
    function zoom(factor) { st.mult = Math.min(8, Math.max(0.2, st.mult * factor)); layout(); }
    function turn(delta) {
      var n = Math.min(pages, Math.max(1, st.page + delta));
      if (n === st.page) return;
      st.page = n; st.mult = 1; img.removeAttribute('src'); img.src = url(); layout();
      scroller.scrollTop = 0; scroller.scrollLeft = 0;
    }
    img.addEventListener('load', function () { layout(); });
    img.addEventListener('error', function () {
      if (isPdf) { st.fallback = true; box.replaceWith(viewer()); } else { box.replaceWith(h('div', { class: 'viewer' }, [h('div', { class: 'empty' }, S.fileMissing)])); }
    });
    img.src = url();
    layout();
    if (typeof ResizeObserver === 'function') new ResizeObserver(function () { layout(); }).observe(scroller);
    // drag to pan; Ctrl/pinch + wheel to zoom; the plain wheel scrolls (native)
    scroller.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      drag = { el: scroller, x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
      scroller.classList.add('dragging');
      e.preventDefault();
    });
    scroller.addEventListener('wheel', function (e) { if (e.ctrlKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }, { passive: false });
    st.viewer = { zoom: zoom, turn: turn, rotate: function () { st.rot = (st.rot + 90) % 360; layout(); }, fit: setFit };
    return box;
  }

  function stateButtons(name) {
    var group = h('span', { class: 'states', role: 'group', 'aria-label': S.fields[name] });
    var buttons = {};
    ['value', 'null', 'unchecked'].forEach(function (s) {
      if (s === 'null' && !!NON_NULL[name]) return;
      buttons[s] = h('button', { type: 'button', 'aria-pressed': 'false', onclick: function () { chooseState(name, s); scheduleCheck(); } }, S.state[s]);
      group.appendChild(buttons[s]);
    });
    slots[name].buttons = buttons;
    return group;
  }

  function setState(name, s) {
    var f = st.form[name];
    f.state = s;
    st.dirty = true;
    var slot = slots[name];
    Object.keys(slot.buttons).forEach(function (k) { slot.buttons[k].setAttribute('aria-pressed', k === s ? 'true' : 'false'); });
    slot.root.className = 'field state-' + s;
  }

  function chooseState(name, s) { setState(name, s); }

  function touch(name) {
    if (st.form[name].state !== 'value') setState(name, 'value');
    st.dirty = true;
    scheduleCheck();
  }

  function textInput(name, key, max) {
    var f = st.form[name];
    var input = h('input', { type: 'text', value: f[key] || '', autocomplete: 'off', spellcheck: 'false', maxlength: max, 'aria-label': S.fields[name] });
    input.addEventListener('input', function () {
      f[key] = input.value;
      touch(name);
      if (name === 'currency') paintAmounts();
    });
    return input;
  }

  function rowsTable(name) {
    var def = DEFS[name];
    var f = st.form[name];
    if (!f.rows) f.rows = [];
    var table = h('table', { class: 'rows' });
    table.appendChild(h('thead', {}, [h('tr', {}, def.cols.map(function (c) { return h('th', {}, def.labels[c]); }).concat([h('th', {})]))]));
    var body = h('tbody', {});
    slots[name].cells = [];
    f.rows.forEach(function (row, i) {
      var cells = {};
      var tr = h('tr', {}, def.cols.map(function (c) {
        var input = h('input', { type: 'text', value: row[c] || '', autocomplete: 'off', 'aria-label': def.labels[c] + ' ' + (i + 1) });
        input.addEventListener('input', function () { row[c] = input.value; touch(name); });
        cells[c] = input;
        return h('td', { class: 'cell' }, [input]);
      }).concat([h('td', {}, [h('button', { type: 'button', tabindex: '-1', title: S.buttons.removeRow, 'aria-label': S.buttons.removeRow, onclick: function () {
        f.rows.splice(i, 1); touch(name); rerenderField(name);
      } }, '×')])]));
      slots[name].cells.push(cells);
      body.appendChild(tr);
    });
    table.appendChild(body);
    var add = h('button', { type: 'button', onclick: function () {
      var row = {}; def.cols.forEach(function (c) { row[c] = ''; });
      if (name === 'lines') row.basis = 'net';
      f.rows.push(row); st.dirty = true; rerenderField(name);
      var cells = slots[name].cells[f.rows.length - 1]; if (cells) cells[def.cols[0]].focus();
    } }, '+ ' + S.buttons.addRow);
    return h('div', {}, [table, h('div', {}, [add])]);
  }

  function inputsFor(name) {
    var def = DEFS[name];
    var f = st.form[name];
    switch (def.k) {
      case 'area': {
        var ta = h('textarea', { 'aria-label': S.fields[name], spellcheck: 'false' });
        ta.value = f.text || '';
        ta.addEventListener('input', function () { f.text = ta.value; touch(name); });
        return ta;
      }
      case 'period':
        return h('div', { class: 'pair' }, [
          h('div', {}, [h('div', { class: 'help' }, S.period.from), textInput(name, 'from')]),
          h('div', {}, [h('div', { class: 'help' }, S.period.to), textInput(name, 'to')])
        ]);
      case 'kind': {
        var sel = h('select', { 'aria-label': S.fields[name] }, cfg.documentKinds.map(function (k) { return h('option', { value: k }, S.kinds[k]); }));
        sel.value = f.text || 'invoice';
        if (!f.text) f.text = 'invoice';
        sel.addEventListener('change', function () { f.text = sel.value; touch(name); });
        return sel;
      }
      case 'rows': return rowsTable(name);
      default: return textInput(name, 'text', def.max);
    }
  }

  function buildField(name) {
    var def = DEFS[name];
    var slot = slots[name] = {};
    var f = st.form[name];
    var root = h('div', { class: 'field state-' + f.state, 'data-field': name });
    slot.root = root;
    var id = 'f-' + name;
    root.appendChild(h('div', { class: 'head' }, [h('span', {}, [h('label', { class: 'name', for: id }, S.fields[name])]), stateButtons(name)]));
    var inputs = h('div', { class: 'inputs' }, [inputsFor(name)]);
    var first = inputs.querySelector('input, textarea, select');
    if (first && def.k !== 'rows' && def.k !== 'period') first.id = id;
    root.appendChild(inputs);
    if (def.k === 'date') root.appendChild(h('div', { class: 'help' }, S.dateHelp));
    if (name === 'supplierName') {
      root.appendChild(h('div', { class: 'help' }, S.supplierNameHelp));
      var o = st.doc.original.supplierName;
      root.appendChild(h('div', { class: 'booked' }, [S.bookedValue + ': ', h('b', {}, o.state === 'value' ? (o.text || '') : S.state[o.state])]));
    }
    slot.error = h('div', { class: 'error', role: 'alert' });
    root.appendChild(slot.error);
    var reset = h('button', { type: 'button', class: 'linklike', onclick: function () {
      st.form[name] = JSON.parse(JSON.stringify(st.doc.original[name])); st.dirty = true;
      rerenderField(name); scheduleCheck();
    } }, S.resetField);
    root.appendChild(h('div', { class: 'help' }, [reset]));
    Object.keys(slot.buttons).forEach(function (k) { slot.buttons[k].setAttribute('aria-pressed', k === f.state ? 'true' : 'false'); });
    return root;
  }

  function rerenderField(name) {
    var old = slots[name].root;
    var node = buildField(name);
    old.replaceWith(node);
    applyMessages();
  }

  function errorText(e) {
    var t = S.errors[e.code] || e.code;
    if (typeof e.row === 'number') t = S.hints.row + ' ' + (e.row + 1) + ': ' + t;
    return t;
  }

  function hintList() {
    var box = h('div', {});
    if (st.hasErrors) return box;
    if (st.hints.length === 0) { box.className = 'hints okay'; box.textContent = S.hints.ok; return box; }
    box.className = 'hints';
    box.appendChild(h('div', {}, S.hints.title));
    box.appendChild(h('ul', {}, st.hints.map(function (x) {
      return h('li', {}, S.hints[x.code] + (typeof x.row === 'number' ? ' (' + S.hints.row + ' ' + (x.row + 1) + ')' : '') +
        ' – ' + S.hints.expected + ' ' + x.expected + ', ' + S.hints.actual + ' ' + x.actual);
    })));
    return box;
  }

  function applyMessages() {
    Object.keys(slots).forEach(function (name) {
      var slot = slots[name];
      if (name === 'amounts') { paintAmounts(); return; }
      var e = st.errors[name];
      slot.error.textContent = e ? errorText(e) : '';
      if (slot.cells) slot.cells.forEach(function (cells, i) {
        Object.keys(cells).forEach(function (c) { cells[c].classList.toggle('invalid', !!e && e.row === i && e.column === c); });
      });
    });
  }

  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(function () {
      var seq = ++checkSeq;
      api('POST', '/api/check/' + encodeURIComponent(st.doc.id), { fields: formPayload(), amounts: amountsPayload() }).then(function (res) {
        if (seq !== checkSeq || res.status !== 200) return;
        st.errors = res.body.errors; st.hints = res.body.hints; st.hasErrors = Object.keys(res.body.errors).length > 0;
        applyMessages();
      });
    }, 250);
  }

  // ---------- the amount block ("Beträge"): lines per tax rate, totals as text (calculations: KIT, shared with the server) ----------
  var LINK_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

  function newLine() { return { amount: '', mode: st.mode, rate: '', rateTyped: false, tax: '', taxTyped: false, touched: {} }; }

  function initAmounts(stored) {
    var loaded = KIT.linesFromStored(stored, st.mode);
    var lines = loaded.lines.map(function (l) { return Object.assign({ touched: {} }, l); });
    if (lines.length === 1 && lines[0].amount === '' && lines[0].rate === '' && lines[0].tax === '') lines[0].mode = st.mode;
    st.amounts = { checked: stored.checked, lines: lines, tried: false,
                   override: { open: loaded.override.open, net: loaded.override.net, tax: loaded.override.tax, gross: loaded.override.gross } };
  }

  function formPayload() {
    var out = {};
    Object.keys(st.form).forEach(function (k) { if (!AMOUNT_NAMES[k]) out[k] = st.form[k]; });
    return out;
  }

  function amountsPayload() {
    var A = st.amounts;
    var out = { checked: A.checked, lines: A.lines.map(function (l) {
      return { amount: l.amount, mode: l.mode, rate: l.rate, rateTyped: l.rateTyped, tax: l.tax, taxTyped: l.taxTyped };
    }) };
    if (A.override.open) out.override = { net: A.override.net, tax: A.override.tax, gross: A.override.gross };
    return out;
  }

  function currencyText() {
    var f = st.form.currency;
    var t = f && f.state === 'value' ? String(f.text || '').trim().toUpperCase() : '';
    return /^[A-Z]{3}$/.test(t) ? t : '';
  }

  function setValue(input, text) { if (input.value !== text) input.value = text; }

  function amountsEdited() { st.dirty = true; paintAmounts(); scheduleCheck(); }

  function setChecked(v) {
    st.amounts.checked = v; st.dirty = true;
    rerenderAmounts();
    scheduleCheck();
    if (v) { var ui = slots.amounts.lines[0]; if (ui) ui.amount.focus(); }
  }

  function setMode(i, mode) {
    var l = st.amounts.lines[i];
    l.mode = mode; st.mode = mode; saveMode(mode);
    amountsEdited();
  }

  function setRate(i, bp) {
    var l = st.amounts.lines[i];
    l.rate = KIT.formatRate(bp); l.rateTyped = true; l.taxTyped = false; l.touched.rate = true;
    amountsEdited();
  }

  // ArrowUp / ArrowDown in the rate field walk through the quick-entry rates (ascending).
  function cycleRate(i, direction) {
    var chips = st.meta.rateChips || [];
    if (chips.length === 0) return;
    var parsed = KIT.parseRate(String(st.amounts.lines[i].rate || '').trim());
    var cur = parsed.ok ? parsed.value : null;
    var at = cur === null ? -1 : chips.indexOf(cur);
    var next;
    if (at >= 0) next = chips[(at + direction + chips.length) % chips.length];
    else if (cur === null) next = direction > 0 ? chips[0] : chips[chips.length - 1];
    else if (direction > 0) next = chips.filter(function (c) { return c > cur; })[0];
    else next = chips.filter(function (c) { return c < cur; }).pop();
    if (next === undefined) next = direction > 0 ? chips[0] : chips[chips.length - 1];
    setRate(i, next);
    var ui = slots.amounts.lines[i];
    if (ui) ui.rate.select();
  }

  function addLine() {
    var A = st.amounts;
    if (!A || !A.checked || !slots.amounts) return;
    A.lines.push(newLine()); st.dirty = true;
    rerenderAmounts();
    slots.amounts.lines[A.lines.length - 1].amount.focus();
    scheduleCheck();
  }

  function removeLine(i) {
    var A = st.amounts;
    A.lines.splice(i, 1);
    if (A.lines.length === 0) A.lines.push(newLine());
    st.dirty = true;
    rerenderAmounts();
    scheduleCheck();
  }

  function toggleMode(i) { setMode(i, st.amounts.lines[i].mode === 'gross' ? 'net' : 'gross'); }

  function focusedLine() {
    var slot = slots.amounts;
    if (!slot) return -1;
    for (var i = 0; i < slot.lines.length; i++) if (slot.lines[i].root.contains(document.activeElement)) return i;
    return -1;
  }

  function rerenderAmounts() {
    var old = slots.amounts.root;
    old.replaceWith(buildAmounts());
  }

  function buildLine(l, i) {
    var A = st.amounts;
    var ui = {};
    var field = function (cls, label, title, extra) {
      var input = h('input', Object.assign({ type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-label': label + ' ' + (i + 1), title: title }, extra || {}));
      var lab = h('span', { class: 'lab', 'aria-hidden': 'true' }, label);
      var box = h('span', { class: 'cellbox ' + cls }, [input, lab]);
      return { input: input, lab: lab, box: box };
    };
    var amount = field('amt', S.amounts.amount, S.amounts.amountTitle);
    var rate = field('rate', S.amounts.rate, S.amounts.rateTitle);
    var tax = field('tax', S.amounts.tax, S.amounts.taxTitle);
    amount.input.value = l.amount; rate.input.value = l.rate; tax.input.value = l.tax;
    ui.amount = amount.input; ui.rate = rate.input; ui.tax = tax.input;
    ui.rateBox = rate.box; ui.taxBox = tax.box; ui.rateLab = rate.lab; ui.taxLab = tax.lab;
    var touchOnBlur = function (input, key) { input.addEventListener('blur', function () { l.touched[key] = true; paintAmounts(); }); };
    amount.input.addEventListener('input', function () { l.amount = amount.input.value; amountsEdited(); });
    rate.input.addEventListener('input', function () {
      l.rate = rate.input.value; l.rateTyped = l.rate.trim() !== '';
      if (l.rateTyped) l.taxTyped = false;
      amountsEdited();
    });
    tax.input.addEventListener('input', function () {
      l.tax = tax.input.value; l.taxTyped = l.tax.trim() !== '';
      if (l.taxTyped) l.rateTyped = false;
      amountsEdited();
    });
    rate.input.addEventListener('keydown', function (e) {
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); cycleRate(i, e.key === 'ArrowUp' ? 1 : -1); }
    });
    // A calculated value is selected when the field is entered, so typing replaces it.
    rate.input.addEventListener('focus', function () { if (!l.rateTyped) setTimeout(function () { if (document.activeElement === rate.input) rate.input.select(); }, 0); });
    tax.input.addEventListener('focus', function () { if (!l.taxTyped) setTimeout(function () { if (document.activeElement === tax.input) tax.input.select(); }, 0); });
    touchOnBlur(amount.input, 'amount'); touchOnBlur(rate.input, 'rate'); touchOnBlur(tax.input, 'tax');

    ui.seg = {};
    var seg = h('span', { class: 'seg', role: 'group', 'aria-label': S.amounts.modeLabel + ' ' + (i + 1) }, ['gross', 'net'].map(function (m) {
      ui.seg[m] = h('button', { type: 'button', tabindex: '-1', title: S.amounts.modeTitle[m], 'aria-pressed': 'false', onclick: function () { setMode(i, m); } }, S.amounts[m]);
      return ui.seg[m];
    }));
    var chips = h('span', { class: 'chips', role: 'group', 'aria-label': S.amounts.chips }, []);
    ui.chips = {};
    (st.meta.rateChips || []).forEach(function (bp) {
      ui.chips[bp] = h('button', { type: 'button', tabindex: '-1', 'aria-pressed': 'false', onclick: function () { setRate(i, bp); } }, KIT.formatRate(bp) + ' %');
      chips.appendChild(ui.chips[bp]);
    });
    var glue = h('span', { class: 'linkglyph', title: S.amounts.linked, 'aria-hidden': 'true' });
    glue.innerHTML = LINK_ICON;
    var row = h('div', { class: 'arow' }, [amount.box, seg, h('span', { class: 'pairbox' }, [rate.box, glue, tax.box]), chips]);
    if (A.lines.length > 1) row.appendChild(h('button', { type: 'button', class: 'rm', tabindex: '-1', title: S.amounts.removeLine, 'aria-label': S.amounts.removeLine + ' ' + (i + 1), onclick: function () { removeLine(i); } }, '×'));
    ui.result = h('div', { class: 'aresult' });
    ui.error = h('div', { class: 'error' });
    ui.root = h('div', { class: 'aline' }, [row, ui.result, ui.error]);
    return ui;
  }

  function buildAmounts() {
    var A = st.amounts;
    var slot = slots.amounts = { lines: [] };
    var root = h('div', { class: 'field amounts' + (A.checked ? '' : ' off'), 'data-field': 'amounts' });
    slot.root = root;
    var onBtn = h('button', { type: 'button', tabindex: A.checked ? '-1' : '0', 'aria-pressed': A.checked ? 'true' : 'false', onclick: function () { if (!A.checked) setChecked(true); } }, S.amounts.checked);
    var offBtn = h('button', { type: 'button', tabindex: '-1', 'aria-pressed': A.checked ? 'false' : 'true', onclick: function () { if (A.checked) setChecked(false); } }, S.amounts.unchecked);
    root.appendChild(h('div', { class: 'head' }, [h('span', {}, [h('span', { class: 'name' }, S.amounts.title)]), h('span', { class: 'states', role: 'group', 'aria-label': S.amounts.title }, [onBtn, offBtn])]));

    slot.error = h('div', { class: 'error', role: 'alert' });
    root.appendChild(slot.error);
    var body = h('div', { class: 'abody' });
    A.lines.forEach(function (l, i) { var ui = buildLine(l, i); slot.lines.push(ui); body.appendChild(ui.root); });
    body.appendChild(h('div', { class: 'arowtools' }, [
      h('button', { type: 'button', tabindex: '-1', onclick: addLine }, [S.amounts.addLine, h('kbd', {}, 'Alt+N')])
    ]));
    slot.totals = h('div', { class: 'totals', 'aria-live': 'polite' });
    slot.diff = h('div', { class: 'adiff' });
    body.appendChild(slot.totals);
    body.appendChild(slot.diff);
    body.appendChild(h('div', {}, [h('button', { type: 'button', class: 'linklike', tabindex: '-1', onclick: function () {
      A.override.open = !A.override.open;
      if (!A.override.open) { A.override.net = ''; A.override.tax = ''; A.override.gross = ''; }
      st.dirty = true;
      rerenderAmounts();
      if (A.override.open) slots.amounts.overrideInputs.gross.focus();
      scheduleCheck();
    } }, A.override.open ? S.amounts.overrideClose : S.amounts.override)]));
    slot.overrideInputs = {};
    if (A.override.open) {
      var box = h('div', { class: 'override' });
      ['net', 'tax', 'gross'].forEach(function (k) {
        var input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-label': S.amounts[k] + ' ' + S.amounts.printed, value: A.override[k] });
        input.addEventListener('input', function () { A.override[k] = input.value; amountsEdited(); });
        slot.overrideInputs[k] = input;
        box.appendChild(h('label', {}, [h('span', { class: 'help' }, S.amounts[k] + ' ' + S.amounts.printed), input]));
      });
      body.appendChild(box);
    }
    slot.hint = h('div', {});
    body.appendChild(slot.hint);
    var reset = h('button', { type: 'button', class: 'linklike', onclick: function () { initAmounts(st.doc.amounts.original); st.dirty = true; rerenderAmounts(); scheduleCheck(); } }, S.resetField);
    body.appendChild(h('div', { class: 'help' }, [reset]));
    body.appendChild(h('div', { class: 'help' }, S.amounts.help));
    root.appendChild(body);
    if (!A.checked) root.appendChild(h('div', { class: 'help' }, S.amounts.uncheckedNote));
    paintAmounts();
    return root;
  }

  function resultNode(l, e) {
    var box = h('span', {});
    if (!e.complete) return box;
    var gross = l.mode === 'gross';
    var parts = [[S.amounts.net, e.base, !gross], [S.amounts.tax, e.tax, e.taxTyped], [S.amounts.gross, e.gross, gross]];
    parts.forEach(function (p, k) {
      if (k > 0) box.appendChild(document.createTextNode(' · '));
      box.appendChild(h('span', { class: p[2] ? 'v' : 'v calc' }, p[0] + ' ' + KIT.formatAmount(p[1])));
    });
    if (!e.rateTyped && e.snappedFromBp !== null) {
      box.appendChild(document.createTextNode(' · ' + S.derived.rateRounded + ': ' + KIT.formatRate(e.snappedFromBp) + ' % → ' + KIT.formatRate(e.rateBp) + ' %'));
    }
    return box;
  }

  function paintAmounts() {
    var A = st.amounts;
    var slot = slots.amounts;
    if (!A || !slot) return;
    var ev = KIT.evalBlock({ lines: A.lines, override: A.override.open ? { net: A.override.net, tax: A.override.tax, gross: A.override.gross } : undefined });
    var cur = currencyText();
    var money = function (cents) { return KIT.formatAmount(cents) + (cur ? ' ' + cur : ''); };
    A.lines.forEach(function (l, i) {
      var e = ev.lines[i];
      var ui = slot.lines[i];
      // The side of the pair that was not typed shows the calculation.
      if (!e.rateTyped) { l.rateTyped = false; l.rate = e.rateBp === null ? '' : KIT.formatRate(e.rateBp); }
      if (!e.taxTyped) { l.taxTyped = false; l.tax = e.tax === null ? '' : KIT.formatAmount(e.tax); }
      setValue(ui.rate, l.rate); setValue(ui.tax, l.tax);
      var rateCalc = !l.rateTyped && l.rate !== '';
      var taxCalc = !l.taxTyped && l.tax !== '';
      ui.rateBox.classList.toggle('calc', rateCalc); ui.taxBox.classList.toggle('calc', taxCalc);
      ui.rateLab.textContent = S.amounts.rate + (rateCalc ? ' ' + S.derived.badge : '');
      ui.taxLab.textContent = S.amounts.tax + (taxCalc ? ' ' + S.derived.badge : '');
      ui.seg.gross.setAttribute('aria-pressed', l.mode === 'gross' ? 'true' : 'false');
      ui.seg.net.setAttribute('aria-pressed', l.mode === 'net' ? 'true' : 'false');
      Object.keys(ui.chips).forEach(function (bp) { ui.chips[bp].setAttribute('aria-pressed', e.rateBp === Number(bp) ? 'true' : 'false'); });
      var shown = {};
      ['amount', 'rate', 'tax'].forEach(function (f) {
        var code = (A.tried || l.touched[f]) ? e.errors[f] : undefined;
        if (code) shown[code] = true;
        ui[f].classList.toggle('invalid', !!code);
      });
      ui.error.textContent = Object.keys(shown).map(function (c) { return S.errors[c] || c; }).join(' ');
      ui.result.textContent = '';
      ui.result.appendChild(resultNode(l, e));
    });
    // totals as plain text; always the sums of the lines (or the printed totals, when given)
    var t = ev.totals;
    slot.totals.textContent = '';
    var row = function (label, value, cls) {
      slot.totals.appendChild(h('span', { class: 'lbl ' + (cls || '') }, label));
      slot.totals.appendChild(h('span', { class: 'n ' + (cls || '') }, value));
    };
    row(S.amounts.netTotal, t ? money(t.net) : '–');
    if (ev.perRate.length <= 1) row(S.amounts.taxRate + (ev.perRate.length ? ' ' + KIT.formatRate(ev.perRate[0].rateBp) + ' %' : ''), t ? money(t.tax) : '–');
    else {
      ev.perRate.forEach(function (p) { row(S.amounts.taxRate + ' ' + KIT.formatRate(p.rateBp) + ' %', money(p.tax)); });
      if (t && ev.overrideDiff.tax !== 0) row(S.amounts.taxTotal, money(t.tax));
    }
    row(S.amounts.grossTotal, t ? money(t.gross) : '–', 'big');
    var diffs = [];
    [['net', S.amounts.net], ['tax', S.amounts.tax], ['gross', S.amounts.gross]].forEach(function (p) {
      var d = ev.overrideDiff[p[0]];
      if (d !== 0) diffs.push(p[1] + ' ' + (d > 0 ? '+' : '−') + KIT.formatAmount(Math.abs(d)));
    });
    slot.diff.textContent = diffs.length ? S.amounts.overrideDiff + ': ' + diffs.join(' · ') : '';
    ['net', 'tax', 'gross'].forEach(function (k) { if (slot.overrideInputs[k]) slot.overrideInputs[k].classList.toggle('invalid', !!ev.overrideErrors[k]); });
    var overrideError = Object.keys(ev.overrideErrors).length ? S.errors[ev.overrideErrors[Object.keys(ev.overrideErrors)[0]]] : '';
    var server = st.errors.taxBreakdown || st.errors.gross;
    var blockError = '';
    if (!A.checked) blockError = server && server.code === 'criticalUnchecked' ? S.errors.criticalUnchecked : '';
    else if (A.tried && ev.rows.length === 0 && !ev.firstError) blockError = S.errors.noLine;
    else if (A.tried && server && server.code === 'schema') blockError = S.errors.schema;
    slot.error.textContent = blockError || overrideError || '';
    var fresh = hintList();
    slot.hint.className = fresh.className;
    slot.hint.textContent = '';
    while (fresh.firstChild) slot.hint.appendChild(fresh.firstChild);
  }

  function formPane() {
    slots = {};
    var unl = {}; st.doc.originalUnlabelled.forEach(function (n) { unl[n] = true; });
    var main = h('div', { class: 'fields' });
    var r = st.doc.review;
    main.appendChild(h('div', { class: 'docmeta' }, [
      st.doc.id + ' · ' + (r ? S.status[r.status] + (r.excludeReason ? ' (' + S.excludeReasons[r.excludeReason] + ')' : '') + ' · ' + r.reviewer + ' · ' + r.reviewedAt : S.status.open)
    ]));
    var optional = h('details', { class: 'optional' }, [h('summary', {}, S.optionalGroup), h('div', { class: 'help' }, S.optionalHelp)]);
    var anyOptional = false;
    cfg.fieldOrder.forEach(function (name) {
      if (AMOUNT_NAMES[name]) {
        if (name === 'net') main.appendChild(buildAmounts());
        return;
      }
      var node = buildField(name);
      if (unl[name]) { optional.appendChild(node); anyOptional = true; } else main.appendChild(node);
    });
    if (anyOptional) main.appendChild(optional);
    var note = h('textarea', { 'aria-label': S.note, placeholder: S.note });
    note.value = st.note;
    note.addEventListener('input', function () { st.note = note.value; st.dirty = true; });
    main.appendChild(h('div', { class: 'field' }, [note]));
    return main;
  }

  function actions() {
    var box = h('div', {}, []);
    if (st.excluding) {
      var panel = h('div', { class: 'excludepanel', role: 'dialog', 'aria-label': S.excludeTitle }, [h('b', {}, S.excludeTitle)]);
      var reasons = h('div', { class: 'reasons' });
      cfg.excludeReasons.forEach(function (reason, i) {
        reasons.appendChild(h('button', { type: 'button', class: 'danger', onclick: function () { exclude(reason); } }, (i + 1) + ' ' + S.excludeReasons[reason]));
      });
      panel.appendChild(reasons);
      panel.appendChild(h('button', { type: 'button', onclick: function () { st.excluding = false; render(); } }, S.buttons.cancel + ' (Esc)'));
      box.appendChild(panel);
    }
    box.appendChild(h('div', { class: 'actions' }, [
      h('button', { type: 'button', onclick: function () { go(st.index - 1); } }, '← ' + S.buttons.prev),
      h('button', { type: 'button', onclick: function () { go(st.index + 1); } }, S.buttons.next + ' →'),
      h('button', { type: 'button', onclick: skip }, [S.buttons.skip, h('kbd', {}, S.buttons.skipHint)]),
      h('button', { type: 'button', class: 'danger', onclick: function () { st.excluding = true; render(); } }, [S.buttons.exclude, h('kbd', {}, S.buttons.excludeHint)]),
      h('span', { class: 'spacer' }),
      h('span', { id: 'message', class: 'message' + (st.bad ? ' bad' : '') }, st.message),
      h('button', { type: 'button', class: 'primary', onclick: save }, [S.buttons.save, h('kbd', {}, S.buttons.saveHint)])
    ]));
    box.appendChild(h('div', { class: 'shortcuts' }, S.shortcuts));
    return box;
  }

  function render() {
    app.textContent = '';
    if (location.hash === '#summary') { renderSummary(); return; }
    app.appendChild(header());
    if (!st.doc) {
      app.appendChild(h('div', { class: 'empty' }, [S.queueDone + ' ', h('a', { href: '#summary' }, S.summaryLink)]));
      return;
    }
    app.appendChild(h('main', { class: 'split' }, [viewer(), h('section', { class: 'formpane' }, [formPane(), actions()])]));
    applyMessages();
    scheduleCheck();
  }

  // ---------- navigation and saving ----------
  function nextOpen(from) {
    for (var i = from + 1; i < st.queue.length; i++) if (st.includeReviewed || st.queue[i].status === null) return i;
    return -1;
  }

  function open(index) {
    st.index = index; st.excluding = false; st.errors = {}; st.hints = []; st.hasErrors = false;
    st.mult = 1; st.rot = 0; st.page = 1; st.fallback = false; st.viewer = null;
    st.amounts = null;
    if (index < 0 || index >= st.queue.length) { st.index = -1; st.doc = null; st.dirty = false; render(); return Promise.resolve(); }
    return api('GET', '/api/doc/' + encodeURIComponent(st.queue[index].id)).then(function (res) {
      if (res.status !== 200) { setMessage(S.saveFailed, true); return; }
      st.doc = res.body;
      st.form = JSON.parse(JSON.stringify(res.body.current));
      initAmounts(res.body.amounts.current);
      st.note = res.body.review ? res.body.review.note : '';
      st.dirty = false; st.message = ''; st.bad = false;
      render();
      var first = document.querySelector('.fields input, .fields textarea');
      if (first) first.focus();
    });
  }

  function go(index) {
    if (index < 0 || index >= st.queue.length) return;
    if (st.dirty && !window.confirm(S.discard)) return;
    open(index);
  }

  function skip() {
    if (st.dirty && !window.confirm(S.discard)) return;
    open(nextOpen(st.index));
  }

  function afterSave(status) {
    st.queue[st.index].status = status;
    st.dirty = false;
    open(nextOpen(st.index));
  }

  function save() {
    if (st.saving || !st.doc || st.excluding) return;
    st.amounts.tried = true;
    st.saving = true;
    api('POST', '/api/review/' + encodeURIComponent(st.doc.id), { status: 'verified', fields: formPayload(), amounts: amountsPayload(), note: st.note }).then(function (res) {
      st.saving = false;
      if (res.status === 200 && res.body.ok) afterSave('verified');
      else if (res.status === 422) {
        st.errors = res.body.errors; st.hasErrors = true; applyMessages(); setMessage(S.fixErrors, true);
        var firstBad = document.querySelector('.field .error:not(:empty)');
        if (firstBad) firstBad.scrollIntoView({ block: 'center' });
      } else setMessage(S.saveFailed, true);
    }, function () { st.saving = false; setMessage(S.saveFailed, true); });
  }

  function exclude(reason) {
    if (st.saving) return;
    st.saving = true;
    api('POST', '/api/review/' + encodeURIComponent(st.doc.id), { status: 'excluded', excludeReason: reason, note: st.note }).then(function (res) {
      st.saving = false;
      if (res.status === 200 && res.body.ok) afterSave('excluded');
      else { st.excluding = false; render(); setMessage(S.saveFailed, true); }
    }, function () { st.saving = false; setMessage(S.saveFailed, true); });
  }

  // ---------- summary view ----------
  function table(head, rows, numericFrom) {
    return h('table', {}, [
      h('thead', {}, [h('tr', {}, head.map(function (c, i) { return h('th', { class: i >= numericFrom ? 'num' : '' }, c); }))]),
      h('tbody', {}, rows.map(function (r) { return h('tr', {}, r.map(function (c, i) { return h('td', { class: i >= numericFrom ? 'num' : '' }, c); })); }))
    ]);
  }

  function renderSummary() {
    app.appendChild(h('header', { class: 'top' }, [h('h1', {}, S.summary.title), h('span', { class: 'spacer' }), h('a', { href: '#' }, S.reviewLink)]));
    var page = h('div', { class: 'page' }, S.loading);
    app.appendChild(page);
    api('GET', '/api/summary').then(function (res) {
      var s = res.body; var T = S.summary;
      page.textContent = '';
      page.appendChild(h('h2', {}, T.overall));
      page.appendChild(table([T.total, T.verified, T.excluded, T.share], [[s.total, s.verified, s.excluded, pct(s.verifiedShare)]], 0));
      [['byTag', T.byTag], ['bySplit', T.bySplit]].forEach(function (pair) {
        page.appendChild(h('h2', {}, pair[1]));
        page.appendChild(table([T.name, T.total, T.verified, T.excluded, T.share],
          Object.keys(s[pair[0]]).map(function (k) { var x = s[pair[0]][k]; return [k, x.total, x.verified, x.excluded, pct(x.total === 0 ? null : x.verified / x.total)]; }), 1));
      });
      page.appendChild(h('h2', {}, T.corrections));
      page.appendChild(table([T.field, T.checked, T.corrected, T.errorRate, T.filledIn],
        Object.keys(s.corrections).map(function (k) { var c = s.corrections[k]; return [S.fields[k], c.checked, c.corrected, pct(c.errorRate), c.filledIn]; }), 1));
      page.appendChild(h('h2', {}, T.exclusions));
      page.appendChild(table([T.name, T.total], Object.keys(s.exclusions).map(function (k) { return [S.excludeReasons[k], s.exclusions[k]]; }), 1));
    });
  }

  // ---------- keyboard ----------
  window.addEventListener('mousemove', function (e) {
    if (!drag) return;
    drag.el.scrollLeft = drag.left - (e.clientX - drag.x); drag.el.scrollTop = drag.top - (e.clientY - drag.y);
  });
  window.addEventListener('mouseup', function () { if (drag) drag.el.classList.remove('dragging'); drag = null; });
  document.addEventListener('keydown', function (e) {
    if (location.hash === '#summary') return;
    var tag = e.target && e.target.tagName;
    var inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Escape') {
      if (st.excluding) { st.excluding = false; render(); } else if (inField) e.target.blur();
      return;
    }
    if (st.excluding) {
      var n = parseInt(e.key, 10);
      if (n >= 1 && n <= cfg.excludeReasons.length) { e.preventDefault(); exclude(cfg.excludeReasons[n - 1]); }
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && st.doc && st.amounts) {
      // Alt+G: gross/net of the line in focus; Alt+N: another tax line (e.code: Alt+letter gives other characters on a Mac)
      if (e.code === 'KeyG') { var li = focusedLine(); if (li >= 0) { e.preventDefault(); toggleMode(li); } return; }
      if (e.code === 'KeyN') { e.preventDefault(); addLine(); return; }
    }
    if (st.doc && st.viewer && (e.key === 'PageDown' || e.key === 'PageUp') && tag !== 'TEXTAREA' && tag !== 'SELECT' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); st.viewer.turn(e.key === 'PageDown' ? 1 : -1); return;
    }
    if (e.key === 'Enter') {
      if ((e.ctrlKey || e.metaKey) || (!e.shiftKey && !e.altKey && (tag === 'INPUT' || tag === undefined || tag === 'BODY' || tag === 'DIV'))) { e.preventDefault(); save(); }
      return;
    }
    if (inField || e.ctrlKey || e.metaKey || e.altKey || !st.doc) return;
    if (st.viewer && (e.key === '+' || e.key === '=')) { e.preventDefault(); st.viewer.zoom(1.25); }
    else if (st.viewer && (e.key === '-' || e.key === '_')) { e.preventDefault(); st.viewer.zoom(1 / 1.25); }
    else if (st.viewer && e.key === 'r') { e.preventDefault(); st.viewer.rotate(); }
    else if (st.viewer && e.key === ']') { e.preventDefault(); st.viewer.turn(1); }
    else if (st.viewer && e.key === '[') { e.preventDefault(); st.viewer.turn(-1); }
    else if (e.key === 'x') { e.preventDefault(); st.excluding = true; render(); }
    else if (e.key === 's') { e.preventDefault(); skip(); }
    else if (e.key === 'j' || e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); go(st.index + 1); }
    else if (e.key === 'k' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); go(st.index - 1); }
  });

  window.addEventListener('hashchange', function () { if (location.hash === '#summary') render(); else if (st.queue.length) { st.doc ? render() : open(nextOpen(-1)); } });
  window.addEventListener('beforeunload', function (e) { if (st.dirty) { e.preventDefault(); } });

  api('GET', '/api/state').then(function (res) {
    st.meta = res.body; st.queue = res.body.queue; st.includeReviewed = res.body.includeReviewed;
    if (location.hash === '#summary') { render(); return; }
    var start = st.includeReviewed ? 0 : nextOpen(-1);
    open(start < 0 || st.queue.length === 0 ? -1 : start);
  });
})();
`;

export const CLIENT_SCRIPT = CLIENT_SCRIPT_TEMPLATE.replace('__KIT_SOURCE__', () => KIT_SOURCE);
