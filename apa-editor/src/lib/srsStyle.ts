/**
 * Visual constants of the IEEE 830 (SRS) template, shared by the Canvas and
 * the Word exporter so both render the same colors and rules. Values come
 * from `Formato_ieee830.docx`.
 */
export const SRS_PALETTE = {
    /** Header title, footer text and cover revision line. */
    navy: '#241A61',
    /** Cover title and project lines. */
    coverGray: '#5F5F5F',
    /** Header bottom rule, footer top rule and cover rule. */
    rule: '#292929',
    /** Thin grid of the form tables. */
    gridBorder: '#808080',
    /** Shaded header row of a table. */
    headerShade: '#E6E6E6',
    /** Shaded label column of a key-value table. */
    labelShade: '#EAEAEA',
    text: '#000000',
} as const;

/** Same colors without the leading "#", as Word expects them. */
export function srsWordColor(color: string): string {
    return color.replace(/^#/, '').toUpperCase();
}
/** Cover logo band of the template: a table with a top rule and the logo centered in its first cell. */
export const SRS_COVER_LOGO = {
  indentTwips: 2630,
  columnsTwips: [2125, 825, 2994],
  /** Logo height (px) and space between the cover text and the band (twips). */
  heightPx: 54,
  spaceBeforeTwips: 4320,
} as const;

/** Font that carries the ☐/☒ glyphs, which Arial lacks. */
export const SRS_SYMBOL_FONT_FAMILY = 'Segoe UI Symbol';

/** Table options a block declares in `metadata.presentation.table`. */
export type SrsTablePresentation = {
  header: 'row' | 'column' | 'none';
  widths: number[];
  align: Array<'left' | 'center' | 'right'>;
  rowHeightsPt: number[];
};

export function resolveSrsTablePresentation(block: any): SrsTablePresentation {
  const raw = block?.metadata?.presentation?.table;
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const header = record.header === 'column' || record.header === 'none' ? record.header : 'row';
  const numbers = (value: unknown) => Array.isArray(value)
    ? value.map(item => Number(item)).filter(item => Number.isFinite(item) && item >= 0)
    : [];
  const align = Array.isArray(record.align)
    ? record.align.map(item => (item === 'center' || item === 'right' ? item : 'left') as 'left' | 'center' | 'right')
    : [];
  return { header, widths: numbers(record.widths), align, rowHeightsPt: numbers(record.rowHeightsPt) };
}

/**
 * In an SRS only a table that declares its caption gets one; the form tables
 * of the template (document control, personnel, requirement…) carry none.
 * `metadata.title` is the legacy way of giving a table a caption title.
 */
export function hasDeclaredCaption(block: any): boolean {
  const metadata = block?.metadata;
  if (!metadata || typeof metadata !== 'object') return false;
  const caption = metadata.presentation?.caption ?? metadata.caption;
  if (typeof caption === 'string') return caption.trim().length > 0;
  if (caption && typeof caption === 'object' && !Array.isArray(caption) && Object.keys(caption).length > 0) return true;
  return typeof metadata.title === 'string' && metadata.title.trim().length > 0;
}
