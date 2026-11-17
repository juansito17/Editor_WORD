/**
 * Who runs the service, for the legal and contact pages (server components only). The data
 * come from the environment so they are never committed; a missing value is shown as a
 * bracketed placeholder, which is also how a draft page shows what still needs filling in.
 *
 * - LEGAL_OPERATOR_NAME: person or company responsible (Ley 1581: "responsable del tratamiento").
 * - LEGAL_OPERATOR_ID: cédula or NIT.
 * - LEGAL_OPERATOR_ADDRESS, LEGAL_OPERATOR_CITY: notification address and city.
 * - CONTACT_EMAIL: where users write (support, data requests, refunds).
 * - LEGAL_PAGES_REVIEWED=true: hides the "borrador" notice once a lawyer reviewed the texts.
 */

export interface OperatorInfo {
    name: string;
    id: string;
    address: string;
    city: string;
    email: string;
    /** False while any value above is still a placeholder. */
    complete: boolean;
}

/** Date the legal texts were last changed (shown on each page). */
export const LEGAL_UPDATED_AT = '16 de noviembre de 2026';

function env(name: string): string | null {
    const value = process.env[name]?.trim();
    return value ? value : null;
}

export function operatorInfo(): OperatorInfo {
    const values = {
        name: env('LEGAL_OPERATOR_NAME'),
        id: env('LEGAL_OPERATOR_ID'),
        address: env('LEGAL_OPERATOR_ADDRESS'),
        city: env('LEGAL_OPERATOR_CITY'),
        email: env('CONTACT_EMAIL'),
    };
    return {
        name: values.name ?? '[Nombre del responsable]',
        id: values.id ?? '[Cédula o NIT]',
        address: values.address ?? '[Dirección de notificaciones]',
        city: values.city ?? '[Ciudad]',
        email: values.email ?? '[correo de contacto]',
        complete: Object.values(values).every(Boolean),
    };
}

export function legalPagesReviewed(): boolean {
    return process.env.LEGAL_PAGES_REVIEWED?.trim().toLowerCase() === 'true';
}
