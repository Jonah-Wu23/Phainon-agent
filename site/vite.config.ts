import { defineConfig } from 'vite';

const repo = 'Phainon-agent';

export default defineConfig(({ command }) => ({
  base: process.env.SITE_BASE ?? (command === 'serve' ? '/' : `/${repo}/`),
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
}));
