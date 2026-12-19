import { defineConfig, type DefaultTheme } from 'vitepress';
import { REPOSITORY_URL, SITE_BASE, commandGroups, decisionRecords, githubSlug, handbookGroups } from '../sources.mjs';

// The navigation is read from the documents: the groups of the handbook from its index page, the decisions from
// their files. A new handbook page appears on the website once docs/handbuch/README.md lists it.

const handbookSidebar: DefaultTheme.SidebarItem[] = [
  { text: 'Handbuch', items: [{ text: 'Überblick', link: '/handbuch/' }] },
  ...handbookGroups().map((group) => ({
    text: group.title,
    collapsed: false,
    items: group.pages.map((page) => ({ text: page.title, link: `/handbuch/${page.file.replace(/README\.md$/, '').replace(/\.md$/, '')}` })),
  })),
];

const commandSidebar: DefaultTheme.SidebarItem[] = [
  { text: 'Handbuch', items: [{ text: 'Zurück zum Handbuch', link: '/handbuch/' }] },
  {
    text: 'Befehlsreferenz',
    items: [
      { text: 'Überblick', link: '/handbuch/befehle/' },
      ...commandGroups().map((group) => ({ text: `${group.name}.*`, link: `/handbuch/befehle/${group.name}` })),
    ],
  },
];

const backgroundSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Hintergründe',
    items: [
      { text: 'Warum MARIE', link: '/hintergrund/warum-marie' },
      { text: 'Grundsätze', link: '/hintergrund/grundsaetze' },
      { text: 'MARIE und KI-Agenten', link: '/hintergrund/ki-agenten' },
      { text: 'Wie MARIE entsteht', link: '/hintergrund/wie-marie-entsteht' },
    ],
  },
  {
    text: 'Weiter',
    items: [
      { text: 'Rundgang in Bildern', link: '/rundgang' },
      { text: 'Ausprobieren', link: '/ausprobieren' },
      { text: 'Mitmachen', link: '/mitmachen' },
    ],
  },
];

const developmentSidebar: DefaultTheme.SidebarItem[] = [
  {
    text: 'Development',
    items: [
      { text: 'Overview', link: '/en/development/' },
      { text: 'Vision', link: '/en/development/vision' },
      { text: 'Architecture', link: '/en/development/architecture' },
      { text: 'Data model', link: '/en/development/data-model' },
      { text: 'Roadmap', link: '/en/development/roadmap' },
      { text: 'Deployment', link: '/en/development/deployment' },
      { text: 'Contributing', link: '/en/development/contributing' },
      { text: 'Command reference (German frame)', link: '/handbuch/befehle/' },
    ],
  },
  {
    text: 'Architecture decisions',
    collapsed: false,
    items: [
      { text: 'About the records', link: '/en/development/adr/' },
      ...decisionRecords().map((record) => ({ text: `${record.number} ${record.title}`, link: `/en/development/adr/${record.file.replace(/\.md$/, '')}` })),
    ],
  },
];

// VitePress sends this function to the browser as text, so it can use nothing from this file: the address of the
// repository stands in it as it stands in sources.mjs.
const editLink = (label: string): DefaultTheme.EditLink => ({
  text: label,
  pattern: ({ filePath, frontmatter }) => `https://github.com/makerwolf/marie/blob/main/${frontmatter['sourcePath'] ?? `site/pages/${filePath}`}`,
});

export default defineConfig({
  srcDir: '.content',
  base: SITE_BASE,
  title: 'MARIE',
  titleTemplate: ':title · MARIE',
  cleanUrls: true,
  lastUpdated: false,
  // Addresses of an installation on the reader's own machine.
  ignoreDeadLinks: [/^https?:\/\/(localhost|127\.0\.0\.1)/],
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${SITE_BASE}mark.svg` }],
    ['meta', { name: 'theme-color', content: '#2563eb' }],
  ],
  markdown: {
    anchor: { slugify: githubSlug },
    toc: { slugify: githubSlug },
  },
  themeConfig: {
    logo: '/mark.svg',
    socialLinks: [{ icon: 'github', link: REPOSITORY_URL }],
    search: {
      provider: 'local',
      options: {
        locales: {
          root: {
            translations: {
              button: { buttonText: 'Suchen', buttonAriaLabel: 'Suchen' },
              modal: {
                displayDetails: 'Details anzeigen',
                resetButtonTitle: 'Suche zurücksetzen',
                backButtonTitle: 'Suche schließen',
                noResultsText: 'Nichts gefunden für',
                footer: { selectText: 'öffnen', navigateText: 'wechseln', closeText: 'schließen' },
              },
            },
          },
        },
      },
    },
  },
  locales: {
    root: {
      label: 'Deutsch',
      lang: 'de-AT',
      description: 'Open-Source-Buchhaltung für Selbständige und Einzelunternehmen: vom Angebot bis zum Finanzamt, auf dem eigenen Rechner.',
      themeConfig: {
        nav: [
          { text: 'Rundgang', link: '/rundgang' },
          { text: 'Handbuch', link: '/handbuch/', activeMatch: '^/handbuch/' },
          { text: 'Hintergründe', link: '/hintergrund/warum-marie', activeMatch: '^/hintergrund/' },
          { text: 'Ausprobieren', link: '/ausprobieren' },
          { text: 'Mitmachen', link: '/mitmachen' },
          { text: 'Für Entwickler', link: '/entwicklung' },
        ],
        sidebar: {
          '/handbuch/befehle/': commandSidebar,
          '/handbuch/': handbookSidebar,
          '/hintergrund/': backgroundSidebar,
        },
        editLink: editLink('Diese Seite auf GitHub ansehen oder verbessern'),
        outline: { level: [2, 3], label: 'Auf dieser Seite' },
        docFooter: { prev: 'Vorige Seite', next: 'Nächste Seite' },
        darkModeSwitchLabel: 'Erscheinungsbild',
        lightModeSwitchTitle: 'Zum hellen Erscheinungsbild wechseln',
        darkModeSwitchTitle: 'Zum dunklen Erscheinungsbild wechseln',
        sidebarMenuLabel: 'Menü',
        returnToTopLabel: 'Zurück nach oben',
        langMenuLabel: 'Sprache wechseln',
        skipToContentLabel: 'Zum Inhalt springen',
        notFound: {
          title: 'Seite nicht gefunden',
          quote: 'Diese Seite gibt es nicht oder nicht mehr.',
          linkText: 'Zur Startseite',
          linkLabel: 'Zur Startseite',
        },
        footer: {
          message: 'Freie Software unter der EUPL-1.2. MARIE ist keine Steuerberatung.',
          copyright: 'Alpha-Version: nicht für die echte Buchhaltung bereit.',
        },
      },
    },
    en: {
      label: 'English',
      lang: 'en',
      description: 'Open-source bookkeeping for the self-employed: from the estimate to the tax office, on your own machine.',
      themeConfig: {
        nav: [
          { text: 'Development', link: '/en/development/', activeMatch: '^/en/development/' },
          { text: 'Decisions', link: '/en/development/adr/', activeMatch: '^/en/development/adr/' },
          { text: 'Handbook (German)', link: '/handbuch/' },
        ],
        sidebar: { '/en/development/': developmentSidebar },
        editLink: editLink('View or improve this page on GitHub'),
        outline: { level: [2, 3] },
        footer: {
          message: 'Free software under the EUPL-1.2. MARIE is not tax advice.',
          copyright: 'Alpha: not ready for real bookkeeping.',
        },
      },
    },
  },
});
