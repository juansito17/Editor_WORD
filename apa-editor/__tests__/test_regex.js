const text = "En el sector minero, la política de licencias exprés ilustra el fenómeno de la captura regulatoria: el Estado redujo los controles en beneficio de los intereses empresariales, transfiriendo los costos ambientales y sociales al conjunto de la comunidad. La Comisión Económica para América Latina y el Caribe [CEPAL] (1957) ha documentado que en economías con alta dependencia de recursos naturales, la ausencia de marcos regulatorios robustos tiende a generar ciclos de auge y crisis que profundizan la desigualdad territorial. El caso de Del Carmen es un ejemplo paradigmático de esta dinámica: el ingreso generado por la minería no se canalizó hacia bienes públicos, lo que privó a la región de las condiciones necesarias para una transición productiva ordenada.";

console.log("Testing text length:", text.length);

// 1. Test docxGenerator BRACKET_NARR_RE
const BRACKET_NARR_RE = /([A-ZÁ-ÚÑa-zá-úñ][^[\]().]{2,120}\[[A-ZÁÉÍÓÚÜÑA-Z]{1,15}\])\s+(\((?:[sS][./]?[fF]\.?(?:-[a-z])?|[nN][./]?[dD]\.?(?:-[a-z])?|\d{4}[a-z]?)(?:,\s*(?:\d{4}[a-z]?|p{1,2}\.\s*\d[\d\u2013-]*))?\))/g;

console.log("--- docxGenerator BRACKET_NARR_RE ---");
let m;
while ((m = BRACKET_NARR_RE.exec(text)) !== null) {
    console.log("MATCH found!");
    console.log("Full context:", m[0]);
    console.log("Author:", m[1]);
    console.log("Year block:", m[2]);
}

// 2. Test citationCorrection findNarrativeCitationCandidates logic
function isNarrativeBoundaryChar(char) {
    return char === '\n' || char === '.' || char === '!' || char === '?' || char === ';' || char === ':' || char === '(' || char === ')';
}

function findNarrativeAuthorCueStart(text, parenStart) {
    let cursor = parenStart - 1;
    while (cursor >= 0 && /\s/.test(text[cursor])) cursor--;
    if (cursor < 0) return parenStart;

    while (cursor >= 0 && !isNarrativeBoundaryChar(text[cursor])) cursor--;
    return cursor + 1;
}

console.log("\n--- citationCorrection findNarrativeCitationCandidates ---");
const parenStart = text.indexOf('(1957)');
if (parenStart !== -1) {
    const cueStart = findNarrativeAuthorCueStart(text, parenStart);
    const rawCue = text.slice(cueStart, parenStart).trim();
    console.log("Paren found at:", parenStart);
    console.log("Cue start:", cueStart);
    console.log("Raw Cue:", `"${rawCue}"`);
    
    // The issue in citationCorrection might be the cue length limit:
    const cueWords = rawCue.split(/\s+/).filter(Boolean);
    console.log("Cue words count:", cueWords.length);
    if (cueWords.length > 10) {
        console.log("FAILED citationCorrection: cueWords.length > 10 (" + cueWords.length + ")");
    }
}
