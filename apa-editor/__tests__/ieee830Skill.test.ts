import { describe, expect, it } from 'vitest';
import { findSkill, loadSkills, selectSkillByTriggers } from '../src/lib/skills';
import { buildTaskInstructions } from '../src/lib/prompts';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';

describe('IEEE 830 SRS skill', () => {
  it('carga una skill separada del estilo bibliografico IEEE', () => {
    const skill = findSkill('Especialista_IEEE830');
    expect(skill?.metadata.role).toBe('ieee_830_requirements_specialist');
    expect(skill?.body).toContain('Introducción');
    expect(skill?.body).toContain('Al evaluar un requisito');
    expect(skill?.body).toContain('no plantilla obligatoria');
    expect(skill?.body).toContain('No añadas, elimines, muevas ni renombres secciones');
  });

  it('enruta solicitudes IEEE 830 y no las confunde con citacion IEEE', () => {
    const skills = loadSkills();
    expect(selectSkillByTriggers('Audita mi especificacion de requisitos IEEE 830', skills)?.metadata.name)
      .toBe('Especialista_IEEE830');
    expect(selectSkillByTriggers('IEEE 830', skills)?.metadata.name)
      .toBe('Especialista_IEEE830');
    expect(selectSkillByTriggers('IEEE–830', skills)?.metadata.name)
      .toBe('Especialista_IEEE830');
    expect(selectSkillByTriggers('corrige las citas numericas IEEE', skills)?.metadata.name)
      .toBe('Especialista_IEEE');
  });

  it('keeps SRS structure independent from the active bibliography style', () => {
    const apaPrompt = buildTaskInstructions('Especialista_IEEE830' as any, null, 'full', 'apa7');
    const ieeePrompt = buildTaskInstructions('Especialista_IEEE830' as any, null, 'full', 'ieee');
    const ieee830Tool = getAvailableToolDeclarations({ citationStyle: 'ieee' })
      .find(tool => tool.name === 'skill_Especialista_IEEE830');

    expect(apaPrompt).toContain('NORMA ESTRUCTURAL ACTIVA: IEEE 830 / ISO/IEC/IEEE 29148 para una SRS');
    expect(apaPrompt).toContain('estilo bibliográfico activo solo gobierna citas, referencias y presentación');
    expect(apaPrompt).toContain('Aplica APA 7 únicamente a las citas, referencias y presentación');
    expect(ieeePrompt).toContain('Aplica IEEE únicamente a las citas, referencias y presentación');
    expect(ieeePrompt).not.toContain('Mantén estrictamente las normas APA 7');
    expect(ieee830Tool?.description).toContain('estructura SRS y la calidad de requisitos');
    expect(ieee830Tool?.description).toContain('solo orienta citas, referencias y presentación');
  });
});
