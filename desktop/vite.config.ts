import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => mode === 'remote' ? {
  root: 'src/mobile',
  publicDir: '../../public',
  plugins: [react()],
  build: { outDir: '../../dist/mobile', emptyOutDir: true },
} : {
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        partner: 'src/windows/stage-3d/partner/index.html',
      },
    },
  },
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  clearScreen: false,
});
