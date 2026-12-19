import { h } from 'vue';
import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import '@fontsource-variable/inter';
import AlphaNotice from './AlphaNotice.vue';
import Flow from './Flow.vue';
import Shot from './Shot.vue';
import './custom.css';

// The default theme of VitePress with MARIE's own colours, type and home page. The fonts come with the site: a
// visitor's browser asks no other server for anything.
export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'doc-before': () => h(AlphaNotice) }),
  enhanceApp({ app }) {
    app.component('Shot', Shot);
    app.component('Flow', Flow);
  },
} satisfies Theme;
