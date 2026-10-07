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
