import { currentOwnerId } from '@/lib/auth/owner';
import { isCommercialEdition } from '@/lib/edition';

/**
 * Limits for the Python chart renderer. The scripts only read a JSON spec (no code is run),
 * so the risks are resource use and leaking the server's environment:
 * - the child gets an allowlisted environment, never the API keys or DATABASE_URL;
 * - at most `CHART_MAX_CONCURRENCY` renders run at once (default 2), the rest wait in line;
 * - in the commercial edition each account renders one chart at a time.
 */

/** Variables Python and matplotlib need to start and find their caches; nothing secret. */
const PYTHON_ENV_ALLOWLIST = [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
    'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'LANG', 'LC_ALL', 'LC_CTYPE',
    'PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'MPLCONFIGDIR',
];

export function pythonEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env: Record<string, string> = {};
    for (const name of PYTHON_ENV_ALLOWLIST) {
        // Windows names are case-insensitive (`Path`): look them up without case.
        const key = Object.keys(source).find(candidate => candidate.toUpperCase() === name);
        const value = key ? source[key] : undefined;
        if (key && value !== undefined) env[key] = value;
    }
    // Error messages carry accents; on Windows Python would write them in the ANSI code page.
    env.PYTHONIOENCODING = 'utf-8';
    // Next's typings make NODE_ENV required on ProcessEnv; the child does not need it.
    return env as NodeJS.ProcessEnv;
}

export class ChartBusyError extends Error {
    constructor() {
        super('Ya hay una gráfica generándose para tu cuenta. Espera a que termine.');
    }
}

function maxConcurrency(): number {
    const value = Number(process.env.CHART_MAX_CONCURRENCY);
    return Number.isInteger(value) && value > 0 ? value : 2;
}

type QueueState = { running: number; waiting: Array<() => void>; owners: Set<string> };
const state: QueueState = ((globalThis as any).__apaChartQueue ??= { running: 0, waiting: [], owners: new Set<string>() });

/** Runs `render` when a slot is free. Throws ChartBusyError when this account already has one running. */
export async function withChartSlot<T>(render: () => Promise<T>): Promise<T> {
    const owner = isCommercialEdition() ? currentOwnerId() : null;
    if (owner !== null) {
        if (state.owners.has(owner)) throw new ChartBusyError();
        state.owners.add(owner);
    }
    try {
        if (state.running >= maxConcurrency()) await new Promise<void>(resolve => state.waiting.push(resolve));
        else state.running++;
        try {
            return await render();
        } finally {
            // Hand the slot straight to the next in line, or free it.
            const next = state.waiting.shift();
            if (next) next();
            else state.running--;
        }
    } finally {
        if (owner !== null) state.owners.delete(owner);
    }
}

export function resetChartQueueForTest() {
    state.running = 0;
    state.waiting.length = 0;
    state.owners.clear();
}
