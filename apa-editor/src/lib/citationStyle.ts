export type CitationStyle = 'apa7' | 'ieee';

export const DEFAULT_CITATION_STYLE: CitationStyle = 'apa7';
export const CITATION_STYLE_STORAGE_KEY = 'apa-citation-style';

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
            'Agrupa citas múltiples como [1], [3] o [1]-[3] cuando sean consecutivas; no uses "Autor (año)" ni "(Autor, año)".',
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

export function getCitationStyleProfile(value: unknown): CitationStyleProfile {
    return CITATION_STYLE_PROFILES[normalizeCitationStyle(value)];
}

export function getCitationStyleOptions(): Array<{ value: CitationStyle; label: string }> {
    return Object.values(CITATION_STYLE_PROFILES).map(profile => ({
        value: profile.value,
        label: profile.label,
    }));
}
