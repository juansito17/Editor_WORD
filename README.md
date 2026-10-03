# Editor Word

Editor académico con asistencia de IA, revisión de citas y referencias, generación de gráficas y exportación a Word. Soporta tres formatos de documento: APA 7, IEEE (paper) e IEEE 830 (SRS, con la plantilla del curso en A4), tanto en el lienzo como en la exportación a Word. La aplicación está construida con Next.js, React y TypeScript.

## Inicio rápido

Requisitos: Node.js 20.19 o superior y npm. Para generar gráficas se necesita Python 3 con `matplotlib` y `numpy`.

Desde la raíz del repositorio:

```bash
npm run setup
npm run dev
```

Abre http://127.0.0.1:3000. Los proveedores de IA se configuran desde la aplicación; las credenciales locales y los datos guardados no se incluyen en Git.

Para habilitar las gráficas:

```bash
python -m pip install -r apa-editor/requirements.txt
```

## Estructura

```text
Editor_WORD/
├── apa-editor/           # Aplicación y herramientas de desarrollo
│   ├── src/app/          # Interfaz y rutas API
│   ├── src/lib/          # Lógica del editor e integraciones de IA
│   ├── src/config/       # Declaraciones de herramientas
│   ├── src/skills/       # Instrucciones del asistente académico
│   ├── __tests__/        # Pruebas y fixtures
│   ├── docs/             # Cobertura funcional y auditorías técnicas
│   ├── examples/         # Ejemplos de uso de integraciones
│   ├── scripts/          # Benchmarks y comprobaciones manuales
│   └── public/           # Recursos estáticos de la aplicación
├── docs/references/      # Manuales APA y plantilla IEEE 830 (SRS)
├── package.json          # Comandos comunes desde la raíz
└── README.md
```

`apa-editor/data/` contiene sesiones, imágenes y versiones locales. `.cache/`, `.next/` y `node_modules/` son carpetas generadas e ignoradas por Git. Las pruebas también pueden estar junto al módulo en `src/lib/__tests__/`.

## Comandos

| Comando | Uso |
| --- | --- |
| `npm run setup` | Instala las dependencias usando el lockfile de la aplicación |
| `npm run dev` | Inicia el servidor local |
| `npm run dev:verbose` | Inicia el servidor con registros detallados |
| `npm test` | Ejecuta las pruebas automatizadas |
| `npm run typecheck` | Comprueba los tipos de TypeScript |
| `npm run lint` | Ejecuta ESLint |
| `npm run build` | Genera la compilación de producción |
| `npm start` | Inicia la compilación de producción |
| `npm run benchmark:deepseek-ast` | Ejecuta el benchmark de DeepSeek |
| `npm run smoke:agentic-loop` | Comprueba el flujo de herramientas contra un servidor activo; puede usar servicios de IA externos |

Las dependencias y su lockfile se mantienen en `apa-editor/`; el paquete raíz solo delega comandos y no requiere instalación propia.

## Documentación

- [Guía de desarrollo](apa-editor/README.md)
- [Cobertura APA 7](apa-editor/docs/apa7-coverage-checklist.md)
- [Cobertura IEEE 830](apa-editor/docs/ieee830-coverage-checklist.md)
- [Auditoría técnica](apa-editor/docs/bug-audit-2026-07-13.md)
- [Material de consulta APA](docs/references/apa/README.md)
- [Plantilla y mapeo IEEE 830 (SRS)](docs/references/ieee830/README.md)
