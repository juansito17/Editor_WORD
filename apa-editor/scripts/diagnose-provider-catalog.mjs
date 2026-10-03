/** Catalogs only: never calls chat, search, embeddings or generation endpoints. */
const provider = process.argv[2];
const base = process.env.EDITOR_DIAGNOSTIC_URL || 'http://127.0.0.1:3000';
const fields = { 'openai-api': ['openaiApiKey', 'OPENAI_API_KEY'], 'anthropic-api': ['anthropicApiKey', 'ANTHROPIC_API_KEY'], 'gemini-api': ['apiKey', 'GEMINI_API_KEY'], deepseek: ['apiKey', 'DEEPSEEK_API_KEY'], zai: ['apiKey', 'ZAI_API_KEY'], 'github-copilot': ['githubToken', 'COPILOT_GITHUB_TOKEN'], 'openai-codex': ['codexToken', 'OPENAI_CODEX_TOKEN'] };
if (!['openai-api', 'anthropic-api', 'gemini-api', 'gemini-cli', 'deepseek', 'zai', 'github-copilot', 'openai-codex', 'claude-code', 'ollama'].includes(provider)) {
    console.error('Uso: node scripts/diagnose-provider-catalog.mjs <proveedor>'); process.exit(1);
}
const body = { provider, ollamaBaseUrl: process.env.EDITOR_OLLAMA_URL, zaiEndpointId: process.env.EDITOR_ZAI_ENDPOINT || 'zai-global' };
if (fields[provider]) body[fields[provider][0]] = process.env[fields[provider][1]];
const response = await fetch(new URL('/api/provider-models', base), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
const result = await response.json();
if (!response.ok) { console.error(`Diagnóstico HTTP ${response.status}: ${result.error || 'falló el catálogo'}`); process.exit(1); }
console.log(JSON.stringify({ provider, source: result.source, documentedAt: result.documentedAt, fetchedAt: result.fetchedAt, warning: result.warning, models: result.models.map(model => ({ id: model.id, availability: model.availability, input: model.capabilities.input, tools: model.capabilities.toolMode })) }, null, 2));
console.log('El catálogo no demuestra que una cuenta pueda generar. No se ejecutaron operaciones de consumo.');
