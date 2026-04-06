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
}

export interface Skill {
    metadata: SkillMetadata;
    body: string;
    path: string;
}

/** 
 * Carga de forma síncrona las skills desde src/skills.
 * Se mantiene síncrono para simplicidad en las API routes.
 */
export function loadSkills(): Skill[] {
    const skillsDir = path.join(process.cwd(), 'src', 'skills');
    if (!fs.existsSync(skillsDir)) return [];

    try {
        const files = fs.readdirSync(skillsDir);
        return files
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
}

/** Busca una skill por nombre o por rol */
export function findSkill(identifier: string): Skill | undefined {
    const skills = loadSkills();
    return skills.find(s => s.metadata.name === identifier || s.metadata.role === identifier);
}
