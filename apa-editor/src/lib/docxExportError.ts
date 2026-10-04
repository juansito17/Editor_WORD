const MAX_LISTED_ISSUES = 5;
const GENERIC_MESSAGE = 'Error al generar el archivo DOCX.';

type ExportIssue = { severity?: unknown; message?: unknown };

/**
 * Turns a failed `/api/generate-docx` response into a message for the user.
 * The route answers 422 with the blocking validation issues, 413 when the
 * document is over its limits and 500 with the generator error; without this
 * every one of them reached the user as the same generic alert.
 */
export function describeDocxExportFailure(status: number, payload: unknown): string {
    const body = payload && typeof payload === 'object' ? payload as { error?: unknown; issues?: unknown } : {};
    const blocking = (Array.isArray(body.issues) ? body.issues as ExportIssue[] : [])
        .filter(issue => issue?.severity === 'error' && typeof issue.message === 'string')
        .map(issue => issue.message as string);

    if (status === 422 && blocking.length > 0) {
        const listed = blocking.slice(0, MAX_LISTED_ISSUES).map(message => `- ${message}`);
        const hidden = blocking.length - listed.length;
        return [
            `El documento tiene ${blocking.length} error${blocking.length === 1 ? '' : 'es'} de formato que impiden exportarlo a Word:`,
            ...listed,
            ...(hidden > 0 ? [`… y ${hidden} más.`] : []),
        ].join('\n');
    }

    const detail = typeof body.error === 'string' && body.error.trim() ? body.error.trim() : '';
    return detail ? `${GENERIC_MESSAGE} ${detail}` : GENERIC_MESSAGE;
}
