# Desarrollo de APA Editor

Aplicación Next.js del proyecto [Editor Word](../README.md). Los comandos del repositorio se pueden ejecutar desde la raíz; también puedes trabajar directamente en esta carpeta.

## Preparación

```bash
npm ci
npm run dev
```

El servidor escucha en http://127.0.0.1:3000. Ejecutar los comandos desde esta carpeta mantiene las rutas de sesiones, cachés y scripts en el directorio esperado.

Para las gráficas, instala las dependencias de Python:

```bash
python -m pip install -r requirements.txt
```

## Organización del código

- `src/app/`: páginas, componentes del editor y rutas API de Next.js.
- `src/lib/`: documentos, citas, referencias, búsqueda e integraciones con proveedores de IA.
- `src/lib/chat-edit/`: coordinación del flujo de edición y ejecución de herramientas.
- `src/lib/llm/`: contratos, catálogo, registro y adaptadores de proveedores.
- `src/lib/gemini-cli/`: cliente Gemini utilizado por la aplicación.
- `src/config/tools.json`: declaraciones de herramientas del asistente.
- `src/skills/`: instrucciones académicas cargadas por el asistente.
- `src/lib/documentFormat.ts`: registro de formatos y geometría de página; `srsTemplate.ts`, `srsNumbering.ts`, `srsValidation.ts`, `srsPrompts.ts` y `docxSrs.ts` implementan el formato IEEE 830.
- `__tests__/` y `src/lib/__tests__/`: pruebas automatizadas; los datos de prueba están en `__tests__/fixtures/`.
- `scripts/`: utilidades de desarrollo; `scripts/smoke/` contiene comprobaciones manuales contra el servidor.
- `examples/`: ejemplos aislados de las integraciones.
- `public/`: archivos estáticos, incluido el estilo APA para Word.

## Validación

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

La comprobación `npm run smoke:agentic-loop` necesita un servidor activo y un proveedor configurado. Puede invocar servicios externos y no forma parte de `npm test`.

## Configuración y datos locales

Las credenciales y opciones de los proveedores se gestionan desde la aplicación. Las variables de entorno locales van en `.env.local`, que no se versiona.

- `VERBOSE=true`: activa registros detallados; también disponible con `npm run dev:verbose`.
- `GEMINI_QUOTA_COOLDOWN_MS`: espera opcional tras un error de cuota de Gemini Search. El cambio de servicio es manual; no se sustituye por búsqueda bibliográfica automáticamente.
- `CROSSREF_CONTACT_EMAIL`: correo real opcional para identificar las consultas en el polite pool de Crossref.

`data/` guarda sesiones, imágenes y versiones de documentos. `.cache/` guarda resultados reutilizables y benchmarks. Ambas carpetas son locales y están ignoradas por Git. No deben borrarse como parte de una limpieza de código sin revisar su contenido.

### Base de datos (PostgreSQL)

Con `DATABASE_URL` configurada (ver `.env.example`), las sesiones, imágenes, versiones, metadatos de media, caché y chat-jobs se guardan en PostgreSQL. Los binarios de media siguen en `data/media`.

```bash
npm run db:up       # Postgres 17 en Docker, puerto 127.0.0.1:5433
npm run db:import -- --verify   # copia data/ y .cache/ a la base y compara cada sesión
```

- Las migraciones (`drizzle/`) se aplican solas al primer acceso. Tras cambiar `src/lib/db/schema.ts`, ejecuta `npm run db:generate`.
- `STORAGE_BACKEND=file` vuelve a los archivos JSON. El import nunca los modifica, así que siguen sirviendo como respaldo.
- Los tests usan los archivos JSON o PGlite en memoria; no necesitan Docker.

## Ediciones: personal y comercial

`NEXT_PUBLIC_APA_EDITOR_EDITION` elige la edición. Next.js la incrusta al compilar, así que tras cambiarla hay que volver a ejecutar `npm run build` (o reiniciar `npm run dev`).

| | Personal (por defecto) | Comercial |
|---|---|---|
| Usuarios | Uno, en esta máquina (solo loopback) | Invitados sin registro y cuentas con «Continuar con Google» |
| Proveedores | Todos | Solo API oficiales con clave: Gemini API, Z.AI, DeepSeek, OpenAI API, Anthropic API |
| Almacenamiento | PostgreSQL o archivos JSON | Solo PostgreSQL |

La edición comercial excluye Codex, Copilot, Claude Code, Gemini CLI y Ollama. Los cuatro primeros reutilizan una suscripción personal, cuyos términos no cubren dar servicio a terceros. Ollama haría que el servidor consultara direcciones que elige el usuario. Sus rutas responden 404 y la interfaz no los ofrece.

**Aislamiento de datos.** Cada fila con datos de usuario lleva `owner_id`: sesiones, carpetas, versiones, adjuntos, tareas de medios y tareas de chat. Las rutas de la API se envuelven en `apiRoute` (`src/lib/auth/apiRoute.ts`), que valida la sesión y ejecuta el handler con ese dueño. Los almacenes leen el dueño con `currentOwnerId()`. En la edición comercial, un acceso a datos fuera de una petición lanza un error, nunca recurre a un dueño compartido. `__tests__/apiRouteCoverage.test.ts` falla si una ruta exporta un handler sin `apiRoute`. Los datos anteriores a esta versión quedan con el dueño `local`, el de la edición personal. Los IDs de adjuntos de cada cuenta incluyen al dueño en el hash: dos cuentas con el mismo archivo tienen copias separadas.

**Invitados.** Cualquiera puede abrir el editor y probarlo sin iniciar sesión. Al abrir la página, el proxy le asigna una cookie de invitado; la fila del invitado se crea con su primera llamada a la API, y sus datos quedan aislados igual que los de una cuenta. Al iniciar sesión, sus documentos, versiones y archivos pasan a la cuenta. Los invitados inactivos durante `GUEST_RETENTION_DAYS` días (30 por defecto) se borran con todo lo suyo.

| | Invitado | Cuenta |
|---|---|---|
| Editor, formatos APA/IEEE/SRS, exportar a Word, gráficas, adjuntar archivos | Sí | Sí |
| Consultas de IA (chat, Auto-Estructurar, análisis, mejorar instrucción) | `GUEST_AI_DAILY_LIMIT` al día (10 por defecto; `0` las desactiva) | Sin límite, salvo que se defina `ACCOUNT_AI_DAILY_LIMIT` |
| Carpetas o proyectos ZIP, subidas por partes, generar imágenes, audio o video | No: se le invita a iniciar sesión | Sí |

Las rutas declaran estas reglas en `apiRoute` (`requiresAccount`, `aiRequest`). Cuando un invitado llega a una de ellas, la API responde con la cabecera `X-Requires-Account` y la interfaz muestra la invitación a crear cuenta. El cupo de IA también se cuenta por IP (el triple del de invitado), y cada IP puede crear como máximo 30 invitados por hora. Detrás de un proxy inverso, define `TRUST_PROXY_HEADERS=true` para que se use `X-Forwarded-For`.

**Configuración mínima** (ver `.env.example`):

```bash
NEXT_PUBLIC_APA_EDITOR_EDITION=commercial
DATABASE_URL=postgres://...
APP_BASE_URL=https://editor.ejemplo.com
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

En Google Cloud, crea un cliente OAuth de tipo «Aplicación web» y autoriza `<APP_BASE_URL>/api/auth/google/callback` como URI de redirección. `AUTH_ALLOWED_EMAILS` y `AUTH_ALLOWED_DOMAINS` limitan el acceso durante un piloto. Para probar en local sin Google: `AUTH_DEV_LOGIN=true` habilita en `/login` un acceso con cualquier correo; solo funciona fuera de producción y desde loopback. `npm run dev:commercial` arranca el servidor de desarrollo en la edición comercial con ese acceso activo; no lo ejecutes a la vez que `npm run dev`, porque ambos usan la misma carpeta `.next`.

**Archivos adjuntos.** Con `MEDIA_STORAGE=s3` y las variables `S3_*`, los bytes van a un bucket compatible con S3 (AWS S3, Cloudflare R2, MinIO), así que el servidor no necesita disco persistente. Los metadatos siguen en PostgreSQL. Las partes de una subida en curso se guardan temporalmente en disco local.

**Gráficas.** Python recibe solo variables de entorno inocuas (`PATH`, carpetas temporales, etc.), nunca las claves ni `DATABASE_URL`. Como máximo `CHART_MAX_CONCURRENCY` procesos corren a la vez, y en la edición comercial cada cuenta genera una gráfica a la vez. Los scripts solo leen una especificación JSON; no ejecutan código.

**Pendiente antes de abrir al público:**
- Las variables `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY` y `ZAI_API_KEY` del servidor sirven de respaldo cuando el usuario no envía su clave, así que el operador paga ese consumo. Los invitados tienen cupo diario; las cuentas no, salvo que se defina `ACCOUNT_AI_DAILY_LIMIT`. Fija ese límite antes de abrir el registro al público, o hasta tener planes de pago.
- La caché de respuestas (`cache_entries`) y las imágenes extraídas de sesiones (`images`, direccionadas por hash) son compartidas. Solo coinciden con una entrada idéntica, pero no están separadas por cuenta.
- Revisa la licencia de los manuales y plantillas de `docs/references/` antes de distribuirlos.

## Documentación funcional

- [Cobertura y límites de APA 7](docs/apa7-coverage-checklist.md)
- [Cobertura y límites de IEEE 830](docs/ieee830-coverage-checklist.md)
- [Auditoría técnica](docs/bug-audit-2026-07-13.md)
- [Manuales APA](../docs/references/apa/README.md)
- [Plantilla y mapeo IEEE 830 (SRS)](../docs/references/ieee830/README.md)
- [Catálogo de modelos y fuentes oficiales](docs/model-catalog.md)
- [Contratos API, cambios de compatibilidad y fuentes](docs/api-integrations.md)
- [Integraciones multimodales, credenciales separadas y diagnóstico sin consumo](docs/provider-media-integrations.md)

El formato del documento (`apa7`, `ieee`, `ieee830`) se elige en Configuración y gobierna estructura, página, tipografía y prompts; el estilo de citas es un eje aparte. IEEE 830 es un formato propio (plantilla SRS en A4, numeración multinivel, cabecera y pie, tablas de requisitos) que cita con APA 7; su esqueleto lo genera `src/lib/srsTemplate.ts`. La matriz de cobertura documenta sus límites y la relación con ISO/IEC/IEEE 29148:2018.
