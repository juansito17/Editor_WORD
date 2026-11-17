import type { Metadata } from 'next';
import Link from 'next/link';
import { BRAND } from '@/lib/brand';
import { operatorInfo } from '@/lib/legal';
import { LegalPage } from '../LegalPage';

export const metadata: Metadata = { title: 'Política de privacidad', alternates: { canonical: '/privacidad' } };

export default function PrivacyPage() {
    const operator = operatorInfo();
    return (
        <LegalPage title="Política de tratamiento de datos personales">
            <p>
                Esta política explica cómo tratamos tus datos personales en {BRAND.name}, conforme a la Ley 1581 de 2012 y sus decretos
                reglamentarios (Decreto 1377 de 2013, compilado en el Decreto 1074 de 2015).
            </p>

            <h2>1. Responsable del tratamiento</h2>
            <ul>
                <li>Nombre: {operator.name}</li>
                <li>Identificación: {operator.id}</li>
                <li>Dirección: {operator.address}, {operator.city}, Colombia</li>
                <li>Correo para asuntos de datos personales: {operator.email}</li>
            </ul>

            <h2>2. Qué datos tratamos</h2>
            <ul>
                <li><strong>Cuenta:</strong> nombre, correo, foto e identificador que Google nos entrega cuando inicias sesión.</li>
                <li><strong>Contenido:</strong> los documentos, archivos y mensajes del chat que escribes o subes.</li>
                <li><strong>Uso:</strong> créditos gastados, consumo de IA, fechas de uso y la configuración que eliges.</li>
                <li><strong>Pagos:</strong> plan, valor, estado, referencia, medio de pago (por ejemplo «VISA •••• 4242») y correo. Los datos completos de la tarjeta los recibe y protege Wompi; nosotros no los guardamos.</li>
                <li><strong>Datos técnicos:</strong> cookies (ver el punto 5) y la dirección IP, que usamos para limitar abusos de las cuentas de invitado.</li>
            </ul>
            <p>No pedimos datos sensibles. Si tus documentos los contienen, solo los tratamos para prestarte el servicio.</p>

            <h2>3. Para qué los usamos</h2>
            <ul>
                <li>Prestar el servicio: guardar tus documentos, estructurarlos y darles formato con IA, y exportarlos.</li>
                <li>Cobrar los planes, llevar la contabilidad y atender reclamos de pagos.</li>
                <li>Seguridad y prevención de fraude y abuso.</li>
                <li>Responder tus solicitudes y darte soporte.</li>
                <li>Saber qué campañas y anuncios nos traen usuarios, con estadísticas agregadas y, para compartirlo con plataformas de anuncios, solo con tu consentimiento (punto 5).</li>
                <li>Cumplir obligaciones legales.</li>
            </ul>

            <h2>4. Con quién los compartimos</h2>
            <p>No vendemos tus datos. Los compartimos con proveedores que nos ayudan a prestar el servicio, que actúan como encargados y solo los usan para eso:</p>
            <ul>
                <li><strong>Proveedores de IA</strong> (por ejemplo Google Gemini, OpenAI, Anthropic, DeepSeek o Z.ai, según el modelo en uso): reciben el texto que pides procesar.</li>
                <li><strong>Infraestructura:</strong> alojamiento, base de datos y almacenamiento de archivos [proveedores por definir].</li>
                <li><strong>Wompi</strong> (Bancolombia): procesa los pagos.</li>
                <li><strong>Google:</strong> inicio de sesión.</li>
                <li><strong>OpenAI (anuncios en ChatGPT):</strong> solo si aceptas la cookie de medición, recibe eventos como «registro» o «compra» con el identificador del clic en el anuncio y un código seudónimo derivado de tu cuenta (un hash), para medir los anuncios. No le enviamos tu nombre, tu correo ni tus documentos.</li>
            </ul>
            <p>Algunos de estos proveedores están fuera de Colombia (por ejemplo, en Estados Unidos o China). Al aceptar esta política autorizas esa transferencia o transmisión internacional, que hacemos con proveedores que ofrecen niveles adecuados de protección.</p>

            <h2>5. Cookies</h2>
            <ul>
                <li><strong>Sesión e invitado:</strong> mantienen tu sesión o tu prueba como invitado. Son necesarias para el servicio.</li>
                <li><strong>Origen de la visita:</strong> guarda por 30 días los parámetros del enlace o anuncio por el que llegaste (por ejemplo utm_source u oppref).</li>
                <li><strong>Consentimiento:</strong> recuerda si aceptaste o rechazaste la medición de anuncios.</li>
                <li><strong>Medición de OpenAI</strong> (__oppref, __obref): solo si aceptas. Puedes cambiar de opinión borrando las cookies de este sitio en tu navegador.</li>
            </ul>

            <h2>6. Tus derechos</h2>
            <p>Como titular puedes:</p>
            <ul>
                <li>Conocer, actualizar y rectificar tus datos.</li>
                <li>Pedir prueba de la autorización que nos diste.</li>
                <li>Ser informado sobre el uso que les damos.</li>
                <li>Revocar la autorización y pedir que borremos tus datos, cuando no exista un deber legal de conservarlos.</li>
                <li>Acceder gratis a tus datos.</li>
                <li>Presentar quejas ante la Superintendencia de Industria y Comercio, después de haber hecho la consulta o el reclamo ante nosotros.</li>
            </ul>

            <h2>7. Cómo ejercerlos</h2>
            <p>
                Escríbenos a {operator.email} con tu nombre, el correo de tu cuenta y lo que solicitas. Respondemos las consultas en un máximo de
                10 días hábiles (prorrogables 5 días hábiles más, avisándote) y los reclamos en un máximo de 15 días hábiles (prorrogables 8 días
                hábiles más, avisándote).
            </p>

            <h2>8. Cuánto tiempo los conservamos</h2>
            <ul>
                <li>Los datos de tu cuenta y tus documentos, mientras la cuenta exista o hasta que pidas borrarlos.</li>
                <li>Los datos de invitados, hasta 30 días después de su último uso.</li>
                <li>Los registros de pagos, el tiempo que exigen las normas contables y tributarias.</li>
            </ul>

            <h2>9. Seguridad</h2>
            <p>Usamos conexiones cifradas, acceso restringido a los datos y proveedores con medidas de seguridad reconocidas. Ningún sistema es infalible: si ocurre un incidente que afecte tus datos, te lo informaremos y lo reportaremos como exige la ley.</p>

            <h2>10. Menores de edad</h2>
            <p>Si eres menor de edad, usa el servicio con la autorización de tus padres o representantes legales.</p>

            <h2>11. Autorización y cambios</h2>
            <p>
                Al crear una cuenta o usar el servicio nos autorizas a tratar tus datos según esta política. Si la cambiamos de forma importante,
                te lo informaremos antes de aplicar el cambio. También puedes leer los <Link href="/terminos">términos y condiciones</Link>.
            </p>
        </LegalPage>
    );
}
