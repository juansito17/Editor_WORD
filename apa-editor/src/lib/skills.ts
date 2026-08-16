import fs from 'fs';
import path from 'path';
import { error } from './logger';

export interface SkillMetadata {
    name: string;
    role?: string;
    system?: string;
    description: string;
    /** Keywords que disparan esta skill en el router automático */
    triggers?: string[];
    /** Sugerencia de número máximo de loops del agente para esta skill */
    maxLoops?: number;
    /**
     * Hints para el planner sobre cuándo usar/preferir esta skill.
     * Inspirado en el sistema de per-tool prompts de Claude Code.
     * Ej: "Usar cuando el usuario pide formato de citas, no cuando pide editar texto"
     */
    plannerHints?: string;
}

export interface Skill {
    metadata: SkillMetadata;
    body: string;
    path: string;
}

/** Cache de módulo para evitar lecturas repetidas de disco en cada ronda del planner */
let skillsCache: Skill[] | null = null;

/** Invalida el cache de skills (útil si los archivos .md cambian en desarrollo) */
export function invalidateSkillsCache(): void {
    skillsCache = null;
}

/**
 * Carga de forma síncrona las skills desde src/skills.
 * Usa un cache de módulo para evitar I/O repetido en requests multi-ronda.
 */
export function loadSkills(): Skill[] {
    if (skillsCache !== null) return skillsCache;

    const skillsDir = path.join(process.cwd(), 'src', 'skills');
    if (!fs.existsSync(skillsDir)) return [];

    let result: Skill[] = [];
    try {
        const files = fs.readdirSync(skillsDir);
        result = files
            .filter((f: string) => f.endsWith('.md'))
            .map((f: string) => {
                const fullPath = path.join(skillsDir, f);
                const content = fs.readFileSync(fullPath, 'utf8');

                // Simple frontmatter parser (manual)
                const parts = content.split('---');
                if (parts.length >= 3) {
                    const yamlRaw = parts[1].trim();
                    const body = parts.slice(2).join('---').trim();

                    const nameMatch = yamlRaw.match(/name:\s*(.+)/);
                    const roleMatch = yamlRaw.match(/role:\s*(.+)/);
                    const systemMatch = yamlRaw.match(/system:\s*(.+)/);
                    const descMatch = yamlRaw.match(/description:\s*(.+)/);
                    const triggersMatch = yamlRaw.match(/triggers:\s*\[([^\]]*)\]/);
                    const maxLoopsMatch = yamlRaw.match(/maxLoops:\s*(\d+)/);
                    // planner_hints: extrae el valor de la línea (una sola línea, puede tener comillas)
                    const plannerHintsMatch = yamlRaw.match(/planner_hints:\s*["']?([^\n"']+?)["']?\s*(?:\n|$)/);

                    if (nameMatch && descMatch) {
                        const rawTriggers = triggersMatch
                            ? triggersMatch[1].split(',').map(t => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
                            : undefined;

                        const skill: Skill = {
                            metadata: {
                                name: nameMatch[1].trim(),
                                role: roleMatch ? roleMatch[1].trim() : undefined,
                                system: systemMatch ? systemMatch[1].trim() : undefined,
                                description: descMatch[1].trim(),
                                triggers: rawTriggers,
                                maxLoops: maxLoopsMatch ? parseInt(maxLoopsMatch[1], 10) : undefined,
                                plannerHints: plannerHintsMatch ? plannerHintsMatch[1].trim().replace(/\s+/g, ' ') : undefined,
                            },
                            body,
                            path: fullPath
                        };
                        return skill;
                    }
                }
                return null;
            })
            .filter((s: Skill | null): s is Skill => s !== null);
    } catch (e) {
        error('Error al cargar skills:', e);
        return [];
    }

    skillsCache = result;
    return skillsCache;
}

/** Busca una skill por nombre o por rol */
export function findSkill(identifier: string): Skill | undefined {
    const skills = loadSkills();
    return skills.find(s => s.metadata.name === identifier || s.metadata.role === identifier);
}

/**
 * Auto-selecciona el skill más relevante para un mensaje basándose en sus triggers.
 * Se usa como fallback cuando el planner no elige ningún skill_* tool explícitamente.
 * Inspirado en el sistema de searchHint per-tool de Claude Code.
 *
 * @param message Mensaje del usuario (en minúsculas internamente)
 * @param skills Lista de skills cargados
 * @returns El skill más relevante, o undefined si ninguno hace match
 */
export function selectSkillByTriggers(message: string, skills: Skill[]): Skill | undefined {
    const msgLower = message.toLowerCase();
    let bestSkill: Skill | undefined;
    let bestScore = 0;
    let bestSpecificity = 0;

    for (const skill of skills) {
        const triggers = skill.metadata.triggers;
        if (!triggers || triggers.length === 0) continue;
        // Evitar el skill main_editor como fallback (es el default)
        if (skill.metadata.role === 'main_editor') continue;

        let score = 0;
        let specificity = 0;
        for (const trigger of triggers) {
            const normalizedTrigger = trigger.trim().toLowerCase();
            if (normalizedTrigger && msgLower.includes(normalizedTrigger)) {
                score++;
                // When two skills match the same number of triggers, prefer
                // the one that matched the more specific phrase. This keeps a
                // request such as "IEEE 830" from being routed to the generic
                // IEEE citation-style skill merely because it is loaded first.
                specificity += normalizedTrigger.length;
            }
        }
        if (score > bestScore || (score === bestScore && specificity > bestSpecificity)) {
            bestScore = score;
            bestSpecificity = specificity;
            bestSkill = skill;
        }
    }

    return bestScore > 0 ? bestSkill : undefined;
}

/**
 * Genera una guía compacta de routing para el planner basada en los plannerHints de cada skill.
 * Inspirado en el sistema de per-tool prompt files de Claude Code.
 *
 * Solo incluye skills que tienen plannerHints definidos.
 * Se inyecta en buildPlanningPrompt para ayudar al planner a elegir el skill correcto.
 */
export function buildSkillRoutingGuide(skills: Skill[]): string {
    const withHints = skills.filter(s => s.metadata.plannerHints);
    if (withHints.length === 0) return '';

    const lines = withHints.map(s =>
        `  • ${s.metadata.name}: ${s.metadata.plannerHints}`
    );
    return `GUÍA DE ROUTING DE SKILLS (cuándo preferir cada skill sobre el editor base):\n${lines.join('\n')}`;
}
