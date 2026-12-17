import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';

const repo = 'Phainon-agent';

export default defineConfig(({ command }) => ({
  base: process.env.SITE_BASE ?? (command === 'serve' ? '/' : `/${repo}/`),
  define: {
    __ROOM_FILM__: existsSync(new URL('./public/room.mp4', import.meta.url)),
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
}));
