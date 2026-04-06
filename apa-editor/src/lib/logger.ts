const verbose = process.env.VERBOSE === 'true';

if (verbose) {
    console.info('[logger] modo verbose activado');
}

export function log(...args: unknown[]): void {
    if (verbose) console.log(...args);
}

export function warn(...args: unknown[]): void {
    console.warn(...args);
}

export function error(...args: unknown[]): void {
    console.error(...args);
}

export function info(...args: unknown[]): void {
    if (verbose) console.info(...args);
}
