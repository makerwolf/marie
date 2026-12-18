// Runs before the app: applies the stored theme and language to <html> so the first paint is right.
// Keep it tiny and free of dependencies; the same keys are used by src/app/theme.tsx and src/i18n/index.tsx.
// The colours of a chosen theme (ADR-0061) come from the copy `marie.themeColors`; src/app/themeColors.ts does the same in the app,
// and a test holds the two equal. The copy is read as strictly as the server reads a theme file: anything else is ignored as a whole.
(function () {
  var TOKENS = ['bg', 'surface', 'surface-sunken', 'line', 'line-strong', 'text', 'text-muted', 'accent', 'accent-hover', 'on-accent', 'accent-soft', 'danger', 'danger-soft', 'ok', 'ok-soft', 'warn', 'warn-soft', 'focus', 'shadow', 'backdrop'];
  var HEX6 = /^#[0-9a-fA-F]{6}$/;
  var HEX6_OR_8 = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

  function readPalette(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
    if (Object.keys(input).length !== TOKENS.length) return null;
    for (var i = 0; i < TOKENS.length; i += 1) {
      var value = input[TOKENS[i]];
      if (typeof value !== 'string' || !(TOKENS[i] === 'backdrop' ? HEX6_OR_8 : HEX6).test(value)) return null;
    }
    return input;
  }

  // 'standard', a copy with palettes, or null (nothing usable).
  function readCopy(raw) {
    if (raw === null) return null;
    if (raw === 'standard') return 'standard';
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    var keys = Object.keys(parsed);
    for (var i = 0; i < keys.length; i += 1) {
      if (keys[i] !== 'light' && keys[i] !== 'dark') return null;
    }
    var out = {};
    if (parsed.light !== undefined) {
      out.light = readPalette(parsed.light);
      if (out.light === null) return null;
    }
    if (parsed.dark !== undefined) {
      out.dark = readPalette(parsed.dark);
      if (out.dark === null) return null;
    }
    return out.light === undefined && out.dark === undefined ? null : out;
  }

  function rgbOf(hex) {
    return parseInt(hex.slice(1, 3), 16) + ' ' + parseInt(hex.slice(3, 5), 16) + ' ' + parseInt(hex.slice(5, 7), 16);
  }

  function setMeta(colour) {
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i += 1) {
      if (!metas[i].hasAttribute('data-original')) metas[i].setAttribute('data-original', metas[i].getAttribute('content') || '');
      metas[i].setAttribute('content', colour);
    }
  }

  try {
    var root = document.documentElement;
    var theme = localStorage.getItem('marie.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);

    var copy = readCopy(localStorage.getItem('marie.themeColors'));
    if (copy !== null) {
      root.setAttribute('data-theme-chosen', '');
      if (copy !== 'standard') {
        var mode;
        if (copy.light !== undefined && copy.dark === undefined) mode = 'light';
        else if (copy.dark !== undefined && copy.light === undefined) mode = 'dark';
        else if (theme === 'light' || theme === 'dark') mode = theme;
        else mode = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        var palette = copy[mode];
        root.setAttribute('data-theme', mode);
        for (var t = 0; t < TOKENS.length; t += 1) {
          if (TOKENS[t] !== 'shadow') root.style.setProperty('--' + TOKENS[t], palette[TOKENS[t]]);
        }
        var rgb = rgbOf(palette.shadow);
        var near = mode === 'light' ? '8%' : '40%';
        var far = mode === 'light' ? '10%' : '50%';
        root.style.setProperty('--shadow', '0 1px 2px rgb(' + rgb + ' / ' + near + '), 0 8px 24px rgb(' + rgb + ' / ' + far + ')');
        setMeta(palette.bg);
      }
    }

    var locale = localStorage.getItem('marie.locale');
    if (locale === 'de-AT' || locale === 'en') {
      root.setAttribute('lang', locale);
    } else {
      var languages = navigator.languages || [navigator.language || ''];
      for (var i = 0; i < languages.length; i += 1) {
        var primary = String(languages[i]).toLowerCase().split('-')[0];
        if (primary === 'de') { root.setAttribute('lang', 'de-AT'); break; }
        if (primary === 'en') { root.setAttribute('lang', 'en'); break; }
      }
    }
  } catch (error) {
    // Storage may be blocked: the app falls back to the system theme and the browser language.
  }
})();
