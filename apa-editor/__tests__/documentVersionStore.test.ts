import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mocks de fs para evitar escritura real en disco
vi.mock('node:fs', () => {
    const store = new Map<string, string>();
    return {
        default: {
            existsSync: (p: string) => store.has(p),
            mkdirSync: vi.fn(),
            readFileSync: (p: string) => {
                if (!store.has(p)) throw new Error('ENOENT');
                return store.get(p)!;
            },
            writeFileSync: (p: string, content: string) => {
                store.set(p, content);
            },
        },
        __store: store,
    };
});

describe('documentVersionStore', () => {
    let fsMock: any;

    beforeEach(async () => {
        vi.resetModules();
        fsMock = await import('node:fs');
        // Limpiar el store simulado entre tests
        fsMock.__store?.clear?.();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('snapshotVersion guarda la primera versión correctamente', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        const blocks = [{ type: 'Paragraph', text: 'Hola mundo' }];
        const v = await snapshotVersion('session-1', blocks, 'primer guardado');

        expect(v).not.toBeNull();
        expect(v!.blockCount).toBe(1);
        expect(v!.messageSnippet).toBe('primer guardado');

        const versions = await listVersions('session-1');
        expect(versions).toHaveLength(1);
    });

    it('snapshotVersion no guarda si el contenido es idéntico al último snapshot', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        const blocks = [{ type: 'Paragraph', text: 'Sin cambios' }];
        await snapshotVersion('session-dup', blocks, 'primer');
        const segundo = await snapshotVersion('session-dup', blocks, 'segundo igual');

        expect(segundo).toBeNull();
        expect(await listVersions('session-dup')).toHaveLength(1);
    });

    it('snapshotVersion guarda si el contenido cambia', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        await snapshotVersion('session-change', [{ type: 'Paragraph', text: 'v1' }], 'v1');
        await snapshotVersion('session-change', [{ type: 'Paragraph', text: 'v2' }], 'v2');

        expect(await listVersions('session-change')).toHaveLength(2);
    });

    it('listVersions devuelve versiones en orden más reciente primero', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        await snapshotVersion('session-order', [{ type: 'Paragraph', text: 'A' }], 'msg A');
        await snapshotVersion('session-order', [{ type: 'Paragraph', text: 'B' }], 'msg B');

        const versions = await listVersions('session-order');
        expect(versions[0].messageSnippet).toBe('msg B');
        expect(versions[1].messageSnippet).toBe('msg A');
    });

    it('listVersions no incluye los bloques completos (solo metadata)', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        await snapshotVersion('session-meta', [{ type: 'Paragraph', text: 'contenido' }], 'meta test');
        const versions = await listVersions('session-meta');

        expect((versions[0] as any).blocks).toBeUndefined();
        expect(versions[0].blockCount).toBe(1);
        expect(versions[0].checksum).toBeTruthy();
        expect(versions[0].timestamp).toBeGreaterThan(0);
    });

    it('restoreVersion devuelve los bloques exactos de una versión por ID', async () => {
        const { snapshotVersion, restoreVersion } = await import('../src/lib/documentVersionStore');

        const blocks = [{ type: 'Reference', text: 'Autor, A. (2020). Título.' }];
        const v = await snapshotVersion('session-restore', blocks, 'antes de borrar');

        const restored = await restoreVersion('session-restore', v!.id);
        expect(restored).toEqual(blocks);
    });

    it('restoreVersion retorna null para un versionId inexistente', async () => {
        const { restoreVersion } = await import('../src/lib/documentVersionStore');

        const result = await restoreVersion('session-nada', 'id-que-no-existe');
        expect(result).toBeNull();
    });

    it('mantiene máximo 10 versiones (circular)', async () => {
        const { snapshotVersion, listVersions } = await import('../src/lib/documentVersionStore');

        // Guardar 12 versiones distintas
        for (let i = 0; i < 12; i++) {
            await snapshotVersion('session-circular', [{ type: 'Paragraph', text: `version ${i}` }], `msg ${i}`);
        }

        const versions = await listVersions('session-circular');
        expect(versions).toHaveLength(10);
        // La más reciente debe ser la versión 11 (índice 11)
        expect(versions[0].messageSnippet).toBe('msg 11');
    });

    it('snapshotVersion retorna null para bloques vacíos', async () => {
        const { snapshotVersion } = await import('../src/lib/documentVersionStore');

        const result = await snapshotVersion('session-empty', [], 'vacío');
        expect(result).toBeNull();
    });

    it('snapshotVersion trunca messageSnippet a 80 caracteres', async () => {
        const { snapshotVersion } = await import('../src/lib/documentVersionStore');

        const longMessage = 'A'.repeat(200);
        const v = await snapshotVersion('session-long-msg', [{ type: 'Paragraph', text: 'x' }], longMessage);

        expect(v!.messageSnippet.length).toBe(80);
    });

    it('rechaza sessionId inválidos en lugar de normalizarlos a otro archivo', async () => {
        const { listVersions, snapshotVersion } = await import('../src/lib/documentVersionStore');

        await expect(listVersions('../session-1')).rejects.toThrow('Invalid session id');
        await expect(snapshotVersion('session/1', [{ type: 'Paragraph', text: 'x' }], 'msg')).rejects.toThrow('Invalid session id');
    });
});
