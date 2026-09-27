export type CitationStyle = 'apa7' | 'ieee';
export type ApaPaperType = 'student' | 'professional';

export const DEFAULT_CITATION_STYLE: CitationStyle = 'apa7';
export const CITATION_STYLE_STORAGE_KEY = 'apa-citation-style';
export const APA_PAPER_TYPE_STORAGE_KEY = 'apa-paper-type';
export const DEFAULT_APA_PAPER_TYPE: ApaPaperType = 'student';

export type CitationStyleProfile = {
    value: CitationStyle;
    label: string;
    shortLabel: string;
    /** Human-readable instruction, never a generated document label. */
    referenceHeading: string;
    fileSuffix: string;
    promptLabel: string;
    promptRules: string;
};

export const CITATION_STYLE_PROFILES: Record<CitationStyle, CitationStyleProfile> = {
    apa7: {
        value: 'apa7',
        label: 'APA 7',
        shortLabel: 'APA',
        referenceHeading: 'encabezado bibliográfico declarado por el modelo',
        fileSuffix: 'APA7',
        promptLabel: 'APA 7ª edición',
        promptRules: [
            'El estilo activo es APA 7ª edición.',
            'Usa el sistema autor-fecha APA que corresponda, preservando el literal, script y conectores decididos por el modelo o la fuente.',
            'Cuando Word deba reconocer una cita sin inferir su idioma, usa metadata.sourceId en la referencia y metadata.presentation.citations en el bloque textual.',
            'La etiqueta literal del encabezado bibliográfico la decide el modelo/usuario y se declara con type:"ReferenceHeading" o metadata.role:"reference-heading"; no la traduzcas ni la infieras.',
            'Las referencias deben estar en formato APA 7, con metadatos suficientes para Word cuando sea posible.',
        ].join('\n'),
    },
    ieee: {
        value: 'ieee',
        label: 'IEEE',
        shortLabel: 'IEEE',
        referenceHeading: 'encabezado bibliográfico declarado por el modelo',
        fileSuffix: 'IEEE',
        promptLabel: 'IEEE',
        promptRules: [
            'El estilo activo es IEEE.',
            'Usa citas numéricas en el cuerpo según IEEE, pero conserva los delimitadores, dígitos y puntuación literales que el modelo haya decidido para el documento.',
            'Declara cada relación cita-fuente con metadata.sourceId y metadata.presentation.citations para que Word la entienda sin asumir corchetes ASCII ni idioma.',
            'Numera las referencias por primera aparición de la cita en el cuerpo; las no citadas van al final en su orden actual.',
            'La etiqueta literal del encabezado bibliográfico la decide el modelo/usuario y se declara con type:"ReferenceHeading" o metadata.role:"reference-heading"; no la traduzcas ni la infieras.',
            'Cada referencia conserva su literal completo en text, metadata.formattedText o metadata.presentation.reference.text; no apliques una plantilla visible inglesa.',
            'Conserva el orden y la forma de autores que exijan la evidencia y la decisión de estilo; usa authors estructurados cuando Word necesite datos bibliográficos.',
            'No ordenes la lista alfabéticamente en IEEE; el orden bibliográfico depende de la primera cita.',
            'No uses citas autor-fecha APA como (Apellido, año) cuando el estilo activo sea IEEE.',
        ].join('\n'),
    },
};

export function normalizeCitationStyle(value: unknown): CitationStyle {
    return value === 'ieee' ? 'ieee' : DEFAULT_CITATION_STYLE;
}

export function normalizeApaPaperType(value: unknown): ApaPaperType {
    return value === 'professional' ? 'professional' : DEFAULT_APA_PAPER_TYPE;
}

export function getCitationStyleProfile(value: unknown): CitationStyleProfile {
    return CITATION_STYLE_PROFILES[normalizeCitationStyle(value)];
}

export function getCitationStyleOptions(): Array<{ value: CitationStyle; label: string }> {
    return Object.values(CITATION_STYLE_PROFILES).map(profile => ({
        value: profile.value,
        label: profile.label,
    }));
}
