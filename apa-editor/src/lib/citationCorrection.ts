import { isReferenceSemanticBlock } from './semanticBlockType';

type CitationReference = {
    author: string;
    year: string;
    /** Full institutional name extracted from the reference block text (e.g. "Cámara Colombiana de Comercio Electrónico") */
    fullName?: string;
    /** Block index of the Reference block this entry came from. */
    blockIndex?: number;
};

type StructuredReferenceAuthor = {
    last?: string;
    first?: string;
    corporate?: string;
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
    reason?: string;
};

export type CitationAuditResult = {
    issues: CitationIssue[];
    totalCitations: number;
    matchedCitations: number;
    unmatchedCitations: number;
};

const TEXT_BLOCK_TYPES = new Set(['Paragraph', 'Abstract', 'BlockQuote', 'ListItem', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Title', 'Table', 'Figure']);
const METADATA_NOTE_BLOCK_TYPES = new Set(['Figure', 'Table', 'Paragraph']);
const NO_DATE_PATTERN = 's[./]?\\s*f\\.?(?:-[a-z])?|n[./]?\\s*d\\.?(?:-[a-z])?';
const REFERENCE_DATE_PAREN_RE = new RegExp(`\\(\\s*(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)(?:\\s*,[^)]*)?\\s*\\)`, 'i');
// Sync with docxGenerator: more robust patterns
const PARENTHETICAL_CITATION_RE = /\((["“”]?[A-ZÁ-ÚÑa-zá-úñ][^\d()]{0,140}(?:\([^()]*\)[^\d()]{0,60})*,\s*(?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}\s*[a-z]?)(?:[,;][^)]+)?)\)/g;
const CITATION_YEAR_RE = new RegExp(`^(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)(.*)$`, 'i');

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
    const multiYearMatch = trimmed.match(/^(\d{4}\s*[a-z]?),\s*(\d{4}\s*[a-z]?)(.*)$/i);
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

function trimNarrativeAuthorCue(rawCue: string): { cue: string; offset: number } {
    return { cue: rawCue, offset: rawCue.length - rawCue.trimStart().length };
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
        const rawCueWithSpacing = text.slice(cueStart, parenStart);
        const trimmedCue = trimNarrativeAuthorCue(rawCueWithSpacing);
        const authorCue = trimmedCue.cue.trim();
        const authorCueWords = authorCue.split(/\s+/).filter(Boolean);
        if (!authorCue || authorCueWords.length > 12) {
            cursor = parenEnd + 1;
            continue;
        }

        const hasUppercaseToken = authorCueWords.some(word => /[A-ZÁÉÍÓÚÜÑ]/.test(word));
        if (!hasUppercaseToken) {
            cursor = parenEnd + 1;
            continue;
        }

        let trimmedCueStart = cueStart + trimmedCue.offset;
        while (trimmedCueStart < parenStart && /\s/.test(text[trimmedCueStart])) trimmedCueStart++;

        candidates.push({
            start: trimmedCueStart,
            end: parenEnd + 1,
            authorCue,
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
    const mixedCaseBracketedAbbrev = cleanedCorporate.match(/[\[(]([A-Za-z\u00C0-\u024F]{2,15})[\])]/)?.[1];
    if (mixedCaseBracketedAbbrev) {
        aliases.add(mixedCaseBracketedAbbrev);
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

    if (significantWords.length >= 2 && significantWords[0].length >= 3) {
        aliases.add(
            `${significantWords[0].slice(0, 3)}${significantWords.slice(1).map(word => word[0].toUpperCase()).join('')}`
        );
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

    const commaParts = normalized.split(',').map(part => part.trim()).filter(Boolean);
    const matches: Array<{ last?: string; first?: string }> = [];
    for (let index = 0; index < commaParts.length - 1; index += 2) {
        const last = commaParts[index];
        const first = commaParts[index + 1];
        if (!last || !/^([A-Z]\.\s*)+$/i.test(first)) {
            matches.length = 0;
            break;
        }
        matches.push({ last, first });
    }

    if (matches.length > 0) return matches;
    return author.trim() ? [{ corporate: author.trim() }] : [];
}

function formatStructuredAuthors(authors: StructuredReferenceAuthor[]): string {
    return authors
        .map(author => {
            const corporate = typeof author?.corporate === 'string' ? author.corporate.trim() : '';
            if (corporate) return corporate;

            const last = typeof author?.last === 'string' ? author.last.trim() : '';
            const first = typeof author?.first === 'string' ? author.first.trim() : '';
            if (!last) return '';
            return first ? `${last}, ${first}` : last;
        })
        .filter(Boolean)
        .join(', ');
}

function extractReferenceYearFromText(text: string): string {
    const match = text.match(REFERENCE_DATE_PAREN_RE);
    return match?.[1]?.trim() ?? '';
}

function extractReferenceAuthorFromText(text: string): string {
    const cleanText = text.trim().replace(/^\s*\[.*?\]\s*/, '');
    const yearMatch = cleanText.match(REFERENCE_DATE_PAREN_RE);
    const rawAuthor = yearMatch && yearMatch.index !== undefined && yearMatch.index > 0
        ? cleanText.slice(0, yearMatch.index).trim()
        : cleanText.split(/\s+/).slice(0, 7).join(' ');
    return rawAuthor.replace(/[.,:;]$/, '').trim();
}

function getReferenceAuthorAndYear(block: any): { author: string; year: string } {
    const metadata = block?.metadata ?? {};
    const text = typeof block?.text === 'string' ? block.text.trim() : '';
    const structuredAuthors = Array.isArray(metadata.authors)
        ? formatStructuredAuthors(metadata.authors as StructuredReferenceAuthor[])
        : '';

    return {
        author: String(metadata.author || structuredAuthors || extractReferenceAuthorFromText(text)).trim(),
        year: String(metadata.year || extractReferenceYearFromText(text)).trim(),
    };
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
        // Also register "et al." alias for 2-author references as a fallback (sync with docxGenerator)
        aliases.add(`${surnames[0]} et al.`);
    }
    if (surnames.length >= 3) aliases.add(`${surnames[0]} et al.`);

    return [...aliases];
}

function buildReferenceIndex(blocks: any[]): Map<string, CitationReference> {
    const index = new Map<string, CitationReference>();
    const ambiguousAuthorAliases = new Set<string>();

    // The author-only key is only safe when it identifies one reference. If
    // several works share the same author, an unsuffixed citation must not be
    // resolved to whichever reference happened to be indexed last.
    const setUniqueAuthorAlias = (alias: string, ref: CitationReference): void => {
        if (ambiguousAuthorAliases.has(alias)) return;
        const existing = index.get(alias);
        if (!existing) {
            index.set(alias, ref);
            return;
        }
        if (existing.blockIndex !== ref.blockIndex) {
            index.delete(alias);
            ambiguousAuthorAliases.add(alias);
        }
    };

    blocks
        .forEach((block, blockIndex) => {
            if (!isReferenceSemanticBlock(block)) return;
            
            const referenceIdentity = getReferenceAuthorAndYear(block);
            let author = referenceIdentity.author;
            const year = referenceIdentity.year;
            
            // Fallback: si no hay autor en metadatos, usar el inicio del texto (Título como autor en APA 7)
            if (!author && typeof block.text === 'string' && block.text.trim()) {
                // Tomar hasta que encuentre el primer paréntesis de año o las primeras 5-7 palabras
                const cleanText = block.text.trim().replace(/^\s*\[.*?\]\s*/, '');
                const yearPos = cleanText.search(/\(\d{4}\s*[a-z]?\)/);
                const rawTitle = yearPos > 5 ? cleanText.slice(0, yearPos).trim() : cleanText.split(/\s+/).slice(0, 6).join(' ');
                author = rawTitle.replace(/[.,:;]$/, '');
            }

            if (!author || !year) return;

            const ref: CitationReference = {
                author,
                year,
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
                setUniqueAuthorAlias(normalizedAlias, ref);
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



    if (words.length > 0) {
        candidates.add(words[0]);
        candidates.add(`${words[0]} et al`);
    }

    return [...candidates].filter(Boolean);
}

function resolveReference(index: Map<string, CitationReference>, authorCue: string, year: string, secondYear?: string): CitationReference | null {
    const normYear = year.toLowerCase().replace(/[\s.]/g, '').replace(/-([a-z])$/, '$1');
    const authorCandidates = getAuthorCueCandidates(authorCue);

    for (const candidate of authorCandidates) {
        const withYear = index.get(`${candidate}_${normYear}`);
        if (withYear) return withYear;

        const withoutYear = index.get(candidate);
        if (withoutYear) return withoutYear;
    }

    // Fallback para citas multi-año (e.g. "CCCE (2024, 2025)"): intentar con el segundo año
    if (secondYear) {
        const normSecond = secondYear.toLowerCase().replace(/[\s.]+/g, '');
        for (const candidate of authorCandidates) {
            const withSecond = index.get(`${candidate}_${normSecond}`);
            if (withSecond) return withSecond;
        }
    }

    // Sync with docxGenerator: Prefix-match fallback for corporate/institutional names
    const normalizedCue = normalizeCitationKey(authorCue);
    if (normalizedCue.length >= 4) {
        const cueVariants = [normalizedCue];
        if (/\bet\s+al\b/.test(normalizedCue)) {
            const bare = normalizedCue.replace(/\s+et\s+al\s*$/, '').trim();
            if (bare.length >= 3) cueVariants.push(bare);
        }
        const yearSuffix = normYear ? `_${normYear}` : '';
        for (const cueVar of cueVariants) {
            for (const [key, ref] of index.entries()) {
                if (yearSuffix && !key.endsWith(yearSuffix)) continue;
                const keyName = yearSuffix ? key.slice(0, -yearSuffix.length) : key;
                if (keyName.startsWith(cueVar + ' ') || cueVar.startsWith(keyName + ' ')) {
                    return ref;
                }
            }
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
        const bracketed = originalCue.match(/\[[^\]]+\]/)?.[0];
        if (seenCorporate) {
            const isFirst = !seenCorporate.has(mentionKey);
            seenCorporate.add(mentionKey);
            if (bracketed && !acronym) return `${corporate} ${bracketed}`.trim();
            if (acronym) {
                return isFirst
                    ? `${corporate.replace(/\s*\[.*?\]\s*/g, '').trim()} [${acronym}]`
                    : acronym;
            }
            return corporate.replace(/\s*\[.*?\]\s*/g, '').trim();
        }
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

function isPersonalAuthorCitationStyleCompliant(ref: CitationReference, authorCue: string): boolean {
    const authors = splitAuthors(ref.author);
    if (authors.length === 0 || authors[0].corporate) return true;

    const normalizedCue = normalizeCitationKey(authorCue);
    const surnames = authors
        .map(author => author.last?.trim())
        .filter((surname): surname is string => Boolean(surname));
    if (surnames.length === 0) return true;

    if (surnames.length === 1) {
        return normalizedCue === normalizeCitationKey(surnames[0]);
    }

    if (surnames.length === 2) {
        const expected = new Set([
            normalizeCitationKey(`${surnames[0]} & ${surnames[1]}`),
            normalizeCitationKey(`${surnames[0]} and ${surnames[1]}`),
            normalizeCitationKey(`${surnames[0]} y ${surnames[1]}`),
        ]);
        return expected.has(normalizedCue);
    }

    return normalizedCue === normalizeCitationKey(`${surnames[0]} et al.`);
}

function getCitationStyleIssueReason(ref: CitationReference, authorCue: string): string | null {
    if (isPersonalAuthorCitationStyleCompliant(ref, authorCue)) return null;

    const authors = splitAuthors(ref.author);
    const surnames = authors
        .map(author => author.last?.trim())
        .filter((surname): surname is string => Boolean(surname));

    if (surnames.length === 2 && /\bet\s+al\.?/i.test(authorCue)) {
        return 'APA 7 no usa "et al." para obras de dos autores en citas intratextuales; deben aparecer ambos autores.';
    }
    if (surnames.length >= 3 && !/\bet\s+al\.?/i.test(authorCue)) {
        return 'APA 7 usa el primer autor seguido de "et al." para obras de tres o más autores en citas intratextuales.';
    }
    return 'La forma de autores de la cita intratextual no coincide con la regla APA 7 para el número de autores de la referencia.';
}

function cleanString(str: string): string {
    return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function extractLeadIn(originalCue: string, ref: CitationReference): { leadIn: string; cleanCue: string } {
    const cleanCue = cleanString(originalCue);
    const aliases = getReferenceCitationAliases(ref);
    const authors = splitAuthors(ref.author);
    if (authors.length > 0) {
        const first = authors[0].last || authors[0].corporate;
        if (first) {
            aliases.push(first);
            if (authors[0].corporate) {
                const firstWord = authors[0].corporate.split(/\s+/)[0];
                if (firstWord && firstWord.length > 2) {
                    aliases.push(firstWord);
                }
            }
        }
    }
    aliases.push(ref.author);

    const sortedAliases = Array.from(new Set(aliases))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

    for (const alias of sortedAliases) {
        const cleanAlias = cleanString(alias);
        const index = cleanCue.indexOf(cleanAlias);
        if (index !== -1) {
            return {
                leadIn: originalCue.slice(0, index),
                cleanCue: originalCue.slice(index)
            };
        }
    }

    return { leadIn: '', cleanCue: originalCue };
}

function _formatNarrativeAuthor(ref: CitationReference, originalCue: string, seenCorporate?: Set<string>): string {
    const effectiveAuthor = (ref.fullName && /^[A-ZÁÉÍÓÚÜÑ]{2,15}$/.test(ref.author.trim()))
        ? `${ref.fullName} [${ref.author.trim()}]`
        : ref.author;
    const _refForFormat = effectiveAuthor !== ref.author ? { ...ref, author: effectiveAuthor } : ref;
    
    const { leadIn: prefix, cleanCue: cleanAuthorCue } = extractLeadIn(originalCue, ref);
    const authors = splitAuthors(_refForFormat.author);
    if (authors.length === 0) return originalCue.trim();

    if (authors[0].corporate) {
        const corporate = authors[0].corporate.trim().replace(/\.$/, '');
        const acronym = extractCorporateAcronym(corporate);
        const mentionKey = corporateMentionKey(corporate);
        const cueAcronym = cleanAuthorCue.trim().split(/\s+/).at(-1) ?? '';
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
        const bracketed = cleanAuthorCue.match(/\[[^\]]+\]/)?.[0];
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

function getCitationPartSortKey(part: string, ref: CitationReference | null, authorCue: string, yearText: string): string {
    const author = ref?.author || authorCue;
    const year = ref?.year || yearText;
    return `${normalizeCitationKey(author)}|${year.toLowerCase()}|${normalizeCitationKey(part)}`;
}

function isCitationPartOrderCompliant(parts: Array<{ part: string; sortKey: string }>): boolean {
    if (parts.length < 2) return true;
    const sorted = [...parts].sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'es', { sensitivity: 'base' }));
    return parts.every((item, index) => item.part === sorted[index].part);
}

function correctParentheticalCitations(text: string, index: Map<string, CitationReference>, seenCorporate?: Set<string>): { text: string; changes: number } {
    let changes = 0;
    const corrected = text.replace(PARENTHETICAL_CITATION_RE, (fullMatch, inner) => {
        const parts = String(inner).split(';').map((part: string) => part.trim()).filter(Boolean);
        let changedInMatch = false;

        const sortableParts: Array<{ part: string; sortKey: string; originalIndex: number; resolved: boolean }> = [];
        const correctedParts = parts.map((part, originalIndex) => {
            const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)`, 'i'));
            if (!yearMatch) {
                sortableParts.push({ part, sortKey: normalizeCitationKey(part), originalIndex, resolved: false });
                return part;
            }

            const yearText = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            const locator = part.slice((yearMatch.index ?? 0) + yearText.length);
            const ref = resolveReference(index, authorCue, yearText);
            if (!ref) {
                sortableParts.push({ part, sortKey: getCitationPartSortKey(part, null, authorCue, yearText), originalIndex, resolved: false });
                return part;
            }

            const targetYear = ref.year || yearText;
            const { leadIn, cleanCue } = extractLeadIn(authorCue, ref);
            const correctedPart = `${leadIn}${formatParentheticalAuthor(ref, cleanCue, seenCorporate)}, ${targetYear}${formatLocator(locator)}`;
            if (correctedPart !== part) changedInMatch = true;
            sortableParts.push({ part: correctedPart, sortKey: getCitationPartSortKey(correctedPart, ref, authorCue, yearText), originalIndex, resolved: true });
            return correctedPart;
        });

        const canSortParts = sortableParts.length === correctedParts.length && sortableParts.every(item => item.resolved);
        const orderedParts = canSortParts
            ? [...sortableParts]
                .sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'es', { sensitivity: 'base' }) || a.originalIndex - b.originalIndex)
                .map(item => item.part)
            : correctedParts;
        if (orderedParts.join('; ') !== correctedParts.join('; ')) changedInMatch = true;

        const joined = `(${orderedParts.join('; ')})`;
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
        .replace(new RegExp(`,\\s*(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)`, 'gi'), ', $1')
        .replace(/;\s+/g, '; ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')');
    return { text: normalizedText, changes: parenthetical.changes + narrative.changes + (normalizedText !== narrative.text ? 1 : 0) };
}

function normalizeCitationWhitespace(text: string): string {
    return text
        .replace(new RegExp(`,\\s*(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)`, 'gi'), ', $1')
        .replace(/;\s+/g, '; ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s+,/g, ',');
}

function enforceParentheticalCitations(text: string, index: Map<string, CitationReference>, isNoteOrCaption = false): { text: string; changes: number } {
    let changes = 0;
    let converted = text;
    const candidates = findNarrativeCitationCandidates(text);

    for (let i = candidates.length - 1; i >= 0; i--) {
        const candidate = candidates[i];
        const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
        if (!ref) continue;

        const { leadIn, cleanCue } = extractLeadIn(candidate.authorCue, ref);
        const effectiveLeadIn = isNoteOrCaption ? leadIn : '';
        const convertedMatch = `${effectiveLeadIn}(${formatParentheticalAuthor(ref, cleanCue)}, ${ref.year || candidate.year}${formatLocator(candidate.locator)})`;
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
        const orderParts: Array<{ part: string; sortKey: string; resolved: boolean }> = [];

        for (const part of parts) {
            const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)`, 'i'));
            if (!yearMatch) continue;

            const yearText = yearMatch[1];
            const authorCue = part.slice(0, yearMatch.index).replace(/,\s*$/, '').trim();
            // Paréntesis sin autor (ej. rangos de año "2022–2023") no son citas
            if (!authorCue) continue;

            total += 1;
            const ref = resolveReference(index, authorCue, yearText);
            orderParts.push({ part, sortKey: getCitationPartSortKey(part, ref, authorCue, yearText), resolved: Boolean(ref) });

            if (ref) {
                matched += 1;
                const styleReason = getCitationStyleIssueReason(ref, authorCue);
                if (styleReason) {
                    issues.push({
                        citationText: part,
                        authorCue,
                        year: yearText,
                        blockIndex,
                        blockType,
                        reason: styleReason,
                    });
                }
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

        const canAuditOrder = orderParts.length === parts.length && orderParts.every(item => item.resolved);
        if (canAuditOrder && !isCitationPartOrderCompliant(orderParts)) {
            issues.push({
                citationText: fullMatch,
                authorCue: '',
                year: '',
                blockIndex,
                blockType,
                reason: 'APA 7 ordena las citas múltiples dentro de un mismo paréntesis alfabéticamente por autor.',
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
            const styleReason = getCitationStyleIssueReason(ref, candidate.authorCue);
            if (styleReason) {
                issues.push({
                    citationText: text.slice(candidate.start, candidate.end),
                    authorCue: candidate.authorCue.trim(),
                    year: candidate.year.trim(),
                    blockIndex,
                    blockType,
                    reason: styleReason,
                });
            }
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
        let currentText = typeof block?.text === 'string' ? block.text : '';
        let currentNote = typeof block?.metadata?.note === 'string' ? block.metadata.note : '';
        let hasChanges = false;

        if (TEXT_BLOCK_TYPES.has(block?.type) && currentText) {
            const corrected = correctBlockText(currentText, index, seenCorporate);
            if (corrected.text !== currentText) {
                currentText = corrected.text;
                modifiedCitations += corrected.changes;
                hasChanges = true;
            }
        }

        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && currentNote) {
            const corrected = correctBlockText(currentNote, index, seenCorporate);
            if (corrected.text !== currentNote) {
                currentNote = corrected.text;
                modifiedCitations += corrected.changes;
                hasChanges = true;
            }
        }

        if (hasChanges) {
            modifiedBlocks += 1;
            return {
                ...block,
                text: currentText,
                metadata: { ...block?.metadata, note: currentNote }
            };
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

    function enforceText(text: string, isNoteOrCaption = false): { text: string; changes: number } {
        const correctedParenthetical = correctParentheticalCitations(text, index);
        const enforced = enforceParentheticalCitations(correctedParenthetical.text, index, isNoteOrCaption);
        return { text: enforced.text, changes: correctedParenthetical.changes + enforced.changes };
    }

    const updatedBlocks = blocks.map(block => {
        let currentText = typeof block?.text === 'string' ? block.text : '';
        let currentNote = typeof block?.metadata?.note === 'string' ? block.metadata.note : '';
        let hasChanges = false;

        if (TEXT_BLOCK_TYPES.has(block?.type) && currentText) {
            const isNoteOrCaption = block.type === 'Table' || block.type === 'Figure' || block.type === 'Caption';
            const result = enforceText(currentText, isNoteOrCaption);
            if (result.text !== currentText) {
                currentText = result.text;
                modifiedCitations += result.changes;
                hasChanges = true;
            }
        }

        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && currentNote) {
            const result = enforceText(currentNote, true); // metadata notes are always note/caption context
            if (result.text !== currentNote) {
                currentNote = result.text;
                modifiedCitations += result.changes;
                hasChanges = true;
            }
        }

        if (!hasChanges) return block;
        modifiedBlocks += 1;
        return {
            ...block,
            text: currentText,
            metadata: { ...block?.metadata, note: currentNote },
        };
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
        .filter(({ block }) => isReferenceSemanticBlock(block));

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
            if (!sourceText.trim()) continue;
            
            const narrativeRanges = getNarrativeCitationRanges(sourceText);

            // 1. Parenthetical citations
            const regex = cloneRegex(PARENTHETICAL_CITATION_RE);
            let match: RegExpExecArray | null;
            while ((match = regex.exec(sourceText)) !== null) {
                const start = match.index;
                const end = start + match[0].length;
                if (narrativeRanges.some(r => start >= r.start && end <= r.end)) continue;

                const inner = match[1];
                const parts = String(inner).split(';').map((p: string) => p.trim()).filter(Boolean);

                for (const part of parts) {
                    const yearMatch = part.match(new RegExp(`(${NO_DATE_PATTERN}|\\d{4}\\s*[a-z]?)`, 'i'));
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

            // 2. Narrative citations
            for (const candidate of findNarrativeCitationCandidates(sourceText)) {
                const ref = resolveReference(index, candidate.authorCue, candidate.year, candidate.secondYear);
                if (ref && typeof ref.blockIndex === 'number') {
                    citedIndices.add(ref.blockIndex);
                }
            }

            // 3. Fallback: Búsqueda de mención directa (para casos donde falta el paréntesis o el formato es libre)
            // Solo si la referencia aún no ha sido marcada como citada
            const normalizedSourceText = normalizeCitationKey(sourceText);
            for (const [key, ref] of index.entries()) {
                if (citedIndices.has(ref.blockIndex as number)) continue;
                // Si el alias de la referencia aparece cerca de su año en el texto (sin necesariamente paréntesis APA)
                const authorKey = key.split('_')[0];
                if (authorKey.length > 5 && normalizedSourceText.includes(authorKey)) {
                    const normYear = ref.year.toLowerCase().replace(/[\s.]/g, '');
                    const authorIdx = normalizedSourceText.indexOf(authorKey);
                    const context = normalizedSourceText.slice(Math.max(0, authorIdx - 20), authorIdx + authorKey.length + 20);
                    const yearVariants = normYear === 'sf'
                        ? ['sf', 's f', 'nd', 'n d']
                        : normYear === 'nd'
                            ? ['nd', 'n d', 'sf', 's f']
                            : [normYear];
                    if (yearVariants.some(yearVariant => context.includes(yearVariant))) {
                        citedIndices.add(ref.blockIndex as number);
                    }
                }
            }
        }
    }

    const unused: UnusedReference[] = [];
    for (const { block, index: blockIndex } of refBlocks) {
        if (!citedIndices.has(blockIndex)) {
            const { author, year } = getReferenceAuthorAndYear(block);
            unused.push({
                blockIndex,
                author: author || 'Sin autor',
                year: year || 's.f.',
                referenceText: String(block.text ?? '').slice(0, 120),
            });
        }
    }

    return {
        unusedReferences: unused,
        totalReferences: refBlocks.length,
    };
}
