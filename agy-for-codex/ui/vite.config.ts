import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        format: 'iife',
        entryFileNames: 'assets/app.js',
        assetFileNames: 'assets/app.[ext]'
      }
    }
  },
  server: {
    port: 5179,
    proxy: {
      '/events': 'http://127.0.0.1:18929',
      '/snapshot': 'http://127.0.0.1:18929',
      '/tasks': 'http://127.0.0.1:18929',
      '/sessions': 'http://127.0.0.1:18929',
      '/warmup': 'http://127.0.0.1:18929',
      '/health': 'http://127.0.0.1:18929'
    }
  }
});
