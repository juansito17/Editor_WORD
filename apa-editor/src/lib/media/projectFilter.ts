/**
 * Which files of an uploaded folder are worth sending to the agent. Shared by the browser,
 * which zips the chosen folder, and the server, which indexes any ZIP it receives.
 * A folder can be a code project or any set of documents (thesis, course, policies, data).
 */

/** Largest folder ZIP; bigger than one request, so it is uploaded in parts. */
export const MAX_PROJECT_ZIP_BYTES = 250 * 1024 * 1024;
export const MAX_PROJECT_FILES = 5000;
/** Larger code/text files are usually generated (bundles, dumps). */
export const MAX_PROJECT_TEXT_BYTES = 1024 * 1024;
/** Data files (CSV, TSV) are read by ranges and queried, so they may be larger. */
export const MAX_PROJECT_DATA_BYTES = 30 * 1024 * 1024;
export const MAX_PROJECT_DOCUMENT_BYTES = 40 * 1024 * 1024;
export const MAX_PROJECT_IMAGE_BYTES = 5 * 1024 * 1024;

const IGNORED_DIRECTORIES = new Set([
    'node_modules', '.git', '.hg', '.svn', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache',
    'dist', 'build', 'out', 'coverage', '.nyc_output', 'target', 'obj', 'vendor', 'bower_components',
    '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.ipynb_checkpoints',
    '.gradle', '.idea', '.vs', '.dart_tool', 'Pods', 'DerivedData', '.terraform', '.serverless', '.expo',
]);
const IGNORED_FILES = new Set([
    'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'composer.lock', 'Cargo.lock', 'poetry.lock', 'Pipfile.lock', 'Gemfile.lock',
    '.DS_Store', 'Thumbs.db', 'desktop.ini', 'tsconfig.tsbuildinfo',
]);
const BINARY_EXTENSIONS = new Set([
    'exe', 'dll', 'so', 'dylib', 'o', 'a', 'lib', 'class', 'jar', 'war', 'pyc', 'pyo', 'wasm', 'node',
    'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
    'mp3', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wav', 'ogg', 'flac', 'm4a',
    'woff', 'woff2', 'ttf', 'otf', 'eot', 'ico', 'icns', 'psd', 'ai', 'sketch', 'fig',
    'sqlite', 'sqlite3', 'db', 'mdb', 'pkl', 'pt', 'onnx', 'h5', 'npy', 'npz', 'parquet', 'bin', 'dat', 'iso', 'dmg',
]);
/** Old binary Office formats: their text cannot be read here. */
const LEGACY_OFFICE = new Set(['doc', 'xls', 'ppt']);
export const PROJECT_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** Documents whose text is extracted on upload. */
export const PROJECT_DOCUMENT_FORMATS = ['pdf', 'docx', 'xlsx', 'pptx'] as const;
export type ProjectDocumentFormat = typeof PROJECT_DOCUMENT_FORMATS[number];
const DATA_EXTENSIONS = new Set(['csv', 'tsv']);

export function fileExtension(path: string): string {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function projectDocumentFormat(path: string): ProjectDocumentFormat | undefined {
    const ext = fileExtension(path);
    return (PROJECT_DOCUMENT_FORMATS as readonly string[]).includes(ext) ? ext as ProjectDocumentFormat : undefined;
}

export function isProjectDataFile(path: string): boolean {
    return DATA_EXTENSIONS.has(fileExtension(path));
}

/** Secrets never leave the user's machine, even when the folder contains them. */
export function isSecretFile(path: string): boolean {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (name === '.env' || (name.startsWith('.env.') && !/\.(example|sample|template|dist)$/.test(name))) return true;
    if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/.test(name) || name === '.npmrc' || name === '.pypirc' || name === '.netrc') return true;
    return ['pem', 'key', 'p12', 'pfx', 'keystore', 'jks'].includes(fileExtension(name));
}

/**
 * Why a file is left out, or null when it is kept. `path` is relative to the folder root
 * with forward slashes.
 */
export function projectSkipReason(path: string, size: number): string | null {
    const segments = path.split('/');
    if (segments.slice(0, -1).some(segment => IGNORED_DIRECTORIES.has(segment))) return 'dependencias o compilados';
    const name = segments[segments.length - 1];
    if (IGNORED_FILES.has(name) || name.startsWith('~$')) return 'archivo generado o temporal';
    if (isSecretFile(path)) return 'credenciales';
    const ext = fileExtension(name);
    if (LEGACY_OFFICE.has(ext)) return `formato antiguo (.${ext}); guárdalo como .${ext}x para que se lea`;
    if (BINARY_EXTENSIONS.has(ext)) return 'binario';
    if (PROJECT_IMAGE_TYPES[ext]) return size > MAX_PROJECT_IMAGE_BYTES ? 'imagen de más de 5 MB' : null;
    if (projectDocumentFormat(path)) return size > MAX_PROJECT_DOCUMENT_BYTES ? 'documento de más de 40 MB' : null;
    if (DATA_EXTENSIONS.has(ext)) return size > MAX_PROJECT_DATA_BYTES ? 'datos de más de 30 MB' : null;
    return size > MAX_PROJECT_TEXT_BYTES ? 'archivo de texto de más de 1 MB' : null;
}

export function projectImageMimeType(path: string): string | undefined {
    return PROJECT_IMAGE_TYPES[fileExtension(path)];
}

/** Files already compressed are stored as is in the ZIP; compressing them again only costs time. */
export function isCompressedFormat(path: string): boolean {
    return Boolean(PROJECT_IMAGE_TYPES[fileExtension(path)] || projectDocumentFormat(path));
}
