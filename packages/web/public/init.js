// Runs before the app: applies the stored theme and language to <html> so the first paint is right.
// Keep it tiny and free of dependencies; the same keys are used by src/app/theme.tsx and src/i18n/index.tsx.
(function () {
  try {
    var root = document.documentElement;
    var theme = localStorage.getItem('marie.theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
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
