/**
 * Single definition of a declared citation: the items of
 * `metadata.presentation.citations`, `{ text, sourceIds | sourceId, start? }`.
 *
 * The export validator and `applyOps` both read it from here. `applyOps` uses
 * it to refuse a malformed declaration at the moment the model writes it, so
 * the model can correct it in the same round instead of the user finding out
 * when Word export is rejected.
 */

export const CITATION_CONTRACT_HINT =
    'Contrato: metadata.presentation.citations = [{"text":"fragmento visible exacto","sourceIds":["id-de-la-referencia"],"start":<opcional, posición UTF-16>}]; '
    + 'las únicas claves reconocidas son text, sourceIds (o sourceId) y start; cada referencia declara un metadata.sourceId único.';

const CITATION_KEYS = new Set(['text', 'sourceId', 'sourceIds', 'start']);

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Literal and source ids of a well-formed declared citation, or `null`. */
export function readDeclaredCitation(raw: unknown): { text: string; sourceIds: string[] } | null {
    if (!isRecord(raw)) return null;
    const text = typeof raw.text === 'string' ? raw.text : '';
    const sourceIds = [
        ...(Array.isArray(raw.sourceIds) ? raw.sourceIds : []),
        raw.sourceId,
    ]
        .map(value => typeof value === 'string' ? value.trim() : '')
        .filter(Boolean);
    if (!text || sourceIds.length === 0) return null;
    return { text, sourceIds: Array.from(new Set(sourceIds)) };
}

/** Why one declared citation is malformed, or `null` when it is well formed. */
export function describeCitationItemProblem(raw: unknown, index: number): string | null {
    const position = index + 1;
    if (!isRecord(raw)) return `La cita declarada ${position} no es un objeto.`;
    if (readDeclaredCitation(raw)) return null;
    const unknownKeys = Object.keys(raw).filter(key => !CITATION_KEYS.has(key));
    const unknown = unknownKeys.length > 0 ? ` Claves no reconocidas: ${unknownKeys.join(', ')}.` : '';
    return `La cita declarada ${position} requiere text y al menos un sourceId.${unknown}`;
}

/** Problems of a `metadata.presentation` object; absent or non-object values declare nothing. */
export function findPresentationCitationProblems(presentation: unknown): string[] {
    if (!isRecord(presentation) || !Object.prototype.hasOwnProperty.call(presentation, 'citations')) return [];
    const citations = presentation.citations;
    if (!Array.isArray(citations)) return ['metadata.presentation.citations debe ser un arreglo.'];
    return citations.flatMap((citation, index) => describeCitationItemProblem(citation, index) ?? []);
}

/** Problems of the citations declared by a block. */
export function findBlockCitationProblems(block: unknown): string[] {
    const metadata = isRecord(block) ? block.metadata : undefined;
    return findPresentationCitationProblems(isRecord(metadata) ? metadata.presentation : undefined);
}

/**
 * Problems of a metadata patch (`update_metadata`). `null` removes a key when
 * the patch is merged, so it declares nothing and is not a malformed value.
 */
export function findMetadataPatchCitationProblems(patch: unknown): string[] {
    if (!isRecord(patch) || !isRecord(patch.presentation) || patch.presentation.citations === null) return [];
    return findPresentationCitationProblems(patch.presentation);
}

/** Feedback for a model that must resend blocks whose citation declarations are malformed. */
export function buildCitationCorrectionNotice(problems: string[]): string {
    return [
        '[CORRECCIÓN AUTOMÁTICA: tu salida anterior declara citas inválidas en metadata.presentation.citations.]',
        problems.slice(0, 5).join(' '),
        CITATION_CONTRACT_HINT,
        'Devuelve el JSON completo con los mismos bloques y corrige solo esas declaraciones.',
    ].join('\n');
}

export class CitationContractError extends Error {
    constructor(readonly stage: string, readonly problems: string[]) {
        super(`${stage} declaró citas inválidas. ${problems.slice(0, 5).join(' ')} ${CITATION_CONTRACT_HINT}`);
        this.name = 'CitationContractError';
    }
}

function describeBlock(block: unknown, index: number): string {
    const record = isRecord(block) ? block : {};
    const id = typeof record.id === 'string' && record.id ? ` id=${record.id}` : '';
    return `[${index}]${id} ${typeof record.type === 'string' ? record.type : 'Block'}`;
}

/**
 * Problems in the blocks whose citation declaration is new or edited compared
 * with `previous`. A declaration the document already had is left alone, so one
 * old malformed block cannot make every later whole-document rewrite fail.
 */
export function findChangedBlockCitationProblems(next: unknown[], previous: unknown[] = []): string[] {
    const declaredBefore = new Set(previous.map(block => JSON.stringify(
        isRecord(block) && isRecord(block.metadata) && isRecord(block.metadata.presentation)
            ? block.metadata.presentation.citations
            : undefined,
    )));
    return next.flatMap((block, index) => {
        const problems = findBlockCitationProblems(block);
        if (problems.length === 0) return [];
        const declared = (block as { metadata: { presentation: { citations?: unknown } } }).metadata.presentation.citations;
        if (declaredBefore.has(JSON.stringify(declared))) return [];
        return problems.map(problem => `${describeBlock(block, index)}: ${problem}`);
    });
}

/** Throws `CitationContractError` when `next` adds or edits a malformed citation declaration. */
export function assertCitationContract(next: unknown[], previous: unknown[], stage: string): void {
    const problems = findChangedBlockCitationProblems(next, previous);
    if (problems.length > 0) throw new CitationContractError(stage, problems);
}
