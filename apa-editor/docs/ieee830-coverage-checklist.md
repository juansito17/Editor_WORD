# Cobertura IEEE 830 (SRS)

Esta matriz describe cómo el editor trata solicitudes de una Especificación de Requisitos de Software (SRS) basada en IEEE 830. IEEE 830-1998 es un estándar sustituido; el producto conserva esta guía cuando el usuario la pide explícitamente y advierte que la referencia vigente es [ISO/IEC/IEEE 29148:2018](https://standards.ieee.org/ieee/802.1Q/6937/).

## Alcance de la implementación

IEEE 830 no es un estilo bibliográfico ni de maquetación. Por eso no se añade como opción de citas: se implementa como una skill de requisitos que el planificador puede cargar para crear o auditar una SRS, separada del estilo de referencias IEEE. La skill guía el análisis, pero no impone secciones ni inventa requisitos: el modelo conserva la estructura válida elegida para el documento.

| Área IEEE 830 | Estado | Implementación | Prueba / evidencia |
| --- | --- | --- | --- |
| Enrutamiento de solicitudes IEEE 830 | [x] | `src/skills/Especialista_IEEE830.md`, `src/lib/skills.ts` | `__tests__/ieee830Skill.test.ts` |
| Diferenciación frente a citas IEEE | [x] | Skill dedicada y desempate por trigger más específico | `__tests__/ieee830Skill.test.ts` |
| Independencia entre SRS y estilo bibliográfico activo | [x] | `src/lib/prompts.ts`, `src/lib/chat-edit/plannerToolDeclarations.ts` | `__tests__/ieee830Skill.test.ts` |
| Variantes de activación (`IEEE 830`, `IEEE-830`, `IEEE–830`, `IEEE830`) | [x] | Metadatos `triggers` de la skill | `__tests__/ieee830Skill.test.ts` |
| Introducción de la SRS | [x] | Skill ofrece propósito, alcance, definiciones/acrónimos, referencias y visión general cuando la solicitud lo requiere | `src/skills/Especialista_IEEE830.md` |
| Descripción general | [x] | Skill ofrece perspectiva, funciones, usuarios, restricciones, supuestos y dependencias según la intención del documento | `src/skills/Especialista_IEEE830.md` |
| Requisitos específicos | [x] | Skill ofrece requisitos funcionales, rendimiento, interfaces, atributos de calidad y restricciones cuando correspondan | `src/skills/Especialista_IEEE830.md` |
| Calidad de requisitos | [x] | Identificador, una obligación, redacción inequívoca y criterio de aceptación verificable | `src/skills/Especialista_IEEE830.md` |
| Consistencia y trazabilidad | [x] | Revisión de conflictos, duplicados, prioridad, casos de uso/pruebas y riesgos | `src/skills/Especialista_IEEE830.md` |
| Apéndices e índice | [x] | La skill los solicita cuando sean necesarios para usar o verificar la SRS | `src/skills/Especialista_IEEE830.md` |
| No inventar requisitos | [x] | La skill prioriza señalar lagunas y conservar información válida | `src/skills/Especialista_IEEE830.md` |

## Límites conscientes

- La completitud de una SRS depende de información del dominio que solo puede aportar el usuario o sus fuentes; el editor marca lagunas en vez de inventar requisitos.
- La comprobación semántica se realiza mediante el flujo de revisión con IA y operaciones sobre bloques. La matriz no afirma certificación formal de una SRS concreta.
- Para una exigencia contractual o normativa vigente, se debe solicitar la revisión bajo ISO/IEC/IEEE 29148:2018, no declarar conformidad actual solo por seguir IEEE 830.
