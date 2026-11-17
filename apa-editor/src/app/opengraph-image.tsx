import { ImageResponse } from 'next/og';
import { BRAND } from '@/lib/brand';

/** The preview image of shared links (1200×630), drawn from the brand so a rename updates it. */
export const alt = BRAND.name;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const FORMATS = ['APA 7', 'IEEE', 'SRS (IEEE 830)'];

export default function OpenGraphImage() {
    return new ImageResponse(
        (
            <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: 72, background: `linear-gradient(135deg, ${BRAND.colors.ink} 0%, #1e1b4b 60%, ${BRAND.colors.primary} 100%)`, color: '#fff' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
                    <div style={{ width: 88, height: 88, borderRadius: 20, background: `linear-gradient(135deg, ${BRAND.colors.primary}, ${BRAND.colors.accent})`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <div style={{ width: 44, height: 56, borderRadius: 6, background: '#fff', display: 'flex', flexDirection: 'column', padding: 8, gap: 6 }}>
                            <div style={{ height: 6, width: 22, borderRadius: 3, background: BRAND.colors.primary }} />
                            <div style={{ height: 5, borderRadius: 3, background: '#94a3b8' }} />
                            <div style={{ height: 5, borderRadius: 3, background: '#94a3b8' }} />
                        </div>
                    </div>
                    <div style={{ fontSize: 44, fontWeight: 700 }}>{BRAND.name}</div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
                    <div style={{ fontSize: 64, fontWeight: 700, lineHeight: 1.1, maxWidth: 980 }}>Tu trabajo con el formato listo para Word</div>
                    <div style={{ display: 'flex', gap: 16 }}>
                        {FORMATS.map(format => (
                            <div key={format} style={{ fontSize: 30, padding: '10px 22px', borderRadius: 999, background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.3)' }}>{format}</div>
                        ))}
                    </div>
                </div>
                <div style={{ fontSize: 28, color: '#c7d2fe' }}>Portada, títulos, citas y referencias · Exporta a .docx · Pruébalo gratis</div>
            </div>
        ),
        size,
    );
}
