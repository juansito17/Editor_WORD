// `predev` hook: makes sure Docker Desktop and the Postgres container are up before `next dev`.
// Never blocks the dev server: on any failure it prints a warning and exits 0.
// Skip with SKIP_DB=1, or set STORAGE_BACKEND=file to use the JSON files under data/.
// `--database <name>` also creates that database in the container when it is missing
// (`dev:commercial` keeps its accounts and documents apart from the personal edition's).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const DOCKER_READY_TIMEOUT_MS = 120_000;

function log(message) {
    console.log(`[db] ${message}`);
}

function warn(message) {
    console.warn(`\n[db] ⚠ ${message}\n`);
}

// Same precedence as Next.js: process env > .env.local > .env.
function readEnv() {
    const env = {};
    for (const file of ['.env', '.env.local']) {
        const full = path.join(process.cwd(), file);
        if (!existsSync(full)) continue;
        for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
            const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
            if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
        }
    }
    return { ...env, ...process.env };
}

function needsPostgres(env) {
    const backend = env.STORAGE_BACKEND?.trim().toLowerCase();
    if (backend === 'file') return false;
    if (backend === 'postgres') return true;
    return Boolean(env.DATABASE_URL);
}

function docker(args, options = {}) {
    return spawnSync('docker', args, { stdio: 'ignore', ...options });
}

function dockerDaemonReady() {
    return docker(['info']).status === 0;
}

function dockerDesktopCandidates() {
    if (process.platform === 'win32') {
        return [
            process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'DockerDesktop', 'Docker Desktop.exe'),
            process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Docker', 'Docker', 'Docker Desktop.exe'),
        ].filter(Boolean);
    }
    return [];
}

function startDockerDesktop() {
    if (process.platform === 'darwin') {
        return spawnSync('open', ['-a', 'Docker'], { stdio: 'ignore' }).status === 0;
    }
    const exe = dockerDesktopCandidates().find(candidate => existsSync(candidate));
    if (!exe) return false;
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return true;
}

async function waitForDocker() {
    const deadline = Date.now() + DOCKER_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (dockerDaemonReady()) return true;
        await new Promise(resolve => setTimeout(resolve, 2_000));
    }
    return false;
}

async function main() {
    const env = readEnv();
    if (env.SKIP_DB === '1' || !needsPostgres(env)) return;

    if (docker(['--version']).error) {
        warn('Docker no está instalado o no está en el PATH. Instálalo o usa STORAGE_BACKEND=file.');
        return;
    }

    if (!dockerDaemonReady()) {
        if (!startDockerDesktop()) {
            warn('Docker no está corriendo y no se pudo abrir Docker Desktop. Ábrelo y ejecuta `npm run db:up`.');
            return;
        }
        log('Abriendo Docker Desktop…');
        if (!(await waitForDocker())) {
            warn('Docker Desktop no respondió a tiempo. Cuando esté listo ejecuta `npm run db:up`.');
            return;
        }
    }

    log('Levantando Postgres (docker compose up -d --wait)…');
    const result = docker(['compose', 'up', '-d', '--wait'], { stdio: 'inherit' });
    if (result.status !== 0) {
        warn('No se pudo levantar el contenedor de Postgres. Revisa `docker compose logs postgres`.');
        return;
    }
    log('Postgres listo.');

    const index = process.argv.indexOf('--database');
    const database = index >= 0 ? process.argv[index + 1] : undefined;
    if (database) ensureDatabase(database);
}

function ensureDatabase(name) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) {
        warn(`Nombre de base de datos inválido: ${name}`);
        return;
    }
    const exists = spawnSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'apa', '-d', 'apa_editor', '-tAc', `select 1 from pg_database where datname = '${name}'`], { encoding: 'utf8' });
    if (exists.status !== 0) {
        warn(`No se pudo comprobar la base ${name}.`);
        return;
    }
    if (exists.stdout.trim() === '1') return;
    if (docker(['compose', 'exec', '-T', 'postgres', 'createdb', '-U', 'apa', name]).status !== 0) {
        warn(`No se pudo crear la base ${name}.`);
        return;
    }
    log(`Base de datos ${name} creada.`);
}

main().catch(error => warn(`Error inesperado: ${error?.message ?? error}`));
