import React from 'react';
import Image from 'next/image';
import { SRS_PALETTE } from '@/lib/srsStyle';
import { twipsToPx } from '@/lib/srsNumbering';

/**
 * Running header and footer bands of the IEEE 830 (SRS) template. They print
 * only strings declared by the document (`documentPresentation.header` and
 * `.footer`, the cover's revision, the HeaderImage logo); nothing is invented.
 */

const HEADER_COLUMNS_TWIPS = [1947, 5514, 1183] as const;

type SrsPageHeaderProps = {
  top: number;
  left: number;
  width: number;
  logoSrc?: string;
  logoAlt?: string;
  title?: string;
  revisionLabel?: string;
  revision?: string;
  pageLabel?: string;
  pageNumber: number;
  fontFamily: string;
};

export function SrsPageHeader({
  top,
  left,
  width,
  logoSrc,
  logoAlt = '',
  title,
  revisionLabel,
  revision,
  pageLabel,
  pageNumber,
  fontFamily,
}: SrsPageHeaderProps) {
  const total = HEADER_COLUMNS_TWIPS.reduce((sum, value) => sum + value, 0);
  const column = (twips: number) => `${(twips / total) * 100}%`;
  const revisionText = [revisionLabel, revision].filter(Boolean).join(' ');
  const pageText = [pageLabel, String(pageNumber)].filter(Boolean).join(' ');
  const cell: React.CSSProperties = { padding: `${twipsToPx(68)}px 0`, verticalAlign: 'middle' };
  return (
    <div
      data-srs-header
      style={{ position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, fontFamily, color: SRS_PALETTE.navy }}
    >
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', borderBottom: `1px solid ${SRS_PALETTE.rule}` }}>
        <tbody>
          <tr>
            <td style={{ ...cell, width: column(HEADER_COLUMNS_TWIPS[0]) }}>
              {logoSrc && !logoSrc.startsWith('__') ? (
                <Image
                  src={logoSrc}
                  alt={logoAlt}
                  width={96}
                  height={49}
                  unoptimized
                  style={{ height: '49px', width: 'auto', maxWidth: '100%', objectFit: 'contain' }}
                />
              ) : null}
            </td>
            <td style={{ ...cell, width: column(HEADER_COLUMNS_TWIPS[1]), textAlign: 'center', fontSize: '10pt', fontWeight: 'bold' }}>
              {title}
            </td>
            <td style={{ ...cell, width: column(HEADER_COLUMNS_TWIPS[2]), textAlign: 'right', fontSize: '10pt', lineHeight: 1.3 }}>
              {revisionText ? <div>{revisionText}</div> : null}
              <div>{pageText}</div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

type SrsPageFooterProps = {
  bottom: number;
  left: number;
  width: number;
  text?: string;
  fontFamily: string;
};

export function SrsPageFooter({ bottom, left, width, text, fontFamily }: SrsPageFooterProps) {
  if (!text) return null;
  return (
    <div
      data-srs-footer
      style={{
        position: 'absolute',
        bottom: `${bottom}px`,
        left: `${left}px`,
        width: `${width}px`,
        borderTop: `1px solid ${SRS_PALETTE.rule}`,
        paddingTop: `${twipsToPx(68)}px`,
        textAlign: 'right',
        fontFamily,
        fontSize: '8pt',
        color: SRS_PALETTE.navy,
      }}
    >
      {text}
    </div>
  );
}
