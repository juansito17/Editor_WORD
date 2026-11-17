'use client';

import { useEffect, useRef } from 'react';
import type { DocumentFormat } from '@/lib/documentFormat';

/**
 * "Probar con un ejemplo": the landing pages link to `/editor?ejemplo=<id>`, and the editor
 * opens with one of these drafts in "Texto original", in the matching format, so a visitor
 * sees Auto-Estructurar work without having a document at hand.
 *
 * They are short (one Auto-Estructurar part) and identical for everyone: the structuring cache
 * answers repeated runs with the same settings, so after the first one they cost no AI credit.
 * The references are real publications.
 */

export type SampleId = 'apa' | 'ieee' | 'srs';

export interface SampleDocument {
    id: SampleId;
    title: string;
    format: DocumentFormat;
    text: string;
}

const APA_SAMPLE = `El celular en el aula y la atención de los estudiantes universitarios
Laura Martínez Gómez
Facultad de Ciencias Sociales, Universidad de Ejemplo
Psicología del aprendizaje
Profesora Ana Restrepo
15 de mayo de 2026

Planteamiento
Casi todos los estudiantes universitarios llevan el celular a clase y lo tienen a la vista mientras el docente explica. La pregunta de este ensayo es si esa sola presencia afecta la atención y el rendimiento, aunque el estudiante no lo use.

Lo que dice la evidencia
Ward et al. (2017) pidieron a estudiantes resolver tareas de memoria de trabajo con el celular sobre el escritorio, en el bolsillo o en otra sala. Quienes lo tenían sobre el escritorio obtuvieron los peores resultados, aunque el teléfono estaba apagado y boca abajo. Los autores llaman a este efecto "fuga de cerebro": parte de la capacidad cognitiva se dedica a no prestarle atención al dispositivo.
El problema no se limita a quien usa el aparato. En el estudio de Sana et al. (2013), los estudiantes que hacían varias tareas en el portátil durante una clase comprendieron menos, y también los compañeros que podían ver su pantalla. Glass y Kang (2019) encontraron un resultado parecido en cursos reales: cuando se permitían dispositivos en clase, el desempeño en el examen final bajaba, aunque no se notara en las pruebas cortas de cada sesión.

Discusión
Estos estudios sugieren que prohibir el celular no basta si sigue a la vista. Una alternativa es acordar con el grupo momentos para guardarlo y momentos para usarlo en actividades de clase. Sin embargo, la mayoría de los experimentos se hicieron con estudiantes de Estados Unidos, así que conviene replicarlos en universidades colombianas.

Conclusión
La evidencia disponible indica que la presencia del celular reduce la atención disponible y que el uso de pantallas afecta también a los demás. Las normas de clase deberían ocuparse de dónde está el dispositivo, no solo de si se usa.

Referencias
Glass, A. L., & Kang, M. (2019). Dividing attention in the classroom reduces exam performance. Educational Psychology, 39(3), 395–408. https://doi.org/10.1080/01443410.2018.1489046
Sana, F., Weston, T., & Cepeda, N. J. (2013). Laptop multitasking hinders classroom learning for both users and nearby peers. Computers & Education, 62, 24–31. https://doi.org/10.1016/j.compedu.2012.10.003
Ward, A. F., Duke, K., Gneezy, A., & Bos, M. W. (2017). Brain drain: The mere presence of one's own smartphone reduces available cognitive capacity. Journal of the Association for Consumer Research, 2(2), 140–154. https://doi.org/10.1086/691462`;

const IEEE_SAMPLE = `Riego automatizado de bajo costo con sensores de humedad del suelo para huertas urbanas
Andrés Felipe Rojas, Universidad de Ejemplo, Medellín, Colombia
Camila Herrera, Universidad de Ejemplo, Medellín, Colombia

Resumen: Este trabajo presenta un sistema de riego para huertas urbanas que activa una bomba solo cuando la humedad del suelo baja de un umbral. Usa un microcontrolador, sensores capacitivos y una válvula de 12 V. En cuatro semanas de prueba el consumo de agua bajó frente al riego por horario fijo, sin afectar el crecimiento de las plantas.
Palabras clave: riego automatizado, sensores de humedad, agricultura urbana, microcontroladores.

Introducción
El riego por horario fijo desperdicia agua porque no tiene en cuenta la lluvia ni la humedad real del suelo. La FAO propone estimar las necesidades de agua de cada cultivo a partir de la evapotranspiración [1]. Otros autores han usado redes de sensores inalámbricos para regar solo cuando hace falta, con ahorros importantes de agua [2]. Nuestro objetivo es un sistema más simple y barato, pensado para huertas de casas y colegios.

Diseño del sistema
El sistema tiene tres partes: un sensor capacitivo de humedad por cada cama de cultivo, un microcontrolador que lee los sensores cada diez minutos y una válvula que abre el paso del agua. Si la humedad promedio baja del 35 %, la válvula se abre durante dos minutos y el sistema vuelve a medir. Los umbrales se calibraron con muestras de suelo secadas al horno.

Resultados
Comparamos dos camas iguales con lechuga durante cuatro semanas. La cama con riego por sensores usó 38 % menos agua que la cama regada todos los días a la misma hora. La altura promedio de las plantas fue similar en las dos camas al final de la prueba.

Conclusiones
Un sistema de riego por umbral de humedad, construido con componentes comunes, reduce el consumo de agua en huertas pequeñas. El siguiente paso es probarlo con otros cultivos y en temporada de lluvias.

Referencias
R. G. Allen, L. S. Pereira, D. Raes, and M. Smith, "Crop evapotranspiration: Guidelines for computing crop water requirements," FAO, Rome, Italy, FAO Irrigation and Drainage Paper 56, 1998.
J. Gutiérrez, J. F. Villa-Medina, A. Nieto-Garibay, and M. Á. Porta-Gándara, "Automated irrigation system using a wireless sensor network and GPRS module," IEEE Trans. Instrum. Meas., vol. 63, no. 1, pp. 166–176, Jan. 2014.`;

const SRS_SAMPLE = `Proyecto: Reserva de salas de estudio de la biblioteca
Versión 1.0, equipo: Valentina Ortiz, Juan Esteban Mejía y Sara López, Ingeniería de Software, Universidad de Ejemplo

Propósito: queremos una aplicación web para que los estudiantes reserven las salas de estudio grupal de la biblioteca sin ir hasta el mostrador. Hoy las reservas se anotan en un cuaderno y hay salas vacías mientras otros grupos no consiguen espacio.

Alcance: el sistema permite consultar la disponibilidad, reservar, cancelar y confirmar la llegada. No incluye el préstamo de libros ni el pago de multas.

Usuarios: estudiantes (reservan y cancelan), personal de la biblioteca (administra salas y horarios, ve el uso) y el coordinador de la biblioteca (consulta reportes).

Restricciones: el ingreso es con la cuenta institucional. Debe funcionar en el celular. Las salas solo se reservan en el horario de la biblioteca, de lunes a sábado de 7:00 a 20:00.

Requisitos que acordamos con la biblioteca:
- Un estudiante puede ver qué salas están libres por fecha y hora. Prioridad alta.
- Un estudiante puede reservar una sala para un grupo de 3 a 8 personas, por máximo 2 horas al día. Prioridad alta.
- Si el grupo no confirma la llegada en los primeros 15 minutos, la reserva se libera sola. Prioridad media.
- El estudiante recibe un correo con la confirmación y un recordatorio una hora antes. Prioridad media.
- El personal puede bloquear una sala por mantenimiento. Prioridad media.
- El coordinador puede descargar un reporte mensual de uso por sala en Excel. Prioridad baja.
- La página de disponibilidad debe cargar en menos de 2 segundos con 200 usuarios a la vez.
- Los datos personales se manejan según la Ley 1581 de 2012.`;

export const SAMPLE_DOCUMENTS: Record<SampleId, SampleDocument> = {
    apa: { id: 'apa', title: 'un ensayo en APA 7', format: 'apa7', text: APA_SAMPLE },
    ieee: { id: 'ieee', title: 'un artículo en IEEE', format: 'ieee', text: IEEE_SAMPLE },
    srs: { id: 'srs', title: 'una SRS (IEEE 830)', format: 'ieee830', text: SRS_SAMPLE },
};

export function findSample(id: string | null | undefined): SampleDocument | null {
    return id && Object.prototype.hasOwnProperty.call(SAMPLE_DOCUMENTS, id) ? SAMPLE_DOCUMENTS[id as SampleId] : null;
}

/** Window event the commercial edition's tips listen to (src/app/EditorNotices.tsx). */
export const SAMPLE_LOADED_EVENT = 'apa:sample-loaded';

/**
 * Opens the sample named by `?ejemplo=` once, on mount, and removes the parameter so a reload
 * does not replace the user's text again.
 */
export function useSampleDocument(load: (sample: SampleDocument) => void): void {
    const loadRef = useRef(load);
    useEffect(() => { loadRef.current = load; });
    useEffect(() => {
        const url = new URL(window.location.href);
        if (!url.searchParams.has('ejemplo')) return;
        const sample = findSample(url.searchParams.get('ejemplo'));
        url.searchParams.delete('ejemplo');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        if (!sample) return;
        loadRef.current(sample);
        // After this commit's other effects, so listeners mounted with the page are in place.
        window.setTimeout(() => window.dispatchEvent(new CustomEvent(SAMPLE_LOADED_EVENT, { detail: { title: sample.title } })), 0);
    }, []);
}
