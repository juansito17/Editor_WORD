---
name: Creador_de_Skills
description: Crea, edita, mejora o audita skills del editor. Úsalo cuando el usuario pida crear un skill nuevo, mejorar uno existente, revisar su estructura, o agregar capacidades al chat. Activa con frases como "crea un skill", "agrega un skill", "mejora el skill X", "revisa el skill X", "necesito que el chat sepa hacer Y".
planner_hints: "Usar SOLO cuando el usuario pide crear, editar o revisar un skill del chat (frases: 'crea un skill', 'agrega una habilidad', 'mejora el skill X'). NO usar para ninguna tarea de edición de documentos."
---

# Creador de Skills

Los skills son archivos `.md` en `apa-editor/src/skills/` que extienden las capacidades del chat. El AI los descubre automáticamente al iniciar y los usa cuando la `description` del frontmatter coincide con la intención del usuario.

## Anatomía de un skill

```markdown
---
name: Nombre_del_Skill          # Requerido. PascalCase con guiones bajos, en español.
description: Descripción...     # Requerido. Explica QUÉ hace y CUÁNDO usarlo.
role: nombre_rol                # Opcional. Solo si se invoca por nombre programáticamente.
maxLoops: 2                     # Opcional. Solo si necesita más de 3 iteraciones del agente.
---

# Cuerpo en Markdown

Instrucciones para el AI.
```

## Reglas de diseño

**`description`** es el mecanismo de trigger — el AI la lee para decidir si activar el skill. Debe incluir:
- Qué hace el skill
- Cuándo usarlo (escenarios concretos)
- Frases típicas del usuario que deben activarlo

**Body** contiene instrucciones de ejecución. Solo incluir lo que el AI no puede inferir por contexto. Ser conciso — el contexto es un recurso compartido.

**`role`** solo se necesita si el sistema invoca el skill por nombre vía `findSkill(role)`. Los skills de usuario final normalmente no necesitan `role`. Los skills internos del sistema (ej. `internal_citation_corrector`) sí.

**`maxLoops`** solo se necesita si el skill requiere más de 3 iteraciones para completarse (ej. investigación multi-paso).

**NO usar `triggers`** — el campo ya no existe: la skill se elige por su `description`, no por palabras clave.

## Convenciones de nombre

- PascalCase con guiones bajos: `Motor_de_Citas`, `Redactor_Academico`
- En español, descriptivo del rol
- El archivo se llama igual: `Motor_de_Citas.md`

## Proceso de creación

1. Entender el propósito con ejemplos concretos: ¿qué diría el usuario para activarlo? ¿qué debe hacer el AI?
2. Redactar la `description`: que sea suficientemente específica para no activarse por accidente, ni tan restrictiva que se pierda
3. Escribir el body: instrucciones de ejecución, restricciones, formato de salida esperado
4. Guardar en `apa-editor/src/skills/<Nombre>.md`
5. Reiniciar el servidor para que el skill sea descubierto (o verificar en el planning prompt del chat)

## Qué NO incluir en un skill

- Información que el AI ya conoce (APA 7 general, español académico, formato JSON)
- Lógica de negocio que ya está en el código del editor
- Campos inactivos como `triggers`
- Documentación de proceso o changelog — solo instrucciones de ejecución

## Ejemplo mínimo

```markdown
---
name: Corrector_de_Estilo_Formal
description: Mejora el estilo y la formalidad académica del texto. Úsalo cuando el usuario pida "mejorar el estilo", "hacer más formal", "limpiar la redacción" o similar.
---

Revisa el texto seleccionado y eleva su registro académico. Mantén el contenido y las citas intactos. No cambies el significado, solo la forma.
```
