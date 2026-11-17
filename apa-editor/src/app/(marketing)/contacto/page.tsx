import type { Metadata } from 'next';
import Link from 'next/link';
import { Mail } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { operatorInfo } from '@/lib/legal';
import { LegalPage } from '../LegalPage';

export const metadata: Metadata = { title: 'Contacto', alternates: { canonical: '/contacto' } };

export default function ContactPage() {
    const operator = operatorInfo();
    const mailto = operator.email.includes('@') ? `mailto:${operator.email}` : null;
    return (
        <LegalPage title="Contacto">
            <p>¿Tienes una pregunta, un problema con un pago o una solicitud sobre tus datos? Escríbenos.</p>
            <p className="flex items-center gap-2 text-lg">
                <Mail className="h-5 w-5 text-indigo-600" aria-hidden="true" />
                {mailto ? <a href={mailto}>{operator.email}</a> : <span>{operator.email}</span>}
            </p>
            <p>Respondemos en días hábiles. Las solicitudes sobre datos personales se atienden en los plazos de la <Link href="/privacidad">política de privacidad</Link>.</p>

            <h2>Peticiones, quejas y reclamos</h2>
            <p>
                Para un reclamo sobre un pago, incluye la referencia que aparece en «Pagos recientes», en la página de <Link href="/planes">planes</Link>.
                Las cancelaciones y devoluciones se rigen por la <Link href="/reembolsos">política de cancelaciones y reembolsos</Link>.
            </p>

            <h2>Responsable</h2>
            <ul>
                <li>{BRAND.name} es un servicio de {operator.name}</li>
                <li>Identificación: {operator.id}</li>
                <li>Dirección: {operator.address}, {operator.city}, Colombia</li>
            </ul>
            <p>Si no quedas conforme con nuestra respuesta, puedes acudir a la Superintendencia de Industria y Comercio (www.sic.gov.co).</p>
        </LegalPage>
    );
}
