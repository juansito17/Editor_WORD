import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FileText } from 'lucide-react';

import {
  getSessionTotalCost,
  resolveSessionLastMessageAt,
  SidebarSessionCard,
  sortSidebarSessions,
  type SidebarSession,
} from '../src/app/editor/EditorSidebarHistory';
import { SidebarNavButton } from '../src/app/editor/SidebarNavButton';
import { SidebarReviewCard } from '../src/app/editor/SidebarReviewCard';

describe('editor sidebar', () => {
  it('ordena las sesiones fijadas primero y luego por actividad reciente', () => {
    const sessions: SidebarSession[] = [
      { id: 'old', title: 'Old', docTitle: 'Doc', createdAt: 100, lastMessageAt: 100 },
      { id: 'pinned', title: 'Pinned', docTitle: 'Doc', createdAt: 50, lastMessageAt: 50, favorite: true },
      { id: 'recent', title: 'Recent', docTitle: 'Doc', createdAt: 200, lastMessageAt: 300 },
    ];

    expect(sortSidebarSessions(sessions).map(session => session.id)).toEqual(['pinned', 'recent', 'old']);
    expect(sessions.map(session => session.id)).toEqual(['old', 'pinned', 'recent']);
  });

  it('muestra si el chat sigue trabajando o si terminó en segundo plano', () => {
    const session: SidebarSession = { id: 's', title: 'Trabajo', docTitle: 'Doc', createdAt: 1 };
    const render = (jobStatus?: 'running' | 'done' | 'error') => renderToStaticMarkup(
      <SidebarSessionCard
        session={session}
        active={false}
        jobStatus={jobStatus}
        menuOpen={false}
        onRestore={() => { }}
        onToggleMenu={() => { }}
        onToggleFavorite={() => { }}
        onRename={() => { }}
        onDelete={() => { }}
      />
    );

    expect(render('running')).toContain('Trabajando…');
    expect(render('running')).toContain('animate-spin');
    expect(render('done')).toContain('Terminado');
    expect(render('error')).toContain('Con error');
    expect(render()).not.toContain('role="status"');
  });

  it('calcula el costo desde totalCost o desde los mensajes del chat', () => {
    expect(getSessionTotalCost({ id: 'a', title: 'A', docTitle: 'Doc', createdAt: 1, totalCost: 0.25 })).toBe(0.25);
    expect(getSessionTotalCost({
      id: 'b',
      title: 'B',
      docTitle: 'Doc',
      createdAt: 1,
      chatThread: [
        { role: 'assistant', content: 'x', costInfo: { totalCost: 0.1, currency: 'USD', model: 'm', inputTokens: 1, outputTokens: 1 } },
        { role: 'assistant', content: 'y', costInfo: { totalCost: 0.2, currency: 'USD', model: 'm', inputTokens: 1, outputTokens: 1 } },
      ],
    })).toBeCloseTo(0.3);
  });

  it('conserva la fecha del último mensaje cuando solo se restaura un chat', () => {
    expect(resolveSessionLastMessageAt({
      previousLastMessageAt: 1_700_000_000,
      previousMessageCount: 0,
      nextMessageCount: 12,
      preservedLastMessageAt: 1_700_000_000,
      preservedMessageCount: 12,
      now: 1_800_000_000,
    })).toBe(1_700_000_000);
  });

  it('conserva la fecha restaurada aunque el auto-guardado corra varias veces', () => {
    expect(resolveSessionLastMessageAt({
      previousLastMessageAt: 1_700_000_000,
      previousMessageCount: 0,
      nextMessageCount: 12,
      preservedLastMessageAt: 1_700_000_000,
      preservedMessageCount: 12,
      now: 1_800_000_000,
    })).toBe(1_700_000_000);

    expect(resolveSessionLastMessageAt({
      previousLastMessageAt: 1_700_000_000,
      previousMessageCount: 12,
      nextMessageCount: 12,
      preservedLastMessageAt: 1_700_000_000,
      preservedMessageCount: 12,
      now: 1_900_000_000,
    })).toBe(1_700_000_000);
  });

  it('actualiza la fecha cuando realmente entra un mensaje nuevo', () => {
    expect(resolveSessionLastMessageAt({
      previousLastMessageAt: 1_700_000_000,
      previousMessageCount: 12,
      nextMessageCount: 13,
      preservedLastMessageAt: 1_700_000_000,
      preservedMessageCount: 12,
      now: 1_800_000_000,
    })).toBe(1_800_000_000);
  });

  it('renderiza la tarjeta activa con documento, menú y costo', () => {
    const html = renderToStaticMarkup(
      <SidebarSessionCard
        session={{
          id: 's1',
          title: 'Revisa que cumpla APA 7',
          docTitle: 'Trabajo final',
          createdAt: Date.UTC(2026, 4, 17, 18, 12),
          totalCost: 0.054333,
          favorite: true,
        }}
        active
        menuOpen
        onRestore={() => {}}
        onToggleMenu={() => {}}
        onToggleFavorite={() => {}}
        onRename={() => {}}
        onDelete={() => {}}
      />,
    );

    expect(html).toContain('Revisa que cumpla APA 7');
    expect(html).toContain('Trabajo final');
    expect(html).toContain('$0.054333');
    expect(html).toContain('Quitar fijado');
    expect(html).toContain('Cambiar nombre');
    expect(html).toContain('Borrar');
    expect(html).toContain('bg-indigo-50');
  });

  it('renderiza el botón lateral con badge compacto y estado deshabilitado', () => {
    const html = renderToStaticMarkup(
      <SidebarNavButton
        icon={<FileText />}
        label="Alertas APA"
        badge={120}
        disabled
      />,
    );

    expect(html).toContain('aria-label="Alertas APA"');
    expect(html).toContain('99+');
    expect(html).toContain('cursor-not-allowed');
  });

  it('resume la revisión: estado limpio, filas con navegador y badge colapsado', () => {
    const noop = () => {};
    const base = {
      styleLabel: 'APA',
      warningCount: 0,
      selectedWarningIndex: -1,
      onPrevWarning: noop,
      onNextWarning: noop,
      pendingCount: 0,
      selectedPendingIndex: -1,
      onPrevPending: noop,
      onNextPending: noop,
    };

    expect(renderToStaticMarkup(<SidebarReviewCard {...base} />)).toContain('Sin alertas ni pendientes');

    const active = renderToStaticMarkup(
      <SidebarReviewCard {...base} warningCount={5} selectedWarningIndex={1} pendingCount={2} />,
    );
    expect(active).toContain('Referencias APA incompletas');
    expect(active).toContain('2/5');
    expect(active).toContain('Comentarios pendientes');
    expect(active).toContain('aria-label="Comentarios pendientes: ir a la primera"');

    const collapsed = renderToStaticMarkup(<SidebarReviewCard {...base} warningCount={3} pendingCount={4} collapsed />);
    expect(collapsed).toContain('Revisión: 7 por atender');
  });
});
