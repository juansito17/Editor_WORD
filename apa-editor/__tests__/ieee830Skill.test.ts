import { describe, expect, it } from 'vitest';
import { findSkill, loadSkills, selectSkillByTriggers } from '../src/lib/skills';
import { buildMainEditorPrompt, buildTaskInstructions, getMainSystemPrompt } from '../src/lib/prompts';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';

describe('IEEE 830 SRS skill', () => {
  it('carga una skill separada del estilo bibliografico IEEE', () => {
    const skill = findSkill('Especialista_IEEE830');
    expect(skill?.metadata.role).toBe('ieee_830_requirements_specialist');
    expect(skill?.body).toContain('Estructura obligatoria');
    expect(skill?.body).toContain('Introducción');
    expect(skill?.body).toContain('Calidad de los requisitos');
    expect(skill?.body).toContain('No inventar');
    expect(skill?.body).toContain('APA 7');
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

  it('impone la estructura SRS solo cuando el formato IEEE 830 esta activo', () => {
    const srs = buildTaskInstructions('Especialista_IEEE830' as any, null, 'full', 'apa7', 'ieee830');
    expect(srs).toContain('FORMATO DE DOCUMENTO ACTIVO: IEEE 830 (SRS)');
    expect(srs).toContain('NORMA ESTRUCTURAL ACTIVA: IEEE 830 / ISO/IEC/IEEE 29148 para una SRS');
    expect(srs).toContain('La estructura de la plantilla es obligatoria');
    expect(srs).toContain('las citas y referencias usan APA 7');
    expect(srs).not.toContain('FORMATO ACTIVO DISTINTO DE IEEE 830');
  });

  it('deja que el usuario edite, quite o reemplace la plantilla SRS cuando lo pide', () => {
    const skill = findSkill('Especialista_IEEE830');
    expect(skill?.body).toContain('Esto limita tu iniciativa, no las órdenes del usuario');
    expect(skill?.body).toContain('no la elimines por iniciativa propia');

    const srs = buildTaskInstructions('Especialista_IEEE830' as any, null, 'full', 'apa7', 'ieee830');
    expect(srs).toContain('La orden explícita del usuario prevalece sobre esta norma');
    expect(srs).toContain('salvo que el usuario pida quitarla');

    const prompt = buildMainEditorPrompt({
      webContext: '', verifyContext: '', doiContext: '', skillContext: '',
      longFormContext: '', longFormDraftContext: '',
      intentMessage: 'Quita la ficha del documento', effectiveMessage: 'Quita la ficha del documento',
      hasDocument: true, sectionInfo: null, editScope: 'full', blocksJson: null,
      blocks: [{ type: 'Heading1', text: 'Ficha del documento', metadata: { srsSection: 'document-control' } }],
      agentRole: 'Especialista_IEEE830' as any,
      agentMode: true, citationStyle: 'apa7', documentFormat: 'ieee830',
    });
    expect(prompt).toContain('LA PLANTILLA ES EDITABLE POR ORDEN DEL USUARIO');
    expect(prompt).toContain('quitar, renombrar, reordenar, fusionar o reemplazar');
    expect(prompt).toContain('no la elimines ni la reordenes por iniciativa propia');
    expect(prompt).not.toContain('no la elimines ni la reordenes. La intención');
  });

  it('no mezcla formatos: con otro formato activo pide cambiar de formato en lugar de imponer la SRS', () => {
    for (const [citationStyle, format, label] of [['apa7', 'apa7', 'APA 7'], ['ieee', 'ieee', 'IEEE']] as const) {
      const prompt = buildTaskInstructions('Especialista_IEEE830' as any, null, 'full', citationStyle, format);
      expect(prompt).toContain(`FORMATO ACTIVO DISTINTO DE IEEE 830: el formato seleccionado es ${label}`);
      expect(prompt).toContain('cambie el formato del documento a «IEEE 830 (SRS)»');
      expect(prompt).not.toContain('La estructura de la plantilla es obligatoria');
      expect(prompt).not.toContain('FORMATO DE DOCUMENTO ACTIVO');
    }
  });

  it('la skill y las herramientas describen el formato activo sin mezclar', () => {
    const srsTool = getAvailableToolDeclarations({ citationStyle: 'apa7', documentFormat: 'ieee830' })
      .find(tool => tool.name === 'skill_Especialista_IEEE830');
    expect(srsTool?.description).toContain('El formato activo es IEEE 830');
    expect(srsTool?.description).toContain('las citas y referencias usan APA 7');

    for (const [citationStyle, format] of [['apa7', 'apa7'], ['ieee', 'ieee']] as const) {
      const tool = getAvailableToolDeclarations({ citationStyle, documentFormat: format })
        .find(candidate => candidate.name === 'skill_Especialista_IEEE830');
      expect(tool?.description).toContain('Solo aplica cuando el formato activo es IEEE 830');
      expect(tool?.description).toContain('no mezcles la estructura SRS');
    }
  });

  it('las herramientas de citas de una SRS protegen identificadores y numeracion', () => {
    const tools = getAvailableToolDeclarations({ citationStyle: 'apa7', documentFormat: 'ieee830' });
    for (const name of ['edit_document', 'correct_in_text_citations', 'correct_references']) {
      expect(tools.find(tool => tool.name === name)?.description).toContain('no alteres identificadores de requisito');
    }
    const apaTools = getAvailableToolDeclarations({ citationStyle: 'apa7', documentFormat: 'apa7' });
    expect(apaTools.find(tool => tool.name === 'edit_document')?.description).not.toContain('identificadores de requisito');
  });

  it('solo expone insert_srs_template con formato SRS y cuando el bucle puede aplicarla', () => {
    const names = (options: Parameters<typeof getAvailableToolDeclarations>[0]) =>
      getAvailableToolDeclarations(options).map(tool => tool.name);
    expect(names({ citationStyle: 'apa7', documentFormat: 'ieee830', includeSrsTemplateTool: true })).toContain('insert_srs_template');
    expect(names({ citationStyle: 'apa7', documentFormat: 'ieee830' })).not.toContain('insert_srs_template');
    expect(names({ citationStyle: 'apa7', documentFormat: 'apa7', includeSrsTemplateTool: true })).not.toContain('insert_srs_template');
    // The requirement tool shares the same availability rule.
    expect(names({ citationStyle: 'apa7', documentFormat: 'ieee830', includeSrsTemplateTool: true })).toContain('add_srs_requirement');
    expect(names({ citationStyle: 'apa7', documentFormat: 'ieee830' })).not.toContain('add_srs_requirement');
    expect(names({ citationStyle: 'apa7', documentFormat: 'ieee', includeSrsTemplateTool: true })).not.toContain('add_srs_requirement');
  });

  it('el contrato SRS no hereda maquetacion APA ni IEEE-paper, y APA/IEEE no heredan la estructura SRS', () => {
    const base = {
      webContext: '', verifyContext: '', doiContext: '', skillContext: '', longFormContext: '', longFormDraftContext: '',
      intentMessage: 'Crea una SRS', effectiveMessage: 'Crea una SRS', hasDocument: false, sectionInfo: null,
      editScope: 'full' as const, blocksJson: null, agentRole: 'Especialista_IEEE830', documentCreationRequested: true,
      agentMode: true,
    };
    const srs = buildMainEditorPrompt({ ...base, citationStyle: 'apa7', documentFormat: 'ieee830' });
    const apa = buildMainEditorPrompt({ ...base, agentRole: 'writer', citationStyle: 'apa7', documentFormat: 'apa7' });
    const ieee = buildMainEditorPrompt({ ...base, agentRole: 'writer', citationStyle: 'ieee', documentFormat: 'ieee' });

    expect(srs).toContain('REGLAS DE BLOQUES IEEE 830 (SRS)');
    expect(srs).toContain('metadata.srsSection');
    expect(srs).toContain('NUNCA escribas números en el "text" de un título');
    expect(srs).toContain('Referencias bibliográficas');
    expect(srs).toContain('NO MEZCLAR FORMATOS');
    expect(srs).toContain('LIENZO EN BLANCO — SRS IEEE 830');
    expect(srs).toContain('ALCANCE DEL APLICATIVO: el renderizador controla automáticamente la maquetación de la SRS');
    // The APA reference rules are shared, the APA paper layout rules are not.
    expect(srs).toContain('Reference: etiqueta visual legacy');
    expect(srs).not.toContain('Heading1: centrado, negrita');
    expect(srs).not.toContain('sangría primera línea 0.5in');
    expect(srs).not.toContain('Portada profesional, nota de autor y apéndices');
    expect(srs).not.toContain('REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO');

    expect(apa).not.toContain('REGLAS DE BLOQUES IEEE 830 (SRS)');
    expect(apa).not.toContain('metadata.srsSection');
    expect(ieee).not.toContain('REGLAS DE BLOQUES IEEE 830 (SRS)');
    expect(ieee).not.toContain('metadata.srsSection');
  });

  it('el rol y el prompt de sistema de una SRS son los del especialista, no los de APA', () => {
    const system = getMainSystemPrompt('apa7', 'ieee830');
    expect(system).toContain('especificaciones de requisitos de software IEEE 830');
    expect(system).toContain('Estructura obligatoria');
    expect(getMainSystemPrompt('apa7', 'apa7')).not.toContain('especificaciones de requisitos de software IEEE 830');
    expect(getMainSystemPrompt('ieee', 'ieee')).not.toContain('especificaciones de requisitos de software IEEE 830');
  });
});
