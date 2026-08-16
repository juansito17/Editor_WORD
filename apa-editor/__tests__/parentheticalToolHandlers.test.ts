import { describe, expect, it } from 'vitest';
import { handleLegacyParentheticalCitationTool } from '../src/lib/chat-edit/legacyCitationToolHandlers';
import { handleSingleLoopEnforceParentheticalCitations } from '../src/lib/chat-edit/singleLoopToolHandlers';

const blocks = [
    { type: 'Paragraph', text: 'Laudon y Traver (2021) sostienen que el sector crece.' },
    { type: 'Reference', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
];

describe('enforce_parenthetical_citations en ambos runtimes', () => {
    it('ejecuta la herramienta explícita en single-loop bajo IEEE', () => {
        const result = handleSingleLoopEnforceParentheticalCitations({
            blocks,
            citationStyle: 'ieee',
            info: () => {},
        });

        expect(result.modified).toBe(true);
        expect(result.blocks[0].text).toContain('(Laudon & Traver, 2021)');
        expect(result.message).not.toContain('omitida');
    });

    it('ejecuta la herramienta explícita en legacy bajo IEEE', () => {
        const result = handleLegacyParentheticalCitationTool({
            blocks,
            citationStyle: 'ieee',
            call: { name: 'enforce_parenthetical_citations', args: {} },
            toolContextStr: '',
            executedToolNames: [],
            executedToolKeys: new Set(),
        });

        expect(result.parentheticalCitationResult.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toContain('(Laudon & Traver, 2021)');
        expect(result.toolContextStr).not.toContain('exclusiva de APA');
    });
});
