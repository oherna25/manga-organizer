import { defineConfig } from 'vite';
import malProfile from './api/mal.js';

function profileRoute(server) {
  server.middlewares.use('/api/mal', malProfile);
}

export default defineConfig({
  plugins: [{ name: 'mal-profile', configureServer: profileRoute, configurePreviewServer: profileRoute }],
});
