/**
 * Which files of a code project are worth sending to the agent. Shared by the browser,
 * which zips the chosen folder, and the server, which indexes any ZIP it receives.
 */

/** Largest ZIP accepted: the API proxy buffers bodies up to 30 MB. */
export const MAX_PROJECT_ZIP_BYTES = 28 * 1024 * 1024;
export const MAX_PROJECT_FILES = 5000;
/** Larger text files are usually generated (bundles, dumps, datasets). */
export const MAX_PROJECT_TEXT_BYTES = 1024 * 1024;
export const MAX_PROJECT_IMAGE_BYTES = 5 * 1024 * 1024;

const IGNORED_DIRECTORIES = new Set([
    'node_modules', '.git', '.hg', '.svn', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache',
    'dist', 'build', 'out', 'coverage', '.nyc_output', 'target', 'obj', 'vendor', 'bower_components',
    '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.ipynb_checkpoints',
    '.gradle', '.idea', '.vs', '.dart_tool', 'Pods', 'DerivedData', '.terraform', '.serverless', '.expo',
]);
const IGNORED_FILES = new Set([
    'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'composer.lock', 'Cargo.lock', 'poetry.lock', 'Pipfile.lock', 'Gemfile.lock',
    '.DS_Store', 'Thumbs.db', 'tsconfig.tsbuildinfo',
]);
const BINARY_EXTENSIONS = new Set([
    'exe', 'dll', 'so', 'dylib', 'o', 'a', 'lib', 'class', 'jar', 'war', 'pyc', 'pyo', 'wasm', 'node',
    'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
    'mp3', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wav', 'ogg', 'flac', 'm4a',
    'woff', 'woff2', 'ttf', 'otf', 'eot', 'ico', 'icns', 'psd', 'ai', 'sketch', 'fig',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'sqlite', 'sqlite3', 'db', 'mdb', 'pkl', 'pt', 'onnx', 'h5', 'npy', 'npz', 'parquet', 'bin', 'dat', 'iso', 'dmg',
]);
export const PROJECT_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

function extension(path: string): string {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Secrets never leave the user's machine, even when the folder contains them. */
export function isSecretFile(path: string): boolean {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (name === '.env' || (name.startsWith('.env.') && !/\.(example|sample|template|dist)$/.test(name))) return true;
    if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/.test(name) || name === '.npmrc' || name === '.pypirc' || name === '.netrc') return true;
    return ['pem', 'key', 'p12', 'pfx', 'keystore', 'jks'].includes(extension(name));
}

/**
 * Why a project file is left out, or null when it is kept. `path` is relative to the
 * project root with forward slashes.
 */
export function projectSkipReason(path: string, size: number): string | null {
    const segments = path.split('/');
    if (segments.slice(0, -1).some(segment => IGNORED_DIRECTORIES.has(segment))) return 'dependencias o compilados';
    const name = segments[segments.length - 1];
    if (IGNORED_FILES.has(name)) return 'archivo generado';
    if (isSecretFile(path)) return 'credenciales';
    const ext = extension(name);
    if (BINARY_EXTENSIONS.has(ext)) return 'binario';
    if (PROJECT_IMAGE_TYPES[ext]) return size > MAX_PROJECT_IMAGE_BYTES ? 'imagen demasiado grande' : null;
    return size > MAX_PROJECT_TEXT_BYTES ? 'archivo demasiado grande' : null;
}

export function projectImageMimeType(path: string): string | undefined {
    return PROJECT_IMAGE_TYPES[extension(path)];
}
