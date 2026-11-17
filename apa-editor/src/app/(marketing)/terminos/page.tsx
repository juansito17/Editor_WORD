import type { Metadata } from 'next';
import Link from 'next/link';
import { BRAND, TRADEMARK_NOTICE } from '@/lib/brand';
import { operatorInfo } from '@/lib/legal';
import { LegalPage } from '../LegalPage';

export const metadata: Metadata = { title: 'Términos y condiciones', alternates: { canonical: '/terminos' } };

export default function TermsPage() {
    const operator = operatorInfo();
    return (
        <LegalPage title="Términos y condiciones">
            <p>
                Estos términos regulan el uso de {BRAND.name} (el «servicio»), que presta {operator.name}, identificado con {operator.id},
                con domicilio en {operator.city} ({operator.address}). Al usar el servicio aceptas estos términos. Si no estás de acuerdo, no lo uses.
            </p>

            <h2>1. Qué es el servicio</h2>
            <p>
                {BRAND.name} es un editor en línea que organiza y da formato a documentos académicos y técnicos (APA 7, IEEE y especificaciones
                de requisitos IEEE 830) con ayuda de inteligencia artificial, y permite exportarlos a Word (.docx).
            </p>

            <h2>2. Invitados y cuentas</h2>
            <ul>
                <li>Puedes probar el servicio sin cuenta, como invitado, con un cupo diario de uso de IA. Lo que hagas como invitado se borra tras 30 días sin uso, salvo que inicies sesión.</li>
                <li>Para guardar tu trabajo en una cuenta y comprar planes inicias sesión con Google. Eres responsable de lo que se haga con tu cuenta.</li>
                <li>Si eres menor de edad, usa el servicio con la autorización de tus padres o representantes legales.</li>
            </ul>

            <h2>3. Créditos de IA</h2>
            <ul>
                <li>Las funciones que usan IA (estructurar, el chat, revisar referencias) gastan créditos según lo que cobra el proveedor de IA por cada uso. Editar y exportar a Word no gastan créditos.</li>
                <li>Los invitados reciben un cupo diario y las cuentas un cupo gratuito mensual. Los planes pagos agregan créditos que valen durante el periodo del plan; los que no uses vencen al terminar ese periodo.</li>
                <li>Los créditos no son dinero, no se pueden transferir ni cambiar por dinero, salvo lo previsto en la <Link href="/reembolsos">política de cancelaciones y reembolsos</Link>.</li>
                <li>Si usas tu propia clave de API de un proveedor de IA, ese uso no gasta créditos y lo pagas directamente al proveedor.</li>
            </ul>

            <h2>4. Planes, precios y pagos</h2>
            <ul>
                <li>Los precios están en pesos colombianos en la página de <Link href="/planes">planes</Link> y son el precio final que pagas.</li>
                <li>Los pagos los procesa Wompi (Bancolombia). Nosotros no recibimos ni guardamos los datos completos de tu tarjeta.</li>
                <li>El pago único te da acceso al plan durante el periodo indicado, sin renovaciones.</li>
                <li>La suscripción se renueva automáticamente al final de cada periodo y se cobra al medio de pago que registraste (tarjeta o Nequi), hasta que la canceles desde la página de planes. Si cambia el precio, te avisaremos antes de la siguiente renovación.</li>
            </ul>

            <h2>5. Uso aceptable</h2>
            <p>No puedes usar el servicio para actividades ilegales, para infringir derechos de autor o de otras personas, para intentar acceder a datos ajenos o afectar el funcionamiento del servicio, ni para revenderlo o usarlo de forma automatizada sin autorización.</p>

            <h2>6. Tu contenido</h2>
            <p>
                Los documentos y archivos que subes siguen siendo tuyos. Nos autorizas a guardarlos y procesarlos solo para prestarte el servicio,
                lo que incluye enviarlos a los proveedores de IA que hacen el análisis. Ver la <Link href="/privacidad">política de privacidad</Link>.
            </p>

            <h2>7. Resultados de la IA e integridad académica</h2>
            <ul>
                <li>La IA puede equivocarse. Revisa siempre el documento antes de entregarlo.</li>
                <li>El servicio ayuda con la estructura y el formato; no garantiza que tu institución o tu docente acepten el resultado, ni la calificación.</li>
                <li>Eres responsable de cumplir las normas de tu institución, de citar tus fuentes y de no presentar como propio un trabajo ajeno.</li>
            </ul>

            <h2>8. Marcas</h2>
            <p>{TRADEMARK_NOTICE}</p>

            <h2>9. Disponibilidad y cambios</h2>
            <p>Trabajamos para que el servicio esté disponible, pero puede tener interrupciones por mantenimiento o fallas de terceros. Podemos cambiar o retirar funciones; si un cambio afecta un plan que ya pagaste, te lo informaremos.</p>

            <h2>10. Responsabilidad</h2>
            <p>En la medida en que la ley lo permita, no respondemos por daños indirectos derivados del uso del servicio. Nada en estos términos limita los derechos que te da la Ley 1480 de 2011 (Estatuto del Consumidor).</p>

            <h2>11. Terminación</h2>
            <p>Puedes dejar de usar el servicio y pedir que borremos tu cuenta cuando quieras. Podemos suspender una cuenta que incumpla estos términos.</p>

            <h2>12. Cambios a estos términos</h2>
            <p>Si cambiamos estos términos, publicaremos la nueva versión con su fecha y, si el cambio es importante, te avisaremos por correo o en el servicio.</p>

            <h2>13. Ley aplicable y contacto</h2>
            <p>
                Estos términos se rigen por las leyes de la República de Colombia. Para peticiones, quejas o reclamos escríbenos a {operator.email}
                (ver <Link href="/contacto">contacto</Link>). También puedes acudir a la Superintendencia de Industria y Comercio.
            </p>
        </LegalPage>
    );
}
