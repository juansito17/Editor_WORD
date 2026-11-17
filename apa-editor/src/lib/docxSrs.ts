import {
    AlignmentType,
    BorderStyle,
    Footer,
    Header,
    ImageRun,
    LevelFormat,
    LineRuleType,
    PageBreak,
    PageNumber,
    Paragraph,
    Table,
    TableCell,
    TableLayoutType,
    TableRow,
    TabStopType,
    TextRun,
    VerticalAlign,
    WidthType,
    type ISectionPropertiesOptions,
    type IStylesOptions,
} from 'docx';
import { getImageDimensions } from './imageDimensions';
import { SRS_BODY_INDENT_TWIPS, SRS_HEADING_LAYOUT, SRS_MAX_HEADING_LEVEL } from './srsNumbering';
import { SRS_COVER_LOGO, SRS_PALETTE, srsWordColor } from './srsStyle';
import type { DocxFormatProfile } from './docxFormatProfile';

/**
 * Word building blocks for the IEEE 830 (SRS) format: page, styles, heading
 * numbering, header/footer bands and cover. Pure `docx` code with no
 * dependency on the generator, which injects them. Metrics come from the
 * template `Formato_ieee830.docx` (A4, margins 3 cm / 2.5 cm, Arial).
 */

export const SRS_PAGE_TWIPS = {
    width: 11906,
    height: 16838,
    margin: { top: 1417, bottom: 1417, left: 1701, right: 1701, header: 708, footer: 708 },
} as const;

/** Text width between the margins. */
export const SRS_TEXT_WIDTH_TWIPS = SRS_PAGE_TWIPS.width - SRS_PAGE_TWIPS.margin.left - SRS_PAGE_TWIPS.margin.right;

export const SRS_HEADINGS_NUMBERING_REFERENCE = 'srs-headings';
export const SRS_BULLETS_NUMBERING_REFERENCE = 'srs-bullets';

/**
 * TC level of the figure/table list entries. The contents TOC (`\o "1-3"`)
 * never collects TC fields, and Word lays out each entry with the "toc N"
 * style of its level: level 1 would inherit the capitals of the chapter
 * entries, so the lists use a level of their own with a level-1 layout.
 */
export const SRS_CAPTION_LIST_TOC_LEVEL = 9;

const NAVY = srsWordColor(SRS_PALETTE.navy);
const RULE = srsWordColor(SRS_PALETTE.rule);
const COVER_GRAY = srsWordColor(SRS_PALETTE.coverGray);

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } as const;

export function buildSrsStyles(profile: DocxFormatProfile): IStylesOptions {
    const { font, bodyRunSize, bodySpacing } = profile;
    const heading = (level: number) => ({
        run: { font, size: SRS_HEADING_LAYOUT[level - 1].fontSizePt * 2, bold: true, color: '000000' },
        paragraph: {
            spacing: { before: 240, after: 60, line: 240, lineRule: 'auto' as const },
            alignment: AlignmentType.LEFT,
            keepNext: true,
            keepLines: true,
        },
    });
    const tocStyle = (id: string, name: string, level: number, allCaps = level === 1) => ({
        id,
        name,
        basedOn: 'Normal',
        quickFormat: true,
        run: { font, size: bodyRunSize, allCaps },
        paragraph: {
            spacing: { before: level === 1 ? 60 : 0, after: 0, line: 276, lineRule: 'auto' as const },
            indent: { left: (level - 1) * 240 },
            tabStops: [
                { type: TabStopType.LEFT, position: level === 1 ? 480 : level === 2 ? 720 : 960 },
                { type: TabStopType.RIGHT, leader: 'dot' as any, position: SRS_TEXT_WIDTH_TWIPS },
            ],
        },
    });

    return {
        default: {
            document: { run: { font, size: bodyRunSize, color: '000000' }, paragraph: { spacing: bodySpacing } },
            heading1: heading(1),
            heading2: heading(2),
            heading3: heading(3),
            heading4: heading(4),
            heading5: heading(5),
            hyperlink: { run: { color: '0563C1', underline: { type: 'single' as const } } },
        },
        paragraphStyles: [
            {
                id: 'Bibliography',
                name: 'Bibliography',
                basedOn: 'Normal',
                quickFormat: true,
                run: { font, size: bodyRunSize, color: '000000' },
                paragraph: { spacing: bodySpacing, indent: { left: 720, hanging: 720 } },
            },
            {
                id: 'Caption',
                name: 'Caption',
                basedOn: 'Normal',
                quickFormat: true,
                run: { font, size: profile.figure.runSize },
                paragraph: { spacing: profile.figure.spacing, alignment: AlignmentType.CENTER },
            },
            {
                id: 'ListParagraph',
                name: 'List Paragraph',
                basedOn: 'Normal',
                quickFormat: true,
                run: { font, size: bodyRunSize },
                paragraph: { spacing: bodySpacing },
            },
            ...(['TOC1', 'TDC1'] as const).map((id, i) => tocStyle(id, i === 0 ? 'toc 1' : 'TDC1', 1)),
            ...(['TOC2', 'TDC2'] as const).map((id, i) => tocStyle(id, i === 0 ? 'toc 2' : 'TDC2', 2)),
            ...(['TOC3', 'TDC3'] as const).map((id, i) => tocStyle(id, i === 0 ? 'toc 3' : 'TDC3', 3)),
            ...([`TOC${SRS_CAPTION_LIST_TOC_LEVEL}`, `TDC${SRS_CAPTION_LIST_TOC_LEVEL}`] as const).map((id, i) => tocStyle(id, i === 0 ? `toc ${SRS_CAPTION_LIST_TOC_LEVEL}` : id, 1, false)),
            ...(['TOCHeading', 'TtuloTDC'] as const).map((id, i) => ({
                id,
                name: i === 0 ? 'TOC Heading' : 'Ttulo TDC',
                basedOn: 'Normal',
                quickFormat: true,
                run: { font, size: SRS_HEADING_LAYOUT[0].fontSizePt * 2, bold: true },
                paragraph: { spacing: { before: 0, after: 160, line: 240, lineRule: 'auto' as const }, alignment: AlignmentType.LEFT },
            })),
        ],
    };
}

/** Multilevel list for the headings ("1", "1.1", …) and one bullet level per section depth. */
export function buildSrsNumbering() {
    const headingLevels = Array.from({ length: SRS_MAX_HEADING_LEVEL }, (_, level) => ({
        level,
        format: LevelFormat.DECIMAL,
        text: Array.from({ length: level + 1 }, (__, part) => `%${part + 1}`).join('.'),
        alignment: AlignmentType.LEFT,
        style: {
            paragraph: {
                indent: {
                    left: SRS_HEADING_LAYOUT[level].textAtTwips,
                    hanging: SRS_HEADING_LAYOUT[level].textAtTwips - SRS_HEADING_LAYOUT[level].numberAtTwips,
                },
            },
        },
    }));
    const bulletLevels = SRS_BODY_INDENT_TWIPS.map((bodyIndent, level) => ({
        level,
        format: LevelFormat.BULLET,
        text: '\u25AA',
        alignment: AlignmentType.LEFT,
        style: { paragraph: { indent: { left: bodyIndent + 360, hanging: 360 } } },
    }));
    return {
        config: [
            { reference: SRS_HEADINGS_NUMBERING_REFERENCE, levels: headingLevels },
            { reference: SRS_BULLETS_NUMBERING_REFERENCE, levels: bulletLevels },
        ],
    };
}

export function buildSrsPageProperties(hasCover: boolean): ISectionPropertiesOptions {
    return {
        // The cover is the first page and carries no header or footer.
        titlePage: hasCover,
        page: {
            size: { width: SRS_PAGE_TWIPS.width, height: SRS_PAGE_TWIPS.height },
            margin: { ...SRS_PAGE_TWIPS.margin },
        },
    };
}

export type SrsHeaderFooterInput = {
    profile: DocxFormatProfile;
    hasCover: boolean;
    /** Logo of the HeaderImage block, already decoded by the generator. */
    logo?: { data: Buffer; type: 'png' | 'jpg' | 'gif' | 'bmp'; altText?: { name: string; description?: string; title?: string } };
    title?: string;
    revisionLabel?: string;
    revision?: string;
    pageLabel?: string;
    footerText?: string;
    /** Text width of the section (a landscape section is wider); the logo and page cells keep their size. */
    textWidthTwips?: number;
};

function run(profile: DocxFormatProfile, text: string, options: { bold?: boolean; size?: number } = {}) {
    return new TextRun({ text, font: profile.font, size: options.size ?? 20, bold: options.bold, color: NAVY });
}

export function buildSrsHeadersFooters(input: SrsHeaderFooterInput): {
    headers: { default: Header; first?: Header };
    footers?: { default?: Footer; first?: Footer };
} {
    const { profile } = input;
    const textWidth = input.textWidthTwips ?? SRS_TEXT_WIDTH_TWIPS;
    const columns = [1920, textWidth - 1920 - 1134, 1134];
    const cellMargins = { top: 68, bottom: 68, left: 0, right: 0 };

    const logoChildren: any[] = [];
    if (input.logo) {
        const dims = getImageDimensions(input.logo.data);
        const targetHeight = 46; // px, as the shared header logo
        const width = dims ? Math.round(targetHeight * (dims.width / dims.height)) : targetHeight * 2;
        logoChildren.push(new ImageRun({
            data: input.logo.data,
            type: input.logo.type,
            transformation: { width, height: targetHeight },
            ...(input.logo.altText ? { altText: input.logo.altText } : {}),
        } as any));
    }
    const revisionText = [input.revisionLabel, input.revision].filter(Boolean).join(' ');
    const pageRuns = [
        ...(input.pageLabel ? [run(profile, `${input.pageLabel} `)] : []),
        new TextRun({ children: [PageNumber.CURRENT], font: profile.font, size: 20, color: NAVY }),
    ];

    const table = new Table({
        width: { size: textWidth, type: WidthType.DXA },
        columnWidths: columns,
        layout: TableLayoutType.FIXED,
        borders: {
            top: NO_BORDER,
            left: NO_BORDER,
            right: NO_BORDER,
            insideHorizontal: NO_BORDER,
            insideVertical: NO_BORDER,
            bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE },
        },
        rows: [new TableRow({
            children: [
                new TableCell({
                    width: { size: columns[0], type: WidthType.DXA },
                    margins: cellMargins,
                    verticalAlign: VerticalAlign.CENTER,
                    children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: logoChildren })],
                }),
                new TableCell({
                    width: { size: columns[1], type: WidthType.DXA },
                    margins: cellMargins,
                    verticalAlign: VerticalAlign.CENTER,
                    children: [new Paragraph({
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 0, after: 0 },
                        children: input.title ? [run(profile, input.title, { bold: true })] : [],
                    })],
                }),
                new TableCell({
                    width: { size: columns[2], type: WidthType.DXA },
                    margins: cellMargins,
                    verticalAlign: VerticalAlign.CENTER,
                    children: [
                        ...(revisionText ? [new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { before: 0, after: 0 }, children: [run(profile, revisionText)] })] : []),
                        new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { before: 0, after: 0 }, children: pageRuns }),
                    ],
                }),
            ],
        })],
    });
    // Word requires a paragraph after a table at the end of a header.
    const closing = new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT }, children: [] });

    const headers: { default: Header; first?: Header } = {
        default: new Header({ children: [table, closing] }),
    };
    const footers: { default?: Footer; first?: Footer } = {};
    if (input.footerText) {
        footers.default = new Footer({
            children: [new Paragraph({
                alignment: AlignmentType.RIGHT,
                spacing: { before: 0, after: 0 },
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 4 } },
                children: [run(profile, input.footerText, { size: 16 })],
            })],
        });
    }
    if (input.hasCover) {
        headers.first = new Header({ children: [new Paragraph({ children: [] })] });
        footers.first = new Footer({ children: [new Paragraph({ children: [] })] });
    }
    return { headers, footers: Object.keys(footers).length > 0 ? footers : undefined };
}

export type SrsCoverInput = {
    profile: DocxFormatProfile;
    title: string;
    projectLabel: string;
    project: string;
    revisionLabel: string;
    revision: string;
    extraLines: string[];
    /** Logo shown under a rule at the bottom of the cover, as in the template. */
    logo?: { data: Buffer; type: 'png' | 'jpg' | 'gif' | 'bmp' };
};

function buildSrsCoverLogo(logo: NonNullable<SrsCoverInput['logo']>): (Paragraph | Table)[] {
    const dims = getImageDimensions(logo.data);
    const height = SRS_COVER_LOGO.heightPx;
    const width = dims ? Math.round(height * (dims.width / dims.height)) : height * 2;
    const columns = [...SRS_COVER_LOGO.columnsTwips];
    const cell = (width: number, children: Paragraph[]) => new TableCell({
        width: { size: width, type: WidthType.DXA },
        verticalAlign: VerticalAlign.CENTER,
        children,
    });
    return [
        new Paragraph({ spacing: { before: SRS_COVER_LOGO.spaceBeforeTwips, after: 0, line: 240, lineRule: 'auto' }, children: [] }),
        new Table({
            width: { size: columns.reduce((sum, value) => sum + value, 0), type: WidthType.DXA },
            indent: { size: SRS_COVER_LOGO.indentTwips, type: WidthType.DXA },
            columnWidths: columns,
            layout: TableLayoutType.FIXED,
            borders: {
                top: { style: BorderStyle.SINGLE, size: 4, color: RULE },
                left: NO_BORDER,
                right: NO_BORDER,
                bottom: NO_BORDER,
                insideHorizontal: NO_BORDER,
                insideVertical: NO_BORDER,
            },
            rows: [new TableRow({
                children: [
                    cell(columns[0], [new Paragraph({
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 120, after: 0 },
                        children: [new ImageRun({ data: logo.data, type: logo.type, transformation: { width, height } } as any)],
                    })]),
                    cell(columns[1], [new Paragraph({ children: [] })]),
                    cell(columns[2], [new Paragraph({ children: [] })]),
                ],
            })],
        }),
    ];
}

/** Cover block of the template: rule, title, project and revision, indented 5 cm, and the logo band. */
export function buildSrsTitlePageParagraphs(input: SrsCoverInput): (Paragraph | Table)[] {
    const { profile } = input;
    const indent = { left: 2880 };
    // Values may carry several lines (e.g. one author per line); Word ignores `\n` inside a run.
    const gray = (text: string, size: number, bold = false) => text.split(/\r?\n/).map((part, index) =>
        new TextRun({ text: part, font: profile.font, size, bold, color: COVER_GRAY, break: index > 0 ? 1 : undefined }));
    const extraLines = input.extraLines.flatMap(line => line.split(/\r?\n/)).map(line => line.trim()).filter(Boolean);
    return [
        new Paragraph({
            indent,
            spacing: { before: 3600, after: 0, line: 240, lineRule: 'auto' },
            border: { top: { style: BorderStyle.SINGLE, size: 6, color: RULE, space: 6 } },
            children: gray(input.title, 30, true),
        }),
        new Paragraph({
            indent,
            spacing: { before: 120, after: 0, line: 240, lineRule: 'auto' },
            children: gray(`${input.projectLabel ? `${input.projectLabel} ` : ''}${input.project}`, 22, true),
        }),
        new Paragraph({
            indent,
            spacing: { before: 0, after: 0, line: 240, lineRule: 'auto' },
            children: [new TextRun({ text: `${input.revisionLabel ? `${input.revisionLabel} ` : ''}${input.revision}`, font: profile.font, size: 22, color: NAVY })],
        }),
        ...extraLines.map(line => new Paragraph({
            indent,
            spacing: { before: 0, after: 0, line: 240, lineRule: 'auto' },
            children: gray(line, 20),
        })),
        ...(input.logo ? buildSrsCoverLogo(input.logo) : []),
        new Paragraph({ children: [new PageBreak()] }),
    ];
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Word table-of-contents control for the SRS: left-aligned title and a TOC
 * field over Heading 1-3 (numbered headings keep their numbers).
 */
export function buildSrsTocFieldXml(args: { locale: string; title: string; instruction: string; font: string }): string {
    const font = escapeXml(args.font);
    const lang = args.locale ? `<w:rPr><w:lang w:val="${escapeXml(args.locale)}"/></w:rPr>` : '<w:rPr/>';
    return [
        '<w:sdt>',
        '<w:sdtPr>',
        lang,
        '<w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj>',
        '</w:sdtPr>',
        `<w:sdtEndPr><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:sdtEndPr>`,
        '<w:sdtContent>',
        ...(args.title ? [
            '<w:p><w:pPr><w:pStyle w:val="TOCHeading"/><w:jc w:val="left"/></w:pPr>',
            `<w:r><w:rPr><w:b/><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr><w:t>${escapeXml(args.title)}</w:t></w:r>`,
            '</w:p>',
        ] : []),
        '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u</w:instrText></w:r>',
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>',
        `<w:r><w:t xml:space="preserve">${escapeXml(args.instruction)}</w:t></w:r>`,
        '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>',
        '</w:p>',
        '</w:sdtContent>',
        '</w:sdt>',
    ].join('');
}
