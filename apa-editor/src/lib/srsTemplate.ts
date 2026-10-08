/**
 * Deterministic IEEE 830 (SRS) template. Structure, section ids and Spanish
 * labels come from the course template `Formato_ieee830.docx`; the template's
 * instruction text (blue) is rephrased as `[Completar: …]` placeholders that
 * `validateSrs` reports until they are replaced.
 *
 * Section ids (`metadata.srsSection`) are stable machine-readable handles:
 * validation, tools and the AI use them instead of matching heading text.
 */

export type SrsSectionSpec = {
    id: string;
    /** Heading level (1-3) in the template. */
    level: 1 | 2 | 3;
    /** Default Spanish heading text from the template. */
    title: string;
    /** Placeholder paragraph for the section body; empty when the section only groups subsections or holds a table. */
    hint: string;
    /** Sections an SRS must contain; `functional-requirement` is a repeatable example. */
    required: boolean;
};

export const SRS_PLACEHOLDER_RE = /\[Completar(?::[^\]]*)?\]/;

export function hasSrsPlaceholder(text: unknown): boolean {
    return typeof text === 'string' && SRS_PLACEHOLDER_RE.test(text);
}

const SRS_PLACEHOLDER_GLOBAL_RE = /\[Completar(?::([^\]]*))?\]/g;

export type SrsTextPart = { text: string } | { placeholder: string };

/**
 * Splits `text` into prose and `[Completar: …]` markers. The Canvas shows the
 * markers as review alerts instead of prose; `placeholder` is the hint without
 * the brackets ('' for a bare `[Completar]`).
 */
export function splitSrsPlaceholders(text: string): SrsTextPart[] {
    const parts: SrsTextPart[] = [];
    let position = 0;
    for (const match of text.matchAll(SRS_PLACEHOLDER_GLOBAL_RE)) {
        const index = match.index ?? 0;
        if (index > position) parts.push({ text: text.slice(position, index) });
        parts.push({ placeholder: (match[1] ?? '').trim() });
        position = index + match[0].length;
    }
    if (position < text.length) parts.push({ text: text.slice(position) });
    return parts;
}

/** `text` without its `[Completar: …]` markers (and the space before each one). */
export function stripSrsPlaceholders(text: string): string {
    if (!SRS_PLACEHOLDER_RE.test(text)) return text;
    return text.replace(/[ \t]*\[Completar(?::[^\]]*)?\]/g, '').trim();
}

const PLACEHOLDER_KEEP_EMPTY_TYPES = new Set(['Table', 'TitlePage', 'TableOfContents', 'TableOfFigures', 'TableOfTables', 'PageBreak', 'HeaderImage', 'Figure', 'Equation']);

/**
 * Export view of a document: markers are review alerts, so Word receives the
 * text without them, and a block that held only markers is left out. Comment
 * block indices are remapped to the remaining blocks.
 */
export function stripSrsPlaceholdersForExport<C extends { blockIndices: number[] }>(
    blocks: any[],
    comments?: C[],
): { blocks: any[]; comments?: C[] } {
    if (!blocks.some(block => hasSrsPlaceholder(block?.text))) return { blocks, comments };
    const newIndex = new Map<number, number>();
    const kept: any[] = [];
    blocks.forEach((block, index) => {
        if (!hasSrsPlaceholder(block?.text)) {
            newIndex.set(index, kept.length);
            kept.push(block);
            return;
        }
        const text = stripSrsPlaceholders(block.text);
        if (!text && !PLACEHOLDER_KEEP_EMPTY_TYPES.has(String(block.type))) return;
        newIndex.set(index, kept.length);
        kept.push({ ...block, text });
    });
    const remapped = comments
        ?.map(comment => ({
            ...comment,
            blockIndices: comment.blockIndices.flatMap(index => (newIndex.has(index) ? [newIndex.get(index)!] : [])),
        }))
        .filter(comment => comment.blockIndices.length > 0);
    return { blocks: kept, comments: remapped };
}

/** Hints of every `[Completar: …]` marker in `text`, in order. */
export function extractSrsPlaceholders(text: unknown): string[] {
    if (typeof text !== 'string' || !SRS_PLACEHOLDER_RE.test(text)) return [];
    return splitSrsPlaceholders(text).flatMap(part => ('placeholder' in part ? [part.placeholder] : []));
}

const hint = (text: string) => `[Completar: ${text}]`;

export const SRS_SECTIONS: readonly SrsSectionSpec[] = [
    { id: 'introduction', level: 1, title: 'Introducción', hint: '', required: true },
    { id: 'purpose', level: 2, title: 'Propósito', hint: hint('propósito del documento y audiencia a la que va dirigido.'), required: true },
    { id: 'scope', level: 2, title: 'Alcance', hint: hint('nombre del producto o productos a desarrollar y su alcance, de forma consistente con los documentos de mayor nivel.'), required: true },
    { id: 'personnel', level: 2, title: 'Personal involucrado', hint: '', required: true },
    { id: 'definitions', level: 2, title: 'Definiciones, acrónimos y abreviaturas', hint: hint('términos, abreviaturas y acrónimos necesarios para interpretar el documento.'), required: true },
    { id: 'references', level: 2, title: 'Referencias', hint: '', required: true },
    { id: 'summary', level: 2, title: 'Resumen', hint: hint('descripción del contenido del resto del documento y explicación de su organización.'), required: true },
    { id: 'general-description', level: 1, title: 'Descripción general', hint: '', required: true },
    { id: 'product-perspective', level: 2, title: 'Perspectiva del producto', hint: hint('indicar si es un producto independiente o parte de un sistema mayor y cómo se conecta con él.'), required: true },
    { id: 'product-functions', level: 2, title: 'Funcionalidad del producto', hint: hint('resumen de las funcionalidades principales, organizadas para que el cliente las entienda.'), required: true },
    { id: 'user-characteristics', level: 2, title: 'Características de los usuarios', hint: '', required: true },
    { id: 'constraints', level: 2, title: 'Restricciones', hint: hint('limitaciones de diseño y desarrollo: metodologías, lenguajes, normas, hardware, sistema operativo.'), required: true },
    { id: 'assumptions-dependencies', level: 2, title: 'Suposiciones y dependencias', hint: hint('factores que, si cambian, pueden afectar a los requisitos.'), required: true },
    { id: 'future-evolution', level: 2, title: 'Evolución previsible del sistema', hint: hint('mejoras futuras que podrán analizarse e implementarse.'), required: true },
    { id: 'specific-requirements', level: 1, title: 'Requisitos específicos', hint: hint('lista detallada y completa de requisitos con identificador, trazabilidad y criterio de verificación.'), required: true },
    { id: 'interfaces', level: 2, title: 'Requisitos comunes de los interfaces', hint: hint('descripción detallada de todas las entradas y salidas del sistema.'), required: true },
    { id: 'user-interfaces', level: 3, title: 'Interfaces de usuario', hint: hint('requisitos de la interfaz de usuario: estilo, colores y apariencia prevista.'), required: true },
    { id: 'hardware-interfaces', level: 3, title: 'Interfaces de hardware', hint: hint('características lógicas de cada interfaz entre el producto y el hardware.'), required: true },
    { id: 'software-interfaces', level: 3, title: 'Interfaces de software', hint: hint('productos de software con los que se integra, su propósito y el contenido y formato de la interfaz.'), required: true },
    { id: 'communication-interfaces', level: 3, title: 'Interfaces de comunicación', hint: hint('comunicaciones con otros sistemas y protocolos utilizados.'), required: true },
    { id: 'functional-requirements', level: 2, title: 'Requisitos funcionales', hint: hint('acciones fundamentales del software: validación de entradas, secuencia de operaciones, respuesta a situaciones anormales, salidas y datos almacenados.'), required: true },
    { id: 'functional-requirement', level: 3, title: 'Requisito funcional 1', hint: '', required: false },
    { id: 'non-functional-requirements', level: 2, title: 'Requisitos no funcionales', hint: '', required: true },
    { id: 'performance', level: 3, title: 'Requisitos de rendimiento', hint: hint('carga esperada del sistema, expresada en valores medibles.'), required: true },
    { id: 'security', level: 3, title: 'Seguridad', hint: hint('protección frente a accesos, usos y modificaciones maliciosas o accidentales.'), required: true },
    { id: 'reliability', level: 3, title: 'Fiabilidad', hint: hint('tiempo entre incidentes permisibles o total de incidentes permisible.'), required: true },
    { id: 'availability', level: 3, title: 'Disponibilidad', hint: hint('porcentaje de tiempo en que el software debe estar disponible.'), required: true },
    { id: 'maintainability', level: 3, title: 'Mantenibilidad', hint: hint('tipo de mantenimiento necesario, quién lo realiza y cuándo.'), required: true },
    { id: 'portability', level: 3, title: 'Portabilidad', hint: hint('atributos que facilitan trasladar el software a otras plataformas o entornos.'), required: true },
    { id: 'other-requirements', level: 2, title: 'Otros requisitos', hint: hint('cualquier requisito que no encaje en las secciones anteriores, por ejemplo culturales, políticos o legales.'), required: true },
    { id: 'project-design', level: 1, title: 'Diseño del proyecto', hint: '', required: true },
    { id: 'dynamic-design', level: 2, title: 'Diseño dinámico', hint: hint('funcionalidades de cara al usuario, secuencias de trabajo y excepciones (casos de uso, secuencia, estados o actividades).'), required: true },
    { id: 'static-design', level: 2, title: 'Diseño estático', hint: hint('elementos base del comportamiento: modelo de datos, diagrama de clases y de componentes.'), required: true },
    { id: 'gui-design', level: 2, title: 'Diseño GUI', hint: hint('estructura y presentación esperada de la interfaz: mockups, wireframes o bocetos.'), required: true },
    { id: 'appendices', level: 1, title: 'Anexos', hint: hint('material de apoyo necesario para usar o verificar la especificación.'), required: true },
];

/** Ids of the sections an SRS must contain, in template order. */
export const SRS_REQUIRED_SECTION_IDS: readonly string[] = SRS_SECTIONS.filter(s => s.required).map(s => s.id);

/**
 * Where the APA 7 reference list lives: an unnumbered section after the body
 * and before the appendices. It is not part of `SRS_SECTIONS` because it is
 * optional (an SRS without external sources has none).
 */
export const SRS_BIBLIOGRAPHY_SECTION_ID = 'bibliography';

export const SRS_COVER_TITLE = 'Especificación de requisitos de software';

export type SrsSkeletonOptions = {
    projectName?: string;
    revision?: string;
    author?: string;
    date?: string;
    organization?: string;
};

type Block = { type: string; text: string; metadata?: Record<string, unknown> };

const PLACEHOLDER_CELL = '[Completar]';

function table(rows: string[][], presentation: Record<string, unknown>, srsSection: string, extra: Record<string, unknown> = {}): Block {
    const [first, ...rest] = rows;
    const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const text = [line(first), line(first.map(() => '---')), ...rest.map(line)].join('\n');
    return { type: 'Table', text, metadata: { srsSection, presentation: { table: presentation }, ...extra } };
}

function keyValueTable(labels: string[], srsSection: string): Block {
    return table(
        labels.map(label => [label, PLACEHOLDER_CELL]),
        { header: 'column', widths: [30, 70] },
        srsSection,
    );
}

function sectionBlocks(spec: SrsSectionSpec): Block[] {
    const heading: Block = {
        type: `Heading${spec.level}`,
        text: spec.title,
        metadata: { srsSection: spec.id },
    };
    const blocks: Block[] = [heading];
    if (spec.hint) blocks.push({ type: 'Paragraph', text: spec.hint, metadata: { srsSection: `${spec.id}-body` } });

    switch (spec.id) {
        case 'personnel':
            blocks.push(keyValueTable(
                ['Nombre', 'Rol', 'Categoría profesional', 'Responsabilidades', 'Información de contacto', 'Aprobación'],
                'personnel-table',
            ));
            break;
        case 'references':
            blocks.push(table(
                [['Referencia', 'Título', 'Ruta', 'Fecha', 'Autor'], ['', '', '', '', '']],
                { header: 'row', widths: [16, 26, 28, 12, 18] },
                'references-table',
            ));
            break;
        case 'user-characteristics':
            blocks.push(keyValueTable(['Tipo de usuario', 'Formación', 'Habilidades', 'Actividades'], 'user-characteristics-table'));
            break;
        case 'functional-requirement':
            blocks.push(table(
                [
                    ['Número de requisito', 'RF-01'],
                    ['Nombre de requisito', PLACEHOLDER_CELL],
                    ['Tipo', '☐ Requisito   ☐ Restricción'],
                    ['Fuente del requisito', PLACEHOLDER_CELL],
                    ['Prioridad del requisito', '☐ Alta/Esencial   ☐ Media/Deseado   ☐ Baja/Opcional'],
                ],
                { header: 'column', widths: [30, 70] },
                'requirement-table',
                { srsRequirement: { id: 'RF-01' } },
            ));
            blocks.push({
                type: 'Paragraph',
                text: hint('descripción del requisito: entradas, proceso, salidas, validaciones y respuesta a situaciones anormales.'),
                metadata: { srsSection: 'functional-requirement-body' },
            });
            break;
        default:
            break;
    }
    return blocks;
}

/**
 * Builds the complete SRS: cover, document control, signatures, table of
 * contents and every section of the template. Values the caller does not
 * provide stay empty; nothing is invented.
 */
export function buildSrsSkeleton(options: SrsSkeletonOptions = {}): Block[] {
    const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const project = clean(options.projectName);
    const revision = clean(options.revision);
    const author = clean(options.author);
    const date = clean(options.date);
    const organization = clean(options.organization);

    const cover: Block = {
        type: 'TitlePage',
        text: '',
        metadata: {
            srsSection: 'cover',
            title: SRS_COVER_TITLE,
            project,
            projectLabel: 'Proyecto:',
            revision,
            revisionLabel: 'Revisión',
            ...(organization ? { organization } : {}),
            ...(author ? { author } : {}),
            ...(date ? { date } : {}),
            lang: 'es',
            documentPresentation: {
                locale: 'es',
                // Captions are declared per block (`presentation.caption`), so the
                // template's form tables stay uncaptioned.
                labels: {
                    note: 'Nota.',
                    appendix: 'Anexo',
                    tableOfContents: 'Contenido',
                    tableOfFigures: 'Índice de figuras',
                    tableOfTables: 'Índice de tablas',
                },
                header: { title: SRS_COVER_TITLE, revisionLabel: 'Rev.', pageLabel: 'Pág.' },
                footer: { text: 'Descripción de requisitos del software' },
                word: { documentLocale: 'es' },
            },
        },
    };

    const documentControl: Block[] = [
        {
            type: 'Heading1',
            text: 'Ficha del documento',
            metadata: { srsSection: 'document-control', presentation: { numbered: false } },
        },
        table(
            [
                ['Fecha', 'Revisión', 'Autor', 'Verificado dep. Calidad.'],
                [date, revision, author, ''],
            ],
            { header: 'row', widths: [18, 14, 34, 34] },
            'document-control-table',
        ),
        { type: 'Paragraph', text: 'Documento validado por las partes en fecha:', metadata: { srsSection: 'validation' } },
        table(
            [
                ['**Por el cliente**', '**Por la empresa suministradora**'],
                ['', ''],
                ['Fdo. D./Dña', 'Fdo. D./Dña'],
            ],
            { header: 'none', widths: [50, 50], align: ['center', 'center'], rowHeightsPt: [0, 72, 0] },
            'validation-table',
        ),
        { type: 'PageBreak', text: '', metadata: {} },
    ];

    const toc: Block = {
        type: 'TableOfContents',
        text: '',
        metadata: {
            srsSection: 'table-of-contents',
            presentation: {
                tableOfContents: {
                    title: 'Contenido',
                    instruction: 'Haz clic derecho y elige «Actualizar campos» para generar el índice.',
                },
            },
        },
    };

    const body: Block[] = [];
    for (const spec of SRS_SECTIONS) {
        if (spec.id === 'appendices') {
            body.push({
                type: 'ReferenceHeading',
                text: 'Referencias bibliográficas',
                metadata: {
                    srsSection: SRS_BIBLIOGRAPHY_SECTION_ID,
                    role: 'reference-heading',
                    presentation: { numbered: false },
                },
            });
            body.push({
                type: 'Paragraph',
                text: hint('lista de referencias en formato APA 7, ordenada alfabéticamente; elimina este apartado si el documento no cita fuentes externas.'),
                metadata: { srsSection: `${SRS_BIBLIOGRAPHY_SECTION_ID}-body` },
            });
        }
        body.push(...sectionBlocks(spec));
    }

    return [cover, ...documentControl, toc, ...body];
}

// ── Inserting the template into an existing document ─────────────────────────

const FRONT_MATTER_IDS = ['cover', 'document-control', 'table-of-contents'] as const;
const ORDERED_INSERTABLE_IDS: readonly string[] = [...FRONT_MATTER_IDS, ...SRS_REQUIRED_SECTION_IDS];

function srsSectionOf(block: any): string {
    const value = block?.metadata?.srsSection;
    return typeof value === 'string' ? value : '';
}

function isHeadingBlock(block: any): boolean {
    return /^Heading[1-5]$/.test(String(block?.type ?? '')) || block?.type === 'ReferenceHeading';
}

/** Splits the skeleton into groups, each starting at a block whose id is a template section. */
function groupSkeleton(skeleton: Block[]): Map<string, Block[]> {
    const primary = new Set<string>([...FRONT_MATTER_IDS, ...SRS_SECTIONS.map(section => section.id), SRS_BIBLIOGRAPHY_SECTION_ID]);
    const groups = new Map<string, Block[]>();
    let current: Block[] | null = null;
    for (const block of skeleton) {
        const id = srsSectionOf(block);
        if (id && primary.has(id)) {
            current = [];
            groups.set(id, current);
        }
        current?.push(block);
    }
    return groups;
}

export type InsertSrsTemplateResult = {
    blocks: any[];
    /** Section ids that were added. */
    insertedIds: string[];
    /** True when the document had no SRS structure and the whole template was placed first. */
    wholeTemplate: boolean;
};

/**
 * Adds the cover, document control, table of contents and every required
 * section that the document lacks, each at its template position relative to
 * the sections that already exist. Existing blocks are never modified or
 * removed. A document without any `srsSection` receives the complete template
 * before its current content (which the caller then moves into the sections).
 */
export function insertMissingSrsSections(blocks: any[], options: SrsSkeletonOptions = {}): InsertSrsTemplateResult {
    const current = Array.isArray(blocks) ? [...blocks] : [];
    const skeleton = buildSrsSkeleton(options);

    if (!current.some(block => srsSectionOf(block))) {
        return {
            blocks: [...skeleton, ...current],
            insertedIds: skeleton.map(srsSectionOf).filter(id => id && !id.endsWith('-body') && !id.endsWith('-table')),
            wholeTemplate: true,
        };
    }

    const groups = groupSkeleton(skeleton);
    const insertedIds: string[] = [];

    for (const [position, id] of ORDERED_INSERTABLE_IDS.entries()) {
        const group = groups.get(id);
        if (!group) continue;
        const exists = current.some(block => srsSectionOf(block) === id && (id !== 'cover' || block.type === 'TitlePage'));
        if (exists) continue;

        // Closest earlier template section that is present.
        let insertAt = 0;
        for (let previous = position - 1; previous >= 0; previous -= 1) {
            const previousId = ORDERED_INSERTABLE_IDS[previous];
            const index = current.findIndex(block => srsSectionOf(block) === previousId);
            if (index === -1) continue;
            if (isHeadingBlock(current[index])) {
                let next = index + 1;
                while (next < current.length && !isHeadingBlock(current[next])) next += 1;
                insertAt = next;
            } else {
                insertAt = index + 1;
            }
            break;
        }
        current.splice(insertAt, 0, ...group);
        insertedIds.push(id);
    }

    return { blocks: current, insertedIds, wholeTemplate: false };
}

// ── Adding a functional requirement ──────────────────────────────────────────

export type SrsRequirementInput = {
    /** Stable identifier without brackets, e.g. `RF-02`. */
    id: string;
    name: string;
    /** Description paragraphs; blank lines separate paragraphs. */
    description?: string;
    type?: 'requirement' | 'constraint';
    priority?: 'high' | 'medium' | 'low';
    source?: string;
    /** Heading text; defaults to the requirement name. */
    heading?: string;
    /** Identifier of the requirement after which the new group is placed; defaults to the last functional requirement. */
    afterId?: string;
};

export type InsertSrsRequirementResult = {
    blocks: any[];
    /** Set when nothing was inserted. */
    error?: string;
    /** Index of the first inserted block. */
    insertedAt?: number;
    insertedCount?: number;
};

const cleanCell = (value: unknown) => (typeof value === 'string' ? value.replace(/\s*\r?\n\s*/g, ' ').replace(/\|/g, '/').trim() : '');
const checkbox = (label: string, checked: boolean) => `${checked ? '☒' : '☐'} ${label}`;

/** Heading, requirement table and description of one functional requirement, as the template lays them out. */
export function buildSrsRequirementGroup(input: SrsRequirementInput): Block[] {
    const id = cleanCell(input.id).replace(/[[\]\s]/g, '');
    const name = cleanCell(input.name);
    const type = input.type === 'constraint' ? 'constraint' : 'requirement';
    const priority = input.priority === 'high' || input.priority === 'medium' || input.priority === 'low' ? input.priority : undefined;
    const source = cleanCell(input.source);

    const requirementTable = table(
        [
            ['Número de requisito', id],
            ['Nombre de requisito', name || PLACEHOLDER_CELL],
            ['Tipo', `${checkbox('Requisito', type === 'requirement')}   ${checkbox('Restricción', type === 'constraint')}`],
            ['Fuente del requisito', source || PLACEHOLDER_CELL],
            [
                'Prioridad del requisito',
                `${checkbox('Alta/Esencial', priority === 'high')}   ${checkbox('Media/Deseado', priority === 'medium')}   ${checkbox('Baja/Opcional', priority === 'low')}`,
            ],
        ],
        { header: 'column', widths: [30, 70] },
        'requirement-table',
        { srsRequirement: { id, type, ...(priority ? { priority } : {}) } },
    );

    const description = typeof input.description === 'string' ? input.description.trim() : '';
    const paragraphs = description
        ? description.split(/\n{2,}/).map(part => part.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean)
        : [hint('descripción del requisito: entradas, proceso, salidas, validaciones y respuesta a situaciones anormales.')];

    return [
        {
            type: 'Heading3',
            text: cleanCell(input.heading) || name || 'Requisito funcional',
            metadata: { srsSection: 'functional-requirement' },
        },
        requirementTable,
        ...paragraphs.map(text => ({ type: 'Paragraph', text, metadata: { srsSection: 'functional-requirement-body' } })),
    ];
}

function requirementIdOf(block: any): string {
    const requirement = block?.metadata?.srsRequirement;
    return requirement && typeof requirement === 'object' && typeof requirement.id === 'string' ? requirement.id.trim() : '';
}

/** First index at or after `from` that is a heading (the end of the content that belongs to the previous heading). */
function nextHeadingIndex(blocks: any[], from: number): number {
    let index = from;
    while (index < blocks.length && !isHeadingBlock(blocks[index])) index += 1;
    return index;
}

/**
 * Inserts one functional requirement (heading + table + description) at its
 * template position in a single deterministic step, so the model never has to
 * compute insertion indices or move blocks afterwards. Existing blocks are not
 * modified; a duplicated identifier or a missing section 3.2 inserts nothing.
 */
export function insertSrsRequirement(blocks: any[], input: SrsRequirementInput): InsertSrsRequirementResult {
    const current = Array.isArray(blocks) ? [...blocks] : [];
    const group = buildSrsRequirementGroup(input);
    const id = requirementIdOf(group[1]);
    if (!id) return { blocks: current, error: 'Falta el identificador del requisito (id, p. ej. RF-02, sin corchetes).' };
    if (!cleanCell(input.name)) return { blocks: current, error: `Falta el nombre del requisito ${id} (name).` };
    if (current.some(block => requirementIdOf(block) === id)) {
        return { blocks: current, error: `Ya existe un requisito ${id}; no se insertó nada. Modifícalo con edit_document o usa otro identificador.` };
    }

    let insertAt = -1;
    const afterId = cleanCell(input.afterId).replace(/[[\]\s]/g, '');
    if (afterId) {
        const anchor = current.findIndex(block => requirementIdOf(block) === afterId);
        if (anchor === -1) return { blocks: current, error: `No existe el requisito ${afterId} indicado en afterId; no se insertó nada.` };
        insertAt = nextHeadingIndex(current, anchor + 1);
    } else {
        const functional = current.findIndex(block => srsSectionOf(block) === 'functional-requirements');
        if (functional === -1) {
            return { blocks: current, error: 'El documento no tiene la sección «Requisitos funcionales» (srsSection "functional-requirements"); inserta antes la plantilla con insert_srs_template.' };
        }
        const nonFunctional = current.findIndex(block => srsSectionOf(block) === 'non-functional-requirements');
        const limit = nonFunctional === -1 ? current.length : nonFunctional;
        let last = -1;
        for (let index = functional + 1; index < limit; index += 1) {
            if (requirementIdOf(current[index])) last = index;
        }
        insertAt = nextHeadingIndex(current, (last === -1 ? functional : last) + 1);
        if (insertAt > limit) insertAt = limit;
    }

    current.splice(insertAt, 0, ...group);
    return { blocks: current, insertedAt: insertAt, insertedCount: group.length };
}
