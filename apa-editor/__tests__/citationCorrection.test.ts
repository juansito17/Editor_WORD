import { describe, expect, it } from 'vitest';
import { auditInTextCitations, correctInTextCitations, enforceParentheticalInTextCitations, findUnusedReferences } from '../src/lib/citationCorrection';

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

    it('should sort multiple parenthetical citations alphabetically when all citations are resolved', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La evidencia compara dos hallazgos (Zeta, 2020; Alpha, 2021).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Zeta, Z.', year: '2020' },
            },
            {
                type: 'Reference',
                metadata: { author: 'Alpha, A.', year: '2021' },
            },
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('La evidencia compara dos hallazgos (Alpha, 2021; Zeta, 2020).');
    });

    it('should not reorder unresolved multiple parenthetical citations', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La evidencia compara fuentes mixtas (Zeta, 2020; Alpha, 2021).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Zeta, Z.', year: '2020' },
            },
        ];

        const result = correctInTextCitations(blocks);

        expect(result.blocks[0].text).toBe('La evidencia compara fuentes mixtas (Zeta, 2020; Alpha, 2021).');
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

        expect(result.modifiedBlocks).toBe(0);
        expect(result.blocks[0].text).toBe('El Observatorio de eCommerce - MinTIC (2024) reporta crecimiento acelerado del sector.');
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

    it('should flag et al. in text citations for works with exactly two authors', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El comercio electrónico crece de forma sostenida (Laudon et al., 2021).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                },
            },
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues[0].reason).toContain('dos autores');
    });

    it('should flag full author lists in text citations for works with three or more authors', () => {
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

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues[0].reason).toContain('tres o más autores');
    });

    it('should flag unordered multiple parenthetical citations when all citations are resolved', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La evidencia compara dos hallazgos (Zeta, 2020; Alpha, 2021).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Zeta, Z.', year: '2020' },
            },
            {
                type: 'Reference',
                metadata: { author: 'Alpha, A.', year: '2021' },
            },
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(2);
        expect(result.matchedCitations).toBe(2);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues[0].reason).toContain('citas múltiples');
    });

    it('should not flag citation order when a multiple parenthetical citation is unresolved', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La evidencia compara fuentes mixtas (Zeta, 2020; Alpha, 2021).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Zeta, Z.', year: '2020' },
            },
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(2);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues).toHaveLength(1);
        expect(result.issues[0]).toMatchObject({
            authorCue: 'Alpha',
            year: '2021',
        });
    });
});

describe('findUnusedReferences', () => {
    it('should use author and year parsed from reference text when metadata is missing', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La cobertura regional fue descrita previamente (Páginas Amarillas de Urabá, s. f.).',
            },
            {
                type: 'Reference',
                text: 'Páginas Amarillas de Urabá. (s. f.). Directorio comercial de Urabá. https://example.com',
                metadata: {},
            },
            {
                type: 'Reference',
                text: 'Rappi. (s. f.). Términos y condiciones. https://example.org',
                metadata: {},
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(2);
        expect(result.unusedReferences).toHaveLength(1);
        expect(result.unusedReferences[0]).toMatchObject({
            author: 'Rappi',
            year: 's. f.',
        });
    });

    it('should use structured reference authors when metadata.author is absent', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El comercio electrónico mantiene una curva ascendente (Laudon & Traver, 2021).',
            },
            {
                type: 'Reference',
                text: 'Laudon, K. C., & Traver, C. G. (2021). E-commerce.',
                metadata: {
                    authors: [
                        { last: 'Laudon', first: 'K. C.' },
                        { last: 'Traver', first: 'C. G.' },
                    ],
                    year: '2021',
                },
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(1);
        expect(result.unusedReferences).toHaveLength(0);
    });

    it('should match news references whose reference date includes month and day', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La conectividad local fue descrita en prensa especializada (DPL News, 2022).',
            },
            {
                type: 'Reference',
                text: 'DPL News. (2022, abril 25). Colombia | Fatiga: el rappi de Apartadó que sueña con conectar a todo un país. https://dplnews.com/article',
                metadata: {},
            },
            {
                type: 'Paragraph',
                text: 'La transformación regional también fue reportada por medios locales (El Extra Medios, 2024).',
            },
            {
                type: 'Reference',
                text: 'El Extra Medios. (2024, septiembre 17). Urabá 2024: oportunidades y retos de una región en transformación. https://elextramedios.com/uraba-2024',
                metadata: {},
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(2);
        expect(result.unusedReferences).toHaveLength(0);
    });

    it('should match mixed-case bracketed institutional acronyms such as MinTIC', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La inversión pública fortaleció la conectividad regional (MinTIC, 2024).',
            },
            {
                type: 'Reference',
                text: 'Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC]. (2024). MinTIC invertirá $17.022 millones para conectar hogares. https://mintic.gov.co',
                metadata: {},
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(1);
        expect(result.unusedReferences).toHaveLength(0);
    });

    it('should count references cited only in APA table notes as used', () => {
        const blocks = [
            {
                type: 'Table',
                text: '| Variable | Valor |\n|---|---|\n| A | 10 |',
                metadata: {
                    title: 'Datos Descriptivos',
                    note: 'Los datos fueron adaptados de la fuente institucional (Observatorio Digital, 2024).',
                },
            },
            {
                type: 'Reference',
                text: 'Observatorio Digital. (2024). Informe anual de indicadores digitales. https://example.com/informe',
                metadata: {},
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(1);
        expect(result.unusedReferences).toHaveLength(0);
    });

    it('should count references cited only in APA figure notes as used', () => {
        const blocks = [
            {
                type: 'Figure',
                metadata: {
                    title: 'Tendencia Regional',
                    note: 'La figura sintetiza datos publicados por la fuente oficial (Agencia Nacional, 2023).',
                },
            },
            {
                type: 'Reference',
                metadata: { author: 'Agencia Nacional', year: '2023' },
                text: 'Agencia Nacional. (2023). Boletín estadístico anual. https://example.com/boletin',
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(1);
        expect(result.unusedReferences).toHaveLength(0);
    });

    it('should distinguish same-author same-year references with APA suffixes', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Los resultados iniciales fueron publicados por la misma organización (Data Lab, 2024a).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Data Lab', year: '2024a' },
                text: 'Data Lab. (2024a). Informe de resultados iniciales. https://example.com/a',
            },
            {
                type: 'Reference',
                metadata: { author: 'Data Lab', year: '2024b' },
                text: 'Data Lab. (2024b). Informe de resultados finales. https://example.com/b',
            },
        ];

        const result = findUnusedReferences(blocks);

        expect(result.totalReferences).toBe(2);
        expect(result.unusedReferences).toHaveLength(1);
        expect(result.unusedReferences[0]).toMatchObject({
            author: 'Data Lab',
            year: '2024b',
        });
    });

    it('should audit parenthetical citations with a spaced APA year suffix', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Nariño (El País, 2026 a).',
            },
            {
                type: 'Reference',
                metadata: { author: 'El País', year: '2026a' },
                text: 'El País. (2026a). Noticias de Nariño. https://example.com/narino',
            },
        ];

        const result = auditInTextCitations(blocks);

        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    it('should not resolve an unsuffixed citation to one of several same-year references', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La organización publicó ambos informes (Data Lab, 2024).',
            },
            {
                type: 'Reference',
                metadata: { author: 'Data Lab', year: '2024a' },
                text: 'Data Lab. (2024a). Informe inicial.',
            },
            {
                type: 'Reference',
                metadata: { author: 'Data Lab', year: '2024b' },
                text: 'Data Lab. (2024b). Informe final.',
            },
        ];

        const corrected = correctInTextCitations(blocks);
        const audited = auditInTextCitations(blocks);

        expect(corrected.blocks[0].text).toBe('La organización publicó ambos informes (Data Lab, 2024).');
        expect(audited.matchedCitations).toBe(0);
        expect(audited.unmatchedCitations).toBe(1);
    });
});

describe('multi-year narrative citation "CCCE (2024, 2025)" — diagnóstico', () => {
    const NOTE_TEXT =
        'Nota. Cifras expresadas en billones de pesos colombianos corrientes. ' +
        'Las variaciones anuales fueron: 12,58% (2022\u20132023), 26,7% (2023\u20132024) y 11,1% (2024\u20132025). ' +
        'Fuentes: CCCE (2024, 2025).';

    const REF_2024 = { type: 'Reference', metadata: { author: 'CCCE', year: '2024' } };
    const REF_2025 = { type: 'Reference', metadata: { author: 'CCCE', year: '2025' } };

    // ── Nivel 1: Paragraph con CCCE 2025 ─────────────────────────────────────
    it('L1-a: audit detecta CCCE (2024,2025) en Paragraph cuando solo existe ref 2025', () => {
        const blocks = [{ type: 'Paragraph', text: NOTE_TEXT }, REF_2025];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    it('L1-b: audit detecta CCCE (2024,2025) en Paragraph cuando solo existe ref 2024', () => {
        const blocks = [{ type: 'Paragraph', text: NOTE_TEXT }, REF_2024];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    it('L1-c: audit detecta CCCE (2024,2025) en Paragraph cuando existen ambas refs', () => {
        const blocks = [{ type: 'Paragraph', text: NOTE_TEXT }, REF_2024, REF_2025];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    // ── Nivel 2: Figure.metadata.note con CCCE 2025 ──────────────────────────
    it('L2-a: audit detecta CCCE (2024,2025) en Figure.metadata.note cuando solo existe ref 2025', () => {
        const blocks = [
            { type: 'Figure', metadata: { src: null, title: 'Figura 1', note: NOTE_TEXT } },
            REF_2025,
        ];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    it('L2-b: audit detecta CCCE (2024,2025) en Figure.metadata.note cuando solo existe ref 2024', () => {
        const blocks = [
            { type: 'Figure', metadata: { src: null, title: 'Figura 1', note: NOTE_TEXT } },
            REF_2024,
        ];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    it('L2-c: audit detecta CCCE (2024,2025) en Figure.metadata.note cuando existen ambas refs', () => {
        const blocks = [
            { type: 'Figure', metadata: { src: null, title: 'Figura 1', note: NOTE_TEXT } },
            REF_2024,
            REF_2025,
        ];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    // ── Nivel 3: correctInTextCitations no altera la nota ────────────────────
    it('L3: correctInTextCitations no altera el texto de la nota de figura', () => {
        const blocks = [
            { type: 'Figure', metadata: { src: null, title: 'Figura 1', note: NOTE_TEXT } },
            REF_2024,
            REF_2025,
        ];
        const result = correctInTextCitations(blocks);
        expect(result.blocks[0].metadata.note).toBe(NOTE_TEXT);
    });

    // ── Nivel 4: cita narrativa simple en nota figura (baseline) ─────────────
    it('L4: audit detecta DANE (2025) en Figure.metadata.note (baseline)', () => {
        const noteText = 'Nota. Proyecciones. Fuente: DANE (2025).';
        const blocks = [
            { type: 'Figure', metadata: { src: null, title: 'Figura 1', note: noteText } },
            { type: 'Reference', metadata: { author: 'DANE', year: '2025' } },
        ];
        const result = auditInTextCitations(blocks);
        expect(result.totalCitations).toBe(1);
        expect(result.matchedCitations).toBe(1);
        expect(result.unmatchedCitations).toBe(0);
    });

    // ── Nivel 5: los rangos de año (2022–2023) no se cuentan como citas ──────
    it('L5: los rangos (2022–2023) del texto de porcentajes no se cuentan como citas', () => {
        const blocks = [{ type: 'Paragraph', text: NOTE_TEXT }, REF_2024, REF_2025];
        const result = auditInTextCitations(blocks);
        // Solo CCCE (2024,2025) debe contar — los rangos con guion largo no son citas
        expect(result.totalCitations).toBe(1);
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

    it('should preserve narrative citation locators when converting to parenthetical format', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Laudon y Traver (2021, p. 45) describen la adopción digital.',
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

        expect(result.blocks[0].text).toBe('(Laudon & Traver, 2021, p. 45) describen la adopción digital.');
    });

    it('should convert narrative citations in table notes to parenthetical format', () => {
        const blocks = [
            {
                type: 'Table',
                text: '| Variable | Valor |\n|---|---|\n| A | 10 |',
                metadata: {
                    title: 'Indicadores Digitales',
                    note: 'Datos adaptados de Observatorio Digital (2024).',
                },
            },
            {
                type: 'Reference',
                metadata: { author: 'Observatorio Digital', year: '2024' },
            },
        ];

        const result = enforceParentheticalInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].metadata.note).toBe('Datos adaptados de (Observatorio Digital, 2024).');
    });

    it('should not lose the second year when converting multi-year narrative citations', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'CCCE (2024, 2025) reportó variaciones anuales.',
            },
            {
                type: 'Reference',
                metadata: { author: 'CCCE', year: '2024' },
            },
            {
                type: 'Reference',
                metadata: { author: 'CCCE', year: '2025' },
            },
        ];

        const result = enforceParentheticalInTextCitations(blocks);

        expect(result.blocks[0].text).toBe('(CCCE, 2024, 2025) reportó variaciones anuales.');
    });
});

describe('s.f. (sin fecha) citation support', () => {
    it('should not modify a correctly formatted (CEPAL, s.f.) citation', () => {
        const blocks = [
            { type: 'Paragraph', text: 'Según los datos disponibles (CEPAL, s.f.).' },
            { type: 'Reference', metadata: { author: 'CEPAL', year: 's.f.' } }
        ];
        const result = correctInTextCitations(blocks);
        expect(result.blocks[0].text).toBe('Según los datos disponibles (CEPAL, s.f.).');
    });

    it('should not flag (CEPAL, s.f.) as unmatched when reference exists', () => {
        const blocks = [
            { type: 'Paragraph', text: 'Los datos (CEPAL, s.f.) confirman la tendencia.' },
            { type: 'Reference', metadata: { author: 'CEPAL', year: 's.f.' } }
        ];
        const result = auditInTextCitations(blocks);
        expect(result.unmatchedCitations).toBe(0);
        expect(result.matchedCitations).toBe(1);
    });

    it('should not flag narrative CEPAL (s.f.) as unmatched when reference exists', () => {
        const blocks = [
            { type: 'Paragraph', text: 'La CEPAL (s.f.) ha documentado el fenómeno.' },
            { type: 'Reference', metadata: { author: 'CEPAL', year: 's.f.' } }
        ];
        const result = auditInTextCitations(blocks);
        expect(result.unmatchedCitations).toBe(0);
    });
});

describe('citation lead-in prefix preservation', () => {
    it('should preserve lead-in prefixes in parenthetical citations', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El sector digital crece a tasas exponenciales (p. ej., Laudon y Traver, 2021). Ver también (véase CEPAL, s.f.).',
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                }
            },
            {
                type: 'Reference',
                metadata: {
                    author: 'CEPAL',
                    year: 's.f.',
                }
            }
        ];

        const result = correctInTextCitations(blocks);

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('El sector digital crece a tasas exponenciales (p. ej., Laudon & Traver, 2021). Ver también (véase CEPAL, s.f.).');
    });

    it('should preserve complex narrative prefixes', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Como lo señalan Laudon y Traver (2021), la adopción en línea es veloz.',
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
        expect(result.blocks[0].text).toBe('Como lo señalan Laudon and Traver (2021), la adopción en línea es veloz.');
    });

    it('should preserve corporate acronym prefixes in narrative citations', () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'De acuerdo con la CCCE (2025), las ventas son mayores.',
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

        expect(result.modifiedBlocks).toBe(0);
        expect(result.blocks[0].text).toBe('De acuerdo con la CCCE (2025), las ventas son mayores.');
    });
});
