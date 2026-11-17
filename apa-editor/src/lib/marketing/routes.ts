/**
 * Where the commercial edition serves its landing page and its editor (next.config.ts
 * `rewrites`): `/` shows the landing page, whose page is src/app/(marketing)/inicio, and
 * `/editor` shows the editor, whose page is src/app/page.tsx (the personal edition's `/`).
 *
 * `beforeFiles` rewrites run once, after the proxy and before the pages are matched; a rewrite
 * whose destination is a page ends the matching, so /editor → / does not continue to /inicio.
 * (Rewriting in the proxy instead loops: Next runs the proxy again on the rewritten path.)
 * /inicio stays reachable; its canonical URL is / and robots.txt excludes it.
 *
 * Plain module without imports: next.config.ts loads it before the app is compiled.
 */
export function commercialRewrites(edition = process.env.NEXT_PUBLIC_APA_EDITOR_EDITION) {
    const beforeFiles = edition?.trim().toLowerCase() === 'commercial'
        ? [{ source: '/', destination: '/inicio' }, { source: '/editor', destination: '/' }]
        : [];
    return { beforeFiles, afterFiles: [], fallback: [] };
}
