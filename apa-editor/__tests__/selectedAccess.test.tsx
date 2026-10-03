import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { selectedAccess, automaticAccessConfig } from '../src/lib/media/selectedAccess';
import { startSelectedMediaJob } from '../src/lib/media/chatGeneration';
import { executeMediaJob } from '../src/lib/media/jobs';
import { MediaPanel } from '../src/app/editor/MediaPanel';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';
import { parseChatEditRequest } from '../src/lib/chat-edit/chatEditRequest';
import { performWebSearch } from '../src/lib/searchService';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'selected-access-')); vi.stubEnv('APA_EDITOR_STATE_DIR', directory); });
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });

describe('automatic functions follow the selected access', () => {
    it('enables Codex native search and files without exposing paid API generation', async () => {
        const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
        vi.stubEnv('OPENAI_API_KEY', 'paid-api-must-not-be-used');
        const body = automaticAccessConfig({ automaticCapabilities: true, provider: 'openai-codex', codexModel: 'gpt-6.1-sol', codexToken: 'fake-oauth', codexNativeWebSearchEnabled: false, codexManagedWebSearchEnabled: true, webSearchBackend: 'gemini-cli', webSearchApiKey: 'other-key' });
        const parsed = await parseChatEditRequest(new Request('http://local/api/chat-edit', { method: 'POST', body: JSON.stringify(body) }));
        expect(parsed).toMatchObject({ codexNativeWebSearchEnabled: true, codexManagedWebSearchEnabled: false, webSearchBackend: 'disabled' });
        expect(body.webSearchApiKey).toBeUndefined();
        expect(selectedAccess('openai-codex', body)).toMatchObject({ nativeSearch: true, operations: [], mediaProvider: undefined });
        await expect(startSelectedMediaJob({ provider: 'openai-codex', openaiApiKey: 'other-key' }, { operation: 'generate-image', prompt: 'draw' }, [], vi.fn())).rejects.toMatchObject({ status: 422 });
        expect(fetch).not.toHaveBeenCalled();
    });
    it('selects only the search and generation routes of the current access', () => {
        expect(selectedAccess('gemini-api', { fallbackModels: ['gemini-3.8-flash'] })).toMatchObject({ nativeSearch: true, managedSearch: undefined, mediaProvider: 'gemini-api' });
        expect(automaticAccessConfig({ provider: 'gemini-api', automaticCapabilities: true, apiKey: 'gemini-own', fallbackModels: ['gemini-2.5-flash'], webSearchBackend: 'brave' })).toMatchObject({ webSearchBackend: 'gemini-api', webSearchApiKey: 'gemini-own', nativeWebSearchEnabled: false });
        expect(automaticAccessConfig({ provider: 'zai', automaticCapabilities: true, apiKey: 'zai-own' })).toMatchObject({ webSearchBackend: 'zai', zaiSearchApiKey: 'zai-own', webSearchApiKey: undefined });
        expect(selectedAccess('zai', { zaiEndpointId: 'zai-coding-global' })).toMatchObject({ operations: [], mediaProvider: undefined, managedSearch: undefined });
        expect(selectedAccess('zai', { zaiEndpointId: 'zai-cn' })).toMatchObject({ operations: [], mediaProvider: undefined, managedSearch: undefined });
        for (const provider of ['github-copilot', 'deepseek', 'ollama', 'claude-code']) expect(selectedAccess(provider).managedSearch).toBeUndefined();
    });
    it('hides auxiliary controls and accepts only supported attachments for Codex', () => {
        const html = renderToStaticMarkup(<MediaPanel attachments={[]} onChange={() => {}} provider="openai-codex" model="gpt-6.1-sol" />);
        expect(html).toContain('Adjuntar archivo'); expect(html).toContain('.pdf');
        for (const text of ['Archivos y medios', 'Búsqueda y embeddings', 'Modelos y capacidades', '.wav', '.mp4', 'Clave de generación', '<select']) expect(html).not.toContain(text);
        const tools = getAvailableToolDeclarations({ provider: 'openai-codex', managedWebSearchEnabled: false });
        expect(tools.some(tool => tool.name === 'web_search')).toBe(false);
    });
    it('starts image generation from chat using the same access and credential', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [{ b64_json: PNG }] })); vi.stubGlobal('fetch', fetch);
        const queued: Array<() => Promise<void>> = [];
        const job = await startSelectedMediaJob({ provider: 'openai-api', openaiApiKey: 'current-chat-key', apiKey: 'unrelated-key', apiModel: 'gpt-6.1-sol' }, { operation: 'generate-image', prompt: 'draw' }, [], run => queued.push(run));
        expect(job).toMatchObject({ status: 'pending', provider: 'openai-api', accessProvider: 'openai-api', model: 'gpt-image-2.5-flare' });
        expect(fetch).not.toHaveBeenCalled(); await queued[0]();
        expect(fetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/images/generations');
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer current-chat-key');
    });
    it('uses only the selected service environment key for generation and recovery', async () => {
        vi.stubEnv('OPENAI_API_KEY', 'selected-account'); vi.stubEnv('OPENAI_MEDIA_API_KEY', 'old-extra-key');
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [{ b64_json: PNG }] })); vi.stubGlobal('fetch', fetch);
        const queued: Array<() => Promise<void>> = [];
        const job = await startSelectedMediaJob({ provider: 'openai-api' }, { operation: 'generate-image', prompt: 'draw' }, [], run => queued.push(run));
        await queued[0]();
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer selected-account');
        expect((await executeMediaJob(job.id)).status).toBe('completed'); expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('rejects unowned files and unavailable search without contacting another service', async () => {
        const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
        await expect(startSelectedMediaJob({ provider: 'gemini-api', apiKey: 'own' }, { operation: 'edit-image', prompt: 'edit', inputIds: ['outside-conversation'] }, [], vi.fn())).rejects.toMatchObject({ status: 422 });
        await expect(performWebSearch('query', 'unrelated', undefined, undefined, 'disabled')).rejects.toThrow('seleccionado');
        expect(fetch).not.toHaveBeenCalled();
    });
});
