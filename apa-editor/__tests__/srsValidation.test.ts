import { describe, expect, it } from 'vitest';
import { validateFormatting } from '../src/lib/formatValidation';
import { buildSrsSkeleton } from '../src/lib/srsTemplate';

const codes = (blocks: any[], options: Parameters<typeof validateFormatting>[1] = { documentFormat: 'ieee830' }) =>
    validateFormatting(blocks, options).issues.map(issue => issue.code);

/** A skeleton whose placeholders were filled in and whose requirement is complete. */
function completedSrs() {
    return buildSrsSkeleton({ projectName: 'Plataforma', revision: '1.0', author: 'Ana', date: '2026-10-02' }).map((block: any) => {
        const next: any = { ...block, text: block.text.replace(/\[Completar[^\]]*\]/g, 'Dato'), metadata: { ...block.metadata } };
        if (next.metadata.srsRequirement) {
            next.metadata.srsRequirement = { id: 'RF-01', type: 'requirement', priority: 'high' };
        }
        return next;
    });
}

describe('validateSrs through validateFormatting', () => {
    it('never applies APA paper-layout rules to an SRS', () => {
        const issues = codes(buildSrsSkeleton());
        expect(issues).not.toContain('APA_TITLE_PAGE_MISSING');
        expect(issues).not.toContain('APA_TITLE_MISSING');
        expect(issues).not.toContain('APA_COURSE_MISSING');
        expect(issues).not.toContain('APA_INTRODUCTION_HEADING_REDUNDANT');
        expect(issues).not.toContain('APA_PLACEHOLDER_CONTENT');
    });

    it('reports an unfinished skeleton with warnings only, so export is never blocked', () => {
        const result = validateFormatting(buildSrsSkeleton(), { documentFormat: 'ieee830' });
        expect(result.status).toBe('with-warnings');
        expect(result.issues.every(issue => issue.severity === 'warning')).toBe(true);
        const issues = result.issues.map(issue => issue.code);
        expect(issues).toContain('SRS_PLACEHOLDER_CONTENT');
        expect(issues).toContain('SRS_PROJECT_MISSING');
        expect(issues).toContain('SRS_REVISION_MISSING');
        expect(issues).toContain('SRS_REQUIREMENT_INCOMPLETE');
        expect(issues).not.toContain('SRS_STRUCTURE_MISSING');
        expect(issues).not.toContain('SRS_SECTION_MISSING');
        expect(issues).not.toContain('SRS_COVER_MISSING');
        expect(issues).not.toContain('SRS_TOC_MISSING');
        // The placeholders are reported once, not once per block.
        expect(issues.filter(code => code === 'SRS_PLACEHOLDER_CONTENT')).toHaveLength(1);
    });

    it('is compliant once the template is completed', () => {
        const result = validateFormatting(completedSrs(), { documentFormat: 'ieee830' });
        expect(result.issues).toEqual([]);
        expect(result.status).toBe('compliant');
    });

    it('asks to restructure a document that does not follow the template', () => {
        const issues = codes([
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Texto libre.' },
        ]);
        expect(issues).toContain('SRS_COVER_MISSING');
        expect(issues).toContain('SRS_TOC_MISSING');
        expect(issues).toContain('SRS_STRUCTURE_MISSING');
    });

    it('detects missing and out-of-order sections by their declared ids', () => {
        const blocks = completedSrs();
        const withoutScope = blocks.filter((block: any) => block.metadata?.srsSection !== 'scope' && block.metadata?.srsSection !== 'scope-body');
        expect(codes(withoutScope)).toContain('SRS_SECTION_MISSING');

        const purposeIndex = blocks.findIndex((block: any) => block.metadata?.srsSection === 'purpose');
        const scopeIndex = blocks.findIndex((block: any) => block.metadata?.srsSection === 'scope');
        const swapped = [...blocks];
        [swapped[purposeIndex], swapped[scopeIndex]] = [swapped[scopeIndex], swapped[purposeIndex]];
        expect(codes(swapped)).toContain('SRS_SECTION_ORDER');
    });

    it('flags manual numbers in headings and skipped levels', () => {
        const blocks = completedSrs();
        const introIndex = blocks.findIndex((block: any) => block.metadata?.srsSection === 'introduction');
        const withNumber = blocks.map((block: any, index: number) => index === introIndex ? { ...block, text: '1. Introducción' } : block);
        expect(codes(withNumber)).toContain('SRS_HEADING_MANUAL_NUMBER');

        const purposeIndex = blocks.findIndex((block: any) => block.metadata?.srsSection === 'purpose');
        const skipped = blocks.map((block: any, index: number) => index === purposeIndex ? { ...block, type: 'Heading3' } : block);
        expect(codes(skipped)).toContain('SRS_HEADING_LEVEL_SKIPPED');
    });

    it('checks requirement ids and their machine-readable fields', () => {
        const blocks = completedSrs();
        const requirementIndex = blocks.findIndex((block: any) => block.metadata?.srsRequirement);
        const duplicated = [...blocks, { ...blocks[requirementIndex] }];
        expect(codes(duplicated)).toContain('SRS_REQUIREMENT_ID_DUPLICATE');

        const noId = blocks.map((block: any, index: number) => index === requirementIndex
            ? { ...block, metadata: { ...block.metadata, srsRequirement: { id: ' ' } } }
            : block);
        expect(codes(noId)).toContain('SRS_REQUIREMENT_ID_MISSING');
    });

    it('flags a requirement table that is not directly under its heading', () => {
        const blocks = completedSrs();
        expect(codes(blocks)).not.toContain('SRS_REQUIREMENT_ORPHAN');
        const tableIndex = blocks.findIndex((block: any) => block.metadata?.srsRequirement);
        // Put a stray description between the heading and its table, as a shuffled edit would.
        const shuffled = [...blocks.slice(0, tableIndex), { type: 'Paragraph', text: 'Descripción suelta.' }, ...blocks.slice(tableIndex)];
        expect(codes(shuffled)).toContain('SRS_REQUIREMENT_ORPHAN');
    });

    it('keeps APA 7 citation checks active in an SRS', () => {
        const blocks = completedSrs();
        blocks.push({
            type: 'Paragraph',
            text: 'Según la norma, “el sistema debe ser verificable” (Pérez, 2020).',
        } as any);
        expect(codes(blocks)).toContain('APA_QUOTE_LOCATOR_MISSING');
    });

    it('does not change the APA paper validation', () => {
        const issues = codes([{ type: 'Heading1', text: 'Introducción' }, { type: 'Paragraph', text: 'Hola' }], { documentFormat: 'apa7' });
        expect(issues).toContain('APA_TITLE_PAGE_MISSING');
        expect(issues.some(code => code.startsWith('SRS_'))).toBe(false);
    });
});
