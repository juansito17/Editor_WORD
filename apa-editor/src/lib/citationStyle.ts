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
        referenceHeading: 'Referencias',
        fileSuffix: 'APA7',
        promptLabel: 'APA 7ª edición',
        promptRules: [
            'El estilo activo es APA 7ª edición.',
            'Usa citas autor-fecha en el texto: (Apellido, año) o Apellido (año).',
            'La lista final debe titularse "Referencias".',
            'Las referencias deben estar en formato APA 7, con metadatos suficientes para Word cuando sea posible.',
        ].join('\n'),
    },
    ieee: {
        value: 'ieee',
        label: 'IEEE',
        shortLabel: 'IEEE',
        referenceHeading: 'References',
        fileSuffix: 'IEEE',
        promptLabel: 'IEEE',
        promptRules: [
            'El estilo activo es IEEE.',
            'Usa citas numéricas entre corchetes en el cuerpo: [1], [2], [3].',
            'Escribe cada cita entre corchetes y separa las citas múltiples individualmente: [1], [3] o [1], [2], [3]. No uses rangos compactados como [1]-[3], ni citas autor-fecha.',
            'Numera las referencias por primera aparición de la cita en el cuerpo; las no citadas van al final en su orden actual.',
            'La lista final debe titularse "References".',
            'Cada referencia debe iniciar con su número: [1] A. Author, "Title," Venue, vol., no., pp., year, doi/url si aplica.',
            'Usa iniciales antes del apellido cuando sea posible: A. Author; conserva autores institucionales cuando correspondan.',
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
