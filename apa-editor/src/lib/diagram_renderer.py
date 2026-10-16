"""
diagram_renderer.py
Diagramas de funcionamiento para chart_generator.py.

Grafos con disposición automática por capas (diagram_layout.LayeredGraph):
- diagram / flowchart: flujo, arquitectura, componentes, despliegue (formas UML y de flujo).
- state: máquina de estados (inicial, final, decisión, acciones por estado).
- class: diagrama de clases UML (herencia, implementación, composición, agregación…).
- er: entidad-relación con notación pata de gallo.

Los de disposición propia están en diagram_special.py (sequence, usecase, tree,
mindmap, timeline, gantt). Las cadenas visibles salen solo del spec.
"""
from matplotlib.patches import FancyBboxPatch

from diagram_layout import (LayeredGraph, as_direction, as_list, as_text, canonical_shape, draw_connector, draw_label, draw_shape,
                            make_canvas, text)
from diagram_special import SPECIAL_RENDERERS
from diagram_theme import Metrics, Theme

MAX_NODES = 80
MAX_EDGES = 160
LINE_STYLES = ('solid', 'dashed', 'dotted')


# ---------------------------------------------------------------- parsing ---

def parse_groups(spec, chart_type):
    groups = {}
    for i, raw in enumerate(as_list(spec, 'groups', chart_type, required=False)):
        if not isinstance(raw, dict) or not as_text(raw.get('id'), 'groups.id'):
            raise ValueError(f'{chart_type}: el grupo {i + 1} necesita "id"')
        groups[as_text(raw['id'], 'groups.id')] = {'label': as_text(raw.get('label'), 'groups.label'), 'order': i, 'color': raw.get('color')}
    return groups


def unique_id(raw, i, field, seen, chart_type):
    node_id = as_text(raw.get('id'), f'{field}.id')
    if not node_id:
        raise ValueError(f'{chart_type}: el elemento {i + 1} de "{field}" necesita "id"')
    if node_id in seen:
        raise ValueError(f'{chart_type}: id repetido "{node_id}"')
    return node_id


def check_endpoints(edges, nodes, chart_type, key):
    for i, edge in enumerate(edges):
        for end in (edge['from'], edge['to']):
            if end not in nodes:
                raise ValueError(f'{chart_type}: el elemento {i + 1} de "{key}" usa "{end}", que no está definido')


# --------------------------------------------------------------- painting ---

def paint_groups(ax, graph, theme, metrics):
    for group_id, (left, bottom, right, top) in graph.group_frames().items():
        group = graph.groups[group_id]
        fill, edge = theme.resolve_color(group.get('color'), group['order'] + 1) if theme.color else ('#ffffff', theme.group_edge)
        ax.add_patch(FancyBboxPatch((left, bottom), right - left, top - bottom, boxstyle='round,pad=0,rounding_size=0.1',
                                    facecolor=_soft(fill) if theme.color else fill, edgecolor=edge, linewidth=0.9,
                                    linestyle=(0, (5, 3)), zorder=1))
        if group['label']:
            text(ax, left + 0.12, top - 0.07, group['label'], theme, size=-0.5, bold=True, color=edge if theme.color else theme.text, ha='left', va='top', z=1.5)


def _soft(color):
    from diagram_theme import _blend
    return _blend(color, 0.55)


def paint_edges(ax, graph, theme, metrics):
    notes = []
    for edge in graph.edges:
        draw_connector(ax, edge['points'], theme, start=edge.get('start'), end=edge.get('end', 'arrow'), style=edge.get('style', 'solid'))
        if edge.get('label_lines'):
            x, y, ha = graph.label_position(edge)
            draw_label(ax, x, y, edge['label_lines'], theme, metrics, ha=ha)
        for key, index in (('start_text', 0), ('end_text', -1)):
            if edge.get(key):
                _end_note(ax, edge['points'], index, edge[key], theme, metrics, notes)


def _end_note(ax, points, index, value, theme, metrics, notes):
    """Multiplicidad junto a un extremo del conector, sin pisar las ya colocadas en `notes`."""
    path = points if index == 0 else points[::-1]
    tip, other = path[0], path[1]
    dx, dy = other[0] - tip[0], other[1] - tip[1]
    length = max((dx ** 2 + dy ** 2) ** 0.5, 1e-9)
    ux, uy = dx / length, dy / length
    # Del lado contrario al giro siguiente, para no quedar encima del conector.
    px, py = -uy, ux
    if len(path) > 2 and (path[2][0] - other[0]) * px + (path[2][1] - other[1]) * py > 0:
        px, py = -px, -py
    along = min(0.2, length / 2)
    half_w, half_h = metrics.width(value, small=True) / 2 + 0.03, metrics.small_line / 2
    for sign in (1, -1):
        offset = max(0.11, half_w + 0.04) if abs(px) > 0.5 else 0.11
        x, y = tip[0] + ux * along + px * sign * offset, tip[1] + uy * along + py * sign * offset
        box = (x - half_w, y - half_h, x + half_w, y + half_h)
        if not any(box[0] < b[2] and b[0] < box[2] and box[1] < b[3] and b[1] < box[3] for b in notes):
            break
    else:
        x, y = tip[0] + ux * along + px * 0.11, tip[1] + uy * along + py * 0.11
        box = (x - half_w, y - half_h, x + half_w, y + half_h)
    notes.append(box)
    text(ax, x, y, value, theme, size=-1.5, color=theme.muted, z=6)


def finish(graph, theme, metrics, dpi, paint_node):
    fig, ax = make_canvas(graph.bounds(), dpi)
    paint_groups(ax, graph, theme, metrics)
    paint_edges(ax, graph, theme, metrics)
    for node in graph.nodes.values():
        paint_node(ax, node)
    return fig


# ------------------------------------------------------------ flow graph ---

def _arrow_ends(raw):
    arrow = raw.get('arrow', True)
    head = 'open' if raw.get('head') == 'open' else 'arrow'
    if arrow is False or arrow == 'none':
        return None, None
    if arrow == 'both':
        return head, head
    if arrow == 'start':
        return head, None
    return None, head


def size_flow_node(node, metrics, max_text):
    shape = node['shape']
    if shape in ('start', 'end'):
        node['w'] = node['h'] = 0.28 if shape == 'start' else 0.32
        node['lines'], node['detail_lines'] = [], []
        return
    node['lines'] = metrics.wrap(node['label'], max_text, bold=bool(node['detail']))
    node['detail_lines'] = metrics.wrap(node['detail'], max_text, small=True) if node['detail'] else []
    tw = max(metrics.block_width(node['lines'], bold=bool(node['detail'])), metrics.block_width(node['detail_lines'], small=True))
    th = len(node['lines']) * metrics.line + len(node['detail_lines']) * metrics.small_line + (0.04 if node['detail_lines'] else 0)
    w, h = max(1.0, tw + 0.42), max(0.46, th + 0.3)
    extra = {'parallelogram': (0.38, 0), 'hexagon': (0.36, 0), 'cylinder': (0, 0.22), 'queue': (0.22, 0), 'document': (0, 0.12),
             'note': (0.12, 0), 'node': (0.14, 0.12), 'package': (0, 0.16), 'component': (0.26, 0.06), 'subroutine': (0.18, 0)}
    if shape == 'diamond':
        w, h = max(1.1, tw * 1.5 + 0.45), max(0.72, th * 1.7 + 0.32)
    elif shape in ('ellipse', 'cloud'):
        w, h = tw * (1.28 if shape == 'ellipse' else 1.45) + 0.42, th * (1.4 if shape == 'ellipse' else 1.6) + 0.34
    elif shape == 'circle':
        w = h = max(0.6, max(tw, th) * 1.12 + 0.3)
    elif shape == 'actor':
        node['figure_h'], node['figure_w'] = 0.55, 0.5
        w, h = max(0.6, tw + 0.1), 0.55 + 0.08 + th
    else:
        dw, dh = extra.get(shape, (0, 0))
        w, h = w + dw, h + dh
    node['w'], node['h'] = w, h


def paint_flow_node(ax, node, theme, metrics):
    shape = node['shape']
    fill, edge = node['colors']
    if shape == 'start':
        draw_shape(ax, 'start', node['x'], node['y'], node['w'], node['h'], theme.line, theme.line, theme)
        return
    if shape == 'end':
        draw_shape(ax, 'end', node['x'], node['y'], node['w'], node['h'], 'white', theme.line, theme)
        return
    draw_shape(ax, shape, node['x'], node['y'], node['w'], node['h'], fill, edge, theme)
    x, y = node['x'], node['y']
    label_h = len(node['lines']) * metrics.line
    detail_h = len(node['detail_lines']) * metrics.small_line
    total = label_h + (detail_h + 0.04 if detail_h else 0)
    if shape == 'actor':
        y = node['y'] + node['h'] / 2 - node['figure_h'] - 0.08 - total / 2
    elif shape == 'cylinder':
        y -= min(0.09, node['h'] * 0.18) / 2
    elif shape == 'package':
        y -= min(0.14, node['h'] * 0.25) / 2
    elif shape == 'node':
        x -= 0.06
        y -= 0.06
    elif shape == 'component':
        x -= 0.08
    elif shape == 'document':
        y += 0.03
    top = y + total / 2
    text(ax, x, top - label_h / 2, '\n'.join(node['lines']), theme, bold=bool(node['detail_lines']))
    if node['detail_lines']:
        text(ax, x, top - label_h - 0.04 - detail_h / 2, '\n'.join(node['detail_lines']), theme, size=-1, color=theme.muted)


def render_flow(spec, style, dpi, chart_type='diagram'):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    direction = as_direction(spec, chart_type, 'TB')
    groups = parse_groups(spec, chart_type)
    max_text = 1.75 if direction == 'TB' else 1.9
    nodes = {}
    for i, raw in enumerate(as_list(spec, 'nodes', chart_type, limit=MAX_NODES)):
        if isinstance(raw, str):
            raw = {'id': raw}
        if not isinstance(raw, dict):
            raise ValueError(f'{chart_type}: el nodo {i + 1} debe ser un objeto {{id, label}}')
        node_id = unique_id(raw, i, 'nodes', nodes, chart_type)
        shape = canonical_shape(raw.get('shape', 'box'))
        group = as_text(raw.get('group'), 'nodes.group') or None
        if group is not None and group not in groups:
            groups[group] = {'label': '', 'order': len(groups), 'color': None}
        label = as_text(raw.get('label'), 'nodes.label')
        node = {'id': node_id, 'shape': shape, 'group': group, 'index': i, 'label': label if label or shape in ('start', 'end') else node_id,
                'detail': as_text(raw.get('detail'), 'nodes.detail'), 'group_order': groups[group]['order'] if group else -1}
        default = groups[group]['order'] + 1 if group is not None and theme.color else 0
        node['colors'] = theme.resolve_color(raw.get('color'), default)
        size_flow_node(node, metrics, max_text)
        nodes[node_id] = node
    edges = []
    for i, raw in enumerate(as_list(spec, 'edges', chart_type, required=False, limit=MAX_EDGES)):
        if not isinstance(raw, dict):
            raise ValueError(f'{chart_type}: la conexión {i + 1} debe ser un objeto {{from, to}}')
        style_name = raw.get('style', 'solid')
        if style_name not in LINE_STYLES:
            raise ValueError(f'{chart_type}: style "{style_name}" no soportado; usa solid, dashed o dotted')
        start, end = _arrow_ends(raw)
        label = as_text(raw.get('label'), 'edges.label')
        edges.append({'from': as_text(raw.get('from'), 'edges.from'), 'to': as_text(raw.get('to'), 'edges.to'), 'style': style_name,
                      'start': start, 'end': end, 'label_lines': metrics.wrap(label, 1.5, small=True) if label else []})
    check_endpoints(edges, nodes, chart_type, 'edges')
    graph = LayeredGraph(nodes, edges, groups, direction, metrics, ports='bus')
    return finish(graph, theme, metrics, dpi, lambda ax, node: paint_flow_node(ax, node, theme, metrics))


def render_diagram(spec, style, dpi):
    return render_flow(spec, style, dpi, 'diagram')


def render_flowchart(spec, style, dpi):
    return render_flow(spec, style, dpi, 'flowchart')


# ------------------------------------------------------------------ state ---

def render_state(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    direction = as_direction(spec, 'state', 'LR')
    groups = parse_groups(spec, 'state')
    nodes = {}
    for i, raw in enumerate(as_list(spec, 'states', 'state', limit=MAX_NODES)):
        if isinstance(raw, str):
            raw = {'id': raw}
        if not isinstance(raw, dict):
            raise ValueError(f'state: el estado {i + 1} debe ser un objeto {{id, label}}')
        node_id = unique_id(raw, i, 'states', nodes, 'state')
        kind = raw.get('type', 'state')
        if kind not in ('state', 'initial', 'final', 'choice'):
            raise ValueError('state: "type" debe ser state, initial, final o choice')
        label = as_text(raw.get('label'), 'states.label') or ('' if kind in ('initial', 'final', 'choice') else node_id)
        actions = [as_text(a, 'states.actions') for a in (raw.get('actions') or []) if as_text(a, 'states.actions')]
        group = as_text(raw.get('group'), 'states.group') or None
        if group is not None and group not in groups:
            groups[group] = {'label': '', 'order': len(groups), 'color': None}
        node = {'id': node_id, 'index': i, 'kind': kind, 'group': group, 'group_order': groups[group]['order'] if group else -1,
                'shape': {'initial': 'start', 'final': 'end', 'choice': 'diamond', 'state': 'rounded'}[kind]}
        node['colors'] = theme.resolve_color(raw.get('color'), (groups[group]['order'] + 1) if group and theme.color else 0)
        if kind in ('initial', 'final'):
            node['w'] = node['h'] = 0.28 if kind == 'initial' else 0.32
            node['lines'] = []
        elif kind == 'choice':
            node['lines'] = metrics.wrap(label, 1.2, small=True) if label else []
            node['w'], node['h'] = 0.42, 0.42
        else:
            node['lines'] = metrics.wrap(label, 1.8, bold=True)
            node['actions'] = [line for action in actions for line in metrics.wrap(action, 2.2, small=True)]
            tw = max(metrics.block_width(node['lines'], bold=True), metrics.block_width(node['actions'], small=True))
            node['header_h'] = len(node['lines']) * metrics.line + 0.2
            node['w'] = max(1.1, tw + 0.4)
            node['h'] = node['header_h'] + (len(node['actions']) * metrics.small_line + 0.18 if node['actions'] else 0.12)
        nodes[node_id] = node
    edges = []
    for i, raw in enumerate(as_list(spec, 'transitions', 'state', required=False, limit=MAX_EDGES)):
        if not isinstance(raw, dict):
            raise ValueError(f'state: la transición {i + 1} debe ser un objeto {{from, to, label}}')
        label = as_text(raw.get('label'), 'transitions.label')
        edges.append({'from': as_text(raw.get('from'), 'transitions.from'), 'to': as_text(raw.get('to'), 'transitions.to'),
                      'style': 'dashed' if raw.get('style') == 'dashed' else 'solid', 'end': 'arrow',
                      'label_lines': metrics.wrap(label, 1.6, small=True) if label else []})
    check_endpoints(edges, nodes, 'state', 'transitions')
    graph = LayeredGraph(nodes, edges, groups, direction, metrics, ports='bus')

    def paint(ax, node):
        fill, edge = node['colors']
        if node['kind'] == 'initial':
            draw_shape(ax, 'start', node['x'], node['y'], node['w'], node['h'], theme.line, theme.line, theme)
        elif node['kind'] == 'final':
            draw_shape(ax, 'end', node['x'], node['y'], node['w'], node['h'], 'white', theme.line, theme)
        elif node['kind'] == 'choice':
            draw_shape(ax, 'diamond', node['x'], node['y'], node['w'], node['h'], fill, edge, theme)
            if node['lines']:
                text(ax, node['x'], node['y'] + node['h'] / 2 + 0.05, '\n'.join(node['lines']), theme, size=-1, va='bottom', color=theme.muted)
        else:
            draw_shape(ax, 'rounded', node['x'], node['y'], node['w'], node['h'], fill, edge, theme)
            top = node['y'] + node['h'] / 2
            name_y = top - node['header_h'] / 2 if node['actions'] else node['y']
            text(ax, node['x'], name_y, '\n'.join(node['lines']), theme, bold=True)
            if node['actions']:
                divider = top - node['header_h']
                ax.plot([node['x'] - node['w'] / 2, node['x'] + node['w'] / 2], [divider, divider], color=edge, linewidth=0.8, zorder=4)
                text(ax, node['x'] - node['w'] / 2 + 0.16, divider - 0.09, '\n'.join(node['actions']), theme, size=-1, ha='left', va='top', color=theme.muted)
    return finish(graph, theme, metrics, dpi, paint)


# ------------------------------------------------------------------ class ---

CLASS_RELATIONS = {
    # tipo: (estilo, punta en "from", punta en "to", arriba en la disposición)
    'inheritance': ('solid', None, 'triangle', 'to'),
    'implementation': ('dashed', None, 'triangle', 'to'),
    'composition': ('solid', 'diamond', None, 'from'),
    'aggregation': ('solid', 'diamond_open', None, 'from'),
    'association': ('solid', None, None, 'from'),
    'dependency': ('dashed', None, 'open', 'from'),
}
STEREOTYPE_COLORS = {'interface': 3, 'abstract': 5, 'enum': 2, 'enumeration': 2}


def compartment_block(ax, node, theme, metrics, header_fill, header_text, sections, header_lines, italic=False):
    """Caja con cabecera de color y compartimentos (clases y entidades)."""
    x, y, w, h = node['x'], node['y'], node['w'], node['h']
    left, top = x - w / 2, y + h / 2
    edge = node['border']
    if theme.shadow:
        ax.add_patch(FancyBboxPatch((left + 0.03, y - h / 2 - 0.035), w, h, boxstyle='round,pad=0,rounding_size=0.05',
                                    facecolor='#000000', edgecolor='none', alpha=0.11, zorder=2.6))
    ax.add_patch(FancyBboxPatch((left, y - h / 2), w, h, boxstyle='round,pad=0,rounding_size=0.05', facecolor='white', edgecolor='none', zorder=3))
    header_h = node['header_h']
    ax.add_patch(FancyBboxPatch((left, top - header_h), w, header_h, boxstyle='round,pad=0,rounding_size=0.05', facecolor=header_fill, edgecolor='none', zorder=3.1))
    if sections:
        ax.add_patch(FancyBboxPatch((left, top - header_h), w, min(0.06, header_h / 2), boxstyle='square,pad=0', facecolor=header_fill, edgecolor='none', zorder=3.15))
    cursor = top - 0.1
    for line, small, bold in header_lines:
        height = metrics.small_line if small else metrics.line
        text(ax, x, cursor - height / 2, line, theme, size=-1 if small else 0, bold=bold, italic=italic and bold, color=header_text, z=4)
        cursor -= height
    cursor = top - header_h
    for rows in sections:
        ax.plot([left, left + w], [cursor, cursor], color=edge, linewidth=0.8, zorder=3.6)
        cursor -= 0.08
        for row in rows:
            row(ax, cursor - metrics.small_line * 1.2 / 2)
            cursor -= metrics.small_line * 1.2
        cursor -= 0.06
    ax.add_patch(FancyBboxPatch((left, y - h / 2), w, h, boxstyle='round,pad=0,rounding_size=0.05', facecolor='none', edgecolor=edge, linewidth=theme.node_lw, zorder=3.7))


def render_class(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    direction = as_direction(spec, 'class', 'TB')
    groups = parse_groups(spec, 'class')
    nodes = {}
    for i, raw in enumerate(as_list(spec, 'classes', 'class', limit=60)):
        if not isinstance(raw, dict):
            raise ValueError(f'class: la clase {i + 1} debe ser un objeto {{id, name, attributes, methods}}')
        node_id = unique_id(raw, i, 'classes', nodes, 'class')
        name = as_text(raw.get('name'), 'classes.name') or node_id
        stereotype = as_text(raw.get('stereotype'), 'classes.stereotype')
        attributes = [as_text(a, 'classes.attributes') for a in (raw.get('attributes') or [])]
        methods = [as_text(m, 'classes.methods') for m in (raw.get('methods') or [])]
        group = as_text(raw.get('group'), 'classes.group') or None
        if group is not None and group not in groups:
            groups[group] = {'label': '', 'order': len(groups), 'color': None}
        header = ([(f'«{stereotype}»', True, False)] if stereotype else []) + [(name, False, True)]
        tw = max([metrics.width(line, bold=bold, small=small) for line, small, bold in header]
                 + [metrics.width(m, small=True) for m in attributes + methods])
        index = STEREOTYPE_COLORS.get(stereotype.lower(), 0) if theme.color else 0
        header_fill, header_text = theme.header(index) if raw.get('color') is None else (theme.resolve_color(raw['color'])[1], '#ffffff')
        node = {'id': node_id, 'index': i, 'group': group, 'group_order': groups[group]['order'] if group else -1, 'shape': 'box',
                'header': header, 'attributes': attributes, 'methods': methods, 'abstract': stereotype.lower() == 'abstract',
                'header_fill': header_fill, 'header_text': header_text, 'border': theme.scheme(index)[1] if theme.color else '#000000'}
        node['header_h'] = sum(metrics.small_line if small else metrics.line for _, small, _ in header) + 0.2
        rows = lambda items: max(1, len(items)) * metrics.small_line * 1.2 + 0.14 if items else 0.16
        node['w'] = max(1.4, tw + 0.36)
        # Sin atributos ni métodos (clase externa o de framework): solo el nombre, sin compartimentos vacíos.
        node['h'] = node['header_h'] + (rows(attributes) + rows(methods) if attributes or methods else 0)
        nodes[node_id] = node
    edges = []
    for i, raw in enumerate(as_list(spec, 'relations', 'class', required=False, limit=MAX_EDGES)):
        if not isinstance(raw, dict):
            raise ValueError(f'class: la relación {i + 1} debe ser un objeto {{from, to, type}}')
        kind = raw.get('type', 'association')
        if kind not in CLASS_RELATIONS:
            raise ValueError(f'class: type "{kind}" no soportado. Usa: {", ".join(CLASS_RELATIONS)}')
        line_style, start, end, upper = CLASS_RELATIONS[kind]
        if kind == 'association' and raw.get('directed'):
            end = 'open'
        source, target = as_text(raw.get('from'), 'relations.from'), as_text(raw.get('to'), 'relations.to')
        label = as_text(raw.get('label'), 'relations.label')
        edge = {'from': source, 'to': target, 'style': line_style, 'start': start, 'end': end,
                'label_lines': metrics.wrap(label, 1.5, small=True) if label else [],
                'start_text': as_text(raw.get('from_multiplicity'), 'relations.from_multiplicity'),
                'end_text': as_text(raw.get('to_multiplicity'), 'relations.to_multiplicity')}
        if upper == 'to':
            edge['rank_from'], edge['rank_to'] = target, source
        edges.append(edge)
    check_endpoints(edges, nodes, 'class', 'relations')
    graph = LayeredGraph(nodes, edges, groups, direction, metrics, ports='spread', along_gap=0.6, label_room=0.15)

    def paint(ax, node):
        def member(value):
            return lambda ax, y: text(ax, node['x'] - node['w'] / 2 + 0.14, y, value, theme, size=-1, ha='left', z=4)
        sections = [[member(a) for a in node['attributes']], [member(m) for m in node['methods']]] if node['attributes'] or node['methods'] else []
        compartment_block(ax, node, theme, metrics, node['header_fill'], node['header_text'], sections, node['header'], italic=node['abstract'])
    return finish(graph, theme, metrics, dpi, paint)


# --------------------------------------------------------------------- er ---

CARDINALITY = {'1': 'only_one', '0..1': 'zero_or_one', '0,1': 'zero_or_one', '1..n': 'one_or_many', '1..*': 'one_or_many',
               '0..n': 'zero_or_many', '0..*': 'zero_or_many', 'n': 'many', 'm': 'many', '*': 'many'}
ER_ENDS = ('only_one', 'one', 'zero_or_one', 'many', 'one_or_many', 'zero_or_many')


def _cardinality(raw, i):
    value = as_text(raw.get('cardinality', '1:N'), 'relationships.cardinality').lower().replace(' ', '')
    parts = value.split(':')
    if len(parts) != 2 or any(part not in CARDINALITY for part in parts):
        raise ValueError(f'er: la relación {i + 1} tiene cardinality "{value}"; usa p. ej. "1:N", "1:1", "N:M", "0..1:N", "1:0..N"')
    start, end = (CARDINALITY[p] for p in parts)
    for key, current in (('from_end', start), ('to_end', end)):
        if raw.get(key) is not None and raw[key] not in ER_ENDS:
            raise ValueError(f'er: {key} debe ser uno de {", ".join(ER_ENDS)}')
    return raw.get('from_end') or start, raw.get('to_end') or end


def render_er(spec, style, dpi):
    theme = Theme(style, spec)
    metrics = Metrics(theme)
    direction = as_direction(spec, 'er', 'LR')
    groups = parse_groups(spec, 'er')
    nodes = {}
    for i, raw in enumerate(as_list(spec, 'entities', 'er', limit=50)):
        if not isinstance(raw, dict):
            raise ValueError(f'er: la entidad {i + 1} debe ser un objeto {{id, name, attributes}}')
        node_id = unique_id(raw, i, 'entities', nodes, 'er')
        name = as_text(raw.get('name'), 'entities.name') or node_id
        rows = []
        for attr in raw.get('attributes') or []:
            if isinstance(attr, str):
                parts = attr.split()
                attr = {'name': parts[0] if parts else '', 'type': ' '.join(p for p in parts[1:] if p.upper() not in ('PK', 'FK', 'UK')),
                        'key': ','.join(p.upper() for p in parts[1:] if p.upper() in ('PK', 'FK', 'UK'))}
            if not isinstance(attr, dict):
                raise ValueError(f'er: los atributos de "{name}" deben ser objetos {{name, type, key}} o textos "nombre tipo PK"')
            rows.append((as_text(attr.get('key'), 'attributes.key').upper(), as_text(attr.get('name'), 'attributes.name'), as_text(attr.get('type'), 'attributes.type')))
        group = as_text(raw.get('group'), 'entities.group') or None
        if group is not None and group not in groups:
            groups[group] = {'label': '', 'order': len(groups), 'color': None}
        key_w = max((metrics.width(k, bold=True, small=True) for k, _, _ in rows if k), default=0)
        name_w = max((metrics.width(n, small=True) for _, n, _ in rows), default=0)
        type_w = max((metrics.width(t, small=True) for _, _, t in rows if t), default=0)
        index = (groups[group]['order'] + 1 if group else 0) if theme.color else 0
        header_fill, header_text = theme.header(index)
        node = {'id': node_id, 'index': i, 'group': group, 'group_order': groups[group]['order'] if group else -1, 'shape': 'box', 'rows': rows,
                'key_w': key_w + 0.12 if key_w else 0, 'name_w': name_w, 'header_fill': header_fill, 'header_text': header_text,
                'border': theme.scheme(index)[1] if theme.color else '#000000', 'header': [(name, False, True)]}
        node['header_h'] = metrics.line + 0.2
        node['w'] = max(1.5, metrics.width(name, bold=True) + 0.4, node['key_w'] + name_w + (type_w + 0.25 if type_w else 0) + 0.32)
        node['h'] = node['header_h'] + (len(rows) * metrics.small_line * 1.2 + 0.14 if rows else 0.16)
        nodes[node_id] = node
    edges = []
    for i, raw in enumerate(as_list(spec, 'relationships', 'er', required=False, limit=MAX_EDGES)):
        if not isinstance(raw, dict):
            raise ValueError(f'er: la relación {i + 1} debe ser un objeto {{from, to, cardinality}}')
        start, end = _cardinality(raw, i)
        label = as_text(raw.get('label'), 'relationships.label')
        edges.append({'from': as_text(raw.get('from'), 'relationships.from'), 'to': as_text(raw.get('to'), 'relationships.to'),
                      'style': 'dashed' if raw.get('identifying') is False else 'solid', 'start': start, 'end': end,
                      'label_lines': metrics.wrap(label, 1.4, small=True) if label else []})
    check_endpoints(edges, nodes, 'er', 'relationships')
    graph = LayeredGraph(nodes, edges, groups, direction, metrics, ports='spread', along_gap=0.5, label_room=0.25)

    def paint(ax, node):
        left = node['x'] - node['w'] / 2

        def row(key, name, kind):
            def draw(ax, y):
                if key:
                    text(ax, left + 0.14, y, key, theme, size=-1.5, bold=True, ha='left', color=node['border'] if theme.color else theme.text, z=4)
                text(ax, left + 0.14 + node['key_w'], y, name, theme, size=-1, bold='PK' in key, ha='left', z=4)
                if kind:
                    text(ax, node['x'] + node['w'] / 2 - 0.14, y, kind, theme, size=-1, ha='right', color=theme.muted, z=4)
            return draw
        compartment_block(ax, node, theme, metrics, node['header_fill'], node['header_text'], [[row(*r) for r in node['rows']]], node['header'])
    return finish(graph, theme, metrics, dpi, paint)


DIAGRAM_RENDERERS = {
    'diagram': render_diagram,
    'flowchart': render_flowchart,
    'state': render_state,
    'class': render_class,
    'er': render_er,
    **SPECIAL_RENDERERS,
}
