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
        // Half the cores: with every core busy, cold module loads inside a test approach the
        // timeout, and the run is no faster (about 30 s at 50 % against 40 s at 8 of 12 cores).
        maxWorkers: '50%',
    },
});
