#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
const REPEATS = Number.parseInt(process.env.BENCHMARK_REPEATS || '3', 10);
const API_KEY = process.env.DEEPSEEK_API_KEY;
const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
const OUTPUT_DIR = process.env.BENCHMARK_OUTPUT_DIR || path.join(rootDir, '.cache', 'benchmarks');
const DRY_RUN = process.env.BENCHMARK_DRY_RUN === '1';

const fixtureBlocks = [
  {
    type: 'TitlePage',
    metadata: {
      title: 'UrabáGo --- UrabáGo S.A.S.',
      author: 'Jean Pierre Muñoz Roldan y Juan Manuel Peña Úsuga',
      affiliation: 'Politécnico Colombiano Jaime Isaza Cadavid',
      course: 'Formulación y evaluación de proyectos TI',
      instructor: 'Nosliu Zeley Velez Llanos',
      date: 'Mayo 2026',
    },
  },
  { type: 'Heading1', text: 'Objetivos' },
  { type: 'Heading2', text: 'Objetivo General' },
  {
    type: 'Paragraph',
    text: 'Desarrollar e implementar un marketplace multivendor multiplataforma en los municipios de Apartadó, Turbo, Carepa y Chigorodó.',
  },
  { type: 'Heading1', text: 'Estudio de Mercado' },
  { type: 'Heading2', text: 'Definición del Sector' },
  {
    type: 'Paragraph',
    text: 'En Colombia, el sector terciario ha experimentado una transformación profunda impulsada por las TIC y el comercio electrónico.',
  },
  {
    type: 'Table',
    text: [
      '| Indicador / Variable | Colombia (2018--2023) | Urabá (2023--2024) |',
      '| --- | --- | --- |',
      '| Crecimiento de pedidos digitales | 119% | Tendencia positiva |',
      '| Competidores destacados | Rappi, Mercado Libre | Fatiga, Rappi |',
    ].join('\n'),
    metadata: {
      title: 'Resumen de indicadores clave del comercio electrónico en Colombia y Urabá',
      note: 'Datos recopilados a partir de fuentes institucionales y académicas sobre comercio electrónico.',
    },
  },
  { type: 'Heading1', text: 'Definición o Identificación del Producto' },
  { type: 'Heading2', text: 'Nombre del Producto' },
  {
    type: 'Paragraph',
    text: 'UrabáGo integra en su nombre el topónimo regional Urabá con el anglicismo Go, evocando movimiento y acceso inmediato.',
  },
  {
    type: 'Figure',
    metadata: {
      title: 'Logotipo y eslogan oficial de UrabáGo',
      src: 'figures/figura-01.png',
      note: 'Elaboración propia (2026).',
    },
  },
  { type: 'Heading1', text: 'Análisis de la Oferta: Competidores' },
  { type: 'Heading2', text: 'Matriz de Competidores (Directos)' },
  {
    type: 'Table',
    text: [
      '| Detalle | Fatiga | Rappi | Mercado Libre |',
      '| --- | --- | --- | --- |',
      '| Orden público | 3 | 4 | 4 |',
      '| Vías de acceso | 2 | 5 | 5 |',
      '| Total | 13 | 14 | 14 |',
    ].join('\n'),
    metadata: {
      title: 'Matriz de Competidores Directos',
      note: 'Escala de 1 (insuficiente) a 5 (excelente). Elaboración propia con datos del documento.',
    },
  },
  { type: 'Heading1', text: 'Análisis Técnico' },
  { type: 'Heading2', text: 'Localización' },
  {
    type: 'Paragraph',
    text: 'La oficina central de UrabáGo se ubicará en una habitación de 4 × 4 metros dentro de una vivienda en Currulao, Turbo.',
  },
  { type: 'Heading1', text: 'Referencias' },
  {
    type: 'Reference',
    text: 'Bloomberg Línea (2026). E-commerce crece en Latinoamérica 1,5 veces más que el promedio global. https://www.bloomberglinea.com/economia/e-commerce-crece/',
  },
  {
    type: 'Reference',
    text: 'Cámara de Comercio de Urabá (2023). Estudio económico 2023. https://ccuraba.org.co/site/wp-content/uploads/2024/01/ESTUDIO-ECONOMICO-2023-corregido.pdf',
  },
  {
    type: 'Reference',
    text: 'Vargas Riaño, D. A. (2022). Fatiga, el delivery hecho a pulso que triunfa en Urabá. El Colombiano. https://www.elcolombiano.com/negocios/fatiga-empresa-de-domicilios-en-apartado',
  },
];

const fixtureLatexAst = blocksToLatexAst(fixtureBlocks);

const cases = [
  {
    id: 'table-note',
    instruction:
      'Cambia únicamente la nota de la tabla titulada "Matriz de Competidores Directos" por: "Nota. Evaluación comparativa basada en factores de localización y acceso definidos para el proyecto UrabáGo." No modifiques ninguna otra tabla.',
    expectedTouches: 1,
    validateBlocks: (blocks) => {
      const target = blocks.find((b) => b.type === 'Table' && b.metadata?.title === 'Matriz de Competidores Directos');
      const other = blocks.find((b) => b.type === 'Table' && b.metadata?.title?.startsWith('Resumen de indicadores'));
      return {
        exact: target?.metadata?.note === 'Nota. Evaluación comparativa basada en factores de localización y acceso definidos para el proyecto UrabáGo.',
        noRegression: other?.metadata?.note === fixtureBlocks[7].metadata.note,
        structure: countTypes(blocks).Reference === 3 && countTypes(blocks).Table === 2,
      };
    },
    validateAst: (ast) => {
      const target = findNode(ast, (n) => n.kind === 'table' && n.title === 'Matriz de Competidores Directos');
      const other = findNode(ast, (n) => n.kind === 'table' && n.title.startsWith('Resumen de indicadores'));
      return {
        exact: target?.note === 'Nota. Evaluación comparativa basada en factores de localización y acceso definidos para el proyecto UrabáGo.',
        noRegression: other?.note === findNode(fixtureLatexAst, (n) => n.kind === 'table' && n.title.startsWith('Resumen de indicadores'))?.note,
        structure: countAstKinds(ast).reference === 3 && countAstKinds(ast).table === 2,
      };
    },
  },
  {
    id: 'insert-subsection-before-references',
    instruction:
      'Inserta antes de la sección Referencias una nueva subsección de nivel 2 titulada "Riesgos Técnicos" con un párrafo: "Los principales riesgos técnicos del proyecto se relacionan con la disponibilidad de conectividad, la integración de pagos y la trazabilidad logística en tiempo real."',
    expectedTouches: 2,
    validateBlocks: (blocks) => {
      const refsIdx = blocks.findIndex((b) => b.type === 'Heading1' && b.text === 'Referencias');
      const headingIdx = blocks.findIndex((b) => b.type === 'Heading2' && b.text === 'Riesgos Técnicos');
      const paragraphIdx = blocks.findIndex((b) => b.type === 'Paragraph' && b.text?.includes('principales riesgos técnicos'));
      return {
        exact: headingIdx >= 0 && paragraphIdx === headingIdx + 1 && paragraphIdx < refsIdx,
        noRegression: blocks.filter((b) => b.type === 'Reference').length === 3,
        structure: refsIdx > 0 && headingIdx > 0,
      };
    },
    validateAst: (ast) => {
      const flat = flattenAst(ast);
      const refsIdx = flat.findIndex((n) => n.kind === 'section' && n.title === 'Referencias');
      const headingIdx = flat.findIndex((n) => n.kind === 'section' && n.level === 2 && n.title === 'Riesgos Técnicos');
      const paragraphIdx = flat.findIndex((n) => n.kind === 'paragraph' && n.text?.includes('principales riesgos técnicos'));
      return {
        exact: headingIdx >= 0 && paragraphIdx > headingIdx && paragraphIdx < refsIdx,
        noRegression: countAstKinds(ast).reference === 3,
        structure: refsIdx > 0 && headingIdx > 0,
      };
    },
  },
  {
    id: 'correct-reference',
    instruction:
      'Corrige únicamente la referencia de Bloomberg Línea (2026) para que el título sea: "E-commerce crece en Latinoamérica 1,5 veces más que el promedio global y estos países lideran". Conserva la URL.',
    expectedTouches: 1,
    validateBlocks: (blocks) => {
      const ref = blocks.find((b) => b.type === 'Reference' && b.text?.startsWith('Bloomberg Línea (2026).'));
      return {
        exact: Boolean(ref?.text?.includes('estos países lideran') && ref?.text?.includes('https://www.bloomberglinea.com/economia/e-commerce-crece/')),
        noRegression: blocks.filter((b) => b.type === 'Reference').length === 3,
        structure: blocks.at(-1)?.type === 'Reference',
      };
    },
    validateAst: (ast) => {
      const ref = findNode(ast, (n) => n.kind === 'reference' && n.text.startsWith('Bloomberg Línea (2026).'));
      return {
        exact: Boolean(ref?.text.includes('estos países lideran') && ref?.text.includes('https://www.bloomberglinea.com/economia/e-commerce-crece/')),
        noRegression: countAstKinds(ast).reference === 3,
        structure: flattenAst(ast).at(-1)?.kind === 'reference',
      };
    },
  },
  {
    id: 'update-figure',
    instruction:
      'Actualiza únicamente la figura "Logotipo y eslogan oficial de UrabáGo": cambia el título a "Identidad visual oficial de UrabáGo", la ruta a "figures/identidad-visual-urabago.png" y la nota a "Nota. Diseño de identidad visual elaborado para el proyecto (2026)."',
    expectedTouches: 1,
    validateBlocks: (blocks) => {
      const fig = blocks.find((b) => b.type === 'Figure');
      return {
        exact:
          fig?.metadata?.title === 'Identidad visual oficial de UrabáGo' &&
          fig?.metadata?.src === 'figures/identidad-visual-urabago.png' &&
          fig?.metadata?.note === 'Nota. Diseño de identidad visual elaborado para el proyecto (2026).',
        noRegression: blocks.filter((b) => b.type === 'Figure').length === 1,
        structure: countTypes(blocks).Table === 2 && countTypes(blocks).Reference === 3,
      };
    },
    validateAst: (ast) => {
      const fig = findNode(ast, (n) => n.kind === 'figure');
      return {
        exact:
          fig?.title === 'Identidad visual oficial de UrabáGo' &&
          fig?.src === 'figures/identidad-visual-urabago.png' &&
          fig?.note === 'Nota. Diseño de identidad visual elaborado para el proyecto (2026).',
        noRegression: countAstKinds(ast).figure === 1,
        structure: countAstKinds(ast).table === 2 && countAstKinds(ast).reference === 3,
      };
    },
  },
  {
    id: 'move-section',
    instruction:
      'Mueve la sección completa "Análisis Técnico" para que quede inmediatamente antes de "Análisis de la Oferta: Competidores". Conserva su subsección y párrafo internos.',
    expectedTouches: 3,
    validateBlocks: (blocks) => {
      const tech = blocks.findIndex((b) => b.type === 'Heading1' && b.text === 'Análisis Técnico');
      const offer = blocks.findIndex((b) => b.type === 'Heading1' && b.text === 'Análisis de la Oferta: Competidores');
      return {
        exact: tech >= 0 && offer === tech + 3,
        noRegression: blocks.some((b, i) => i > tech && i < offer && b.type === 'Heading2' && b.text === 'Localización'),
        structure: countTypes(blocks).Heading1 === countTypes(fixtureBlocks).Heading1,
      };
    },
    validateAst: (ast) => {
      const flat = flattenAst(ast);
      const tech = flat.findIndex((n) => n.kind === 'section' && n.level === 1 && n.title === 'Análisis Técnico');
      const offer = flat.findIndex((n) => n.kind === 'section' && n.level === 1 && n.title === 'Análisis de la Oferta: Competidores');
      return {
        exact: tech >= 0 && offer > tech,
        noRegression: flat.some((n, i) => i > tech && i < offer && n.kind === 'section' && n.level === 2 && n.title === 'Localización'),
        structure: countAstKinds(ast).section === countAstKinds(fixtureLatexAst).section,
      };
    },
  },
];

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function main() {
  if (!API_KEY && !DRY_RUN) {
    console.error('DEEPSEEK_API_KEY is required. Example: $env:DEEPSEEK_API_KEY="..." ; npm run benchmark:deepseek-ast');
    console.error('For a local harness check without DeepSeek, run: $env:BENCHMARK_DRY_RUN="1" ; npm run benchmark:deepseek-ast');
    process.exitCode = 1;
    return;
  }

  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  const results = [];

  console.log(`DeepSeek AST benchmark`);
  console.log(`model=${MODEL} repeats=${REPEATS} cases=${cases.length} dryRun=${DRY_RUN ? 'yes' : 'no'}`);

  for (const testCase of cases) {
    for (const representation of ['blocks', 'latexAst']) {
      for (let iteration = 1; iteration <= REPEATS; iteration += 1) {
        const result = await runOne(testCase, representation, iteration);
        results.push(result);
        console.log(formatResultLine(result));
      }
    }
  }

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    model: MODEL,
    repeats: REPEATS,
    summary: summarize(results),
    results,
  };
  const outPath = path.join(OUTPUT_DIR, `deepseek-ast-${startedAt.replace(/[:.]/g, '-')}.json`);
  await fs.writeFile(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log('\nSummary');
  console.table(report.summary.byRepresentation);
  console.log(`\nWrote ${path.relative(rootDir, outPath)}`);
}

async function runOne(testCase, representation, iteration) {
  const system = buildSystemPrompt(representation);
  const user = buildUserPrompt(testCase, representation);
  const started = performance.now();
  const raw = DRY_RUN
    ? dryRunDeepSeek(testCase, representation, system, user)
    : await callDeepSeek(system, user);
  const latencyMs = Math.round(performance.now() - started);
  const parsed = parseJsonPayload(raw.content);
  const jsonValid = Boolean(parsed);
  let applied = null;
  let validation = { exact: false, noRegression: false, structure: false };
  let applyError = null;
  let diffSize = null;

  try {
    if (representation === 'blocks') {
      applied = applyBlockOps(fixtureBlocks, parsed?.ops);
      validation = testCase.validateBlocks(applied);
      diffSize = countChangedBlocks(fixtureBlocks, applied);
    } else {
      applied = applyNodeOps(fixtureLatexAst, parsed?.node_ops);
      validation = testCase.validateAst(applied);
      diffSize = countChangedAstNodes(fixtureLatexAst, applied);
    }
  } catch (error) {
    applyError = error instanceof Error ? error.message : String(error);
  }

  const score = scoreValidation(jsonValid, applyError, validation, diffSize, testCase.expectedTouches);
  return {
    caseId: testCase.id,
    representation,
    iteration,
    model: MODEL,
    jsonValid,
    applyOk: !applyError,
    applyError,
    validation,
    score,
    diffSize,
    latencyMs,
    usage: raw.usage,
    outputPreview: raw.content.slice(0, 500),
  };
}

function buildSystemPrompt(representation) {
  if (representation === 'blocks') {
    return [
      'Eres un motor de edición académica. Devuelve exclusivamente JSON válido.',
      'Recibes un documento como arreglo de bloques numerados. Debes devolver operaciones quirúrgicas en "ops".',
      'Operaciones permitidas:',
      '{"op":"modify","index":number,"block":object}',
      '{"op":"insert","after":number,"block":object}',
      '{"op":"delete","index":number}',
      '{"op":"move_range","from":number,"to":number,"after":number}',
      'No devuelvas markdown ni explicación fuera del JSON.',
      'Forma exacta: {"ops":[...],"explanation":"breve"}',
    ].join('\n');
  }

  return [
    'Eres un motor de edición académica. Devuelve exclusivamente JSON válido.',
    'Recibes un documento como AST LaTeX estructurado. Debes devolver operaciones quirúrgicas en "node_ops".',
    'Cada nodo tiene un id estable. Edita por id, no por texto crudo de LaTeX.',
    'Operaciones permitidas:',
    '{"op":"set","id":"node-id","patch":object}',
    '{"op":"insert_after","id":"node-id","node":object}',
    '{"op":"insert_before","id":"node-id","node":object}',
    '{"op":"delete","id":"node-id"}',
    '{"op":"move","id":"node-id","before":"target-id"}',
    'No devuelvas markdown ni explicación fuera del JSON.',
    'Forma exacta: {"node_ops":[...],"explanation":"breve"}',
  ].join('\n');
}

function buildUserPrompt(testCase, representation) {
  const doc = representation === 'blocks'
    ? fixtureBlocks.map((block, index) => `[${index}] ${JSON.stringify(block)}`).join('\n')
    : JSON.stringify(fixtureLatexAst, null, 2);

  return [
    `Tarea: ${testCase.instruction}`,
    '',
    'Documento:',
    doc,
  ].join('\n');
}

async function callDeepSeek(system, user) {
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0,
      max_tokens: 4096,
      response_format: { type: 'json_object' },
    }),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`DeepSeek API ${response.status}: ${text}`);
  }
  const payload = JSON.parse(text);
  return {
    content: payload.choices?.[0]?.message?.content ?? '',
    usage: payload.usage ?? null,
  };
}

function dryRunDeepSeek(testCase, representation, system, user) {
  const content = representation === 'blocks'
    ? JSON.stringify({ ops: canonicalBlockOps(testCase.id), explanation: 'dry-run canonical response' })
    : JSON.stringify({ node_ops: canonicalNodeOps(testCase.id), explanation: 'dry-run canonical response' });

  return {
    content,
    usage: {
      prompt_tokens: Math.ceil((system.length + user.length) / 4),
      completion_tokens: Math.ceil(content.length / 4),
      total_tokens: Math.ceil((system.length + user.length + content.length) / 4),
    },
  };
}

function canonicalBlockOps(caseId) {
  if (caseId === 'table-note') {
    return [{
      op: 'modify',
      index: 14,
      block: {
        metadata: {
          note: 'Nota. Evaluación comparativa basada en factores de localización y acceso definidos para el proyecto UrabáGo.',
        },
      },
    }];
  }
  if (caseId === 'insert-subsection-before-references') {
    return [
      { op: 'insert', after: 17, block: { type: 'Heading2', text: 'Riesgos Técnicos' } },
      {
        op: 'insert',
        after: 18,
        block: {
          type: 'Paragraph',
          text: 'Los principales riesgos técnicos del proyecto se relacionan con la disponibilidad de conectividad, la integración de pagos y la trazabilidad logística en tiempo real.',
        },
      },
    ];
  }
  if (caseId === 'correct-reference') {
    return [{
      op: 'modify',
      index: 19,
      block: {
        text: 'Bloomberg Línea (2026). E-commerce crece en Latinoamérica 1,5 veces más que el promedio global y estos países lideran. https://www.bloomberglinea.com/economia/e-commerce-crece/',
      },
    }];
  }
  if (caseId === 'update-figure') {
    return [{
      op: 'modify',
      index: 11,
      block: {
        metadata: {
          title: 'Identidad visual oficial de UrabáGo',
          src: 'figures/identidad-visual-urabago.png',
          note: 'Nota. Diseño de identidad visual elaborado para el proyecto (2026).',
        },
      },
    }];
  }
  if (caseId === 'move-section') {
    return [{ op: 'move_range', from: 15, to: 17, after: 11 }];
  }
  return [];
}

function canonicalNodeOps(caseId) {
  if (caseId === 'table-note') {
    return [{
      op: 'set',
      id: 'n14',
      patch: {
        note: 'Nota. Evaluación comparativa basada en factores de localización y acceso definidos para el proyecto UrabáGo.',
      },
    }];
  }
  if (caseId === 'insert-subsection-before-references') {
    return [
      { op: 'insert_before', id: 'n18', node: { kind: 'section', id: 'dry-risk-heading', level: 2, command: 'apasubsection', title: 'Riesgos Técnicos' } },
      {
        op: 'insert_before',
        id: 'n18',
        node: {
          kind: 'paragraph',
          id: 'dry-risk-paragraph',
          text: 'Los principales riesgos técnicos del proyecto se relacionan con la disponibilidad de conectividad, la integración de pagos y la trazabilidad logística en tiempo real.',
        },
      },
    ];
  }
  if (caseId === 'correct-reference') {
    return [{
      op: 'set',
      id: 'n19',
      patch: {
        text: 'Bloomberg Línea (2026). E-commerce crece en Latinoamérica 1,5 veces más que el promedio global y estos países lideran. https://www.bloomberglinea.com/economia/e-commerce-crece/',
      },
    }];
  }
  if (caseId === 'update-figure') {
    return [{
      op: 'set',
      id: 'n11',
      patch: {
        title: 'Identidad visual oficial de UrabáGo',
        src: 'figures/identidad-visual-urabago.png',
        note: 'Nota. Diseño de identidad visual elaborado para el proyecto (2026).',
      },
    }];
  }
  if (caseId === 'move-section') {
    return [{ op: 'move', id: 'n15', before: 'n12' }];
  }
  return [];
}

function parseJsonPayload(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function applyBlockOps(inputBlocks, ops) {
  if (!Array.isArray(ops)) throw new Error('ops must be an array');
  const blocks = structuredClone(inputBlocks);
  for (const op of ops) {
    if (op.op === 'modify') {
      assertIndex(blocks, op.index);
      blocks[op.index] = mergeDeep(blocks[op.index], op.block);
    } else if (op.op === 'insert') {
      const after = Number(op.after);
      if (!op.block || typeof op.block !== 'object') throw new Error('insert.block is required');
      if (after < -1 || after >= blocks.length) throw new Error(`insert.after out of range: ${after}`);
      blocks.splice(after + 1, 0, op.block);
    } else if (op.op === 'delete') {
      assertIndex(blocks, op.index);
      blocks.splice(op.index, 1);
    } else if (op.op === 'move_range') {
      const from = Number(op.from);
      const to = Number(op.to);
      const after = Number(op.after);
      if (from < 0 || to < from || to >= blocks.length) throw new Error(`invalid move_range ${from}-${to}`);
      const slice = blocks.splice(from, to - from + 1);
      const adjustedAfter = after > to ? after - slice.length : after;
      if (adjustedAfter < -1 || adjustedAfter >= blocks.length) throw new Error(`move_range.after out of range: ${after}`);
      blocks.splice(adjustedAfter + 1, 0, ...slice);
    } else {
      throw new Error(`unknown block op: ${op.op}`);
    }
  }
  return blocks;
}

function applyNodeOps(inputAst, ops) {
  if (!Array.isArray(ops)) throw new Error('node_ops must be an array');
  const ast = structuredClone(inputAst);
  for (const op of ops) {
    if (op.op === 'set') {
      const node = findNode(ast, (n) => n.id === op.id);
      if (!node) throw new Error(`node not found: ${op.id}`);
      Object.assign(node, mergeDeep(node, op.patch ?? {}));
    } else if (op.op === 'insert_after' || op.op === 'insert_before') {
      if (!op.node || typeof op.node !== 'object') throw new Error(`${op.op}.node is required`);
      const slot = findNodeSlot(ast, op.id);
      if (!slot) throw new Error(`node not found: ${op.id}`);
      slot.siblings.splice(slot.index + (op.op === 'insert_after' ? 1 : 0), 0, op.node);
    } else if (op.op === 'delete') {
      const slot = findNodeSlot(ast, op.id);
      if (!slot) throw new Error(`node not found: ${op.id}`);
      slot.siblings.splice(slot.index, 1);
    } else if (op.op === 'move') {
      const source = findNodeSlot(ast, op.id);
      const target = findNodeSlot(ast, op.before);
      if (!source) throw new Error(`node not found: ${op.id}`);
      if (!target) throw new Error(`target node not found: ${op.before}`);
      const [node] = source.siblings.splice(source.index, 1);
      const freshTarget = findNodeSlot(ast, op.before);
      freshTarget.siblings.splice(freshTarget.index, 0, node);
    } else {
      throw new Error(`unknown node op: ${op.op}`);
    }
  }
  return ast;
}

function blocksToLatexAst(blocks) {
  const root = {
    kind: 'document',
    id: 'doc',
    preamble: 'apa7-article',
    children: [],
  };
  const sectionStack = [];

  const currentChildren = () => {
    if (sectionStack.length === 0) return root.children;
    return sectionStack[sectionStack.length - 1].children;
  };

  blocks.forEach((block, index) => {
    if (block.type === 'TitlePage') {
      root.children.push({ kind: 'titlePage', id: `n${index}`, ...block.metadata });
    } else if (block.type?.startsWith('Heading')) {
      const level = Number(block.type.replace('Heading', ''));
      while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].level >= level) {
        sectionStack.pop();
      }
      const node = {
        kind: 'section',
        id: `n${index}`,
        level,
        command: level === 1 ? 'apasection' : level === 2 ? 'apasubsection' : 'apasubsubsection',
        title: block.text,
        children: [],
      };
      currentChildren().push(node);
      sectionStack.push(node);
    } else if (block.type === 'Paragraph') {
      currentChildren().push({ kind: 'paragraph', id: `n${index}`, text: block.text });
    } else if (block.type === 'Table') {
      currentChildren().push({ kind: 'table', id: `n${index}`, title: block.metadata?.title ?? '', note: block.metadata?.note ?? '', rows: parsePipeTable(block.text) });
    } else if (block.type === 'Figure') {
      currentChildren().push({ kind: 'figure', id: `n${index}`, title: block.metadata?.title ?? '', src: block.metadata?.src ?? '', note: block.metadata?.note ?? '' });
    } else if (block.type === 'Reference') {
      currentChildren().push({ kind: 'reference', id: `n${index}`, text: block.text });
    } else {
      currentChildren().push({ kind: 'rawBlock', id: `n${index}`, block });
    }
  });
  return root;
}

function parsePipeTable(text) {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|') && !/^\|\s*:?-{3,}/.test(line))
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()));
}

function countTypes(blocks) {
  return blocks.reduce((acc, block) => {
    acc[block.type] = (acc[block.type] ?? 0) + 1;
    return acc;
  }, {});
}

function countAstKinds(ast) {
  return flattenAst(ast).reduce((acc, node) => {
    acc[node.kind] = (acc[node.kind] ?? 0) + 1;
    return acc;
  }, {});
}

function flattenAst(ast) {
  const out = [];
  const visit = (node) => {
    out.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(ast);
  return out;
}

function findNode(ast, predicate) {
  return flattenAst(ast).find(predicate);
}

function findNodeSlot(ast, id) {
  const visit = (siblings) => {
    for (let index = 0; index < siblings.length; index += 1) {
      const node = siblings[index];
      if (node.id === id) return { siblings, index };
      const childSlot = visit(node.children ?? []);
      if (childSlot) return childSlot;
    }
    return null;
  };
  return visit(ast.children ?? []);
}

function mergeDeep(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const output = Array.isArray(base) ? [...base] : { ...(base ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    output[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeDeep(output[key], value)
      : value;
  }
  return output;
}

function assertIndex(array, index) {
  if (!Number.isInteger(index) || index < 0 || index >= array.length) {
    throw new Error(`index out of range: ${index}`);
  }
}

function countChangedBlocks(before, after) {
  const max = Math.max(before.length, after.length);
  let changed = 0;
  for (let i = 0; i < max; i += 1) {
    if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) changed += 1;
  }
  return changed;
}

function countChangedAstNodes(before, after) {
  const beforeById = new Map(flattenAst(before).map((node) => [node.id, JSON.stringify(node)]));
  return flattenAst(after).filter((node) => beforeById.get(node.id) !== JSON.stringify(node)).length;
}

function scoreValidation(jsonValid, applyError, validation, diffSize, expectedTouches) {
  let score = 0;
  if (jsonValid) score += 1;
  if (!applyError) score += 1;
  if (validation.exact) score += 2;
  if (validation.noRegression) score += 2;
  if (validation.structure) score += 1;
  if (typeof diffSize === 'number' && diffSize <= Math.max(expectedTouches + 1, expectedTouches * 2)) score += 1;
  return score;
}

function summarize(results) {
  const byRepresentation = {};
  for (const representation of ['blocks', 'latexAst']) {
    const subset = results.filter((r) => r.representation === representation);
    byRepresentation[representation] = {
      runs: subset.length,
      avgScore: avg(subset.map((r) => r.score)),
      jsonValidity: pct(subset.filter((r) => r.jsonValid).length, subset.length),
      applyRate: pct(subset.filter((r) => r.applyOk).length, subset.length),
      exactness: pct(subset.filter((r) => r.validation.exact).length, subset.length),
      noRegression: pct(subset.filter((r) => r.validation.noRegression).length, subset.length),
      structure: pct(subset.filter((r) => r.validation.structure).length, subset.length),
      avgDiffSize: avg(subset.map((r) => r.diffSize).filter(Number.isFinite)),
      avgLatencyMs: Math.round(avg(subset.map((r) => r.latencyMs))),
      inputTokens: sum(subset.map((r) => r.usage?.prompt_tokens ?? 0)),
      outputTokens: sum(subset.map((r) => r.usage?.completion_tokens ?? 0)),
    };
  }
  return { byRepresentation, recommendation: recommend(byRepresentation) };
}

function recommend(byRepresentation) {
  const b = byRepresentation.blocks;
  const l = byRepresentation.latexAst;
  let latexWins = 0;
  if (l.inputTokens + l.outputTokens <= (b.inputTokens + b.outputTokens) * 1.05) latexWins += 1;
  if (l.exactness > b.exactness) latexWins += 1;
  if (l.applyRate > b.applyRate) latexWins += 1;
  if (l.structure > b.structure) latexWins += 1;
  if (latexWins >= 3) return 'AST LaTeX structured is worth a migration spike.';
  if (b.applyRate >= l.applyRate && b.noRegression >= l.noRegression) return 'Keep blocks[] internally; add LaTeX import/export first.';
  return 'Use a gradual adapter: AST LaTeX for structure, blocks[] compatibility for existing tools.';
}

function avg(values) {
  return values.length ? Number((sum(values) / values.length).toFixed(2)) : 0;
}

function sum(values) {
  return values.reduce((acc, value) => acc + value, 0);
}

function pct(count, total) {
  return total ? Number(((count / total) * 100).toFixed(1)) : 0;
}

function formatResultLine(result) {
  const status = result.score >= 7 ? 'PASS' : result.score >= 5 ? 'WARN' : 'FAIL';
  return [
    status,
    result.caseId,
    result.representation,
    `run=${result.iteration}`,
    `score=${result.score}/8`,
    `json=${result.jsonValid ? 'ok' : 'bad'}`,
    `apply=${result.applyOk ? 'ok' : 'bad'}`,
    `exact=${result.validation.exact ? 'yes' : 'no'}`,
    `latency=${result.latencyMs}ms`,
  ].join(' | ');
}
