import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    vueDevTools(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    },
  },
  build: {
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      // output:{
      //   manualChunks(id) {
      //     if (id.includes('node_modules')) {
      //       return id.toString().split('node_modules/')[1].split('/')[0].toString();
      //     }
      //   }
      // }
    }
  },
  server: {
    proxy: {
      "/ws": {
        target: "http://localhost:9090",
        ws: true,
        // Preserve the browser Origin for the backend handshake allowlist.
        changeOrigin: false,
      },
      "/api/model-compressor": {
        target: "http://127.0.0.1:5179",
        changeOrigin: true,
      },
      "/api": {
        target: "http://localhost:9090",
        changeOrigin: true,
      },
      "/sys": {
        target: "http://localhost:9090",
        changeOrigin: true,
      }
    }
  }
})
