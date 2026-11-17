import type { SampleId } from '@/app/editor/sampleDocuments';

/**
 * Text of the landing page (/) and of the pages for each search intent (/apa, /ieee, /srs).
 * An ad for "normas APA" should land on /apa: the page answers exactly what was searched.
 * Claims must stay true to what the editor does; keep "revisa" (never "garantiza").
 */

export interface Feature { title: string; text: string }
export interface Question { q: string; a: string }

export interface TopicContent {
    path: string;
    /** <title> of the page (the layout adds the brand). */
    metaTitle: string;
    metaDescription: string;
    eyebrow: string;
    headline: string;
    subhead: string;
    highlights: string[];
    /** The sample document "Probar con un ejemplo" opens in the editor. */
    sample: SampleId;
    sampleLabel: string;
    features: Feature[];
    faq: Question[];
}

export const STEPS: Feature[] = [
    { title: 'Pega tu texto o sube tu Word', text: 'Sin copiar plantillas ni ajustar márgenes. Funciona con borradores desordenados.' },
    { title: 'Pulsa «Auto-Estructurar»', text: 'La IA reconoce portada, títulos, citas, referencias, tablas y figuras, y les da el formato que elegiste.' },
    { title: 'Revisa y descarga el .docx', text: 'Corrige lo que quieras en el editor o pídeselo al chat, y descarga un Word listo para entregar.' },
];

const COMMON_FAQ: Question[] = [
    { q: '¿Tengo que crear una cuenta para probarlo?', a: 'No. Puedes probarlo como invitado con un cupo diario de IA. Si inicias sesión con Google, lo que hiciste pasa a tu cuenta y recibes crédito gratis cada mes.' },
    { q: '¿Cuánto cuesta?', a: 'Probarlo es gratis. Si lo usas seguido, hay planes con más crédito de IA que pagas una vez (PSE, Nequi, tarjeta o Bancolombia) o como suscripción que cancelas cuando quieras.' },
    { q: '¿La IA escribe mi trabajo?', a: 'No es la idea. El editor organiza y da formato a lo que tú escribiste; no inventa contenido. Revisa siempre el resultado: la IA puede equivocarse y tu docente puede pedir ajustes propios.' },
    { q: '¿Qué pasa con mis documentos?', a: 'Se guardan en tu cuenta para que sigas trabajando. Para estructurarlos, el texto se envía al proveedor de IA que hace el análisis. Los detalles están en la política de privacidad.' },
    { q: '¿Funciona en el celular?', a: 'Puedes abrirlo, pero el editor está pensado para pantalla grande. Desde el celular te dejamos enviarte el enlace para seguir en el computador.' },
];

export const TOPICS = {
    general: {
        path: '/',
        metaTitle: 'APA 7, IEEE y SRS listos para Word',
        metaDescription: 'Pega tu texto y obtén un documento en formato APA 7, IEEE o SRS (IEEE 830) listo para Word: portada, títulos, citas, referencias y tablas. Pruébalo gratis.',
        eyebrow: 'Para trabajos universitarios y documentos técnicos',
        headline: 'Tu trabajo con el formato listo para Word, en minutos',
        subhead: 'Pega tu texto, elige APA 7, IEEE o SRS (IEEE 830) y descarga un .docx con portada, títulos, citas y referencias en su sitio.',
        highlights: ['Gratis para probar, sin tarjeta', 'Exporta a Word (.docx)', 'Hecho en español'],
        sample: 'apa',
        sampleLabel: 'Ver un ejemplo en APA 7',
        features: [
            { title: 'Portada y títulos por niveles', text: 'Detecta la portada y la jerarquía de títulos y aplica los estilos del formato que elegiste.' },
            { title: 'Citas y referencias', text: 'Ordena la lista de referencias, aplica sangría francesa y revisa los datos de las fuentes con Crossref.' },
            { title: 'Tablas, figuras y gráficas', text: 'Numera y titula tablas y figuras, y genera gráficas y diagramas a partir de tus datos.' },
            { title: 'Tabla de contenido en Word', text: 'El índice, la lista de tablas y la de figuras quedan como campos de Word que se actualizan con un clic.' },
            { title: 'Chat para pedir cambios', text: '«Pasa esta lista a tabla», «revisa las citas del capítulo 2»: pide los cambios en lenguaje natural.' },
            { title: 'Revisión del formato', text: 'Te señala lo que falta o no cumple el formato antes de que lo descubra tu docente.' },
        ],
        faq: COMMON_FAQ,
    },
    apa: {
        path: '/apa',
        metaTitle: 'Normas APA 7 en Word, automáticas',
        metaDescription: 'Da formato APA 7 a tu trabajo en minutos: portada de estudiante o profesional, títulos por niveles, citas, referencias con sangría francesa y tablas. Descarga el Word.',
        eyebrow: 'Normas APA 7.ª edición',
        headline: 'Tu trabajo en normas APA 7, sin pelear con Word',
        subhead: 'Pega el texto y obtén portada, títulos por niveles, citas en el texto y referencias con sangría francesa, en Times New Roman 12 a doble espacio.',
        highlights: ['Portada de estudiante o profesional', 'Referencias revisadas con Crossref', 'Descarga en .docx'],
        sample: 'apa',
        sampleLabel: 'Ver un ejemplo en APA 7',
        features: [
            { title: 'Portada APA', text: 'Título, autores, institución, curso, docente y fecha en su lugar, para trabajos de estudiante o profesionales.' },
            { title: 'Cinco niveles de títulos', text: 'Reconoce la jerarquía de tu texto y aplica el estilo de cada nivel.' },
            { title: 'Referencias en orden', text: 'Lista alfabética con sangría francesa; revisa autores, año, DOI y demás datos con Crossref.' },
            { title: 'Citas en el texto', text: 'Te avisa de citas sin referencia, citas textuales sin página y autores con varias obras del mismo año.' },
            { title: 'Tablas y figuras', text: 'Número, título en cursiva y nota en el formato que pide APA 7.' },
            { title: 'Márgenes, fuente y paginación', text: 'Carta, márgenes de 2,54 cm, doble espacio, sangría de primera línea y número de página.' },
        ],
        faq: [
            { q: '¿Sirve para la portada de estudiante de APA 7?', a: 'Sí. Puedes elegir trabajo de estudiante o profesional, y el editor arma la portada con los datos que encuentre en tu texto.' },
            ...COMMON_FAQ,
        ],
    },
    ieee: {
        path: '/ieee',
        metaTitle: 'Formato IEEE para artículos y trabajos',
        metaDescription: 'Pasa tu artículo o informe al formato IEEE: título, resumen, secciones numeradas, citas numéricas entre corchetes y referencias IEEE. Descarga el Word.',
        eyebrow: 'Artículos e informes técnicos',
        headline: 'Tu artículo en formato IEEE, listo para entregar',
        subhead: 'Secciones numeradas, citas numéricas entre corchetes y referencias en estilo IEEE, en un .docx que puedes seguir editando.',
        highlights: ['Citas numéricas [1]', 'Secciones numeradas', 'Descarga en .docx'],
        sample: 'ieee',
        sampleLabel: 'Ver un ejemplo en IEEE',
        features: [
            { title: 'Título, autores y resumen', text: 'Arma el encabezado del artículo con el resumen y las palabras clave.' },
            { title: 'Secciones numeradas', text: 'Numera secciones y subsecciones con el estilo IEEE.' },
            { title: 'Citas y referencias IEEE', text: 'Citas numéricas entre corchetes y lista de referencias en el orden de aparición.' },
            { title: 'Ecuaciones, tablas y figuras', text: 'Numeradas y tituladas como corresponde.' },
            { title: 'Chat para pedir cambios', text: 'Pide ajustes en lenguaje natural sin perder el formato.' },
            { title: 'Revisión del formato', text: 'Te señala citas sin referencia, referencias que nadie cita y números repetidos.' },
        ],
        faq: COMMON_FAQ,
    },
    srs: {
        path: '/srs',
        metaTitle: 'Plantilla SRS IEEE 830 en Word',
        metaDescription: 'Arma tu especificación de requisitos de software (SRS) con la estructura IEEE 830: introducción, descripción general y requisitos específicos. Descarga el Word.',
        eyebrow: 'Especificación de requisitos de software',
        headline: 'Tu SRS con la estructura IEEE 830, sin empezar de cero',
        subhead: 'Pega tus requisitos, notas o el borrador del proyecto y obtén un documento SRS ordenado: introducción, descripción general y requisitos específicos.',
        highlights: ['Estructura IEEE 830', 'Requisitos numerados', 'Descarga en .docx'],
        sample: 'srs',
        sampleLabel: 'Ver un ejemplo de SRS',
        features: [
            { title: 'Plantilla IEEE 830 completa', text: 'Portada, ficha del documento, tabla de contenido y las secciones 1 a 5 con numeración automática.' },
            { title: 'Requisitos en tablas', text: 'Cada requisito con número (RF-01), nombre, tipo, fuente y prioridad, seguido de su descripción.' },
            { title: 'Sin inventar datos', text: 'Lo que no aportaste queda marcado como «[Completar: …]» para que lo llenes, no inventado.' },
            { title: 'Encabezado y pie de página', text: 'Título, revisión y número de página en cada hoja, en A4 con Arial 10.' },
            { title: 'Diagramas y tablas', text: 'Genera diagramas y tablas a partir de tu descripción del sistema.' },
            { title: 'Chat para completar', text: 'Pide que agregue un requisito, una sección o que revise la redacción de los requisitos.' },
        ],
        faq: [
            { q: '¿Qué es IEEE 830?', a: 'Es la práctica recomendada de IEEE para escribir especificaciones de requisitos de software. Muchas universidades la piden para los proyectos de ingeniería de software.' },
            ...COMMON_FAQ,
        ],
    },
} satisfies Record<string, TopicContent>;

export type TopicId = keyof typeof TOPICS;
