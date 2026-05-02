type CitationReference = {
    author: string;
    year: string;
    /** Full institutional name extracted from the reference block text (e.g. "Cámara Colombiana de Comercio Electrónico") */
    fullName?: string;
    /** Block index of the Reference block this entry came from. */
    blockIndex?: number;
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
const METADATA_NOTE_BLOCK_TYPES = new Set(['Figure', 'Table']);
const NO_DATE_PATTERN = 's[./]?\\s*f\\.?(?:-[a-z])?|n[./]?\\s*d\\.?(?:-[a-z])?';
const PARENTHETICAL_CITATION_RE = new RegExp(`\\(([^()]*?(?:${NO_DATE_PATTERN}|\\d{4}[a-z]?)[^()]*)\\)`, 'gi');
const CITATION_YEAR_RE = new RegExp(`^(${NO_DATE_PATTERN}|\\d{4}[a-z]?)(.*)$`, 'i');

function cloneRegex(regex: RegExp): RegExp {
    return new RegExp(regex.source, regex.flags);
}

type NarrativeCitationCandidate = {
    start: number;
    end: number;
    authorCue: string;
    year: string;
    locator: string;
    secondYear?: string;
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

function parseNarrativeCandidateInner(inner: string): { year: string; locator: string; secondYear?: string } | null {
    const trimmed = inner.trim();
    if (!trimmed) return null;

    // Detectar "2024, 2025" o "2024a, 2025b" — cita narrativa con dos años
    const multiYearMatch = trimmed.match(/^(\d{4}[a-z]?),\s*(\d{4}[a-z]?)(.*)$/i);
    if (multiYearMatch) {
        const rest = multiYearMatch[3] ?? '';
        return {
            year: multiYearMatch[1],
            locator: rest ? `, ${multiYearMatch[2]}${rest}` : `, ${multiYearMatch[2]}`,
            secondYear: multiYearMatch[2],
        };
    }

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

        // Avanzar cueStart hasta el primer carácter no-espacio del cue para no
        // incluir el espacio separador (ej. ": CCCE") y evitar borrarlo al corregir.
        let trimmedCueStart = cueStart;
        while (trimmedCueStart < parenStart && /\s/.test(text[trimmedCueStart])) trimmedCueStart++;

        candidates.push({
            start: trimmedCueStart,
            end: parenEnd + 1,
            authorCue: rawCue,
            year: parsedInner.year,
            locator: parsedInner.locator,
            secondYear: parsedInner.secondYear,
        });

        cursor = parenEnd + 1;
    }

    return candidates;
}

function normalizeCitationKey(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\bet\s+al\.?/gi, 'et al')
        .replace(/\./g, '') // remove periods entirely
        .replace(/["“””'()\[\],:;/\u2013\u2014\u2015-]+/g, ' ')  // dashes, slash, hyphen → space
        .replace(/\s*&\s*/g, ' ')          // treat & as space (matches docxGenerator)
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase()
        .replace(/\b(?:y|e|and)\b/g, '')   // remove Spanish/English conjunctions (matches docxGenerator)
        .replace(/\s+/g, ' ')
        .trim();
}

function getCorporateCitationAliases(corporate: string): string[] {
    const aliases = new Set<string>();
    const cleanedCorporate = corporate.trim().replace(/\.$/, '');

    // Extract explicit bracketed [CCCE] or parenthetical (CEPAL) abbreviation
    const bracketedAbbrev = cleanedCorporate.match(/[\[(]([A-ZÁÉÍÓÚÜÑA-Z]{2,15})[\])]/)?.[1];
    if (bracketedAbbrev) {
        aliases.add(bracketedAbbrev);
    }

    const words = cleanedCorporate
        .split(/\s+/)
        .map(word => word.replace(/[^A-Za-zÁ-ÚÑá-úñ]/g, ''))
        .filter(Boolean);
    const significantWords = words.filter(word => !/^(de|del|la|las|los|y|e|and|of|the)$/i.test(word));

    aliases.add(cleanedCorporate);
    if (significantWords.length >= 2) {
        // Build acronym excluding words that are already the bracketed abbreviation
        const acronymWords = bracketedAbbrev
            ? significantWords.filter(word => word.toUpperCase() !== bracketedAbbrev.toUpperCase())
            : significantWords;
        if (acronymWords.length >= 2) {
            const letters = acronymWords.map(word => word[0].toUpperCase());
            aliases.add(letters.join(''));
            // Agregar prefijos del acrónimo para capturar variaciones (ej. CEPAL a partir de CEPALC)
            for (let i = 2; i < letters.length; i++) {
                aliases.add(letters.slice(0, i).join(''));
            }
        }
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
    return author.trim() ? [{ corporate: author.trim() }] : [];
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
        .forEach((block, blockIndex) => {
            if (block?.type !== 'Reference' || !block?.metadata?.author || !block?.metadata?.year) return;
            const ref: CitationReference = {
                author: String(block.metadata.author).trim(),
                year: String(block.metadata.year).trim(),
                blockIndex,
            };

            const normYear = ref.year.toLowerCase().replace(/[\s.]/g, '').replace(/-([a-z])$/, '$1');

            // Alt form: sf↔nd (e.g. 'sfa'→'nda', bare 'sf'→'nd')
            const altNormYear = normYear.startsWith('sf') ? normYear.replace(/^sf/, 'nd') : normYear.startsWith('nd') ? normYear.replace(/^nd/, 'sf') : null;
            // Base without letter suffix (e.g. 'sfa'→'sf', 'ndb'→'nd'); only strip suffix from no-date forms
            const baseNormYear = /^(sf|nd)[a-z]$/.test(normYear) ? normYear.slice(0, -1) : normYear;
            getReferenceCitationAliases(ref).forEach(alias => {
                const normalizedAlias = normalizeCitationKey(alias);
                if (!normalizedAlias) return;
                index.set(`${normalizedAlias}_${normYear}`, ref);
                if (altNormYear) index.set(`${normalizedAlias}_${altNormYear}`, ref);
                if (baseNormYear !== normYear) index.set(`${normalizedAlias}_${baseNormYear}`, ref);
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

function resolveReference(index: Map<string, CitationReference>, authorCue: string, year: string, secondYear?: string): CitationReference | null {
    const normYear = year.toLowerCase().replace(/[\s.]/g, '').replace(/-([a-z])$/, '$1');
    for (const candidate of getAuthorCueCandidates(authorCue)) {
        const withYear = index.get(`${candidate}_${normYear}`);
        if (withYear) return withYear;

        const withoutYear = index.get(candidate);
        if (withoutYear) return withoutYear;
    }

    // Fallback para citas multi-año (e.g. "CCCE (2024, 2025)"): intentar con el segundo año
    if (secondYear) {
        const normSecond = secondYear.toLowerCase().replace(/[\s.]+/g, '');
        for (const candidate of getAuthorCueCandidates(authorCue)) {
            const withSecond = index.get(`${candidate}_${normSecond}`);
            if (withSecond) return withSecond;
        }
    }

    return null;
}


function extractCorporateAcronym(corporate: string): string | null {
    return corporate.match(/\[([A-ZÁÉÍÓÚÜÑ]{2,15})\]/)?.[1] ?? null;
}

function corporateMentionKey(corporate: string): string {
    const acronym = extractCorporateAcronym(corporate);
    if (acronym) return acronym.toUpperCase();
    return normalizeCitationKey(corporate);
}

function isUppercaseAcronym(value: string): boolean {
    return /^[A-ZÁÉÍÓÚÜÑ]{2,10}$/.test(value.trim());
}

function formatParentheticalAuthor(ref: CitationReference, originalCue: string, seenCorporate?: Set<string>): string {
    // When author is a bare acronym and we have a fullName from the reference text, use it
    const effectiveAuthor = (ref.fullName && /^[A-ZÁÉÍÓÚÜÑ]{2,15}$/.test(ref.author.trim()))
        ? `${ref.fullName} [${ref.author.trim()}]`
        : ref.author;
    const _refForFormat = effectiveAuthor !== ref.author ? { ...ref, author: effectiveAuthor } : ref;
    const authors = splitAuthors(_refForFormat.author);
    if (authors.length === 0) return originalCue.trim();

    if (authors[0].corporate) {
        const corporate = authors[0].corporate.trim().replace(/\.$/, '');
        const acronym = extractCorporateAcronym(corporate);
        const mentionKey = corporateMentionKey(corporate);
        if (seenCorporate) {
            const isFirst = !seenCorporate.has(mentionKey);
            seenCorporate.add(mentionKey);
            if (acronym) {
                return isFirst
                    ? `${corporate.replace(/\s*\[.*?\]\s*/g, '').trim()} [${acronym}]`
                    : acronym;
            }
            return corporate.replace(/\s*\[.*?\]\s*/g, '').trim();
        }
        const bracketed = originalCue.match(/\[[^\]]+\]/)?.[0];
        const cueAcronym = originalCue.trim().split(/\s+/).at(-1) ?? '';
        if (bracketed) return `${corporate} ${bracketed}`.trim();
        if (isUppercaseAcronym(cueAcronym)) return cueAcronym;
        return corporate;
    }

    const surnames = authors.map(author => author.last).filter((surname): surname is string => Boolean(surname));
    if (surnames.length === 1) return surnames[0];
    if (surnames.length === 2) return `${surnames[0]} & ${surnames[1]}`;
    return `${surnames[0]} et al.`;
}

function _formatNarrativeAuthor(ref: CitationReference, originalCue: string, seenCorporate?: Set<string>): string {
    const effectiveAuthor = (ref.fullName && /^[A-ZÁÉÍÓÚÜÑ]{2,15}$/.test(ref.author.trim()))
        ? `${ref.fullName} [${ref.author.trim()}]`
        : ref.author;
    const _refForFormat = effectiveAuthor !== ref.author ? { ...ref, author: effectiveAuthor } : ref;
    // use _refForFormat below
    const prefixMatch = originalCue.match(/^(segun|según|de acuerdo con|according to)\s+(?:(la|el|los|las)\s+)?/i);
    const prefix = prefixMatch?.[0] ?? '';
    const authors = splitAuthors(_refForFormat.author);
    if (authors.length === 0) return originalCue.trim();

    if (authors[0].corporate) {
        const corporate = authors[0].corporate.trim().replace(/\.$/, '');
        const acronym = extractCorporateAcronym(corporate);
        const mentionKey = corporateMentionKey(corporate);
        const cueAcronym = originalCue.trim().split(/\s+/).at(-1) ?? '';
        if (seenCorporate) {
            const isFirst = !seenCorporate.has(mentionKey);
            seenCorporate.add(mentionKey);
            if (isUppercaseAcronym(cueAcronym)) {
                return `${prefix}${cueAcronym}`.replace(/\s+/g, ' ').trim();
            }
            if (acronym) {
                const base = isFirst
                    ? `${corporate.replace(/\s*\[.*?\]\s*/g, '').trim()} [${acronym}]`
                    : acronym;
                return `${prefix}${base}`.replace(/\s+/g, ' ').trim();
            }
            return `${prefix}${corporate.replace(/\s*\[.*?\]\s*/g, '').trim()}`.replace(/\s+/g, ' ').trim();
        }
        const bracketed = originalCue.match(/\[[^\]]+\]/)?.[0];
        const base = bracketed ? `${corporate} ${bracketed}`.trim() : isUppercaseAcronym(cueAcronym) ? cueAcronym : corporate;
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

function correctParentheticalCitations(text: string, index: Map<string, CitationReference>, seenCorporate?: Set<string>): { text: string; changes: number } {
    let changes = 0;
    const corrected = text.replace(PARENTHETICAL_CITATION_RE, (fullMatch, inner) => {
        const parts = String(inner).split(';').map((part: string) => part.trim()).filter(Boolean);
        let changedInMatch = false;

        const correctedParts = parts.map(part => {
            const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}[a-z]?)`, 'i'));
            if (!yearMatch) return part;

            const yearText = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            const locator = part.slice((yearMatch.index ?? 0) + yearText.length);
            const ref = resolveReference(index, authorCue, yearText);
            if (!ref) return part;

            const targetYear = ref.year || yearText;
            const correctedPart = `${formatParentheticalAuthor(ref, authorCue, seenCorporate)}, ${targetYear}${formatLocator(locator)}`;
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

function correctNarrativeCitations(text: string, index: Map<string, CitationReference>, seenCorporate?: Set<string>): { text: string; changes: number } {
    let changes = 0;
    let corrected = text;
    const candidates = findNarrativeCitationCandidates(text);

    for (let i = candidates.length - 1; i >= 0; i--) {
        const candidate = candidates[i];
        const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
        if (!ref) continue;

        const correctedMatch = `${_formatNarrativeAuthor(ref, candidate.authorCue, seenCorporate)} (${ref.year || candidate.year}${candidate.locator.trim()})`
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

function correctBlockText(text: string, index: Map<string, CitationReference>, seenCorporate?: Set<string>): { text: string; changes: number } {
    const parenthetical = correctParentheticalCitations(text, index, seenCorporate);
    const narrative = correctNarrativeCitations(parenthetical.text, index, seenCorporate);
    const normalizedText = narrative.text
        .replace(new RegExp(`,\\s*(${NO_DATE_PATTERN}|\\d{4}[a-z]?)`, 'gi'), ', $1')
        .replace(/;\s+/g, '; ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')');
    return { text: normalizedText, changes: parenthetical.changes + narrative.changes + (normalizedText !== narrative.text ? 1 : 0) };
}

function normalizeCitationWhitespace(text: string): string {
    return text
        .replace(new RegExp(`,\\s*(${NO_DATE_PATTERN}|\\d{4}[a-z]?)`, 'gi'), ', $1')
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
        const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
        if (!ref) continue;

        const convertedMatch = `(${formatParentheticalAuthor(ref, candidate.authorCue)}, ${ref.year || candidate.year}${formatLocator(candidate.locator)})`;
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
            const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}[a-z]?)`, 'i'));
            if (!yearMatch) continue;

            const yearText = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            // Paréntesis sin autor (ej. rangos de año "2022–2023") no son citas
            if (!authorCue) continue;

            total += 1;
            const ref = resolveReference(index, authorCue, yearText);

            if (ref) {
                matched += 1;
                continue;
            }

            issues.push({
                citationText: part,
                authorCue,
                year: yearText,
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

        const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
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
    const seenCorporate = new Set<string>();

    const updatedBlocks = blocks.map(block => {
        if (TEXT_BLOCK_TYPES.has(block?.type) && typeof block?.text === 'string') {
            const corrected = correctBlockText(block.text, index, seenCorporate);
            if (corrected.text === block.text) return block;
            modifiedBlocks += 1;
            modifiedCitations += corrected.changes;
            return { ...block, text: corrected.text };
        }

        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && typeof block?.metadata?.note === 'string') {
            const corrected = correctBlockText(block.metadata.note, index, seenCorporate);
            if (corrected.text === block.metadata.note) return block;
            modifiedBlocks += 1;
            modifiedCitations += corrected.changes;
            return { ...block, metadata: { ...block.metadata, note: corrected.text } };
        }

        return block;
    });

    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}

export function auditInTextCitations(blocks: any[]): CitationAuditResult {
    const index = buildReferenceIndex(blocks);
    const issues: CitationIssue[] = [];
    let totalCitations = 0;
    let matchedCitations = 0;

    function auditText(text: string, blockIndex: number, blockType: string) {
        const narrativeRanges = getNarrativeCitationRanges(text);
        const parenthetical = auditParentheticalCitations(text, index, blockIndex, blockType, narrativeRanges);
        const narrative = auditNarrativeCitations(text, index, blockIndex, blockType);
        issues.push(...parenthetical.issues, ...narrative.issues);
        totalCitations += parenthetical.total + narrative.total;
        matchedCitations += parenthetical.matched + narrative.matched;
    }

    blocks.forEach((block, blockIndex) => {
        if (TEXT_BLOCK_TYPES.has(block?.type) && typeof block?.text === 'string') {
            auditText(block.text, blockIndex, String(block.type));
        } else if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && typeof block?.metadata?.note === 'string') {
            auditText(block.metadata.note, blockIndex, String(block.type));
        }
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

    function enforceText(text: string): { text: string; changes: number } {
        const correctedParenthetical = correctParentheticalCitations(text, index);
        const enforced = enforceParentheticalCitations(correctedParenthetical.text, index);
        return { text: enforced.text, changes: correctedParenthetical.changes + enforced.changes };
    }

    const updatedBlocks = blocks.map(block => {
        if (TEXT_BLOCK_TYPES.has(block?.type) && typeof block?.text === 'string') {
            const result = enforceText(block.text);
            if (result.text === block.text) return block;
            modifiedBlocks += 1;
            modifiedCitations += result.changes;
            return { ...block, text: result.text };
        }

        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && typeof block?.metadata?.note === 'string') {
            const result = enforceText(block.metadata.note);
            if (result.text === block.metadata.note) return block;
            modifiedBlocks += 1;
            modifiedCitations += result.changes;
            return { ...block, metadata: { ...block.metadata, note: result.text } };
        }

        return block;
    });

    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}

export type UnusedReference = {
    blockIndex: number;
    author: string;
    year: string;
    referenceText: string;
};

export type UnusedReferencesResult = {
    unusedReferences: UnusedReference[];
    totalReferences: number;
};

/** Encuentra referencias en la bibliografia que NO son citadas en ningun bloque de texto.
 *  Usa el mismo motor de deteccion de citas que auditInTextCitations:
 *  PARENTHETICAL_CITATION_RE + findNarrativeCitationCandidates + resolveReference. */
export function findUnusedReferences(blocks: any[]): UnusedReferencesResult {
    const refBlocks = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block?.type === 'Reference' && block?.metadata?.author && block?.metadata?.year);

    if (refBlocks.length === 0) {
        return { unusedReferences: [], totalReferences: 0 };
    }

    // Build reference index (identical to the one used by audit/correction)
    const index = buildReferenceIndex(blocks);

    // Track which reference block indices are cited at least once
    const citedIndices = new Set<number>();

    // Process all text blocks using the same extraction as auditInTextCitations
    for (let bi = 0; bi < blocks.length; bi++) {
        const block = blocks[bi];

        const texts: string[] = [];
        if (TEXT_BLOCK_TYPES.has(block?.type) && typeof block?.text === 'string') texts.push(String(block.text));
        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && typeof block?.metadata?.note === 'string') texts.push(String(block.metadata.note));

        for (const sourceText of texts) {
            const narrativeRanges = getNarrativeCitationRanges(sourceText);

            // 1. Parenthetical citations (same extraction as auditParentheticalCitations)
            const regex = cloneRegex(PARENTHETICAL_CITATION_RE);
            let match: RegExpExecArray | null;
            while ((match = regex.exec(sourceText)) !== null) {
                const start = match.index;
                const end = start + match[0].length;
                if (narrativeRanges.some(r => start >= r.start && end <= r.end)) continue;

                const inner = match[1];
                const parts = String(inner).split(';').map((p: string) => p.trim()).filter(Boolean);

                for (const part of parts) {
                    const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}[a-z]?)`, 'i'));
                    if (!yearMatch) continue;

                    const yearText = yearMatch[1];
                    const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
                    if (!authorCue) continue;

                    const ref = resolveReference(index, authorCue, yearText);
                    if (ref && typeof ref.blockIndex === 'number') {
                        citedIndices.add(ref.blockIndex);
                    }
                }
            }

            // 2. Narrative citations (same extraction as auditNarrativeCitations)
            for (const candidate of findNarrativeCitationCandidates(sourceText)) {
                const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
                if (ref && typeof ref.blockIndex === 'number') {
                    citedIndices.add(ref.blockIndex);
                }
            }
        }
    }

    const unused: UnusedReference[] = [];
    for (const { block, index: blockIndex } of refBlocks) {
        if (!citedIndices.has(blockIndex)) {
            unused.push({
                blockIndex,
                author: String(block.metadata.author).trim(),
                year: String(block.metadata.year).trim(),
                referenceText: String(block.text ?? '').slice(0, 120),
            });
        }
    }

    return {
        unusedReferences: unused,
        totalReferences: refBlocks.length,
    };
}
