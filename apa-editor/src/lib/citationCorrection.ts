type ReferenceMetadata = {
    author?: string;
    year?: string;
};

type CitationReference = {
    author: string;
    year: string;
};

export type CitationCorrectionResult = {
    blocks: any[];
    modifiedBlocks: number;
    modifiedCitations: number;
};

export type CitationIssue = {
    citationText: string;
    authorCue: string;
    year: string;
    blockIndex: number;
    blockType: string;
};

export type CitationAuditResult = {
    issues: CitationIssue[];
    totalCitations: number;
    matchedCitations: number;
    unmatchedCitations: number;
};

const TEXT_BLOCK_TYPES = new Set(['Paragraph', 'Abstract', 'BlockQuote', 'ListItem', 'Heading4', 'Heading5']);
const PARENTHETICAL_CITATION_RE = /\(([^()]*?(?:n\.d\.|\d{4}[a-z]?)[^()]*)\)/gi;
const CITATION_YEAR_RE = /^(n\.d\.|\d{4}[a-z]?)(.*)$/i;

function cloneRegex(regex: RegExp): RegExp {
    return new RegExp(regex.source, regex.flags);
}

type NarrativeCitationCandidate = {
    start: number;
    end: number;
    authorCue: string;
    year: string;
    locator: string;
};

function isNarrativeBoundaryChar(char: string): boolean {
    return char === '\n' || char === '.' || char === '!' || char === '?' || char === ';' || char === ':' || char === '(' || char === ')';
}

function findNarrativeAuthorCueStart(text: string, parenStart: number): number {
    let cursor = parenStart - 1;
    while (cursor >= 0 && /\s/.test(text[cursor])) cursor--;
    if (cursor < 0) return parenStart;

    while (cursor >= 0 && !isNarrativeBoundaryChar(text[cursor])) cursor--;
    return cursor + 1;
}

function parseNarrativeCandidateInner(inner: string): { year: string; locator: string } | null {
    const trimmed = inner.trim();
    if (!trimmed) return null;
    const match = trimmed.match(CITATION_YEAR_RE);
    if (!match) return null;
    return {
        year: match[1],
        locator: match[2] ?? '',
    };
}

function findNarrativeCitationCandidates(text: string): NarrativeCitationCandidate[] {
    const candidates: NarrativeCitationCandidate[] = [];
    let cursor = 0;

    while (cursor < text.length) {
        const parenStart = text.indexOf('(', cursor);
        if (parenStart === -1) break;

        const parenEnd = text.indexOf(')', parenStart + 1);
        if (parenEnd === -1) break;

        const parsedInner = parseNarrativeCandidateInner(text.slice(parenStart + 1, parenEnd));
        if (!parsedInner) {
            cursor = parenStart + 1;
            continue;
        }

        const cueStart = findNarrativeAuthorCueStart(text, parenStart);
        const rawCue = text.slice(cueStart, parenStart).trim();
        const cueWords = rawCue.split(/\s+/).filter(Boolean);
        if (!rawCue || cueWords.length > 10) {
            cursor = parenEnd + 1;
            continue;
        }

        const hasUppercaseToken = cueWords.some(word => /[A-ZÁÉÍÓÚÜÑ]/.test(word));
        if (!hasUppercaseToken) {
            cursor = parenEnd + 1;
            continue;
        }

        candidates.push({
            start: cueStart,
            end: parenEnd + 1,
            authorCue: rawCue,
            year: parsedInner.year,
            locator: parsedInner.locator,
        });

        cursor = parenEnd + 1;
    }

    return candidates;
}

function normalizeCitationKey(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\[[^\]]+\]/g, ' ')
        .replace(/[“”"'().,:;]+/g, ' ')
        .replace(/\s*&\s*/g, ' & ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase();
}

function getCorporateCitationAliases(corporate: string): string[] {
    const aliases = new Set<string>();
    const cleanedCorporate = corporate.trim().replace(/\.$/, '');
    const words = cleanedCorporate
        .split(/\s+/)
        .map(word => word.replace(/[^A-Za-zÁ-ÚÑá-úñ]/g, ''))
        .filter(Boolean);
    const significantWords = words.filter(word => !/^(de|del|la|las|los|y|e|and|of|the)$/i.test(word));

    aliases.add(cleanedCorporate);
    if (significantWords.length >= 2) {
        aliases.add(significantWords.map(word => word[0].toUpperCase()).join(''));
    }

    return [...aliases];
}

function splitAuthors(author: string): Array<{ last?: string; first?: string; corporate?: string }> {
    const normalized = author
        .replace(/\s+&\s+/g, ', ')
        .replace(/\s+y\s+/gi, ', ')
        .replace(/\s+and\s+/gi, ', ')
        .replace(/\s+/g, ' ')
        .trim();

    const matches = [...normalized.matchAll(/([^,]+),\s*([^,]+?\.)/g)]
        .map(match => ({ last: match[1].trim(), first: match[2].trim() }))
        .filter(person => person.last);

    if (matches.length > 0) return matches;
    return normalized ? [{ corporate: normalized }] : [];
}

function getReferenceCitationAliases(ref: CitationReference): string[] {
    const authors = splitAuthors(ref.author);
    if (authors.length === 0) return [];

    if (authors[0].corporate) {
        return getCorporateCitationAliases(authors[0].corporate);
    }

    const surnames = authors
        .map(author => author.last?.trim())
        .filter((surname): surname is string => Boolean(surname));
    const aliases = new Set<string>();

    if (surnames.length > 0) aliases.add(surnames[0]);
    if (surnames.length >= 2) {
        aliases.add(`${surnames[0]} & ${surnames[1]}`);
        aliases.add(`${surnames[0]} y ${surnames[1]}`);
        aliases.add(`${surnames[0]} and ${surnames[1]}`);
    }
    if (surnames.length >= 3) aliases.add(`${surnames[0]} et al.`);

    return [...aliases];
}

function buildReferenceIndex(blocks: any[]): Map<string, CitationReference> {
    const index = new Map<string, CitationReference>();

    blocks
        .filter(block => block?.type === 'Reference' && block?.metadata?.author && block?.metadata?.year)
        .forEach(block => {
            const ref: CitationReference = {
                author: String(block.metadata.author).trim(),
                year: String(block.metadata.year).trim(),
            };

            getReferenceCitationAliases(ref).forEach(alias => {
                const normalizedAlias = normalizeCitationKey(alias);
                if (!normalizedAlias) return;
                index.set(`${normalizedAlias}_${ref.year}`, ref);
                index.set(normalizedAlias, ref);
            });
        });

    return index;
}

function getAuthorCueCandidates(authorCue: string): string[] {
    const normalized = normalizeCitationKey(authorCue);
    const candidates = new Set<string>();
    const words = normalized.split(' ').filter(Boolean);

    if (normalized) candidates.add(normalized);
    for (let start = 1; start < words.length; start++) {
        candidates.add(words.slice(start).join(' '));
    }

    const trimmedLeadIn = normalized
        .replace(/^(segun|según|de acuerdo con|according to)\s+/i, '')
        .replace(/^(la|el|los|las)\s+/i, '');
    if (trimmedLeadIn) candidates.add(trimmedLeadIn);

    if (words.length > 0) {
        candidates.add(words[0]);
        candidates.add(`${words[0]} et al`);
    }

    return [...candidates].filter(Boolean);
}

function resolveReference(index: Map<string, CitationReference>, authorCue: string, year: string): CitationReference | null {
    for (const candidate of getAuthorCueCandidates(authorCue)) {
        const withYear = index.get(`${candidate}_${year}`);
        if (withYear) return withYear;

        const withoutYear = index.get(candidate);
        if (withoutYear) return withoutYear;
    }

    return null;
}

function isUppercaseAcronym(value: string): boolean {
    return /^[A-ZÁÉÍÓÚÜÑ]{2,10}$/.test(value.trim());
}

function formatParentheticalAuthor(ref: CitationReference, originalCue: string): string {
    const authors = splitAuthors(ref.author);
    if (authors.length === 0) return originalCue.trim();

    if (authors[0].corporate) {
        const corporate = authors[0].corporate.trim().replace(/\.$/, '');
        const bracketed = originalCue.match(/\[[^\]]+\]/)?.[0];
        const acronym = originalCue.trim().split(/\s+/).at(-1) ?? '';
        if (bracketed) return `${corporate} ${bracketed}`.trim();
        if (isUppercaseAcronym(acronym)) return acronym;
        return corporate;
    }

    const surnames = authors.map(author => author.last).filter((surname): surname is string => Boolean(surname));
    if (surnames.length === 1) return surnames[0];
    if (surnames.length === 2) return `${surnames[0]} & ${surnames[1]}`;
    return `${surnames[0]} et al.`;
}

function formatNarrativeAuthor(ref: CitationReference, originalCue: string): string {
    const prefixMatch = originalCue.match(/^(segun|según|de acuerdo con|according to)\s+(?:(la|el|los|las)\s+)?/i);
    const prefix = prefixMatch?.[0] ?? '';
    const authors = splitAuthors(ref.author);
    if (authors.length === 0) return originalCue.trim();

    if (authors[0].corporate) {
        const corporate = authors[0].corporate.trim().replace(/\.$/, '');
        const bracketed = originalCue.match(/\[[^\]]+\]/)?.[0];
        const acronym = originalCue.trim().split(/\s+/).at(-1) ?? '';
        const base = bracketed ? `${corporate} ${bracketed}`.trim() : isUppercaseAcronym(acronym) ? acronym : corporate;
        return `${prefix}${base}`.replace(/\s+/g, ' ').trim();
    }

    const surnames = authors.map(author => author.last).filter((surname): surname is string => Boolean(surname));
    const base = surnames.length === 1
        ? surnames[0]
        : surnames.length === 2
            ? `${surnames[0]} and ${surnames[1]}`
            : `${surnames[0]} et al.`;
    return `${prefix}${base}`.replace(/\s+/g, ' ').trim();
}

function formatLocator(locator?: string): string {
    const trimmed = (locator ?? '').trim();
    if (!trimmed) return '';
    return trimmed.startsWith(',') ? trimmed : `, ${trimmed}`;
}

function correctParentheticalCitations(text: string, index: Map<string, CitationReference>): { text: string; changes: number } {
    let changes = 0;
    const corrected = text.replace(PARENTHETICAL_CITATION_RE, (fullMatch, inner) => {
        const parts = String(inner).split(';').map((part: string) => part.trim()).filter(Boolean);
        let changedInMatch = false;

        const correctedParts = parts.map(part => {
            const yearMatch = part.match(/(n\.d\.|\d{4}[a-z]?)/i);
            if (!yearMatch) return part;

            const year = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            const locator = part.slice((yearMatch.index ?? 0) + year.length);
            const ref = resolveReference(index, authorCue, year);
            if (!ref) return part;

            const correctedPart = `${formatParentheticalAuthor(ref, authorCue)}, ${year}${formatLocator(locator)}`;
            if (correctedPart !== part) changedInMatch = true;
            return correctedPart;
        });

        const joined = `(${correctedParts.join('; ')})`;
        if (joined !== fullMatch || changedInMatch) {
            changes += 1;
        }
        return joined;
    });

    return { text: corrected, changes };
}

function correctNarrativeCitations(text: string, index: Map<string, CitationReference>): { text: string; changes: number } {
    let changes = 0;
    let corrected = text;
    const candidates = findNarrativeCitationCandidates(text);

    for (let i = candidates.length - 1; i >= 0; i--) {
        const candidate = candidates[i];
        const ref = resolveReference(index, candidate.authorCue, candidate.year);
        if (!ref) continue;

        const correctedMatch = `${formatNarrativeAuthor(ref, candidate.authorCue)} (${candidate.year}${candidate.locator.trim()})`
            .replace(/\(\s+/g, '(')
            .replace(/\s+\)/g, ')');

        const original = text.slice(candidate.start, candidate.end);
        if (correctedMatch !== original) {
            changes += 1;
        }

        corrected = `${corrected.slice(0, candidate.start)}${correctedMatch}${corrected.slice(candidate.end)}`;
    }

    return { text: corrected, changes };
}

function correctBlockText(text: string, index: Map<string, CitationReference>): { text: string; changes: number } {
    const parenthetical = correctParentheticalCitations(text, index);
    const narrative = correctNarrativeCitations(parenthetical.text, index);
    const normalizedText = narrative.text
        .replace(/,\s*(n\.d\.|\d{4}[a-z]?)/gi, ', $1')
        .replace(/;\s+/g, '; ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')');
    return { text: normalizedText, changes: parenthetical.changes + narrative.changes + (normalizedText !== narrative.text ? 1 : 0) };
}

function normalizeCitationWhitespace(text: string): string {
    return text
        .replace(/,\s*(n\.d\.|\d{4}[a-z]?)/gi, ', $1')
        .replace(/;\s+/g, '; ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+,/g, ',');
}

function enforceParentheticalCitations(text: string, index: Map<string, CitationReference>): { text: string; changes: number } {
    let changes = 0;
    let converted = text;
    const candidates = findNarrativeCitationCandidates(text);

    for (let i = candidates.length - 1; i >= 0; i--) {
        const candidate = candidates[i];
        const ref = resolveReference(index, candidate.authorCue, candidate.year);
        if (!ref) continue;

        const convertedMatch = `(${formatParentheticalAuthor(ref, candidate.authorCue)}, ${candidate.year}${formatLocator(candidate.locator)})`;
        const original = text.slice(candidate.start, candidate.end);
        if (convertedMatch !== original) {
            changes += 1;
        }

        converted = `${converted.slice(0, candidate.start)}${convertedMatch}${converted.slice(candidate.end)}`;
    }

    const normalized = normalizeCitationWhitespace(converted);
    return {
        text: normalized,
        changes: changes + (normalized !== converted ? 1 : 0),
    };
}

function getNarrativeCitationRanges(text: string): Array<{ start: number; end: number }> {
    return findNarrativeCitationCandidates(text).map(candidate => ({ start: candidate.start, end: candidate.end }));
}

function auditParentheticalCitations(
    text: string,
    index: Map<string, CitationReference>,
    blockIndex: number,
    blockType: string,
    excludedRanges: Array<{ start: number; end: number }>,
): { issues: CitationIssue[]; total: number; matched: number } {
    const issues: CitationIssue[] = [];
    let total = 0;
    let matched = 0;

    const regex = cloneRegex(PARENTHETICAL_CITATION_RE);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
        const fullMatch = match[0];
        const inner = match[1];
        const start = match.index;
        const end = start + fullMatch.length;

        if (excludedRanges.some(range => start >= range.start && end <= range.end)) {
            continue;
        }

        const parts = String(inner).split(';').map((part: string) => part.trim()).filter(Boolean);

        for (const part of parts) {
            const yearMatch = part.match(/(n\.d\.|\d{4}[a-z]?)/i);
            if (!yearMatch) continue;

            total += 1;
            const year = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            const ref = resolveReference(index, authorCue, year);

            if (ref) {
                matched += 1;
                continue;
            }

            issues.push({
                citationText: part,
                authorCue,
                year,
                blockIndex,
                blockType,
            });
        }
    }

    return { issues, total, matched };
}

function auditNarrativeCitations(
    text: string,
    index: Map<string, CitationReference>,
    blockIndex: number,
    blockType: string,
): { issues: CitationIssue[]; total: number; matched: number } {
    const issues: CitationIssue[] = [];
    let total = 0;
    let matched = 0;

    const candidates = findNarrativeCitationCandidates(text);
    for (const candidate of candidates) {
        total += 1;

        const ref = resolveReference(index, candidate.authorCue, candidate.year);
        if (ref) {
            matched += 1;
            continue;
        }

        issues.push({
            citationText: text.slice(candidate.start, candidate.end),
            authorCue: candidate.authorCue.trim(),
            year: candidate.year.trim(),
            blockIndex,
            blockType,
        });
    }

    return { issues, total, matched };
}

export function correctInTextCitations(blocks: any[]): CitationCorrectionResult {
    const index = buildReferenceIndex(blocks);
    if (index.size === 0) {
        return { blocks, modifiedBlocks: 0, modifiedCitations: 0 };
    }

    let modifiedBlocks = 0;
    let modifiedCitations = 0;

    const updatedBlocks = blocks.map(block => {
        if (!TEXT_BLOCK_TYPES.has(block?.type) || typeof block?.text !== 'string') {
            return block;
        }

        const corrected = correctBlockText(block.text, index);
        if (corrected.text === block.text) {
            return block;
        }

        modifiedBlocks += 1;
        modifiedCitations += corrected.changes;
        return { ...block, text: corrected.text };
    });

    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}

export function auditInTextCitations(blocks: any[]): CitationAuditResult {
    const index = buildReferenceIndex(blocks);
    const issues: CitationIssue[] = [];
    let totalCitations = 0;
    let matchedCitations = 0;

    blocks.forEach((block, blockIndex) => {
        if (!TEXT_BLOCK_TYPES.has(block?.type) || typeof block?.text !== 'string') {
            return;
        }

        const narrativeRanges = getNarrativeCitationRanges(block.text);
        const parenthetical = auditParentheticalCitations(block.text, index, blockIndex, String(block.type), narrativeRanges);
        const narrative = auditNarrativeCitations(block.text, index, blockIndex, String(block.type));

        issues.push(...parenthetical.issues, ...narrative.issues);
        totalCitations += parenthetical.total + narrative.total;
        matchedCitations += parenthetical.matched + narrative.matched;
    });

    return {
        issues,
        totalCitations,
        matchedCitations,
        unmatchedCitations: issues.length,
    };
}

export function enforceParentheticalInTextCitations(blocks: any[]): CitationCorrectionResult {
    const index = buildReferenceIndex(blocks);
    if (index.size === 0) {
        return { blocks, modifiedBlocks: 0, modifiedCitations: 0 };
    }

    let modifiedBlocks = 0;
    let modifiedCitations = 0;

    const updatedBlocks = blocks.map(block => {
        if (!TEXT_BLOCK_TYPES.has(block?.type) || typeof block?.text !== 'string') {
            return block;
        }

        // First normalize existing parenthetical forms, then force narrative -> parenthetical.
        const correctedParenthetical = correctParentheticalCitations(block.text, index);
        const enforced = enforceParentheticalCitations(correctedParenthetical.text, index);

        if (enforced.text === block.text) {
            return block;
        }

        modifiedBlocks += 1;
        modifiedCitations += correctedParenthetical.changes + enforced.changes;
        return { ...block, text: enforced.text };
    });

    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}