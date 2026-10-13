"""
diagram_renderer.py
Diagramas de funcionamiento para chart_generator.py, dibujados con matplotlib.

- diagram:  grafo dirigido (flujo, arquitectura, componentes, estados). Capas por
            camino más largo, orden dentro de cada capa por baricentro y grupos
            opcionales dibujados como un marco alrededor de sus nodos.
- sequence: diagrama de secuencia (participantes con línea de vida y mensajes).

Las cadenas visibles salen solo del spec. Las medidas se calculan en pulgadas, así
que la figura crece con el contenido y el texto conserva el tamaño del estilo.
"""
import textwrap

import matplotlib.pyplot as plt
from matplotlib.patches import Ellipse, FancyArrowPatch, FancyBboxPatch, Polygon, Rectangle

MAX_NODES = 80
MAX_EDGES = 160
MAX_PARTICIPANTS = 12
MAX_MESSAGES = 80
MAX_FIGURE_INCHES = 22.0
SHAPES = ('box', 'round', 'diamond', 'ellipse', 'cylinder', 'note')
FILL_COLORS = ['#e3f2fd', '#fde7e7', '#e8f5e9', '#fff3e0', '#f3e5f5', '#e0f7fa']


def _text(value, field):
    if value is None:
        return ''
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        raise ValueError(f'{field} debe ser texto')
    return str(value).strip()


def _wrap(label, width):
    lines = []
    for paragraph in label.split('\n'):
        lines.extend(textwrap.wrap(paragraph, width=width) or [''])
    return lines


class Metrics:
    """Medidas de texto aproximadas en pulgadas para el tamaño de fuente del estilo."""

    def __init__(self, font_size):
        self.font_size = font_size
        self.char = font_size * 0.56 / 72
        self.line = font_size * 1.35 / 72

    def box(self, lines, min_width=1.0):
        longest = max((len(line) for line in lines), default=0)
        return max(min_width, longest * self.char + 0.32), len(lines) * self.line + 0.24


def _palette(style, spec):
    custom = spec.get('colors')
    if isinstance(custom, list) and custom and all(isinstance(c, str) for c in custom):
        return custom
    return FILL_COLORS if style['palette'] == 'color' else ['white']


def _setup_axes(fig, ax, width, height):
    ax.set_xlim(0, width)
    ax.set_ylim(0, height)
    ax.set_aspect('equal')
    ax.axis('off')
    fig.patch.set_facecolor('white')
    fig.subplots_adjust(left=0, right=1, top=1, bottom=0)


def _figure(width, height, dpi):
    scale = min(1.0, MAX_FIGURE_INCHES / max(width, height))
    fig = plt.figure(figsize=(width * scale, height * scale), dpi=dpi, facecolor='white')
    return fig, fig.add_axes([0, 0, 1, 1])


# ---------------------------------------------------------------- diagram ---

def _parse_graph(spec):
    raw_nodes = spec.get('nodes')
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError('diagram: "nodes" debe ser un array no vacío de {id, label}')
    if len(raw_nodes) > MAX_NODES:
        raise ValueError(f'diagram: máximo {MAX_NODES} nodos; divide el diagrama en varios')
    groups = {}
    for i, raw in enumerate(spec.get('groups') or []):
        if not isinstance(raw, dict) or not _text(raw.get('id'), 'groups.id'):
            raise ValueError(f'diagram: el grupo {i + 1} necesita "id"')
        groups[_text(raw['id'], 'groups.id')] = {'label': _text(raw.get('label'), 'groups.label'), 'order': i}
    nodes, order = {}, []
    for i, raw in enumerate(raw_nodes):
        if isinstance(raw, str):
            raw = {'id': raw}
        if not isinstance(raw, dict):
            raise ValueError(f'diagram: el nodo {i + 1} debe ser un objeto {{id, label}}')
        node_id = _text(raw.get('id'), 'nodes.id')
        if not node_id:
            raise ValueError(f'diagram: el nodo {i + 1} necesita "id"')
        if node_id in nodes:
            raise ValueError(f'diagram: id de nodo repetido "{node_id}"')
        shape = raw.get('shape', 'box')
        if shape not in SHAPES:
            raise ValueError(f'diagram: shape "{shape}" no soportado. Usa: {", ".join(SHAPES)}')
        group = _text(raw.get('group'), 'nodes.group') or None
        if group is not None and group not in groups:
            groups[group] = {'label': '', 'order': len(groups)}
        label = _text(raw.get('label'), 'nodes.label') or node_id
        nodes[node_id] = {'id': node_id, 'label': label, 'shape': shape, 'group': group, 'index': i}
        order.append(node_id)
    raw_edges = spec.get('edges') or []
    if not isinstance(raw_edges, list):
        raise ValueError('diagram: "edges" debe ser un array de {from, to}')
    if len(raw_edges) > MAX_EDGES:
        raise ValueError(f'diagram: máximo {MAX_EDGES} conexiones')
    edges = []
    for i, raw in enumerate(raw_edges):
        if not isinstance(raw, dict):
            raise ValueError(f'diagram: la conexión {i + 1} debe ser un objeto {{from, to}}')
        source, target = _text(raw.get('from'), 'edges.from'), _text(raw.get('to'), 'edges.to')
        for end in (source, target):
            if end not in nodes:
                raise ValueError(f'diagram: la conexión {i + 1} usa el nodo "{end}", que no está en "nodes"')
        edges.append({
            'from': source, 'to': target, 'label': _text(raw.get('label'), 'edges.label'),
            'dashed': raw.get('style') == 'dashed', 'arrow': raw.get('arrow', True) is not False,
        })
    return nodes, order, edges, groups


def _layers(order, edges):
    """Capa de cada nodo por camino más largo, tras invertir las aristas que cierran ciclos."""
    succ = {n: [] for n in order}
    for edge in edges:
        if edge['from'] != edge['to']:
            succ[edge['from']].append(edge['to'])
    state, back = {}, set()
    for root in order:
        if root in state:
            continue
        state[root] = 1
        stack = [(root, iter(succ[root]))]
        while stack:
            node, children = stack[-1]
            child = next(children, None)
            if child is None:
                state[node] = 2
                stack.pop()
            elif state.get(child) == 1:
                back.add((node, child))
            elif child not in state:
                state[child] = 1
                stack.append((child, iter(succ[child])))
    forward = {n: [] for n in order}
    indegree = {n: 0 for n in order}
    for edge in edges:
        a, b = edge['from'], edge['to']
        if a == b:
            continue
        if (a, b) in back:
            a, b = b, a
        forward[a].append(b)
        indegree[b] += 1
    rank = {n: 0 for n in order}
    queue = [n for n in order if indegree[n] == 0]
    while queue:
        node = queue.pop(0)
        for child in forward[node]:
            rank[child] = max(rank[child], rank[node] + 1)
            indegree[child] -= 1
            if indegree[child] == 0:
                queue.append(child)
    return rank, back


def _order_layers(nodes, order, edges, rank, groups):
    count = max(rank.values()) + 1
    layers = [[n for n in order if rank[n] == r] for r in range(count)]
    neighbours = {n: [] for n in order}
    for edge in edges:
        if edge['from'] != edge['to']:
            neighbours[edge['from']].append(edge['to'])
            neighbours[edge['to']].append(edge['from'])

    def group_key(node_id):
        group = nodes[node_id]['group']
        return groups[group]['order'] if group is not None else -1

    for sweep in range(8):
        sequence = range(1, count) if sweep % 2 == 0 else range(count - 2, -1, -1)
        for r in sequence:
            ref = {n: i for i, n in enumerate(layers[r - 1 if sweep % 2 == 0 else r + 1])}
            position = {n: i for i, n in enumerate(layers[r])}

            def barycenter(node_id):
                linked = [ref[m] for m in neighbours[node_id] if m in ref]
                return sum(linked) / len(linked) if linked else position[node_id]
            layers[r].sort(key=lambda n: (barycenter(n), nodes[n]['index']))
    # Los nodos de un mismo grupo quedan juntos dentro de su capa.
    for layer in layers:
        first, position = {}, {}
        for i, n in enumerate(layer):
            first.setdefault(group_key(n), i)
            position[n] = i
        layer.sort(key=lambda n: (first[group_key(n)], position[n]))
    return layers


def _draw_shape(ax, node, colors, line_width):
    x, y, w, h = node['x'], node['y'], node['w'], node['h']
    fill = colors[node['color'] % len(colors)]
    common = {'facecolor': fill, 'edgecolor': 'black', 'linewidth': line_width, 'zorder': 3}
    shape = node['shape']
    if shape == 'diamond':
        patch = Polygon([(x, y + h / 2), (x + w / 2, y), (x, y - h / 2), (x - w / 2, y)], closed=True, **common)
    elif shape == 'ellipse':
        patch = Ellipse((x, y), w, h, **common)
    elif shape == 'round':
        patch = FancyBboxPatch((x - w / 2, y - h / 2), w, h, boxstyle=f'round,pad=0,rounding_size={h / 2:.3f}', **common)
    elif shape == 'cylinder':
        rim = min(0.16, h * 0.25)
        patch = Rectangle((x - w / 2, y - h / 2 + rim / 2), w, h - rim, **common)
        ax.add_patch(Ellipse((x, y - h / 2 + rim / 2), w, rim, **common))
        ax.add_patch(Ellipse((x, y + h / 2 - rim / 2), w, rim, **dict(common, zorder=4)))
    elif shape == 'note':
        fold = min(0.14, h * 0.3)
        patch = Polygon([(x - w / 2, y - h / 2), (x + w / 2, y - h / 2), (x + w / 2, y + h / 2 - fold),
                         (x + w / 2 - fold, y + h / 2), (x - w / 2, y + h / 2)], closed=True, **common)
    else:
        patch = FancyBboxPatch((x - w / 2, y - h / 2), w, h, boxstyle='round,pad=0,rounding_size=0.05', **common)
    ax.add_patch(patch)
    return patch


def render_diagram(spec, style, dpi):
    nodes, order, edges, groups = _parse_graph(spec)
    direction = str(spec.get('direction', 'TB')).upper()
    if direction not in ('TB', 'LR'):
        raise ValueError('diagram: "direction" debe ser "TB" (arriba-abajo) o "LR" (izquierda-derecha)')
    metrics = Metrics(style['font_size'])
    wrap_at = 20 if direction == 'TB' else 24
    for node in nodes.values():
        node['lines'] = _wrap(node['label'], wrap_at)
        node['w'], node['h'] = metrics.box(node['lines'], 0.9 if node['shape'] != 'diamond' else 1.2)
        if node['shape'] == 'diamond':
            node['w'], node['h'] = node['w'] * 1.45, node['h'] * 1.6
        elif node['shape'] == 'ellipse':
            node['w'], node['h'] = node['w'] * 1.2, node['h'] * 1.25
    rank, back = _layers(order, edges)
    layers = _order_layers(nodes, order, edges, rank, groups)

    # Separaciones: más espacio entre capas si las conexiones llevan rótulo.
    labelled = any(edge['label'] for edge in edges)
    group_label = metrics.line + 0.04 if any(g['label'] for g in groups.values()) else 0.0
    within_gap = 0.35 if direction == 'TB' else 0.3
    across_gap = (0.75 if labelled else 0.5) if direction == 'TB' else (1.25 if labelled else 0.7)
    group_pad = 0.18 if groups else 0.0
    if direction == 'TB':
        across_gap += group_label

    # Coordenadas a lo largo de la capa (along) y entre capas (across); la y crece hacia
    # abajo, por eso se invierte al final.
    along_extent = []
    for layer in layers:
        sizes = [nodes[n]['w'] if direction == 'TB' else nodes[n]['h'] for n in layer]
        gaps = sum(within_gap + (2 * group_pad if nodes[a]['group'] != nodes[b]['group'] else 0) for a, b in zip(layer, layer[1:]))
        along_extent.append(sum(sizes) + gaps)
    total_along = max(along_extent)
    across = 0.0
    for r, layer in enumerate(layers):
        depth = max(nodes[n]['h'] if direction == 'TB' else nodes[n]['w'] for n in layer)
        cursor = (total_along - along_extent[r]) / 2
        for i, n in enumerate(layer):
            node = nodes[n]
            node['slot'] = i / (len(layer) - 1) if len(layer) > 1 else None
            if i and node['group'] != nodes[layer[i - 1]]['group']:
                cursor += 2 * group_pad
            size = node['w'] if direction == 'TB' else node['h']
            node['along'], node['across'] = cursor + size / 2, across + depth / 2
            cursor += size + within_gap
        across += depth + across_gap
    for node in nodes.values():
        node['x'], node['y'] = (node['along'], -node['across']) if direction == 'TB' else (node['across'], -node['along'])

    def side_point(node, positive, offset=0.0):
        """Punto medio del lado derecho/izquierdo (TB) o inferior/superior (LR)."""
        if direction == 'TB':
            return (node['x'] + (node['w'] / 2 if positive else -node['w'] / 2), node['y'] + offset)
        return (node['x'] + offset, node['y'] + (-node['h'] / 2 if positive else node['h'] / 2))

    by_rank = {}
    for node in nodes.values():
        by_rank.setdefault(rank[node['id']], []).append(node)

    def blocked(node, positive):
        """Si otro nodo de su capa queda entre el nodo y el carril de ese lado."""
        others = [n for n in by_rank[rank[node['id']]] if n is not node]
        if direction == 'TB':
            return any((n['x'] > node['x']) if positive else (n['x'] < node['x']) for n in others)
        return any((n['y'] < node['y']) if positive else (n['y'] > node['y']) for n in others)

    def exit_points(node, positive, lane, outgoing):
        """Tramo del nodo al carril: por su lado si nada lo tapa en su capa; si no, por el
        hueco entre capas (debajo/derecha al salir, encima/izquierda al llegar)."""
        layer = by_rank[rank[node['id']]]
        if direction == 'TB':
            if not blocked(node, positive):
                start = side_point(node, positive)
                return [start, (lane, start[1])]
            if outgoing:
                edge_y, gap_y = node['y'] - node['h'] / 2, min(n['y'] - n['h'] / 2 for n in layer) - across_gap * 0.2
            else:
                edge_y, gap_y = node['y'] + node['h'] / 2, max(n['y'] + n['h'] / 2 for n in layer) + across_gap * 0.2
            return [(node['x'], edge_y), (node['x'], gap_y), (lane, gap_y)]
        if not blocked(node, positive):
            start = side_point(node, positive)
            return [start, (start[0], lane)]
        if outgoing:
            edge_x, gap_x = node['x'] + node['w'] / 2, max(n['x'] + n['w'] / 2 for n in layer) + across_gap * 0.2
        else:
            edge_x, gap_x = node['x'] - node['w'] / 2, min(n['x'] - n['w'] / 2 for n in layer) - across_gap * 0.2
        return [(edge_x, node['y']), (gap_x, node['y']), (gap_x, lane)]

    # Rutas: directa entre capas vecinas, curva en un par ida/vuelta, y por un carril
    # exterior para retornos y saltos de capa, que en línea recta cruzarían otros nodos.
    pairs = {(e['from'], e['to']) for e in edges}
    lanes = {True: 0, False: 0}
    routes = []
    for edge in edges:
        a, b = nodes[edge['from']], nodes[edge['to']]
        reverse = (edge['from'], edge['to']) in back
        span = abs(rank[edge['from']] - rank[edge['to']])
        if a is b:
            # Al lado opuesto al de los carriles (izquierda en TB, arriba en LR).
            loop = 0.3
            half = a['w'] / 2 if direction == 'TB' else a['h'] / 2
            inset = half / 2 if a['shape'] == 'diamond' else half * 0.134 if a['shape'] == 'ellipse' else 0.0
            quarter = a['h'] / 4 if direction == 'TB' else a['w'] / 4
            if direction == 'TB':
                p1, p2 = (a['x'] - half + inset, a['y'] + quarter), (a['x'] - half + inset, a['y'] - quarter)
                out = (-loop - inset, 0)
            else:
                p1, p2 = (a['x'] - quarter, a['y'] + half - inset), (a['x'] + quarter, a['y'] + half - inset)
                out = (0, loop + inset)
            points = [p1, (p1[0] + out[0], p1[1] + out[1]), (p2[0] + out[0], p2[1] + out[1]), p2]
            routes.append({'edge': edge, 'kind': 'path', 'points': points, 'label_side': direction == 'TB'})
        elif span == 1 and (edge['to'], edge['from']) in pairs:
            routes.append({'edge': edge, 'kind': 'curve', 'rad': 0.25})
        elif span <= 1 and not reverse:
            routes.append({'edge': edge, 'kind': 'curve', 'rad': 0.0})
        else:
            # El lado con menos nodos en medio; si empatan, el más cercano al origen.
            slot = a['slot'] if a['slot'] is not None else b['slot']
            preferred = slot >= 0.5 if slot is not None else reverse
            cost = {side: blocked(a, side) + blocked(b, side) for side in (True, False)}
            positive = preferred if cost[preferred] <= cost[not preferred] else not preferred
            lo, hi = sorted((rank[edge['from']], rank[edge['to']]))
            band = [n for n in nodes.values() if lo <= rank[n['id']] <= hi]
            step = 0.3 + lanes[positive] * 0.2
            lanes[positive] += 1
            if direction == 'TB':
                lane = max(n['x'] + n['w'] / 2 for n in band) + step if positive else min(n['x'] - n['w'] / 2 for n in band) - step
            else:
                lane = min(n['y'] - n['h'] / 2 for n in band) - step if positive else max(n['y'] + n['h'] / 2 for n in band) + step
            points = [*exit_points(a, positive, lane, True), *reversed(exit_points(b, positive, lane, False))]
            routes.append({'edge': edge, 'kind': 'path', 'points': points, 'label_side': direction == 'TB'})
    for route in routes:
        if route['kind'] == 'path':
            # El rótulo va en el tramo más largo, que es el del carril.
            points = route['points']
            (x1, y1), (x2, y2) = max(zip(points, points[1:]), key=lambda seg: abs(seg[0][0] - seg[1][0]) + abs(seg[0][1] - seg[1][1]))
            route['label_at'] = ((x1 + x2) / 2, (y1 + y2) / 2)
            # Un carril a la izquierda lleva su rótulo a la izquierda.
            route['label_left'] = direction == 'TB' and x1 < route['points'][0][0]

    # Lienzo: nodos, marcos de grupo y carriles, más un margen.
    xs = [v for n in nodes.values() for v in (n['x'] - n['w'] / 2, n['x'] + n['w'] / 2)]
    ys = [v for n in nodes.values() for v in (n['y'] - n['h'] / 2, n['y'] + n['h'] / 2 + (group_pad + group_label if n['group'] is not None else 0))]
    for route in routes:
        if route['kind'] == 'path':
            xs.extend(p[0] for p in route['points'])
            ys.extend(p[1] for p in route['points'])
    margin = 0.15 + group_pad
    side_labels = [r for r in routes if r['kind'] == 'path' and r['label_side'] and r['edge']['label']]
    room = max((min(len(r['edge']['label']), 22) * metrics.char * 0.9 + 0.15 for r in side_labels), default=0.0)
    left_room = room if any(r['label_left'] for r in side_labels) else 0.0
    right_room = room if any(not r['label_left'] for r in side_labels) else 0.0
    min_x, max_x = min(xs) - margin - left_room, max(xs) + margin + right_room
    min_y, max_y = min(ys) - margin, max(ys) + margin

    fig, ax = _figure(max_x - min_x, max_y - min_y, dpi)
    _setup_axes(fig, ax, max_x - min_x, max_y - min_y)
    ax.set_xlim(min_x, max_x)
    ax.set_ylim(min_y, max_y)
    colors = _palette(style, spec)
    group_colors = {g: i for i, g in enumerate(groups)}
    for node in nodes.values():
        node['color'] = group_colors[node['group']] + 1 if node['group'] is not None and len(colors) > 1 else 0
    font = {'fontfamily': style['font'], 'fontsize': style['font_size']}
    label_font = dict(font, fontsize=style['font_size'] - 1)
    label_box = {'boxstyle': 'round,pad=0.15', 'facecolor': 'white', 'edgecolor': 'none'}

    for group_id, group in groups.items():
        members = [n for n in nodes.values() if n['group'] == group_id]
        if not members:
            continue
        left = min(n['x'] - n['w'] / 2 for n in members) - group_pad
        right = max(n['x'] + n['w'] / 2 for n in members) + group_pad
        bottom = min(n['y'] - n['h'] / 2 for n in members) - group_pad
        top = max(n['y'] + n['h'] / 2 for n in members) + group_pad + (group_label if group['label'] else 0)
        ax.add_patch(FancyBboxPatch((left, bottom), right - left, top - bottom, boxstyle='round,pad=0,rounding_size=0.08',
                                    facecolor='#fafafa' if len(colors) > 1 else 'white', edgecolor='#555555',
                                    linewidth=0.8, linestyle='--', zorder=1))
        if group['label']:
            ax.text(left + 0.08, top - 0.05, group['label'], ha='left', va='top', fontweight='bold', zorder=2, **dict(font, fontsize=style['font_size'] - 0.5))

    patches = {}
    for node in nodes.values():
        patches[node['id']] = _draw_shape(ax, node, colors, 0.9)
        ax.text(node['x'], node['y'], '\n'.join(node['lines']), ha='center', va='center', zorder=5, linespacing=1.15, **font)

    for route in routes:
        edge = route['edge']
        line = {'color': 'black', 'linewidth': 0.9, 'linestyle': '--' if edge['dashed'] else '-'}
        head = '-|>' if edge['arrow'] else '-'
        label = '\n'.join(_wrap(edge['label'], 22)) if edge['label'] else ''
        if route['kind'] == 'curve':
            a, b = nodes[edge['from']], nodes[edge['to']]
            rad = route['rad']
            ax.add_patch(FancyArrowPatch((a['x'], a['y']), (b['x'], b['y']), patchA=patches[a['id']], patchB=patches[b['id']],
                                         arrowstyle=head, mutation_scale=11, connectionstyle=f'arc3,rad={rad}',
                                         shrinkA=2, shrinkB=2, zorder=2, **line))
            if label:
                # Punto medio de la curva de Bézier que dibuja arc3.
                dx, dy = b['x'] - a['x'], b['y'] - a['y']
                at = ((a['x'] + b['x']) / 2 + rad * dy / 2, (a['y'] + b['y']) / 2 - rad * dx / 2)
                ax.text(*at, label, ha='center', va='center', zorder=6, bbox=label_box, **label_font)
        else:
            points = route['points']
            ax.plot([p[0] for p in points[:-1]], [p[1] for p in points[:-1]], zorder=2, solid_joinstyle='miter', **line)
            ax.add_patch(FancyArrowPatch(points[-2], points[-1], arrowstyle=head, mutation_scale=11, shrinkA=0, shrinkB=1, zorder=2, **line))
            if label:
                x, y = route['label_at']
                if route['label_side']:
                    left = route['label_left']
                    ax.text(x - 0.06 if left else x + 0.06, y, label, ha='right' if left else 'left', va='center', zorder=6, bbox=label_box, **label_font)
                else:
                    ax.text(x, y, label, ha='center', va='center', zorder=6, bbox=label_box, **label_font)
    return fig


# --------------------------------------------------------------- sequence ---

def render_sequence(spec, style, dpi):
    raw_participants = spec.get('participants')
    if not isinstance(raw_participants, list) or not raw_participants:
        raise ValueError('sequence: "participants" debe ser un array no vacío de {id, label}')
    if len(raw_participants) > MAX_PARTICIPANTS:
        raise ValueError(f'sequence: máximo {MAX_PARTICIPANTS} participantes')
    participants, ids = [], {}
    for i, raw in enumerate(raw_participants):
        if isinstance(raw, str):
            raw = {'id': raw}
        if not isinstance(raw, dict) or not _text(raw.get('id'), 'participants.id'):
            raise ValueError(f'sequence: el participante {i + 1} necesita "id"')
        pid = _text(raw['id'], 'participants.id')
        if pid in ids:
            raise ValueError(f'sequence: participante repetido "{pid}"')
        ids[pid] = i
        participants.append({'id': pid, 'label': _text(raw.get('label'), 'participants.label') or pid,
                             'actor': raw.get('shape') == 'actor'})
    raw_messages = spec.get('messages')
    if not isinstance(raw_messages, list) or not raw_messages:
        raise ValueError('sequence: "messages" debe ser un array no vacío de {from, to, label}')
    if len(raw_messages) > MAX_MESSAGES:
        raise ValueError(f'sequence: máximo {MAX_MESSAGES} mensajes; divide el diagrama')
    numbered = spec.get('numbered') is True
    messages = []
    for i, raw in enumerate(raw_messages):
        if not isinstance(raw, dict):
            raise ValueError(f'sequence: el mensaje {i + 1} debe ser un objeto {{from, to, label}}')
        source, target = _text(raw.get('from'), 'messages.from'), _text(raw.get('to'), 'messages.to')
        for end in (source, target):
            if end not in ids:
                raise ValueError(f'sequence: el mensaje {i + 1} usa "{end}", que no está en "participants"')
        label = _text(raw.get('label'), 'messages.label')
        messages.append({'from': ids[source], 'to': ids[target], 'label': f'{i + 1}. {label}' if numbered else label,
                         'dashed': raw.get('style') == 'dashed'})

    metrics = Metrics(style['font_size'])
    for p in participants:
        p['lines'] = _wrap(p['label'], 18)
        p['w'], p['h'] = metrics.box(p['lines'], 1.0)
    # Cada hueco entre líneas de vida debe caber el rótulo más largo que lo cruza.
    gaps = [max(participants[i]['w'], participants[i + 1]['w']) / 2 + 0.3 for i in range(len(participants) - 1)]
    for m in messages:
        lo, hi = sorted((m['from'], m['to']))
        span = max(1, hi - lo)
        needed = min(len(m['label']), 46) * metrics.char + 0.3
        # Un mensaje a sí mismo escribe su rótulo a la derecha, en el hueco siguiente.
        for i in range(lo, min(max(hi, lo + 1), len(gaps))):
            gaps[i] = max(gaps[i], needed / span)
    margin = 0.2
    xs = [margin + participants[0]['w'] / 2]
    for gap in gaps:
        xs.append(xs[-1] + gap)
    width = xs[-1] + max(participants[-1]['w'] / 2, 0.9) + margin
    head = max(p['h'] for p in participants)
    rows = []
    for m in messages:
        lines = _wrap(m['label'], 46)
        rows.append(max(0.42, len(lines) * metrics.line + 0.2) + (0.18 if m['from'] == m['to'] else 0))
        m['lines'] = lines
    height = margin + head + 0.25 + sum(rows) + 0.2 + head + margin

    fig, ax = _figure(width, height, dpi)
    _setup_axes(fig, ax, width, height)
    colors = _palette(style, spec)
    font = {'fontfamily': style['font'], 'fontsize': style['font_size']}
    top_y = height - margin - head / 2
    bottom_y = margin + head / 2
    for x, p in zip(xs, participants):
        ax.plot([x, x], [bottom_y + head / 2, top_y - head / 2], color='#555555', linewidth=0.8, linestyle='--', zorder=1)
        for y in (top_y, bottom_y):
            ax.add_patch(FancyBboxPatch((x - p['w'] / 2, y - p['h'] / 2), p['w'], p['h'], boxstyle='round,pad=0,rounding_size=0.04',
                                        facecolor=colors[0], edgecolor='black', linewidth=0.9, zorder=3))
            ax.text(x, y, '\n'.join(p['lines']), ha='center', va='center', zorder=4, fontweight='bold' if p['actor'] else 'normal', **font)

    y = top_y - head / 2 - 0.25
    for m, row in zip(messages, rows):
        y -= row
        x1, x2 = xs[m['from']], xs[m['to']]
        text = '\n'.join(m['lines'])
        line_style = '--' if m['dashed'] else '-'
        if x1 == x2:
            loop = 0.35
            top, bottom = y + 0.16, y - 0.06
            ax.plot([x1, x1 + loop, x1 + loop], [top, top, bottom], color='black', linewidth=0.9, linestyle=line_style, zorder=2)
            ax.add_patch(FancyArrowPatch((x1 + loop, bottom), (x1, bottom), arrowstyle='-|>', mutation_scale=10, color='black',
                                         linewidth=0.9, linestyle=line_style, shrinkA=0, shrinkB=0, zorder=2))
            ax.text(x1 + loop + 0.08, (top + bottom) / 2, text, ha='left', va='center', zorder=5, **dict(font, fontsize=style['font_size'] - 1))
        else:
            ax.add_patch(FancyArrowPatch((x1, y), (x2, y), arrowstyle='-|>', mutation_scale=11, color='black', linewidth=0.9,
                                         linestyle=line_style, shrinkA=0, shrinkB=0, zorder=2))
            ax.text((x1 + x2) / 2, y + 0.05, text, ha='center', va='bottom', zorder=5, linespacing=1.1,
                    bbox={'boxstyle': 'round,pad=0.1', 'facecolor': 'white', 'edgecolor': 'none'},
                    **dict(font, fontsize=style['font_size'] - 1))
    return fig


DIAGRAM_RENDERERS = {'diagram': render_diagram, 'sequence': render_sequence}
