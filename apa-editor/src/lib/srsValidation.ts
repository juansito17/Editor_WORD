import type { FormatIssue } from './formatValidation';
import { computeSrsStructure, getSrsHeadingLevel } from './srsNumbering';
import { SRS_REQUIRED_SECTION_IDS, hasSrsPlaceholder } from './srsTemplate';

/**
 * Advisory checks for an IEEE 830 (SRS) document. They compare explicit,
 * model-declared handles (`metadata.srsSection`, `metadata.srsRequirement`,
 * block types) and never classify prose, so they work in any language. Every
 * issue is a warning: an incomplete SRS can still be exported.
 */

const REQUIREMENT_TYPES = new Set(['requirement', 'constraint']);
const REQUIREMENT_PRIORITIES = new Set(['high', 'medium', 'low']);
const MANUAL_NUMBER_RE = /^\s*\d+(?:\.\d+)*[.)]?\s+\S/;

function metadataOf(block: any): Record<string, unknown> {
    const metadata = block?.metadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata as Record<string, unknown>
        : {};
}

function srsSectionOf(block: any): string {
    const value = metadataOf(block).srsSection;
    return typeof value === 'string' ? value : '';
}

function isBlank(value: unknown): boolean {
    return typeof value !== 'string' || value.trim().length === 0;
}

function list(ids: string[], limit = 8): string {
    return ids.length > limit ? `${ids.slice(0, limit).join(', ')}…` : ids.join(', ');
}

export function validateSrs(blocks: any[]): FormatIssue[] {
    const issues: FormatIssue[] = [];
    const safeBlocks = Array.isArray(blocks) ? blocks : [];
    const push = (issue: FormatIssue) => issues.push(issue);

    const cover = safeBlocks.find(block => block?.type === 'TitlePage');
    if (!cover) {
        push({ code: 'SRS_COVER_MISSING', severity: 'warning', message: 'La SRS no contiene una portada (bloque TitlePage con título, proyecto y revisión).', fixable: true });
    } else {
        const metadata = metadataOf(cover);
        const blockId = String(cover.id ?? '');
        if (isBlank(metadata.title)) push({ code: 'SRS_TITLE_MISSING', severity: 'warning', blockId, message: 'La portada de la SRS no declara el título del documento.', fixable: true });
        if (isBlank(metadata.project)) push({ code: 'SRS_PROJECT_MISSING', severity: 'warning', blockId, message: 'La portada de la SRS no declara el nombre del proyecto.', fixable: true });
        if (isBlank(metadata.revision)) push({ code: 'SRS_REVISION_MISSING', severity: 'warning', blockId, message: 'La portada de la SRS no declara la revisión del documento.', fixable: true });
    }

    if (!safeBlocks.some(block => block?.type === 'TableOfContents')) {
        push({ code: 'SRS_TOC_MISSING', severity: 'warning', message: 'La SRS no contiene tabla de contenido (bloque TableOfContents).', fixable: true });
    }

    const declaredSections = safeBlocks
        .map(srsSectionOf)
        .filter(Boolean);
    if (declaredSections.length === 0) {
        push({
            code: 'SRS_STRUCTURE_MISSING',
            severity: 'warning',
            message: 'El documento no sigue la plantilla IEEE 830: ningún bloque declara metadata.srsSection. Reestructúralo con la plantilla completa.',
            fixable: true,
        });
    } else {
        const headingSections = safeBlocks
            .filter(block => getSrsHeadingLevel(block) > 0)
            .map(srsSectionOf)
            .filter(Boolean);
        if (!headingSections.includes('document-control')) {
            push({ code: 'SRS_DOCUMENT_CONTROL_MISSING', severity: 'warning', message: 'Falta el apartado «Ficha del documento» (srsSection "document-control").', fixable: true });
        }
        const missing = SRS_REQUIRED_SECTION_IDS.filter(id => !headingSections.includes(id));
        if (missing.length > 0) {
            push({
                code: 'SRS_SECTION_MISSING',
                severity: 'warning',
                message: `Faltan secciones de la plantilla IEEE 830: ${list([...missing])}. Si no aplican, inclúyelas con el texto «NA» y su justificación.`,
                fixable: true,
            });
        }
        const present = headingSections.filter(id => SRS_REQUIRED_SECTION_IDS.includes(id));
        const expectedOrder = SRS_REQUIRED_SECTION_IDS.filter(id => present.includes(id));
        const outOfOrder = present.some((id, position) => id !== expectedOrder[position]);
        if (outOfOrder) {
            push({ code: 'SRS_SECTION_ORDER', severity: 'warning', message: 'Las secciones de la SRS no siguen el orden de la plantilla IEEE 830.', fixable: true });
        }
    }

    // Headings: numbers are automatic, levels must not be skipped.
    const { levels } = computeSrsStructure(safeBlocks);
    let previousNumberedLevel = 0;
    safeBlocks.forEach((block, index) => {
        const level = levels.get(index) ?? 0;
        if (block?.type === 'Heading6') {
            push({ code: 'SRS_HEADING_LEVEL_UNSUPPORTED', severity: 'warning', blockId: String(block.id ?? index), message: 'La SRS numera títulos hasta Heading5; Heading6 no se numera.', fixable: true });
        }
        if (level === 0) return;
        if (MANUAL_NUMBER_RE.test(String(block.text ?? ''))) {
            push({ code: 'SRS_HEADING_MANUAL_NUMBER', severity: 'warning', blockId: String(block.id ?? index), message: `El título «${String(block.text).trim().slice(0, 60)}» lleva un número escrito a mano; la numeración de la SRS es automática.`, fixable: true });
        }
        if (block.type === 'ReferenceHeading' || block?.metadata?.presentation?.numbered === false) return;
        if (previousNumberedLevel > 0 && level > previousNumberedLevel + 1) {
            push({ code: 'SRS_HEADING_LEVEL_SKIPPED', severity: 'warning', blockId: String(block.id ?? index), message: `El título «${String(block.text ?? '').trim().slice(0, 60)}» salta de nivel ${previousNumberedLevel} a ${level}; la numeración mostraría un 0.`, fixable: true });
        }
        previousNumberedLevel = level;
    });

    // Requirements: stable ids and machine-readable type/priority.
    const seenIds = new Map<string, number>();
    safeBlocks.forEach((block, index) => {
        const requirement = metadataOf(block).srsRequirement;
        if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) return;
        const record = requirement as Record<string, unknown>;
        const blockId = String(block.id ?? index);
        const id = typeof record.id === 'string' ? record.id.trim() : '';
        if (!id) {
            push({ code: 'SRS_REQUIREMENT_ID_MISSING', severity: 'warning', blockId, message: 'Un requisito no tiene identificador estable (metadata.srsRequirement.id).', fixable: true });
        } else {
            seenIds.set(id, (seenIds.get(id) ?? 0) + 1);
        }
        const typeOk = typeof record.type === 'string' && REQUIREMENT_TYPES.has(record.type);
        const priorityOk = typeof record.priority === 'string' && REQUIREMENT_PRIORITIES.has(record.priority);
        if (id && (!typeOk || !priorityOk)) {
            push({ code: 'SRS_REQUIREMENT_INCOMPLETE', severity: 'warning', blockId, message: `El requisito ${id} no declara tipo (requirement/constraint) y prioridad (high/medium/low) en metadata.srsRequirement.`, fixable: true });
        }
    });
    // A requirement table belongs right under its heading; a table preceded by body text usually means the group was split or shuffled.
    safeBlocks.forEach((block, index) => {
        const requirement = metadataOf(block).srsRequirement;
        if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) return;
        const previous = safeBlocks[index - 1];
        if (index > 0 && getSrsHeadingLevel(previous) === 0) {
            const id = typeof (requirement as Record<string, unknown>).id === 'string' ? String((requirement as Record<string, unknown>).id).trim() : '';
            push({
                code: 'SRS_REQUIREMENT_ORPHAN',
                severity: 'warning',
                blockId: String(block.id ?? index),
                message: `La tabla del requisito${id ? ` ${id}` : ''} no está justo debajo de su título; el requisito debe ir como título + tabla + descripción consecutivos.`,
                fixable: true,
            });
        }
    });
    for (const [id, count] of seenIds) {
        if (count > 1) {
            push({ code: 'SRS_REQUIREMENT_ID_DUPLICATE', severity: 'warning', message: `El identificador de requisito ${id} se repite en ${count} requisitos.`, fixable: true });
        }
    }

    // Unfinished template placeholders, reported once.
    const placeholderCount = safeBlocks.filter(block => hasSrsPlaceholder(block?.text)).length;
    if (placeholderCount > 0) {
        push({
            code: 'SRS_PLACEHOLDER_CONTENT',
            severity: 'warning',
            message: `La SRS conserva ${placeholderCount} bloque${placeholderCount === 1 ? '' : 's'} con marcadores [Completar]. Sustitúyelos por contenido o márcalos como no aplicables (NA) con justificación.`,
            fixable: false,
        });
    }

    return issues;
}
