/**
 * The look of the sign-in and consent pages. Colours, type and space come from the shared design tokens
 * (`@marie/shared-ui/tokens.css`, served next to this file), so the pages follow the app's light and dark theme through
 * the browser's colour scheme. Served as a stylesheet from the page's own origin: the content security policy allows
 * `style-src 'self'` and nothing inline.
 */
export const PAGE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:var(--text-md)/var(--leading) var(--font-sans)}
.page{max-width:36rem;margin:0 auto;padding:var(--space-5) var(--space-4) var(--space-7)}
.top{display:flex;justify-content:space-between;align-items:center;gap:var(--space-3);margin-bottom:var(--space-5)}
.brand{font-weight:700;letter-spacing:.04em;color:var(--accent)}
.lang{display:flex;gap:var(--space-2);align-items:center;font-size:var(--text-sm);color:var(--text-muted)}
.lang a{color:var(--accent);padding:var(--space-2);min-height:var(--tap);display:inline-flex;align-items:center}
.lang a[aria-current="true"]{color:var(--text);font-weight:600;text-decoration:none}
main{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius-lg);padding:var(--space-5);box-shadow:var(--shadow)}
h1{font-size:var(--text-xl);line-height:1.3;margin:0 0 var(--space-3)}
p{margin:0 0 var(--space-3)}
a{color:var(--accent)}
a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
dl.facts{margin:var(--space-4) 0;display:grid;grid-template-columns:max-content 1fr;gap:var(--space-1) var(--space-4);font-size:var(--text-sm)}
dl.facts dt{color:var(--text-muted)}
dl.facts dd{margin:0;overflow-wrap:anywhere}
.notice{border:1px solid var(--line-strong);border-left-width:6px;border-radius:var(--radius);padding:var(--space-3);margin:var(--space-4) 0;background:var(--surface-sunken)}
.notice.warn{border-color:var(--warn);background:var(--warn-soft);color:var(--text)}
.notice.err{border-color:var(--danger);background:var(--danger-soft);color:var(--text)}
.notice strong{display:block}
label.field{display:block;margin:var(--space-3) 0;font-weight:600}
label.field input{display:block;width:100%;margin-top:var(--space-1);min-height:var(--tap);padding:var(--space-2) var(--space-3);font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--line-strong);border-radius:var(--radius)}
fieldset{border:0;margin:var(--space-4) 0;padding:0;min-width:0}
legend{padding:0;margin-bottom:var(--space-2);font-weight:600}
.scope-tools{display:flex;flex-wrap:wrap;gap:var(--space-2);margin-bottom:var(--space-2)}
.default-submit{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.scope{display:block;border:1px solid var(--line);border-radius:var(--radius);padding:var(--space-3);margin:var(--space-2) 0;background:var(--surface)}
.scope-head{display:flex;gap:var(--space-3);align-items:flex-start;cursor:pointer}
.scope-head input{margin-top:.3rem;width:1.25rem;height:1.25rem;flex:none}
.scope-title{font-weight:600}
.scope-text{display:block;color:var(--text-muted);font-size:var(--text-sm);margin-top:var(--space-1)}
.scope-risk{display:block;font-size:var(--text-sm);margin-top:var(--space-1)}
.scope details{margin:var(--space-2) 0 0 calc(1.25rem + var(--space-3));font-size:var(--text-sm)}
.scope summary{cursor:pointer;color:var(--accent);min-height:var(--tap);display:flex;align-items:center}
.scope ul{margin:var(--space-1) 0 0;padding-left:var(--space-4);color:var(--text-muted)}
.scope code{font-family:var(--font-mono);font-size:var(--text-xs);color:var(--text)}
.scope.disabled{opacity:.85}
.actions{display:flex;flex-wrap:wrap;gap:var(--space-3);margin-top:var(--space-4)}
button{font:inherit;min-height:var(--tap);padding:var(--space-2) var(--space-5);border-radius:var(--radius);border:1px solid var(--line-strong);background:var(--surface);color:var(--text);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
button.primary:hover{background:var(--accent-hover)}
@media (max-width:30rem){.page{padding:var(--space-4) var(--space-3) var(--space-6)}main{padding:var(--space-4)}dl.facts{grid-template-columns:1fr}.actions button{flex:1 1 100%}}
@media (prefers-reduced-motion:no-preference){button{transition:background-color .12s}}
`;
