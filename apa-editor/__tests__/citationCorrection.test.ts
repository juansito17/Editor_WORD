import { describe, expect, it } from 'vitest';
import { auditInTextCitations, correctInTextCitations, enforceParentheticalInTextCitations } from '../src/lib/citationCorrection';

describe('correctInTextCitations', () => {
    it('should normalize two-author parenthetical citations using final references', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El sector se define mediante plataformas digitales (Laudon y Traver,2021).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.modifiedCitations).toBeGreaterThan(0);
        expect(result.blocks[0].text).toBe('El sector se define mediante plataformas digitales (Laudon & Traver, 2021).');
    });

    it('should preserve narrative lead-ins while resolving corporate acronyms', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Según la CCCE (2025), las ventas minoristas en línea siguen creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Cámara Colombiana de Comercio Electrónico',
                    year: '2025',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.blocks[0].text).toBe('Según la CCCE (2025), las ventas minoristas en línea siguen creciendo.');
    });

    it('should normalize two-author narrative citations to english joiners', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Laudon y Traver (2021) sostienen que el sector sigue creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('Laudon and Traver (2021) sostienen que el sector sigue creciendo.');
    });

    it('should normalize long institutional citations with bracketed acronyms', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La expansión regional fue impulsada por la conectividad (Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC],2024).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Ministerio de Tecnologías de la Información y las Comunicaciones',
                    year: '2024',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.blocks[0].text).toBe('La expansión regional fue impulsada por la conectividad (Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC], 2024).');
    });

    it('should normalize inline Heading4 citations so Word can detect them later', () => {
        const blocks = [
            {
                type: 'Heading4',
                text: 'Hallazgo clave. El sector se define mediante plataformas digitales (Laudon y Traver,2021).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('Hallazgo clave. El sector se define mediante plataformas digitales (Laudon & Traver, 2021).');
    });

    it('should normalize 3+ author parenthetical citations to et al. form', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La evidencia empírica respalda este patrón (Laudon, Traver y Smith, 2021).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G., Smith, J. A.',
                    year: '2021',
                },
            },
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('La evidencia empírica respalda este patrón (Laudon et al., 2021).');
    });

    it('should preserve narrative corporate citations with hyphenated institutional names', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El Observatorio de eCommerce - MinTIC (2024) reporta crecimiento acelerado del sector.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Observatorio de eCommerce - MinTIC',
                    year: '2024',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('Observatorio de eCommerce - MinTIC (2024) reporta crecimiento acelerado del sector.');
    });
});

describe('auditInTextCitations', () => {
    it('should report parenthetical citations without a matching final reference', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La adopción digital aceleró el consumo en línea (Pérez, 2024).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                }
            }
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(0);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues[0]).toMatchObject({
            citationText: 'Pérez, 2024',
            authorCue: 'Pérez',
            year: '2024',
            blockIndex: 0,
            blockType: 'Paragraph',
        });
    });

    it('should treat narrative corporate citations as matched when the final reference exists', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Según la CCCE (2025), las ventas minoristas en línea siguen creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Cámara Colombiana de Comercio Electrónico',
                    year: '2025',
                }
            }
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
        expect(result.issues).toHaveLength(0);
    });

    it('should match narrative corporate citations that include a hyphen separator', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El Observatorio de eCommerce - MinTIC (2024) evidencia una expansión del canal digital.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Observatorio de eCommerce - MinTIC',
                    year: '2024',
                }
            }
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
        expect(result.issues).toHaveLength(0);
    });
});

describe('enforceParentheticalInTextCitations', () => {
    it('should convert narrative citations to parenthetical format', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Laudon y Traver (2021) sostienen que el sector sigue creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                },
            },
        ];

        const result = enforceParentheticalInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('(Laudon & Traver, 2021) sostienen que el sector sigue creciendo.');
    });

    it('should convert corporate narrative citations with hyphen into parenthetical format', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Según el Observatorio de eCommerce - MinTIC (2024), el canal digital crece.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Observatorio de eCommerce - MinTIC',
                    year: '2024',
                },
            },
        ];

        const result = enforceParentheticalInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('(Observatorio de eCommerce - MinTIC, 2024), el canal digital crece.');
    });

    it('should convert 3+ author narrative citations to parenthetical et al. format', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Laudon, Traver y Smith (2021) sostienen que el sector sigue creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G., Smith, J. A.',
                    year: '2021',
                },
            },
        ];

        const result = enforceParentheticalInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('(Laudon et al., 2021) sostienen que el sector sigue creciendo.');
    });
});