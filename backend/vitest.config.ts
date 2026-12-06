import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// esbuild (Vitest's default transform) doesn't emit decorator metadata, which Nest's DI needs.
export default defineConfig({
  plugins: [swc.vite()],
  test: { include: ['test/**/*.test.ts'] },
});
