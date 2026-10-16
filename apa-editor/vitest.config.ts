import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: {
            '@': path.resolve(__dirname, 'src'),
        },
    },
    test: {
        environment: 'node',
        testTimeout: 15_000,
        // Starting PGlite and applying the migrations in beforeAll takes well over the 10 s default
        // when the whole suite runs in parallel.
        hookTimeout: 60_000,
    },
});
