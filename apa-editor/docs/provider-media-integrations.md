# Modelos, accesos y medios

Catálogo de respaldo documentado al **2 de octubre de 2026**. Un modelo documentado no demuestra acceso operativo de una cuenta. Los catálogos autenticados demuestran que el servicio enumera el modelo; la inferencia y la generación permanecen pendientes hasta una prueba real expresamente solicitada.

## Matriz de implementación

| Acceso | Entrada de chat implementada | Herramientas | Búsqueda nativa | Generación implementada | Acceso operativo comprobado |
|---|---|---|---|---|---|
| OpenAI API oficial | Texto, imágenes, PDF en modelos compatibles | Responses, IDs, argumentos fragmentados y razonamiento cifrado | `web_search`, selección explícita | Imágenes y edición, transcripción, voz | Pendiente; pruebas simuladas |
| Anthropic API oficial | Texto, imágenes y PDF | Messages, `tool_use` / `tool_result` | Web search, selección explícita | Sin operaciones de generación de medios en esta integración | Pendiente; pruebas simuladas |
| Codex / OAuth | Texto, imágenes y documentos inline permitidos por el acceso | Responses y transporte existente de Codex | Controles existentes cached/live | Imágenes, audio y vídeo bloqueados para este acceso | Pendiente; pruebas simuladas |
| Gemini API | Texto, imágenes, PDF, audio y vídeo en modelos compatibles | `generateContent` o Interactions con búsqueda nativa y funciones | Google Search por Interactions en Gemini 3 | Imágenes y edición, transcripción, voz, vídeo y edición | Pendiente; pruebas simuladas |
| Gemini CLI / OAuth | Texto e imágenes; otros archivos se rechazan o se extraen localmente cuando son texto/DOCX | Function calling del acceso CLI | Ruta gestionada de Google Search | Generación de medios requiere elegir API oficial manualmente | Pendiente; pruebas simuladas |
| GitHub Copilot | Texto e imágenes por mensaje | Historial estructurado, llamadas/resultados y argumentos fragmentados | Ruta gestionada del editor | Sin generación de medios por este acceso | Pendiente; pruebas simuladas |
| Claude Code | Texto e imágenes mediante su transporte CLI; DOCX/texto por extracción | Modo textual del editor | Ruta gestionada | Sin generación de medios por este acceso | Pendiente; pruebas simuladas |
| DeepSeek | Texto e imágenes en Flash; Pro conserva entrada textual | Funciones nativas y replay de `reasoning_content` | Ruta gestionada | Sin generación de medios en esta integración | Pendiente; pruebas simuladas |
| Z.ai | Texto; imágenes en modelos vision/Flash compatibles con endpoint | Funciones nativas y replay de razonamiento | Servicio gestionado Z.ai, con clave de búsqueda propia | Imágenes, transcripción y vídeo | Pendiente; pruebas simuladas |
| Ollama | Capacidades reales de `/api/show` por modelo y servidor; texto e imágenes cuando se anuncian | Nativo si anuncia `tools`; textual en otros modelos | Ruta gestionada | Sin adaptador de generación de medios | Pendiente; descubrimiento simulado |

Estas entradas distinguen lo documentado de lo implementado: no anuncian cada modalidad de un modelo mediante todos sus accesos. `getModelCapabilities(provider, model, endpoint)` aplica las restricciones del transporte y expone entrada, salida, herramientas, búsqueda, razonamiento, generación y límites conocidos. Los límites desconocidos no se inventan.

## Modelos y selección

Se incorporan GPT‑6.1 Sol y Claude Sonnet 5.5. Los retiros de Copilot del 2 de octubre migran Opus 4.7 → Opus 5.5, Gemini 3.5/3.6 Flash → Gemini 3.8 Flash y Kimi K2.7 Code → Kimi K3. Las selecciones válidas se conservan. La opción `auto` de Copilot sigue siendo una selección explícita del usuario.

`/api/provider-models` consulta catálogos de OpenAI, Anthropic, Gemini, DeepSeek, Copilot, Codex y Ollama cuando el acceso dispone de catálogo; Z.ai y los CLI conservan respaldo fechado. Las cachés se separan por credencial/cuenta, proveedor, transporte y endpoint. Los selectores excluyen embeddings, voz, transcripción, imagen, vídeo y modelos en tiempo real. El catálogo no cambia la selección por sí mismo.

La generación usa un selector independiente:

| Servicio | Imágenes | Transcripción | Voz | Vídeo |
|---|---|---|---|---|
| OpenAI API | `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`; generación y edición | `gpt-transcribe` | `gpt-4o-mini-tts` | Deshabilitado: API retirada el 24/09/2026 |
| Gemini API | `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image`; generación y edición | `gemini-3.8-flash` | `gemini-3.8-flash-lite-tts`, `gemini-3.8-flash-tts` | `gemini-omni-1.1-flash`; generación y edición |
| Z.ai | `glm-image`, `cogview-4-250304`; generación | `glm-asr-2512` | No implementada/documentada en esta matriz | `cogvideox-3`; generación |

La interfaz usa automáticamente el proveedor/modelo de chat seleccionado. El botón de adjuntos adapta los formatos a ese acceso; las imágenes, voz, transcripción y vídeo se solicitan directamente en el chat. La herramienta generate_media elige un modelo especializado del mismo proveedor, sin otro selector ni clave adicional. Codex/Copilot y endpoints Z.ai Coding no heredan generación de una API de pago. Z.ai regional conserva su endpoint de chat: la búsqueda/generación global no se habilita para esa selección. Una incompatibilidad conserva la solicitud y exige cambiar de acceso manualmente; no se cambia automáticamente de servicio.

## Credenciales

Chat oficial: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`; Gemini, DeepSeek y Z.ai conservan sus claves de chat específicas. Las claves oficiales introducidas en la interfaz y las nuevas claves de servicio se guardan solo en `sessionStorage`, sin incluirlas en conversaciones, archivos ni tareas persistidas.

La generación solicitada en el chat usa la misma clave de OpenAI API, Gemini API o Z.ai general que el acceso seleccionado. Si la clave se configura en el servidor, usa únicamente su variable de chat correspondiente. El transporte Codex/OAuth nunca se convierte en OpenAI API aunque exista una clave de pago. Los clientes directos antiguos de /api/media-jobs pueden seguir usando OPENAI_MEDIA_API_KEY, GEMINI_MEDIA_API_KEY o ZAI_MEDIA_API_KEY; la interfaz ya no ofrece un panel de credenciales de generación.

Configuración → Acceso y claves → Motor de búsqueda permite elegir Automático, Gemini CLI, Gemini API, Z.ai, Serper, Brave o Crossref. La elección se guarda localmente y se respeta con cualquier proveedor de chat, incluido Codex. Automático usa la búsqueda del acceso seleccionado: nativa para Codex/OpenAI/Anthropic y Gemini 3, gestionada por el mismo acceso para Gemini CLI, Gemini API anterior y Z.ai general. Si ese acceso no tiene una ruta implementada, no se consulta otro proveedor. Una elección explícita desactiva la búsqueda nativa del chat y usa únicamente el motor elegido, sin sustitución automática si falla. Los adjuntos y la generación siguen adaptándose al acceso del chat.

Los motores explícitos usan claves de búsqueda independientes, conservadas durante la sesión del navegador, o sus variables de servidor: Gemini usa `GEMINI_SEARCH_API_KEY`; Z.ai usa `ZAI_SEARCH_API_KEY`; Serper y Brave conservan sus variables específicas. Nunca se les envía la clave del proveedor de chat. Gemini CLI usa su sesión OAuth; Crossref se presenta como bibliografía, no como búsqueda web general. La búsqueda nativa automática usa la credencial del chat; el proveedor puede rechazarla por políticas o límites de la cuenta. Las citas se normalizan y aparecen como enlaces clicables.

La interfaz ya no pide una clave de embeddings. Los clientes directos conservan la caché separada por clave, endpoint, modelo y tarea. La recuperación de DOCX/texto de esta integración usa fragmentos locales y no necesita generar embeddings ni consumir saldo.

## Persistencia, archivos y tareas

`POST /api/media` carga un archivo; `GET /api/media?id=…` lo recupera; `&metadata=1` devuelve su referencia y `&download=1` lo descarga. Audio y vídeo admiten solicitudes HTTP Range para reproducción. `DELETE /api/media?id=…` elimina expresamente el archivo. Quitar un adjunto del formulario solo lo desasocia; los mensajes anteriores conservan sus referencias.

El almacén está en `data/media`, o en `<APA_EDITOR_STATE_DIR>/media`: archivos por hash, metadatos y `jobs/*.json`. Requiere disco local persistente. No garantiza persistencia con discos efímeros/serverless ni coordinación entre procesos que escriban en distintos servidores; debe desplegarse como instancia local con disco estable para este modo de almacenamiento.

Formatos: PNG/JPEG/WebP/GIF, PDF, DOCX, texto UTF‑8/Markdown/CSV, WAV/MP3/M4A/Ogg/FLAC/WebM, MP4/WebM de vídeo. Se comprueban MIME, firma y tamaño real. Entrada: 20 MB por archivo; salida generada: 100 MB; almacén: 1 GB. Gemini limita a 14 MB de binarios por solicitud para dejar margen al base64. No hay recortes silenciosos: se rechaza el exceso antes de la llamada. Z.ai ASR acepta WAV/MP3 de hasta 30 segundos; Gemini Omni edita MP4 con duración comprobable de hasta 10 segundos. La duración se obtiene del archivo, no de metadatos del navegador.

Imágenes/PDF/audio/vídeo se envían nativamente cuando el acceso lo admite. DOCX/texto se extraen completamente: hasta 24.000 caracteres se incluyen por fragmentos identificados de 12.000; para archivos mayores se envía un índice completo y `read_attachment(id, fragment)` permite recuperar cada segmento, con cobertura y posiciones explícitas. Solo se pueden consultar referencias presentes en la conversación.

`POST /api/media-jobs` inicia una tarea con UUID y clave propia. Repetir el mismo UUID y contenido devuelve la tarea existente; reutilizarlo con contenido distinto devuelve 409. Estados: pendiente, ejecutando, completada, fallida y cancelada. Se guarda el estado ejecutando antes de enviar la generación. Las claves y los prompts no se guardan en el registro de tareas.

`GET /api/media-jobs?id=…` consulta el estado local sin consumir generación. `POST` con `{action:"resume", id, generationKey}` consulta una operación remota existente: no vuelve a enviar el POST de generación. El chat consulta automáticamente una operación existente; nunca duplica su POST de generación. Los vídeos guardan el ID de Interactions o Z.ai; la edición Gemini utiliza Files con carga resumible. Si la ejecución se interrumpe antes de obtener un ID remoto, se exige iniciar otra tarea manualmente para evitar duplicados.

`DELETE /api/media-jobs?id=…` cancela y propaga el aborto de una llamada activa. Gemini admite cancelación remota de Interactions de vídeo en segundo plano; la interfaz envía la clave específica. Z.ai y operaciones síncronas ya aceptadas pueden continuar remotamente: la tarjeta muestra esa limitación. El chat continúa automáticamente las consultas con la credencial del acceso original, que no se persiste en disco.

Los resultados muestran proveedor/modelo, vista previa, reproducción y descarga. Las imágenes se insertan como Figure en una revisión del lienzo y se exportan dentro de Word. Audio/vídeo permanecen como artefactos del chat; adjuntarlos a un mensaje requiere una acción explícita.

## Validación sin consumo

```powershell
npm test -- --silent
npm run typecheck
npm run build
```

`selectedAccess.test.tsx` comprueba funciones automáticas, restricciones de la suscripción, ausencia de paneles auxiliares y uso de credenciales del mismo acceso. `multimodalIntegration.test.ts` comprueba historial, documentos, restricciones OAuth, selección Z.ai, herramientas Copilot, descubrimiento Ollama, credenciales/cachés, citas Interactions y replay cifrado. Incluye las firmas de razonamiento de Sonnet 5.5, su invalidación ante cambios del contexto y las claves oficiales en revisiones de citas/referencias. `mediaJobs.test.ts` comprueba generación/edición, voz/transcripción/vídeo, exportación Word con imagen, idempotencia, límites, errores de cuota, cancelación y recuperación sin duplicar POST. Todas las llamadas a servicios en estas pruebas están simuladas.

Diagnóstico manual **sin generación**, con el editor iniciado:

```powershell
node scripts/diagnose-provider-catalog.mjs openai-api
node scripts/diagnose-provider-catalog.mjs anthropic-api
node scripts/diagnose-provider-catalog.mjs gemini-api
node scripts/diagnose-provider-catalog.mjs ollama
```

El script solo consulta catálogos. Puede leer las variables de chat del proceso; no imprime sus valores. `EDITOR_DIAGNOSTIC_URL`, `EDITOR_OLLAMA_URL` y `EDITOR_ZAI_ENDPOINT` permiten seleccionar instancia/endpoint.

Para verificar adjuntos, fuentes y tareas del chat sin saldo, ejecutar `scripts/smoke/media-ui-mock.js` mediante `agent-browser eval --base64` en una sesión aislada: intercepta chat y generación en el navegador, permite carga/lectura/exportación local y bloquea escrituras en sesiones del servidor. Se verificó generación simulada → vista previa → insertar imagen → exportación HTTP 200, y adjuntar → respuesta simulada con cita → continuar con referencias históricas. El controlador de descargas del navegador automatizado canceló la descarga; el archivo Word y su imagen se verifican también mediante las pruebas de ZIP/DOCX.

Las pruebas reales se hacen **manualmente y solo con autorización de consumo**: configurar la credencial del acceso seleccionado, consultar catálogo, analizar un archivo pequeño, generar/editar una imagen, transcribir WAV, generar voz y consultar un vídeo hasta completar. Anotar fecha, acceso, modelo, resultado, cuota/errores y cancelar una tarea en curso. No marcar una cuenta como operativa únicamente por la respuesta de un catálogo.

## Fuentes oficiales

- [OpenAI: modelos](https://developers.openai.com/api/docs/models), [imágenes](https://developers.openai.com/api/docs/guides/image-generation), [transcripción](https://developers.openai.com/api/docs/guides/speech-to-text), [voz](https://developers.openai.com/api/docs/guides/text-to-speech), [retiros](https://developers.openai.com/api/docs/deprecations), [restricciones OAuth](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
- [Anthropic: modelos](https://platform.claude.com/docs/en/models/overview), [cambios de Sonnet 5.5](https://platform.claude.com/docs/en/models/sonnet-5-5/whats-new-sonnet-5-5), [razonamiento](https://platform.claude.com/docs/en/build-with-claude/thinking).
- [Copilot: modelos y retiros](https://docs.github.com/en/copilot/reference/ai-models/supported-models).
- [Gemini 3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash), [Interactions REST](https://ai.google.dev/api/interactions-api), [imágenes](https://ai.google.dev/gemini-api/docs/image-generation), [voz](https://ai.google.dev/gemini-api/docs/speech-generation), [Omni](https://ai.google.dev/gemini-api/docs/omni), [Files](https://ai.google.dev/gemini-api/docs/files), [Google Search](https://ai.google.dev/gemini-api/docs/google-search).
- [Z.ai: imágenes](https://docs.z.ai/api-reference/image/generate-image), [transcripción](https://docs.z.ai/api-reference/audio/audio-transcriptions), [vídeo](https://docs.z.ai/api-reference/video/generate-video), [consulta de vídeo](https://docs.z.ai/api-reference/video/get-video-status).
- [DeepSeek: catálogo](https://api-docs.deepseek.com/api/list-models).
