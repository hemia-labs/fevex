import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';
import starlight from '@astrojs/starlight';
import { color } from './src/styles/tokens.ts';

export default defineConfig({
  site: 'https://fevex.dev',

  integrations: [
    starlight({
      title: 'FEVEX',
      description:
        'Documentation for FEVEX, the code-first, provider-neutral Agent Engineering Framework for TypeScript.',
      logo: {
        src: './src/assets/fevex-wordmark.svg',
        replacesTitle: true,
      },
      favicon: '/favicon.svg',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/hemia-labs/fevex',
        },
      ],
      customCss: ['./src/styles/starlight-brand.css'],
      components: {
        ThemeProvider: './src/components/DocsThemeProvider.astro',
        PageTitle: './src/components/DocsPageTitle.astro',
      },
      expressiveCode: {
        defaultProps: {
          wrap: true,
          hangingIndent: 2,
          overridesByLang: {
            ts: { title: 'TypeScript' },
            bash: { title: 'Terminal', frame: 'code' },
            json: { title: 'JSON' },
            md: { title: 'Markdown' },
            text: { title: 'Text' },
          },
        },
        // Expressive Code needs literal colors at build time for syntax contrast checks.
        customizeTheme(theme) {
          const dark = theme.type === 'dark';
          theme.fg = dark ? color.warmIvory : color.graphite;
          theme.bg = dark ? color.obsidian : color.warmIvory;
          theme.colors['editor.foreground'] = theme.fg;
          theme.colors['editor.background'] = theme.bg;
          theme.settings = [
            { scope: ['keyword', 'storage'], settings: { foreground: dark ? color.rubyText : color.rubyRed } },
            { scope: ['string'], settings: { foreground: dark ? '#F8B6C2' : '#991B39' } },
            { scope: ['comment', 'punctuation'], settings: { foreground: dark ? color.silverMist : '#545B66' } },
          ];
        },
        styleOverrides: {
          borderRadius: 'var(--docs-panel-radius)',
          borderColor: 'var(--sl-color-hairline-light)',
          codeFontFamily: 'var(--brand-font-mono)',
          codeFontSize: '0.8125rem',
          codeLineHeight: '1.6',
          codePaddingBlock: 'var(--docs-panel-pad)',
          codePaddingInline: 'var(--docs-panel-pad)',
        },
      },
      sidebar: [
        {
          label: 'Getting started',
          items: [
            { label: 'Overview', slug: 'docs' },
            { label: 'Install', slug: 'docs/install' },
            { label: 'Quickstart', slug: 'docs/quickstart' },
            { label: 'Templates & debugging', slug: 'docs/development' },
            { label: 'Local Studio', slug: 'docs/studio' },
          ],
        },
        {
          label: 'Core concepts',
          items: [
            { label: 'Agents', slug: 'docs/agents' },
            { label: 'Tools', slug: 'docs/tools' },
            { label: 'Models', slug: 'docs/models' },
            { label: 'Knowledge & skills', slug: 'docs/knowledge' },
          ],
        },
        {
          label: 'Durable execution',
          items: [
            { label: 'Workflows & teams', slug: 'docs/workflows' },
            { label: 'Evaluations & release gates', slug: 'docs/evals' },
            { label: 'Operations & soak tests', slug: 'docs/operations' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Adapters', slug: 'docs/adapters' },
            { label: 'Channels & resolvers', slug: 'docs/channels' },
            { label: 'Slack', slug: 'docs/slack' },
            { label: 'Package subpaths', slug: 'docs/packages' },
            { label: 'Status & scope', slug: 'docs/status' },
            { label: 'Compatibility & releases', slug: 'docs/compatibility' },
          ],
        },
      ],
    }),
  ],

  vite: {
    plugins: [tailwindcss()],
  },
});
