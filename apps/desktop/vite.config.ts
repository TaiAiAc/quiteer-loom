import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
  },
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'vendor-tiptap';
          if (id.includes('@vean/ui')) return 'vendor-vean';
          if (id.includes('reka-ui') || id.includes('@floating-ui')) return 'vendor-reka';
          if (id.includes('@iconify')) return 'vendor-iconify';
          if (id.includes('@tauri-apps')) return 'vendor-tauri';
          if (id.includes('/vue/') || id.includes('\\vue\\') || id.includes('@vue/')) return 'vendor-vue';
        },
      },
    },
  },
});
