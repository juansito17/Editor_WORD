import type { Metadata } from 'next';
import Link from 'next/link';
import { operatorInfo } from '@/lib/legal';
import { LegalPage } from '../LegalPage';

export const metadata: Metadata = { title: 'Cancelaciones y reembolsos', alternates: { canonical: '/reembolsos' } };

export default function RefundsPage() {
    const operator = operatorInfo();
    return (
        <LegalPage title="Cancelaciones y reembolsos">
            <h2>1. Cancelar la suscripción</h2>
            <ul>
                <li>Puedes cancelar la suscripción cuando quieras desde la página de <Link href="/planes">planes</Link>. No hay permanencia ni penalidad.</li>
                <li>Al cancelar no se hacen más cobros. El periodo que ya pagaste sigue activo, con sus créditos, hasta su fecha de fin.</li>
                <li>Si un cobro de renovación falla, lo reintentamos unos días; si sigue fallando, la suscripción se cancela sola.</li>
            </ul>

            <h2>2. Derecho de retracto</h2>
            <p>
                Como la compra se hace en línea, puedes retractarte dentro de los 5 días hábiles siguientes a la compra (artículo 47 de la
                Ley 1480 de 2011). Si no has usado los créditos del plan, te devolvemos el valor completo. Te devolvemos el dinero en un
                plazo máximo de 30 días calendario desde tu solicitud.
            </p>

            <h2>3. Reversión del pago</h2>
            <p>
                Si el pago fue fraudulento, no lo autorizaste, o no recibiste el servicio que pagaste, puedes pedir la reversión del pago
                (artículo 51 de la Ley 1480 de 2011): presenta la queja ante nosotros y avisa al emisor de tu medio de pago dentro de los
                5 días hábiles siguientes a la fecha en que conociste el problema.
            </p>

            <h2>4. Cobros por error</h2>
            <p>Si te cobramos dos veces o un valor distinto al del plan, escríbenos y te devolvemos la diferencia.</p>

            <h2>5. Cómo pedir un reembolso</h2>
            <p>
                Escribe a {operator.email} con el correo de tu cuenta y la referencia del pago (aparece en «Pagos recientes», en la página
                de planes). La devolución se hace al mismo medio de pago o, si no es posible, por transferencia a una cuenta a tu nombre.
            </p>
        </LegalPage>
    );
}
