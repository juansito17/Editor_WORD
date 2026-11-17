/**
 * The commercial edition's brand, in one place: change the name here and the landing pages,
 * the legal pages, the metadata, the social image and the login page follow.
 *
 * "Editor Académico" is a provisional, descriptive name. Before advertising, pick a final one
 * and check that it is free (Superintendencia de Industria y Comercio, and the domain).
 * Avoid "APA" or "IEEE" in the name: both are trademarks of their organizations, and ad
 * platforms reject ads that use a trademark the advertiser does not own.
 *
 * Only plain constants: client components import this module too.
 */
export const BRAND = {
    name: 'Editor Académico',
    /** One line under the name: what it does, for whom. */
    tagline: 'Tus trabajos en APA 7, IEEE o SRS listos para Word, sin pelear con el formato.',
    /** Search results and link previews (about 150 characters). */
    description: 'Pega tu texto y obtén un documento en formato APA 7, IEEE o SRS (IEEE 830) listo para Word: portada, títulos, citas, referencias y tablas. Pruébalo gratis.',
    /** Logo colors (public/brand/icon.svg uses the same ones). */
    colors: { primary: '#4f46e5', accent: '#0ea5e9', ink: '#0f172a' },
    /** The country the service is offered in (prices in COP, Colombian law). */
    country: 'Colombia',
} as const;

/** Trademark notice shown in the footer of the public pages. */
export const TRADEMARK_NOTICE = 'APA es una marca registrada de la American Psychological Association e IEEE es una marca registrada del Institute of Electrical and Electronics Engineers. Este servicio no está afiliado a ellas ni cuenta con su respaldo.';
