import type JSZip from 'jszip';
import { parseLengthInches } from './pageLayout';

/**
 * Page setup of a .docx, read back into the vocabulary the editor exports
 * (`metadata.documentPresentation`, see pageLayout.ts): paper size, orientation,
 * margins and the text of the default footer. Without this a file that only carries
 * Word content (no embedded editor state) always came back as a Letter page.
 */

export type ImportedPageSetup = {
    layout?: {
        pageSize?: string | { widthIn: number; heightIn: number };
        orientation?: 'landscape';
        margins?: { top: number; right: number; bottom: number; left: number };
    };
    footer?: { text: string };
};

const TWIPS_PER_INCH = 1440;
const SIZE_TOLERANCE_IN = 0.06;
const DEFAULT_MARGIN_IN = 1;
const MARGIN_TOLERANCE_IN = 0.01;

const PRESET_SIZES: Array<{ name: string; widthIn: number; heightIn: number }> = [
    { name: 'letter', widthIn: 8.5, heightIn: 11 },
    { name: 'a4', widthIn: 210 / 25.4, heightIn: 297 / 25.4 },
    { name: 'legal', widthIn: 8.5, heightIn: 14 },
    { name: 'a5', widthIn: 148 / 25.4, heightIn: 210 / 25.4 },
];

const round4 = (value: number) => Number(value.toFixed(4));

function attribute(tag: string, name: string): string | undefined {
    return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
}

/** Word writes a bare number as twips, or a measure with its unit ("1in", "2cm"). */
function lengthInInches(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    if (/^-?\d+$/.test(value.trim())) return Number(value) / TWIPS_PER_INCH;
    return parseLengthInches(value);
}

function lastSectionProperties(documentXml: string): string | undefined {
    const sections = documentXml.match(/<w:sectPr[\s>][\s\S]*?<\/w:sectPr>/g);
    return sections?.[sections.length - 1];
}

/** Visible text of a part, leaving out field codes and field results (page numbers, dates…). */
function visibleTextWithoutFields(xml: string): string {
    let depth = 0;
    const paragraphs: string[] = [];
    for (const paragraph of xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []) {
        let text = '';
        for (const token of paragraph.match(/<w:fldChar [^>]*w:fldCharType="(?:begin|end)"[^>]*\/>|<w:fldSimple[\s\S]*?<\/w:fldSimple>|<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? []) {
            if (token.startsWith('<w:fldChar')) {
                depth = Math.max(0, depth + (token.includes('"begin"') ? 1 : -1));
            } else if (token.startsWith('<w:t') && depth === 0) {
                text += token.replace(/<[^>]+>/g, '');
            }
        }
        if (text.trim()) paragraphs.push(text.trim());
    }
    return paragraphs.join(' ').replace(/\s+/g, ' ').trim();
}

async function readDefaultFooterText(zip: JSZip, sectionXml: string): Promise<string> {
    const reference = sectionXml.match(/<w:footerReference [^>]*w:type="default"[^>]*\/>/)?.[0];
    const relationshipId = reference ? attribute(reference, 'r:id') : undefined;
    const relsFile = zip.file('word/_rels/document.xml.rels');
    if (!relationshipId || !relsFile) return '';

    const rels = await relsFile.async('string');
    const relationship = (rels.match(/<Relationship [^>]*\/>/g) ?? []).find(tag => attribute(tag, 'Id') === relationshipId);
    const target = relationship ? attribute(relationship, 'Target') : undefined;
    if (!target) return '';

    const partPath = target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`;
    const part = zip.file(partPath);
    return part ? visibleTextWithoutFields(await part.async('string')) : '';
}

export async function readDocxPageSetup(zip: JSZip): Promise<ImportedPageSetup | undefined> {
    const documentFile = zip.file('word/document.xml');
    if (!documentFile) return undefined;
    const documentXml = await documentFile.async('string');
    if (typeof documentXml !== 'string') return undefined;
    const section = lastSectionProperties(documentXml);
    if (!section) return undefined;

    const layout: NonNullable<ImportedPageSetup['layout']> = {};

    const pageSize = section.match(/<w:pgSz [^>]*\/>/)?.[0];
    if (pageSize) {
        const width = lengthInInches(attribute(pageSize, 'w:w'));
        const height = lengthInInches(attribute(pageSize, 'w:h'));
        if (width !== undefined && height !== undefined && width > 0 && height > 0) {
            const portrait = { widthIn: Math.min(width, height), heightIn: Math.max(width, height) };
            const preset = PRESET_SIZES.find(size => Math.abs(size.widthIn - portrait.widthIn) <= SIZE_TOLERANCE_IN
                && Math.abs(size.heightIn - portrait.heightIn) <= SIZE_TOLERANCE_IN);
            // Letter portrait is what an APA / IEEE document already is: nothing to declare.
            if (preset?.name !== 'letter') {
                layout.pageSize = preset ? preset.name : { widthIn: round4(portrait.widthIn), heightIn: round4(portrait.heightIn) };
            }
            if (width > height || attribute(pageSize, 'w:orient') === 'landscape') layout.orientation = 'landscape';
        }
    }

    const pageMargin = section.match(/<w:pgMar [^>]*\/>/)?.[0];
    if (pageMargin) {
        const sides = {
            top: lengthInInches(attribute(pageMargin, 'w:top')),
            right: lengthInInches(attribute(pageMargin, 'w:right')),
            bottom: lengthInInches(attribute(pageMargin, 'w:bottom')),
            left: lengthInInches(attribute(pageMargin, 'w:left')),
        };
        const values = Object.values(sides);
        const usable = values.every((value): value is number => value !== undefined && value >= 0 && value <= 3);
        if (usable && values.some(value => Math.abs((value as number) - DEFAULT_MARGIN_IN) > MARGIN_TOLERANCE_IN)) {
            layout.margins = {
                top: round4(sides.top as number),
                right: round4(sides.right as number),
                bottom: round4(sides.bottom as number),
                left: round4(sides.left as number),
            };
        }
    }

    const footerText = await readDefaultFooterText(zip, section);
    const setup: ImportedPageSetup = {
        ...(Object.keys(layout).length > 0 ? { layout } : {}),
        ...(footerText ? { footer: { text: footerText } } : {}),
    };
    return Object.keys(setup).length > 0 ? setup : undefined;
}

/**
 * Carries the setup on the first block, where the Canvas and the Word exporter look for the
 * document-level presentation. An existing declaration on that block is never overwritten.
 */
export function applyPageSetupToBlocks<T extends { metadata?: Record<string, unknown> }>(blocks: T[], setup: ImportedPageSetup | undefined): T[] {
    if (!setup || blocks.length === 0) return blocks;
    const [first, ...rest] = blocks;
    if (first.metadata && 'documentPresentation' in first.metadata) return blocks;
    return [{ ...first, metadata: { ...(first.metadata ?? {}), documentPresentation: setup } }, ...rest];
}
