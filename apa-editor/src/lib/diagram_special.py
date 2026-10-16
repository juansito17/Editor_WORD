"""
diagram_special.py
Diagramas con disposición propia: secuencia, casos de uso, árbol, mapa mental,
línea de tiempo y Gantt. Comparten tema, formas y conectores con diagram_layout.
"""
import datetime
import itertools
import math
import re

import matplotlib.dates as mdates
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, Polygon, Rectangle

from diagram_layout import (Bounds, _pack_line, as_list, as_text, boundary_point, canonical_shape, draw_actor, draw_connector, draw_label,
                            draw_shape, make_canvas, text)
from diagram_theme import Metrics, Theme, _blend


# --------------------------------------------------------------- sequence ---

FRAGMENT_TYPES = ('loop', 'alt', 'opt', 'par', 'critical', 'break', 'ref')
PARTICIPANT_SHAPES = ('box', 'actor', 'database', 'component', 'queue')


def render_sequence(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    participants, ids = [], {}
    for i, raw in enumerate(as_list(spec, 'participants', 'sequence', limit=12)):
        if isinstance(raw, str):
            raw = {'id': raw}
        if not isinstance(raw, dict) or not as_text(raw.get('id'), 'participants.id'):
            raise ValueError(f'sequence: el participante {i + 1} necesita "id"')
        pid = as_text(raw['id'], 'participants.id')
        if pid in ids:
            raise ValueError(f'sequence: participante repetido "{pid}"')
        shape = raw.get('shape', 'box')
        if shape not in PARTICIPANT_SHAPES:
            raise ValueError(f'sequence: shape "{shape}" no soportado. Usa: {", ".join(PARTICIPANT_SHAPES)}')
        ids[pid] = i
        lines = metrics.wrap(as_text(raw.get('label'), 'participants.label') or pid, 1.5, bold=True)
        tw = metrics.block_width(lines, bold=True)
        if shape == 'actor':
            w, h = max(0.7, tw + 0.1), 0.5 + 0.08 + len(lines) * metrics.line
        else:
            # La cola y el componente pierden ancho útil en su extremo curvo o en su pestaña.
            w = max(1.0, tw + 0.4) + {'queue': 0.3, 'component': 0.26}.get(shape, 0)
            h = len(lines) * metrics.line + 0.3 + (0.18 if shape == 'database' else 0)
        participants.append({'id': pid, 'lines': lines, 'shape': {'database': 'cylinder'}.get(shape, shape), 'w': w, 'h': h,
                             'colors': theme.resolve_color(raw.get('color'), 0)})

    messages = []
    for i, raw in enumerate(as_list(spec, 'messages', 'sequence', limit=90)):
        if not isinstance(raw, dict):
            raise ValueError(f'sequence: el mensaje {i + 1} debe ser un objeto {{from, to, label}}')
        ends = []
        for key in ('from', 'to'):
            end = as_text(raw.get(key), f'messages.{key}')
            if end not in ids:
                raise ValueError(f'sequence: el mensaje {i + 1} usa "{end}", que no está en "participants"')
            ends.append(ids[end])
        kind = raw.get('style', 'solid')
        if kind not in ('solid', 'dashed', 'async'):
            raise ValueError('sequence: style debe ser solid (llamada), dashed (respuesta) o async (asíncrono)')
        label = as_text(raw.get('label'), 'messages.label')
        messages.append({'from': ends[0], 'to': ends[1], 'kind': kind, 'lines': metrics.wrap(label, 2.6, small=True) if label else []})
    count = len(messages)

    def index_of(value, field):
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= count:
            raise ValueError(f'sequence: {field} debe ser un número de mensaje entre 1 y {count}')
        return value

    fragments = []
    for i, raw in enumerate(as_list(spec, 'fragments', 'sequence', required=False, limit=20)):
        if not isinstance(raw, dict) or raw.get('type') not in FRAGMENT_TYPES:
            raise ValueError(f'sequence: el fragmento {i + 1} necesita "type" ({", ".join(FRAGMENT_TYPES)}), "start" y "end"')
        start, end = index_of(raw.get('start'), 'fragments.start'), index_of(raw.get('end'), 'fragments.end')
        if start < 1 or end < start:
            raise ValueError(f'sequence: el fragmento {i + 1} debe cubrir mensajes start ≤ end')
        branches = []
        for branch in raw.get('else') or []:
            if not isinstance(branch, dict):
                raise ValueError('sequence: cada "else" debe ser {at, label}')
            at = index_of(branch.get('at'), 'fragments.else.at')
            if not start < at <= end:
                raise ValueError('sequence: "else.at" debe ser un mensaje dentro del fragmento, después del primero')
            branches.append({'at': at, 'label': as_text(branch.get('label'), 'fragments.else.label')})
        fragments.append({'type': raw['type'], 'label': as_text(raw.get('label'), 'fragments.label'), 'start': start, 'end': end, 'else': branches})
    # Profundidad de anidamiento: un fragmento dentro de otro se dibuja más adentro.
    for f in fragments:
        f['depth'] = sum(1 for g in fragments if g is not f and g['start'] <= f['start'] and f['end'] <= g['end'] and (g['start'], -g['end']) < (f['start'], -f['end']))

    notes = []
    for i, raw in enumerate(as_list(spec, 'notes', 'sequence', required=False, limit=20)):
        if not isinstance(raw, dict):
            raise ValueError(f'sequence: la nota {i + 1} debe ser un objeto {{text, over|right_of|left_of, after}}')
        target = raw.get('over') or raw.get('right_of') or raw.get('left_of')
        targets = target if isinstance(target, list) else [target]
        if not targets or any(t not in ids for t in targets):
            raise ValueError(f'sequence: la nota {i + 1} debe indicar over, right_of o left_of con participantes existentes')
        mode = 'over' if raw.get('over') else 'right' if raw.get('right_of') else 'left'
        lines = metrics.wrap(as_text(raw.get('text'), 'notes.text'), 2.0, small=True)
        notes.append({'cols': [ids[t] for t in targets], 'mode': mode, 'after': index_of(raw.get('after', 0), 'notes.after'), 'lines': lines,
                      'w': metrics.block_width(lines, small=True) + 0.3, 'h': len(lines) * metrics.small_line + 0.22})

    # Columnas: cada hueco entre líneas de vida cabe el rótulo más largo que lo cruza.
    # Base: las dos medias cajas vecinas más un margen, para que nunca queden pegadas.
    gaps = [(participants[i]['w'] + participants[i + 1]['w']) / 2 + 0.35 for i in range(len(participants) - 1)]
    for m in messages:
        if m['from'] == m['to'] and m['from'] < len(gaps):
            gaps[m['from']] = max(gaps[m['from']], metrics.block_width(m['lines'], small=True) + 0.95)
    for n in notes:
        if n['mode'] == 'right' and n['cols'][0] < len(gaps):
            gaps[n['cols'][0]] = max(gaps[n['cols'][0]], n['w'] + 0.3)
        if n['mode'] == 'left' and n['cols'][0] > 0:
            gaps[n['cols'][0] - 1] = max(gaps[n['cols'][0] - 1], n['w'] + 0.3)
    # Un rótulo que cruza varios huecos solo agranda lo que le falta, repartido entre ellos;
    # primero los de un hueco, así los largos aprovechan el espacio ya ganado.
    for m in sorted(messages, key=lambda m: abs(m['to'] - m['from'])):
        lo, hi = sorted((m['from'], m['to']))
        if lo == hi:
            continue
        missing = metrics.block_width(m['lines'], small=True) + 0.5 - sum(gaps[lo:hi])
        for i in range(lo, hi):
            gaps[i] += max(0.0, missing) / (hi - lo)
    xs = [0.0]
    for gap in gaps:
        xs.append(xs[-1] + gap)

    head = max(p['h'] for p in participants)
    numbered = spec.get('numbered') is True
    auto_activation = spec.get('activations', any(m['kind'] == 'dashed' for m in messages)) is True
    y = -head - 0.3
    rows, frame_top, frame_bottom, else_y = {}, {}, {}, {}

    def place_notes(after):
        nonlocal y
        for n in notes:
            if n['after'] == after:
                n['y'] = y - n['h'] / 2 - 0.06
                y -= n['h'] + 0.16
    place_notes(0)
    for k, m in enumerate(messages, start=1):
        for f in sorted((f for f in fragments if f['start'] == k), key=lambda f: f['depth']):
            frame_top[id(f)] = y + 0.02
            y -= 0.36
        for f in fragments:
            for branch in f['else']:
                if branch['at'] == k:
                    else_y[(id(f), k)] = y - 0.04
                    y -= 0.32
        label_h = len(m['lines']) * metrics.small_line
        y -= label_h + 0.16
        rows[k] = y
        y -= 0.42 if m['from'] == m['to'] else 0.14
        for f in sorted((f for f in fragments if f['end'] == k), key=lambda f: -f['depth']):
            y -= 0.12
            frame_bottom[id(f)] = y
        place_notes(k)
    bottom_line = y - 0.15
    mirror = spec.get('mirror', True) is not False

    bounds = Bounds()
    for x, p in zip(xs, participants):
        bounds.add_box(x, -head / 2, p['w'], head)
        bounds.add_box(x, bottom_line - head / 2 if mirror else bottom_line, p['w'], head if mirror else 0.01)
    for n in notes:
        bounds.add_box(*_note_center(n, xs), n['w'], n['h'])
    frame_x = {}
    for f in fragments:
        cols = [c for m in messages[f['start'] - 1:f['end']] for c in (m['from'], m['to'])]
        pad = 0.55 - 0.1 * f['depth']
        left, right = xs[min(cols)] - pad, xs[max(cols)] + pad + (0.5 if min(cols) == max(cols) else 0)
        tab_w = metrics.width(f['type'], bold=True, small=True) + 0.32
        cond_w = metrics.width(f'[{f["label"]}]', small=True) if f['label'] else 0
        right = max(right, left + tab_w + cond_w + 0.3)
        # Una nota dentro del fragmento queda dentro del marco, sin cortar su borde.
        for n in notes:
            if f['start'] <= n['after'] < f['end']:
                x, _ = _note_center(n, xs)
                left, right = min(left, x - n['w'] / 2 - 0.12), max(right, x + n['w'] / 2 + 0.12)
        frame_x[id(f)] = (left, right, tab_w)
        bounds.add(left, frame_top[id(f)])
        bounds.add(right, frame_bottom[id(f)])
    for k, m in enumerate(messages, start=1):
        if m['from'] == m['to']:
            bounds.add(xs[m['from']] + 0.5 + metrics.block_width(m['lines'], small=True), rows[k])
    fig, ax = make_canvas(bounds, dpi, margin=0.18)

    def participant_box(x, y_center, p):
        fill, edge = p['colors']
        if p['shape'] == 'actor':
            draw_actor(ax, x, y_center + p['h'] / 2, 0.5, theme.line, theme.node_lw, 4)
            text(ax, x, y_center + p['h'] / 2 - 0.58 - len(p['lines']) * metrics.line / 2, '\n'.join(p['lines']), theme, bold=True)
            return
        draw_shape(ax, p['shape'], x, y_center, p['w'], p['h'], fill, edge, theme, z=4)
        offset = -min(0.09, p['h'] * 0.18) / 2 if p['shape'] == 'cylinder' else 0
        text(ax, x - (0.06 if p['shape'] == 'component' else 0), y_center + offset, '\n'.join(p['lines']), theme, bold=True, z=5)

    for x, p in zip(xs, participants):
        participant_box(x, -head / 2 if p['shape'] != 'actor' else -head + p['h'] / 2, p)
        ax.plot([x, x], [-head, bottom_line], color=theme.group_edge, linewidth=0.9, linestyle=(0, (4, 3)), zorder=1)
        if mirror:
            participant_box(x, bottom_line - head / 2, p)

    # Activaciones: una llamada abre una barra en el destino; la respuesta punteada la cierra.
    bars, stacks = [], {i: [] for i in range(len(participants))}
    if auto_activation:
        for k, m in enumerate(messages, start=1):
            if m['kind'] == 'dashed' and stacks[m['from']] and m['from'] != m['to']:
                start_y, depth = stacks[m['from']].pop()
                bars.append((m['from'], start_y, rows[k], depth))
            m['depth_from'] = len(stacks[m['from']])
            if m['kind'] == 'solid' and m['from'] != m['to']:
                stacks[m['to']].append((rows[k], len(stacks[m['to']])))
            m['depth_to'] = len(stacks[m['to']])
        for col, stack in stacks.items():
            for start_y, depth in stack:
                bars.append((col, start_y, bottom_line + 0.1, depth))
    for col, top_y, bottom_y, depth in bars:
        fill, edge = participants[col]['colors']
        ax.add_patch(Rectangle((xs[col] - 0.06 + depth * 0.05, bottom_y), 0.12, top_y - bottom_y, facecolor=fill if theme.color else '#efefef',
                               edgecolor=edge if theme.color else theme.line, linewidth=0.8, zorder=2))

    def bar_edge(col, depth, toward):
        if not auto_activation or depth <= 0:
            return xs[col]
        center = xs[col] + (depth - 1) * 0.05
        return center + (0.06 if toward > xs[col] else -0.06)

    for k, m in enumerate(messages, start=1):
        y_row = rows[k]
        style = {'solid': 'solid', 'dashed': 'dashed', 'async': 'solid'}[m['kind']]
        head_kind = 'arrow' if m['kind'] == 'solid' else 'open'
        label = '\n'.join(m['lines'])
        if m['from'] == m['to']:
            x = xs[m['from']] + (0.06 if auto_activation and m.get('depth_from') else 0)
            pts = [(x, y_row + 0.14), (x + 0.42, y_row + 0.14), (x + 0.42, y_row - 0.16), (x, y_row - 0.16)]
            draw_connector(ax, pts, theme, end=head_kind, style=style, z=3)
            label_x, label_y, ha = x + 0.5, y_row, 'left'
        else:
            x1 = bar_edge(m['from'], m.get('depth_from', 0), xs[m['to']])
            x2 = bar_edge(m['to'], m.get('depth_to', 0), xs[m['from']])
            draw_connector(ax, [(x1, y_row), (x2, y_row)], theme, end=head_kind, style=style, z=3)
            label_x, label_y, ha = (x1 + x2) / 2, y_row + 0.06, 'center'
        if label or numbered:
            va = 'center' if ha == 'left' else 'bottom'
            if numbered:
                width = metrics.block_width(m['lines'], small=True)
                cx = label_x - (width / 2 if ha == 'center' else 0) - 0.15 if label else label_x
                cy = label_y + (len(m['lines']) * metrics.small_line / 2 if va == 'bottom' else 0)
                ax.add_patch(plt.Circle((cx, cy), 0.085, facecolor=theme.scheme(0)[1] if theme.color else theme.line, edgecolor='none', zorder=6))
                text(ax, cx, cy, str(k), theme, size=-2.5, bold=True, color='white', z=7)
            if label:
                ax.text(label_x, label_y, label, ha=ha, va=va, zorder=6, fontfamily=theme.font, fontsize=theme.font_size - 1,
                        color=theme.text, linespacing=1.15, parse_math=False,
                        # Fondo bajo el texto: las líneas de vida que cruza no lo tachan.
                        bbox={'boxstyle': 'square,pad=0.04', 'facecolor': theme.background, 'edgecolor': 'none'})

    for f in fragments:
        left, right, tab_w = frame_x[id(f)]
        top, bottom = frame_top[id(f)], frame_bottom[id(f)]
        edge = theme.scheme(f['depth'] + 3)[1] if theme.color else theme.line
        ax.add_patch(Rectangle((left, bottom), right - left, top - bottom, facecolor='none', edgecolor=edge, linewidth=0.9, zorder=1.5))
        tab_h = metrics.small_line + 0.1
        ax.add_patch(Polygon([(left, top), (left + tab_w, top), (left + tab_w, top - tab_h + 0.06), (left + tab_w - 0.06, top - tab_h), (left, top - tab_h)],
                             closed=True, facecolor=_blend(edge, 0.85) if theme.color else '#efefef', edgecolor=edge, linewidth=0.9, zorder=2.6))
        text(ax, left + tab_w / 2 - 0.02, top - tab_h / 2, f['type'], theme, size=-1, bold=True, z=6)
        if f['label']:
            draw_label(ax, left + tab_w + 0.06, top - tab_h / 2, [f'[{f["label"]}]'], theme, metrics, ha='left', color=theme.muted)
        for branch in f['else']:
            ey = else_y[(id(f), branch['at'])]
            ax.plot([left, right], [ey, ey], color=edge, linewidth=0.8, linestyle=(0, (4, 3)), zorder=1.6)
            if branch['label']:
                draw_label(ax, left + 0.08, ey - 0.15, [f'[{branch["label"]}]'], theme, metrics, ha='left', color=theme.muted)

    for n in notes:
        x, y_center = _note_center(n, xs)
        fill = '#fff8db' if theme.color else '#ffffff'
        draw_shape(ax, 'note', x, y_center, n['w'], n['h'], fill, '#b59a3a' if theme.color else theme.line, theme, z=5)
        text(ax, x - n['w'] / 2 + 0.15, y_center, '\n'.join(n['lines']), theme, size=-1, ha='left', z=6)
    return fig


def _note_center(note, xs):
    cols = [xs[c] for c in note['cols']]
    if note['mode'] == 'over':
        note['w'] = max(note['w'], max(cols) - min(cols) + 0.5)
        return (min(cols) + max(cols)) / 2, note['y']
    if note['mode'] == 'right':
        return cols[0] + 0.2 + note['w'] / 2, note['y']
    return cols[0] - 0.2 - note['w'] / 2, note['y']


# ---------------------------------------------------------------- usecase ---

USECASE_LINKS = {'association': ('solid', None), 'include': ('dashed', 'open'), 'extend': ('dashed', 'open'), 'generalization': ('solid', 'triangle')}


def render_usecase(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    actors, cases, ids = {}, {}, set()
    for i, raw in enumerate(as_list(spec, 'actors', 'usecase', limit=12)):
        raw = {'id': raw} if isinstance(raw, str) else raw
        if not isinstance(raw, dict) or not as_text(raw.get('id'), 'actors.id'):
            raise ValueError(f'usecase: el actor {i + 1} necesita "id"')
        aid = as_text(raw['id'], 'actors.id')
        lines = metrics.wrap(as_text(raw.get('label'), 'actors.label') or aid, 1.3)
        actors[aid] = {'id': aid, 'lines': lines, 'side': 'right' if raw.get('side') == 'right' else 'left', 'index': i,
                       'w': max(0.7, metrics.block_width(lines) + 0.1), 'h': 0.55 + 0.08 + len(lines) * metrics.line, 'shape': 'actor'}
        ids.add(aid)
    for i, raw in enumerate(as_list(spec, 'usecases', 'usecase', limit=30)):
        raw = {'id': raw} if isinstance(raw, str) else raw
        if not isinstance(raw, dict) or not as_text(raw.get('id'), 'usecases.id'):
            raise ValueError(f'usecase: el caso de uso {i + 1} necesita "id"')
        cid = as_text(raw['id'], 'usecases.id')
        if cid in ids:
            raise ValueError(f'usecase: id repetido "{cid}"')
        ids.add(cid)
        lines = metrics.wrap(as_text(raw.get('label'), 'usecases.label') or cid, 1.5)
        tw, th = metrics.block_width(lines), len(lines) * metrics.line
        cases[cid] = {'id': cid, 'lines': lines, 'w': max(1.3, tw * 1.25 + 0.45), 'h': max(0.5, th * 1.45 + 0.28), 'shape': 'ellipse', 'index': i}
    links = []
    for i, raw in enumerate(as_list(spec, 'links', 'usecase', required=False, limit=80)):
        if not isinstance(raw, dict) or raw.get('type', 'association') not in USECASE_LINKS:
            raise ValueError(f'usecase: el enlace {i + 1} necesita from, to y type ({", ".join(USECASE_LINKS)})')
        source, target = as_text(raw.get('from'), 'links.from'), as_text(raw.get('to'), 'links.to')
        for end in (source, target):
            if end not in ids:
                raise ValueError(f'usecase: el enlace {i + 1} usa "{end}", que no está definido')
        links.append({'from': source, 'to': target, 'type': raw.get('type', 'association'), 'label': as_text(raw.get('label'), 'links.label')})

    # Casos principales (con actor) en una columna central, con los actores a sus lados.
    # Los incluidos o extendidos sin actor van en una columna aparte del lado sin actores,
    # o justo debajo de quien los incluye si hay actores a ambos lados.
    def actor_of(link):
        return link['from'] if link['from'] in actors else link['to']

    def case_of(link):
        return link['to'] if link['from'] in actors else link['from']
    actor_links = [l for l in links if (l['from'] in actors) != (l['to'] in actors)]
    users = {cid: [actor_of(l) for l in actor_links if case_of(l) == cid] for cid in cases}
    related = {cid: [] for cid in cases}
    for l in links:
        if l['from'] in cases and l['to'] in cases and l['from'] != l['to']:
            related[l['from']].append(l['to'])
            related[l['to']].append(l['from'])
    primary = [c for c in cases.values() if users[c['id']]] or list(cases.values())
    secondary = [c for c in cases.values() if c not in primary]
    sides = {side: [a for a in actors.values() if a['side'] == side] for side in ('left', 'right')}
    both = bool(sides['left']) and bool(sides['right'])

    # Orden de actores y casos con menos cruces. Con pocos actores se prueban todos los
    # órdenes de cada lado; los casos siguen el baricentro de sus actores.
    generalizations = [(l['from'], l['to']) for l in links if l['from'] in actors and l['to'] in actors]

    def arrange(left_order, right_order):
        rank = {}
        for group in (left_order, right_order):
            spread = (len(primary) - 1) / max(1, len(group) - 1)
            for k, a in enumerate(group):
                rank[a['id']] = k * spread if len(group) > 1 else (len(primary) - 1) / 2
        order = sorted(primary, key=lambda c: (sum(rank[a] for a in users[c['id']]) / max(1, len(users[c['id']])), c['index']))
        row = {c['id']: i for i, c in enumerate(order)}
        cost = 0
        for group in (left_order, right_order):
            position = {a['id']: k for k, a in enumerate(group)}
            ends = [(position[actor_of(l)], row[case_of(l)]) for l in actor_links if actor_of(l) in position and case_of(l) in row]
            cost += sum(1 for (a1, c1), (a2, c2) in itertools.combinations(ends, 2) if (a1 - a2) * (c1 - c2) < 0)
            # Un actor y su generalización, mejor contiguos (flecha vertical corta).
            cost += 0.5 * sum(1 for u, v in generalizations if u in position and v in position and abs(position[u] - position[v]) > 1)
        return cost, order
    base = [sorted(sides[s], key=lambda a: a['index']) for s in ('left', 'right')]
    options = [list(itertools.permutations(group)) if math.factorial(len(group)) <= 720 else [tuple(group)] for group in base]
    if len(options[0]) * len(options[1]) > 5040:
        options[1] = [tuple(base[1])]
    best = None
    for left_order in options[0]:
        for right_order in options[1]:
            cost, order = arrange(list(left_order), list(right_order))
            if best is None or cost < best[0]:
                best = (cost, order, list(left_order), list(right_order))
    _, order, sides['left'], sides['right'] = best

    inline = both or not actors
    if inline or len(order) > 12:
        # Cada caso incluido va donde más relaciones entre casos quedan contiguas (sin carril);
        # a igualdad, justo debajo del primero que lo incluye.
        pairs = [(l['from'], l['to']) for l in links if l['from'] in cases and l['to'] in cases]

        def separated(sequence):
            row = {c['id']: i for i, c in enumerate(sequence)}
            return sum(1 for u, v in pairs if u in row and v in row and abs(row[u] - row[v]) > 1)
        for case in secondary:
            anchors = [order.index(cases[r]) for r in related[case['id']] if cases[r] in order]
            default = min(anchors) + 1 if anchors else len(order)
            spots = sorted(range(len(order) + 1), key=lambda i: (separated(order[:i] + [case] + order[i:]), i != default, abs(i - default)))
            order.insert(spots[0], case)
        secondary = []
    per = math.ceil(len(order) / math.ceil(len(order) / 12))
    column_lists = [order[i:i + per] for i in range(0, len(order), per)]
    if secondary:
        column_lists.append(secondary)
        if sides['right']:
            column_lists.reverse()
    secondary_ids = {c['id'] for c in secondary}
    internal = any(l['type'] in ('include', 'extend') for l in links)
    gap = 1.0 if internal else 0.6
    row_h = max(c['h'] for c in cases.values()) + (0.42 if internal else 0.3)
    rows = max(len(column) for column in column_lists if not {c['id'] for c in column} & secondary_ids)
    x = 0.0
    for col, column in enumerate(column_lists):
        width = max(c['w'] for c in column)
        if col:
            x += width / 2
        for case in column:
            case['w'], case['x'], case['col'] = width, x, col
        x += width / 2 + gap
        if column[0]['id'] in secondary_ids:
            continue
        offset = (rows - len(column)) * row_h / 2
        for row, case in enumerate(column):
            case['y'], case['row'] = -offset - row * row_h, row
    if secondary:
        # Cada caso secundario a la altura de los casos con los que se relaciona.
        placed = {c['id'] for c in cases.values() if 'y' in c}
        for _ in range(len(secondary)):
            for case in secondary:
                around = [cases[r]['y'] for r in related[case['id']] if r in placed]
                if around and case['id'] not in placed:
                    case['desired'] = sum(around) / len(around)
                    placed.add(case['id'])
        lowest = min(c['y'] for c in cases.values() if 'y' in c)
        for case in secondary:
            case.setdefault('desired', lowest)
        secondary.sort(key=lambda c: (-c['desired'], c['index']))
        ys = _pack_line([-c['desired'] for c in secondary], [1.0] * len(secondary), [row_h] * (len(secondary) - 1))
        for row, (case, y) in enumerate(zip(secondary, ys)):
            case['y'], case['row'] = -y, row
    columns = len(column_lists)
    left = min(c['x'] - c['w'] / 2 for c in cases.values()) - 0.3
    right = max(c['x'] + c['w'] / 2 for c in cases.values()) + 0.3
    linked = {s: sum(1 for l in actor_links if actors[actor_of(l)]['side'] == s) for s in ('left', 'right')}

    def lane_side(case):
        if columns > 1:
            return 1 if case['col'] < columns - 1 else -1
        return 1 if linked['right'] <= linked['left'] else -1

    # Los carriles laterales y sus rótulos quedan dentro del marco del sistema.
    planned = {}
    for l in links:
        if l['from'] not in cases or l['to'] not in cases:
            continue
        a, b = cases[l['from']], cases[l['to']]
        if a['col'] != b['col'] or abs(a['row'] - b['row']) <= 1:
            continue
        outward = lane_side(a)
        used = planned.get((a['col'], outward), 0)
        planned[(a['col'], outward)] = used + 1
        label = l['label'] or ('«include»' if l['type'] == 'include' else '«extend»' if l['type'] == 'extend' else '')
        reach = a['w'] / 2 + 0.2 + used * 0.14 + (metrics.width(label, small=True) + 0.2 if label else 0) + 0.15
        if outward > 0:
            right = max(right, a['x'] + reach)
        else:
            left = min(left, a['x'] - reach)
    title = metrics.wrap(as_text(spec.get('system'), 'system'), right - left - 0.3, bold=True) if spec.get('system') else []
    case_top = max(c['y'] + c['h'] / 2 for c in cases.values())
    top = case_top + 0.2 + (len(title) * metrics.line + 0.15 if title else 0)
    bottom = min(c['y'] - c['h'] / 2 for c in cases.values()) - 0.2
    for side, group in sides.items():
        # Cada actor a la altura media de sus casos, sin solaparse con los vecinos.
        def desired(actor):
            ys = [cases[case_of(l)]['y'] for l in actor_links if actor_of(l) == actor['id']]
            arm = actor['h'] / 2 - 0.55 * 0.45
            return (sum(ys) / len(ys) if ys else (top + bottom) / 2) - arm
        targets = [desired(a) for a in group]
        seps = [(a['h'] + b['h']) / 2 + 0.45 for a, b in zip(group, group[1:])]
        for actor, y in zip(group, _pack_line([-t for t in targets], [1.0] * len(group), seps)):
            actor['x'] = left - 0.8 - actor['w'] / 2 if side == 'left' else right + 0.8 + actor['w'] / 2
            actor['y'] = -y
            actor['figure_h'], actor['figure_w'] = 0.55, 0.5
    nodes = {**actors, **cases}
    bounds = Bounds()
    bounds.add(left, bottom)
    bounds.add(right, top)
    for n in nodes.values():
        bounds.add_box(n['x'], n['y'], n['w'], n['h'])
    fig, ax = make_canvas(bounds, dpi)
    ax.add_patch(FancyBboxPatch((left, bottom), right - left, top - bottom, boxstyle='round,pad=0,rounding_size=0.08',
                                facecolor=theme.group_fill, edgecolor=theme.group_edge, linewidth=1.0, zorder=1))
    if title:
        text(ax, (left + right) / 2, top - 0.1 - len(title) * metrics.line / 2, '\n'.join(title), theme, bold=True)
    lanes = {}
    stacked = {a['id']: (a['side'], k) for side in sides.values() for k, a in enumerate(side)}
    for link in links:
        a, b = nodes[link['from']], nodes[link['to']]
        line_style, head = USECASE_LINKS[link['type']]
        label = link['label'] or ('«include»' if link['type'] == 'include' else '«extend»' if link['type'] == 'extend' else '')
        if a['shape'] == 'actor' and b['shape'] == 'actor' and a['side'] == b['side']:
            # Entre actores de un mismo lado: vertical si son vecinos; si no, por fuera de la columna.
            upper, lower = (a, b) if a['y'] > b['y'] else (b, a)
            p_up, p_low = (upper['x'], upper['y'] - upper['h'] / 2 - 0.03), (lower['x'], lower['y'] + lower['h'] / 2 + 0.03)
            if abs(stacked[a['id']][1] - stacked[b['id']][1]) == 1:
                pts = [p_up, p_low]
            else:
                outward = -1 if a['side'] == 'left' else 1
                lane = min(upper['x'], lower['x']) - max(upper['w'], lower['w']) / 2 - 0.15 if outward < 0 else \
                    max(upper['x'], lower['x']) + max(upper['w'], lower['w']) / 2 + 0.15
                ya, yb = upper['y'] + upper['h'] / 2 - 0.25, lower['y'] + lower['h'] / 2 - 0.25
                pts = [(upper['x'] + outward * 0.3, ya), (lane, ya), (lane, yb), (lower['x'] + outward * 0.3, yb)]
            draw_connector(ax, pts if upper is a else pts[::-1], theme, end=head, style=line_style)
            continue
        if a['shape'] != 'actor' and b['shape'] != 'actor' and a['col'] == b['col'] and abs(a['row'] - b['row']) > 1:
            # Entre casos no contiguos de una columna: por un carril al costado, sin cruzar otros casos.
            outward = lane_side(a)
            used = lanes.get((a['col'], outward), 0)
            lanes[(a['col'], outward)] = used + 1
            lane = a['x'] + outward * (a['w'] / 2 + 0.2 + used * 0.14)
            p1 = (a['x'] + outward * a['w'] / 2, a['y'])
            p2 = (b['x'] + outward * b['w'] / 2, b['y'])
            draw_connector(ax, [p1, (lane, p1[1]), (lane, p2[1]), p2], theme, end=head, style=line_style)
            if label:
                draw_label(ax, lane + outward * 0.06, (p1[1] + p2[1]) / 2, [label], theme, metrics, small=True, ha='left' if outward > 0 else 'right')
            continue

        def anchor(node, other):
            if node['shape'] == 'actor':
                cy = node['y'] + node['h'] / 2 - node['figure_h'] * 0.45
                return (node['x'] + (0.32 if other['x'] > node['x'] else -0.32), cy)
            if other['shape'] == 'actor':
                # A la punta del lado del actor: la línea nunca atraviesa otra elipse de la columna.
                return (node['x'] + (node['w'] / 2 if other['x'] > node['x'] else -node['w'] / 2), node['y'])
            return boundary_point(node, (other['x'], other['y']))
        p1 = anchor(a, b)
        p2 = anchor(b, a) if a['shape'] == 'actor' else anchor(b, {'x': p1[0], 'y': p1[1], 'shape': 'point'})
        draw_connector(ax, [p1, p2], theme, end=head, style=line_style)
        if label:
            draw_label(ax, (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, [label], theme, metrics, small=True)
    fill, edge = theme.scheme(0)
    for case in cases.values():
        draw_shape(ax, 'ellipse', case['x'], case['y'], case['w'], case['h'], fill, edge, theme)
        text(ax, case['x'], case['y'], '\n'.join(case['lines']), theme)
    for actor in actors.values():
        draw_actor(ax, actor['x'], actor['y'] + actor['h'] / 2, 0.55, theme.line, theme.node_lw, 4)
        text(ax, actor['x'], actor['y'] + actor['h'] / 2 - 0.63 - len(actor['lines']) * metrics.line / 2, '\n'.join(actor['lines']), theme)
    return fig


# ------------------------------------------------------------------- tree ---

def _tree_input(spec, chart_type):
    """Árbol anidado ({label, children}) o lista plana ({id, label, parent})."""
    count = [0]

    def build(raw, depth):
        if isinstance(raw, str):
            raw = {'label': raw}
        if not isinstance(raw, dict):
            raise ValueError(f'{chart_type}: cada nodo debe ser un objeto {{label, children}}')
        count[0] += 1
        if count[0] > 120:
            raise ValueError(f'{chart_type}: máximo 120 nodos; divide el diagrama')
        if depth > 8:
            raise ValueError(f'{chart_type}: máximo 8 niveles de profundidad')
        children = raw.get('children') or []
        if not isinstance(children, list):
            raise ValueError(f'{chart_type}: "children" debe ser un array')
        return {'label': as_text(raw.get('label'), 'label') or as_text(raw.get('id'), 'id'), 'detail': as_text(raw.get('detail'), 'detail'),
                'shape': raw.get('shape'), 'color': raw.get('color'), 'children': [build(c, depth + 1) for c in children]}

    if spec.get('root') is not None:
        return build(spec['root'], 0)
    flat = as_list(spec, 'nodes', chart_type, limit=120)
    by_id, roots = {}, []
    for i, raw in enumerate(flat):
        if not isinstance(raw, dict) or not as_text(raw.get('id'), 'nodes.id'):
            raise ValueError(f'{chart_type}: el nodo {i + 1} necesita "id" (y "parent", salvo la raíz)')
        node_id = as_text(raw['id'], 'nodes.id')
        by_id[node_id] = {**raw, 'children': []}
    for node_id, raw in by_id.items():
        parent = as_text(raw.get('parent'), 'nodes.parent')
        if parent:
            if parent not in by_id:
                raise ValueError(f'{chart_type}: el padre "{parent}" de "{node_id}" no existe')
            by_id[parent]['children'].append(raw)
        else:
            roots.append(raw)
    if len(roots) != 1:
        raise ValueError(f'{chart_type}: debe haber exactamente una raíz (un nodo sin "parent"); hay {len(roots)}')
    return build(roots[0], 0)


def _size_tree_node(node, metrics, depth, max_text):
    bold = depth == 0 or bool(node['detail'])
    node['lines'] = metrics.wrap(node['label'], max_text, bold=bold)
    node['detail_lines'] = metrics.wrap(node['detail'], max_text, small=True) if node['detail'] else []
    tw = max(metrics.block_width(node['lines'], bold=bold), metrics.block_width(node['detail_lines'], small=True))
    th = len(node['lines']) * metrics.line + len(node['detail_lines']) * metrics.small_line
    node['bold'] = bold
    node['w'], node['h'] = max(0.9, tw + 0.4), max(0.42, th + 0.28)
    for child in node['children']:
        _size_tree_node(child, metrics, depth + 1, max_text)


def _layout_tree(node, along_size, across_of, gap, cursor=0.0, depth=0):
    """Árbol ordenado: hojas consecutivas y cada padre centrado sobre sus hijos."""
    node['depth'] = depth
    node['c'] = across_of(depth)
    size = along_size(node)
    if not node['children']:
        node['a'] = cursor + size / 2
        return cursor + size + gap
    start = cursor
    for child in node['children']:
        cursor = _layout_tree(child, along_size, across_of, gap, cursor, depth + 1)
    center = (node['children'][0]['a'] + node['children'][-1]['a']) / 2
    if center - size / 2 < start:
        shift = start - (center - size / 2)
        _shift(node, shift)
        cursor += shift
        center += shift
    node['a'] = center
    return max(cursor, center + size / 2 + gap)


def _shift(node, delta):
    for child in node['children']:
        child['a'] += delta
        _shift(child, delta)


def _set_depths(root):
    stack = [(root, 0)]
    while stack:
        node, depth = stack.pop()
        node['depth'] = depth
        stack += [(child, depth + 1) for child in node['children']]


def _set_branches(root):
    """Cada nodo recuerda la rama del primer nivel a la que pertenece (su color)."""
    root['branch'] = -1
    for branch, child in enumerate(root['children']):
        for node in _walk(child):
            node['branch'] = branch


def _walk(node):
    yield node
    for child in node['children']:
        yield from _walk(child)


def _tree_colors(theme, node, branch):
    if node['color'] is not None:
        fill, edge = theme.resolve_color(node['color'])
        return fill, edge, theme.text
    if node['depth'] == 0:
        fill, txt = theme.header(0)
        return fill, theme.scheme(0)[1] if theme.color else theme.line, txt
    fill, edge = theme.scheme(branch + 1) if theme.color else ('#ffffff', theme.line)
    if node['depth'] > 1 and theme.color:
        fill = '#ffffff'
    return fill, edge, theme.text


def _paint_tree_node(ax, node, theme, metrics, fill, edge, txt):
    shape = canonical_shape(node['shape']) if node['shape'] else ('rounded' if node['depth'] == 0 else 'box')
    draw_shape(ax, shape, node['x'], node['y'], node['w'], node['h'], fill, edge, theme)
    label_h = len(node['lines']) * metrics.line
    detail_h = len(node['detail_lines']) * metrics.small_line
    top = node['y'] + (label_h + detail_h) / 2
    text(ax, node['x'], top - label_h / 2, '\n'.join(node['lines']), theme, bold=node['bold'], color=txt)
    if node['detail_lines']:
        text(ax, node['x'], top - label_h - detail_h / 2, '\n'.join(node['detail_lines']), theme, size=-1,
             color=theme.muted if txt == theme.text else txt)


def render_tree(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    direction = str(spec.get('direction', 'TB')).upper()
    if direction not in ('TB', 'LR'):
        raise ValueError('tree: "direction" debe ser "TB" (organigrama) o "LR" (jerarquía horizontal)')
    root = _tree_input(spec, 'tree')
    tb = direction == 'TB'
    _size_tree_node(root, metrics, 0, 1.6 if tb else 2.0)
    nodes = list(_walk(root))
    _set_depths(root)
    levels = max(n['depth'] for n in nodes) + 1
    depth_size = [max((n['h'] if tb else n['w']) for n in nodes if n['depth'] == d) for d in range(levels)]
    across_gap = 0.6 if tb else 0.55
    starts = [sum(depth_size[:d]) + across_gap * d for d in range(levels)]
    _layout_tree(root, lambda n: n['w'] if tb else n['h'], lambda d: starts[d] + depth_size[d] / 2, 0.3 if tb else 0.18)
    if not tb:
        # En horizontal cada nivel se alinea a la izquierda, como una columna.
        for n in nodes:
            n['c'] = starts[n['depth']] + n['w'] / 2
    for n in nodes:
        n['x'], n['y'] = (n['a'], -n['c']) if tb else (n['c'], -n['a'])
    bounds = Bounds()
    for n in nodes:
        bounds.add_box(n['x'], n['y'], n['w'], n['h'])
    fig, ax = make_canvas(bounds, dpi)
    _set_branches(root)
    for n in nodes:
        if not n['children']:
            continue
        # Tronco común del padre y una rama por hijo, con el color de su rama.
        stem_color = theme.line if n['depth'] == 0 or not theme.color else theme.scheme(n['branch'] + 1)[1]
        if tb:
            start = (n['x'], n['y'] - n['h'] / 2)
            mid = -(starts[n['depth']] + depth_size[n['depth']] + across_gap / 2)
            ax.plot([start[0], start[0]], [start[1], mid], color=stem_color, linewidth=1.1, zorder=2, solid_capstyle='round')
        else:
            start = (n['x'] + n['w'] / 2, n['y'])
            mid = starts[n['depth']] + depth_size[n['depth']] + across_gap / 2
            ax.plot([start[0], mid], [start[1], start[1]], color=stem_color, linewidth=1.1, zorder=2, solid_capstyle='round')
        for child in n['children']:
            edge_color = theme.scheme(child['branch'] + 1)[1] if theme.color else theme.line
            if tb:
                end = (child['x'], child['y'] + child['h'] / 2)
                pts = [(start[0], mid), (end[0], mid), end]
                drop = [(end[0], mid - 0.08), end]
            else:
                end = (child['x'] - child['w'] / 2, child['y'])
                pts = [(mid, start[1]), (mid, end[1]), end]
                drop = [(mid + 0.08, end[1]), end]
            # El riel compartido va en el color del tronco; solo la llegada a cada hijo lleva el de su rama.
            draw_connector(ax, pts, theme, end=None, color=stem_color, lw=1.1)
            if edge_color != stem_color:
                draw_connector(ax, drop, theme, end=None, color=edge_color, lw=1.1, z=2.2)
    for n in nodes:
        fill, edge, txt = _tree_colors(theme, n, n['branch'])
        _paint_tree_node(ax, n, theme, metrics, fill, edge, txt)
    return fig


def render_mindmap(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    root = _tree_input(spec, 'mindmap')
    _size_tree_node(root, metrics, 0, 1.7)
    _set_depths(root)
    root['w'], root['h'] = root['w'] + 0.3, root['h'] + 0.18
    _set_branches(root)
    # Ramas repartidas a derecha e izquierda según su número de hojas.
    leaves = lambda n: 1 if not n['children'] else sum(leaves(c) for c in n['children'])
    right, left, balance = [], [], 0
    for child in root['children']:
        (right if balance <= 0 else left).append(child)
        balance += leaves(child) if balance <= 0 else -leaves(child)
    gap = 0.55
    for side, branches in ((1, right), (-1, left)):
        if not branches:
            continue
        widths = {}
        for b in branches:
            for n in _walk(b):
                widths[n['depth']] = max(widths.get(n['depth'], 0), n['w'])
        # Distancia horizontal al centro de cada nivel (las ramas empiezan en el nivel 1).
        centers, pos = {}, root['w'] / 2 + gap
        for d in sorted(widths):
            centers[d] = pos + widths[d] / 2
            pos += widths[d] + gap
        depth_of = {id(n): n['depth'] for b in branches for n in _walk(b)}
        cursor = 0.0
        for b in branches:
            cursor = _layout_tree(b, lambda n: n['h'], lambda d: 0.0, 0.14, cursor) + 0.12
        for b in branches:
            for n in _walk(b):
                n['depth'] = depth_of[id(n)]
                n['x'], n['y'], n['side'] = side * centers[n['depth']], -(n['a'] - cursor / 2), side
    root['x'], root['y'], root['side'] = 0.0, 0.0, 0
    nodes = list(_walk(root))
    bounds = Bounds()
    for n in nodes:
        bounds.add_box(n['x'], n['y'], n['w'], n['h'])
    fig, ax = make_canvas(bounds, dpi)
    for n in nodes:
        for child in n['children']:
            side = child['side']
            color = theme.scheme(child['branch'] + 1)[1] if theme.color else theme.line
            start = (n['x'] + side * n['w'] / 2 * (0.8 if n['depth'] == 0 else 1), n['y'])
            end = (child['x'] - side * child['w'] / 2, child['y'])
            draw_connector(ax, [start, end], theme, end=None, color=color, curved=True, lw=max(0.9, 2.4 - 0.6 * n['depth']))
    for n in nodes:
        fill, edge, txt = _tree_colors(theme, n, n['branch'])
        n['shape'] = n['shape'] or 'round'
        if n['depth'] > 1:
            fill = _blend(edge, 0.93) if theme.color else '#ffffff'
        _paint_tree_node(ax, n, theme, metrics, fill, edge, txt)
    return fig


# --------------------------------------------------------------- timeline ---

def render_timeline(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    events = []
    for i, raw in enumerate(as_list(spec, 'events', 'timeline', limit=30)):
        if not isinstance(raw, dict):
            raise ValueError(f'timeline: el evento {i + 1} debe ser un objeto {{date, label, description}}')
        date = metrics.wrap(as_text(raw.get('date'), 'events.date'), 1.7, bold=True)
        label = metrics.wrap(as_text(raw.get('label'), 'events.label'), 1.7)
        desc = metrics.wrap(as_text(raw.get('description'), 'events.description'), 1.7, small=True) if raw.get('description') else []
        if not any(date + label):
            raise ValueError(f'timeline: el evento {i + 1} necesita "date" o "label"')
        w = max(metrics.block_width(date, bold=True), metrics.block_width(label), metrics.block_width(desc, small=True)) + 0.34
        h = len(date) * metrics.line + len(label) * metrics.line + len(desc) * metrics.small_line + 0.28 + (0.06 if desc else 0)
        events.append({'date': date, 'label': label, 'desc': desc, 'w': max(1.1, w), 'h': h,
                       'colors': theme.resolve_color(raw.get('color'), i if theme.color else 0)})
    step = max(0.95, (max(e['w'] for e in events) + 0.25) / 2)
    rise = 0.38
    bounds = Bounds()
    for k, e in enumerate(events):
        e['x'] = k * step
        e['up'] = k % 2 == 0
        e['y'] = (rise + e['h'] / 2) if e['up'] else -(rise + e['h'] / 2)
        bounds.add_box(e['x'], e['y'], e['w'], e['h'])
    bounds.add(-0.4, 0)
    bounds.add(events[-1]['x'] + 0.4, 0)
    fig, ax = make_canvas(bounds, dpi)
    ax.add_patch(FancyBboxPatch((-0.35, -0.025), events[-1]['x'] + 0.7, 0.05, boxstyle='round,pad=0,rounding_size=0.025',
                                facecolor=theme.group_edge if theme.color else theme.line, edgecolor='none', zorder=1))
    ax.add_patch(Polygon([(events[-1]['x'] + 0.35, 0.07), (events[-1]['x'] + 0.5, 0), (events[-1]['x'] + 0.35, -0.07)], closed=True,
                         facecolor=theme.group_edge if theme.color else theme.line, edgecolor='none', zorder=1))
    for e in events:
        fill, edge = e['colors']
        ax.plot([e['x'], e['x']], [0, e['y'] - (e['h'] / 2 if e['up'] else -e['h'] / 2)], color=edge, linewidth=1.0, zorder=1.5)
        ax.add_patch(plt.Circle((e['x'], 0), 0.085, facecolor='white', edgecolor=edge, linewidth=2.0, zorder=3))
        draw_shape(ax, 'box', e['x'], e['y'], e['w'], e['h'], fill, edge, theme, z=3)
        cursor = e['y'] + e['h'] / 2 - 0.14
        for lines, small, bold, color in ((e['date'], False, True, edge if theme.color else theme.text), (e['label'], False, False, theme.text),
                                          (e['desc'], True, False, theme.muted)):
            if not lines:
                continue
            height = len(lines) * (metrics.small_line if small else metrics.line)
            text(ax, e['x'], cursor - height / 2, '\n'.join(lines), theme, size=-1 if small else 0, bold=bold, color=color)
            cursor -= height + (0.06 if small is False and lines is e['label'] and e['desc'] else 0)
    return fig


# ------------------------------------------------------------------ gantt ---

def _parse_date(value, field):
    try:
        return datetime.date.fromisoformat(str(value).strip()[:10])
    except (TypeError, ValueError):
        raise ValueError(f'gantt: {field} debe ser una fecha AAAA-MM-DD (recibido "{value}")') from None


def _parse_duration(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return datetime.timedelta(days=float(value))
    match = re.fullmatch(r'\s*(\d+(?:\.\d+)?)\s*([dwm]?)\s*', str(value or ''))
    if not match:
        raise ValueError(f'gantt: duration debe ser un número de días o "5d", "2w", "1m" (recibido "{value}")')
    number, unit = float(match.group(1)), match.group(2) or 'd'
    return datetime.timedelta(days=number * {'d': 1, 'w': 7, 'm': 30}[unit])


def render_gantt(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    tasks, by_id = [], {}
    for i, raw in enumerate(as_list(spec, 'tasks', 'gantt', limit=60)):
        if not isinstance(raw, dict) or not as_text(raw.get('label'), 'tasks.label'):
            raise ValueError(f'gantt: la tarea {i + 1} necesita "label", "start" (o "after") y "end" (o "duration")')
        after = as_text(raw.get('after'), 'tasks.after')
        if after:
            if after not in by_id:
                raise ValueError(f'gantt: "after" de la tarea {i + 1} debe ser el id de una tarea anterior')
            start = by_id[after]['end']
        else:
            start = _parse_date(raw.get('start'), f'start de la tarea {i + 1}')
        milestone = raw.get('milestone') is True
        if milestone:
            end = start
        elif raw.get('end') is not None:
            end = _parse_date(raw.get('end'), f'end de la tarea {i + 1}')
        else:
            end = start + _parse_duration(raw.get('duration', 1))
        if end < start:
            raise ValueError(f'gantt: la tarea {i + 1} termina antes de empezar')
        progress = raw.get('progress')
        progress = max(0.0, min(100.0, float(progress))) / 100 if isinstance(progress, (int, float)) and not isinstance(progress, bool) else (1.0 if raw.get('done') is True else None)
        task = {'label': as_text(raw['label'], 'tasks.label'), 'start': start, 'end': end, 'milestone': milestone,
                'section': as_text(raw.get('section'), 'tasks.section'), 'progress': progress}
        tasks.append(task)
        if raw.get('id') is not None:
            by_id[as_text(raw['id'], 'tasks.id')] = task
    sections = []
    for t in tasks:
        if t['section'] not in sections:
            sections.append(t['section'])
    rows = []
    for k, section in enumerate(sections):
        if section:
            rows.append(('section', section, k))
        rows += [('task', t, k) for t in tasks if t['section'] == section]
    label_w = max(metrics.width(r[1]['label'] if r[0] == 'task' else r[1], bold=r[0] == 'section') for r in rows) + 0.35
    row_h = 0.3
    width = max(6.5, label_w + 4.5) if not isinstance(spec.get('figsize'), list) else float(spec['figsize'][0])
    height = row_h * len(rows) + 0.75
    fig = plt.figure(figsize=(width, height), dpi=dpi, facecolor='white')
    ax = fig.add_axes([label_w / width, 0.55 / height, 1 - label_w / width - 0.2 / width, (height - 0.75) / height])
    first, last = min(t['start'] for t in tasks), max(t['end'] for t in tasks)
    span = max((last - first).days, 1)
    pad = datetime.timedelta(days=max(1, span * 0.03))
    ax.set_xlim(mdates.date2num(first - pad), mdates.date2num(last + pad))
    ax.set_ylim(len(rows) - 0.5, -0.5)
    ax.set_yticks([])
    for side in ('top', 'right', 'left'):
        ax.spines[side].set_visible(False)
    ax.spines['bottom'].set_color(theme.group_edge)
    if span > 150:
        ax.xaxis.set_major_locator(mdates.MonthLocator())
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%m/%Y'))
    elif span > 45:
        ax.xaxis.set_major_locator(mdates.WeekdayLocator(byweekday=mdates.MO, interval=2))
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%d/%m'))
    else:
        ax.xaxis.set_major_locator(mdates.WeekdayLocator(byweekday=mdates.MO))
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%d/%m'))
    for tick in ax.get_xticklabels():
        tick.set_fontfamily(theme.font)
        tick.set_fontsize(theme.font_size - 1)
        tick.set_color(theme.muted)
    ax.tick_params(axis='x', colors=theme.group_edge, labelcolor=theme.muted, length=3)
    ax.grid(axis='x', color='#e3e7ec' if theme.color else '#dddddd', linewidth=0.7, zorder=0)
    ax.set_axisbelow(True)
    for r, (kind, item, k) in enumerate(rows):
        fill, edge = theme.scheme(k) if theme.color else ('#d9d9d9', '#000000')
        if kind == 'section':
            ax.axhspan(r - 0.5, r + 0.5, color='#f3f5f8' if theme.color else '#f2f2f2', zorder=0.5, linewidth=0)
            fig.text(0.12 / width, 1 - (0.2 + row_h * (r + 0.5)) / height, item, ha='left', va='center', fontfamily=theme.font,
                     fontsize=theme.font_size, fontweight='bold', color=edge if theme.color else theme.text)
            continue
        fig.text((label_w - 0.15) / width, 1 - (0.2 + row_h * (r + 0.5)) / height, item['label'], ha='right', va='center',
                 fontfamily=theme.font, fontsize=theme.font_size - 0.5, color=theme.text, parse_math=False)
        start, end = mdates.date2num(item['start']), mdates.date2num(item['end'])
        if item['milestone']:
            ax.scatter([start], [r], marker='D', s=70, color=edge, zorder=4, edgecolors='white', linewidths=1.0)
            continue
        ax.barh(r, end - start, left=start, height=0.56, color=fill, edgecolor=edge, linewidth=0.9, zorder=3)
        if item['progress']:
            ax.barh(r, (end - start) * item['progress'], left=start, height=0.56, color=edge, alpha=0.85 if theme.color else 0.55, edgecolor='none', zorder=3.5)
    if spec.get('today'):
        today = mdates.date2num(_parse_date(spec['today'], 'today'))
        ax.axvline(today, color='#c0392b' if theme.color else '#000000', linewidth=1.1, linestyle=(0, (4, 3)), zorder=5)
    return fig


SPECIAL_RENDERERS = {
    'sequence': render_sequence,
    'usecase': render_usecase,
    'tree': render_tree,
    'mindmap': render_mindmap,
    'timeline': render_timeline,
    'gantt': render_gantt,
}
