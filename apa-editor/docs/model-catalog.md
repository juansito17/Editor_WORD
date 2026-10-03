# Catálogo de modelos

Respaldo documentado al 2 de octubre de 2026. Consulta también la [matriz de accesos y medios](provider-media-integrations.md), que distingue implementación y comprobación operativa de cuentas. Se incluyen modelos de texto compatibles con los transportes del editor. La disponibilidad final depende de la cuenta, el plan y la región del proveedor.

| Proveedor | Actualización | Fuente oficial |
| --- | --- | --- |
| Gemini API | Gemini 3.8 Flash como principal; modelos 3.x y compatibilidad con 2.5. Se migran los IDs retirados 1.5/2.0. | [Modelos](https://ai.google.dev/gemini-api/docs/models), [retiros](https://ai.google.dev/gemini-api/docs/deprecations) |
| Gemini CLI/OAuth | Modelos Gemini 3 disponibles en el selector; se conserva el ID seleccionado y se envía `thinkingLevel` cuando corresponde. El cambio de modelo ante indisponibilidad es manual. | [Selección](https://geminicli.com/docs/cli/model/), [Gemini 3.8](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) |
| OpenAI/Codex | GPT-6.1 Sol y GPT-6 Astra, Sol y Luna; se conserva Sol como principal para conservar un equilibrio de capacidad y coste. El catálogo autenticado del backend tiene prioridad. | [Modelos](https://developers.openai.com/api/docs/models), [migración](https://developers.openai.com/api/docs/guides/latest-model) |
| Claude Code | Sonnet 5.5, Fable 5.1 y Opus 5.5; Sonnet 5 sigue siendo el principal y se conservan los alias del CLI. | [Modelos](https://platform.claude.com/docs/en/models/overview) |
| GitHub Copilot | GPT-6, Fable 5.1, Opus 5/5.5, Gemini 3.7/3.8, MAI-Code-1.1-Flash, Kimi K3 y Grok 4.5/4.6/4.7. Se migran los modelos ya retirados; los retiros del 2 de octubre ya migran a sus sucesores. | [Modelos y retiros](https://docs.github.com/en/copilot/reference/ai-models/supported-models) |
| DeepSeek | `deepseek-flash` (V4.1, con imágenes) y `deepseek-v4-pro` (texto). Los alias de Flash antiguos se normalizan al ID actual. | [Catálogo API](https://api-docs.deepseek.com/api/list-models/), [capacidades y precios](https://api-docs.deepseek.com/quick_start/pricing/) |
| Z.ai | GLM 5.3, 5.3 Flash/FlashX y 5.2; razonamiento obligatorio en 5.3 y visión en Flash. FlashX no está disponible en Coding Plan. | [GLM 5.3](https://docs.z.ai/guides/llm/glm-5.3), [Flash/FlashX](https://docs.z.ai/guides/vlm/glm-5.3-flash) |
| Ollama | Se añaden sugerencias Gemma 4 y Qwen 3.5. Se conserva el modelo instalado por el usuario y el valor por defecto anterior para evitar exigir una descarga. | [Gemma 4](https://ollama.com/library/gemma4), [Qwen 3.5](https://ollama.com/library/qwen3.5) |
| Embeddings | Gemini Embedding 2, 3072 dimensiones, instrucciones de recuperación en el texto y caché separada por tarea. | [Modelo](https://ai.google.dev/gemini-api/docs/models/gemini-embedding-2), [migración](https://ai.google.dev/gemini-api/docs/embeddings) |

Los selectores estáticos están en `src/lib/llm/modelCatalog.ts`, `src/lib/claudeCodeModels.ts` y `src/lib/githubCopilotModels.ts`. Gemini consulta todas las páginas del catálogo autenticado y excluye modelos de generación de imagen, audio, Live y embeddings del selector de chat.

Las estimaciones de tokens de Gemini 3.7/3.8 usan la [tarifa estándar](https://ai.google.dev/gemini-api/docs/pricing) vigente hasta el 31 de diciembre de 2026. Las de DeepSeek usan la [tarifa pico](https://api-docs.deepseek.com/quick_start/pricing/); las horas valle tienen un descuento del 50 %. Las estimaciones no incluyen cargos de búsqueda ni otros servicios auxiliares.
