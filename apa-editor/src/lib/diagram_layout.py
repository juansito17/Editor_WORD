"""
diagram_layout.py
Motor común de los diagramas: formas, puntas de flecha, conectores y disposición por
capas (Sugiyama simplificado) con rutas ortogonales.

Todas las medidas están en pulgadas. La disposición trabaja en coordenadas propias
(a = a lo largo de la capa, c = a través de las capas, creciendo en el sentido del
flujo) y las convierte a x/y al final, así TB y LR comparten el mismo código.
"""
import math

import matplotlib.pyplot as plt
from matplotlib.patches import Circle, Ellipse, FancyBboxPatch, PathPatch, Polygon
from matplotlib.path import Path

MAX_FIGURE_INCHES = 24.0
CORNER_RADIUS = 0.07

# ---------------------------------------------------------------- input ---

def as_text(value, field):
    if value is None:
        return ''
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError(f'{field} debe ser texto')
    return str(value).strip()


def as_list(spec, key, chart_type, required=True, limit=None):
    value = spec.get(key)
    if value is None and not required:
        return []
    if not isinstance(value, list) or (required and not value):
        raise ValueError(f'{chart_type}: "{key}" debe ser un array no vacío')
    if limit and len(value) > limit:
        raise ValueError(f'{chart_type}: máximo {limit} elementos en "{key}"; divide el diagrama en varios')
    return value


def as_direction(spec, chart_type, default):
    direction = str(spec.get('direction', default)).upper()
    if direction not in ('TB', 'LR'):
        raise ValueError(f'{chart_type}: "direction" debe ser "TB" (arriba-abajo) o "LR" (izquierda-derecha)')
    return direction


# --------------------------------------------------------------- shapes ---

SHAPES = (
    'box', 'rounded', 'round', 'diamond', 'ellipse', 'circle', 'cylinder', 'database', 'queue',
    'document', 'note', 'parallelogram', 'hexagon', 'subroutine', 'component', 'node', 'package',
    'cloud', 'start', 'end', 'actor', 'external',
)
SHAPE_ALIASES = {'database': 'cylinder', 'decision': 'diamond', 'process': 'box', 'io': 'parallelogram',
                 'data': 'parallelogram', 'terminal': 'round', 'state': 'rounded', 'server': 'node'}
# Formas que solo tienen un punto de conexión por lado (su centro).
CENTER_PORTS = {'diamond', 'ellipse', 'circle', 'start', 'end', 'actor', 'hexagon', 'cloud'}
NO_SHADOW = {'start', 'end', 'actor'}


def canonical_shape(shape):
    shape = SHAPE_ALIASES.get(shape, shape)
    if shape not in SHAPES:
        raise ValueError(f'shape "{shape}" no soportado. Usa: {", ".join(s for s in SHAPES if s != "database")}')
    return shape


def _arc(cx, cy, rx, ry, start, end, steps=28):
    return [(cx + rx * math.cos(math.radians(start + (end - start) * i / steps)),
             cy + ry * math.sin(math.radians(start + (end - start) * i / steps))) for i in range(steps + 1)]


def shape_outline(shape, x, y, w, h):
    """Contorno principal de la forma como lista de puntos (o None si usa un patch propio)."""
    left, right, top, bottom = x - w / 2, x + w / 2, y + h / 2, y - h / 2
    if shape == 'diamond':
        return [(x, top), (right, y), (x, bottom), (left, y)]
    if shape == 'parallelogram':
        skew = min(0.22, h * 0.4)
        return [(left + skew, top), (right, top), (right - skew, bottom), (left, bottom)]
    if shape == 'hexagon':
        inset = min(0.2, h * 0.38)
        return [(left + inset, top), (right - inset, top), (right, y), (right - inset, bottom), (left + inset, bottom), (left, y)]
    if shape == 'document':
        amp = min(0.06, h * 0.12)
        wave = [(right - (right - left) * i / 24, bottom + amp + amp * math.sin(math.pi * 2 * i / 24)) for i in range(25)]
        return [(left, top), (right, top), (right, bottom + amp)] + wave[1:] + [(left, top)]
    if shape == 'note':
        fold = min(0.14, h * 0.3)
        return [(left, bottom), (right, bottom), (right, top - fold), (right - fold, top), (left, top)]
    if shape == 'cylinder':
        ry = min(0.09, h * 0.18)
        return [(left, top - ry)] + _arc(x, bottom + ry, w / 2, ry, 180, 360) + _arc(x, top - ry, w / 2, ry, 0, 180)
    if shape == 'queue':
        rx = min(0.09, w * 0.18)
        return _arc(left + rx, y, rx, h / 2, 90, 270) + _arc(right - rx, y, rx, h / 2, 270, 450)
    if shape == 'cloud':
        # Contorno de la unión de círculos repartidos sobre una elipse: festoneado regular.
        r = min(w, h) * 0.3
        rx, ry = max(w / 2 - r, 0.05), max(h / 2 - r, 0.05)
        perimeter = math.pi * (3 * (rx + ry) - math.sqrt((3 * rx + ry) * (rx + 3 * ry)))
        count = max(7, int(perimeter / (r * 1.25)))
        centers = [(rx * math.cos(2 * math.pi * k / count), ry * math.sin(2 * math.pi * k / count)) for k in range(count)]
        points = []
        for step in range(240):
            ux, uy = math.cos(2 * math.pi * step / 240), math.sin(2 * math.pi * step / 240)
            reach = 1 / math.sqrt((ux / rx) ** 2 + (uy / ry) ** 2)
            for cx, cy in centers:
                dot = ux * cx + uy * cy
                disc = dot * dot - (cx * cx + cy * cy) + r * r
                if disc >= 0:
                    reach = max(reach, dot + math.sqrt(disc))
            points.append((x + ux * reach, y + uy * reach))
        return points
    return None


def draw_shape(ax, shape, x, y, w, h, fill, edge, theme, z=3.0, dashed=False, lw=None):
    lw = theme.node_lw if lw is None else lw
    style = {'facecolor': fill, 'edgecolor': edge, 'linewidth': lw, 'zorder': z, 'joinstyle': 'round',
             'linestyle': (0, (4, 2.5)) if dashed or shape == 'external' else '-'}
    if theme.shadow and shape not in NO_SHADOW:
        _draw_shape(ax, shape, x + 0.03, y - 0.035, w, h, {'facecolor': '#000000', 'edgecolor': 'none', 'alpha': 0.11, 'zorder': z - 0.4}, theme, shadow=True)
    _draw_shape(ax, shape, x, y, w, h, style, theme)


def _draw_shape(ax, shape, x, y, w, h, style, theme, shadow=False):
    left, right, top, bottom = x - w / 2, x + w / 2, y + h / 2, y - h / 2
    detail = {'color': style.get('edgecolor', 'none'), 'linewidth': style.get('linewidth', 1), 'zorder': style['zorder'] + 0.1,
              'solid_capstyle': 'round'}
    if shape in ('box', 'external', 'subroutine', 'component'):
        ax.add_patch(FancyBboxPatch((left, bottom), w, h, boxstyle=f'round,pad=0,rounding_size={min(0.05, h / 5):.3f}', **style))
    elif shape == 'rounded':
        ax.add_patch(FancyBboxPatch((left, bottom), w, h, boxstyle=f'round,pad=0,rounding_size={min(0.14, h / 3):.3f}', **style))
    elif shape == 'round':
        ax.add_patch(FancyBboxPatch((left, bottom), w, h, boxstyle=f'round,pad=0,rounding_size={h / 2:.3f}', **style))
    elif shape in ('ellipse',):
        ax.add_patch(Ellipse((x, y), w, h, **style))
    elif shape in ('circle', 'start', 'end'):
        ax.add_patch(Circle((x, y), min(w, h) / 2, **style))
    elif shape == 'actor':
        pass
    elif shape == 'node':
        depth = min(0.12, w * 0.12, h * 0.25)
        front = [(left, bottom), (right - depth, bottom), (right - depth, top - depth), (left, top - depth)]
        ax.add_patch(Polygon([(left, top - depth), (left + depth, top), (right, top), (right - depth, top - depth)], closed=True, **style))
        ax.add_patch(Polygon([(right - depth, top - depth), (right, top), (right, bottom + depth), (right - depth, bottom)], closed=True, **style))
        ax.add_patch(Polygon(front, closed=True, **style))
    elif shape == 'package':
        tab_h = min(0.14, h * 0.25)
        tab_w = min(w * 0.4, 0.9)
        ax.add_patch(Polygon([(left, top - tab_h), (left, top), (left + tab_w, top), (left + tab_w, top - tab_h)], closed=True, **style))
        ax.add_patch(Polygon([(left, bottom), (right, bottom), (right, top - tab_h), (left, top - tab_h)], closed=True, **style))
    else:
        ax.add_patch(Polygon(shape_outline(shape, x, y, w, h), closed=True, **style))
    if shadow:
        return
    # Detalles interiores que distinguen la forma.
    if shape == 'subroutine':
        inset = min(0.08, w * 0.08)
        for edge_x in (left + inset, right - inset):
            ax.plot([edge_x, edge_x], [bottom, top], **detail)
    elif shape == 'cylinder':
        ry = min(0.09, h * 0.18)
        ax.plot(*zip(*_arc(x, top - ry, w / 2, ry, 180, 360)), **detail)
    elif shape == 'queue':
        rx = min(0.09, w * 0.18)
        ax.plot(*zip(*_arc(right - rx, y, rx, h / 2, 90, 270)), **detail)
    elif shape == 'note':
        fold = min(0.14, h * 0.3)
        ax.plot([right - fold, right - fold, right], [top, top - fold, top - fold], **detail)
    elif shape == 'component':
        # Icono UML de componente en la esquina superior derecha.
        iw, ih = 0.16, 0.12
        ix, iy = right - iw - 0.06, top - ih - 0.06
        ax.add_patch(FancyBboxPatch((ix, iy), iw, ih, boxstyle='square,pad=0', facecolor=style['facecolor'], edgecolor=style['edgecolor'], linewidth=0.8, zorder=style['zorder'] + 0.2))
        for tab_y in (iy + ih * 0.62, iy + ih * 0.15):
            ax.add_patch(FancyBboxPatch((ix - 0.035, tab_y), 0.07, 0.035, boxstyle='square,pad=0', facecolor=style['facecolor'], edgecolor=style['edgecolor'], linewidth=0.8, zorder=style['zorder'] + 0.3))
    elif shape == 'end':
        ax.add_patch(Circle((x, y), min(w, h) / 2 - 0.045, facecolor=style['edgecolor'], edgecolor='none', zorder=style['zorder'] + 0.1))
    elif shape == 'actor':
        # La figura ocupa la parte superior; el rótulo va debajo (lo dibuja quien pinta el nodo).
        draw_actor(ax, x, top, min(h, 0.55), style['edgecolor'], style['linewidth'], style['zorder'])


def draw_actor(ax, x, top, height, color, lw, z):
    """Monigote UML de `height` de alto con la cabeza en `top`."""
    head = height * 0.2
    neck = top - head * 2
    hip = top - height * 0.62
    line = {'color': color, 'linewidth': lw * 1.1, 'zorder': z, 'solid_capstyle': 'round'}
    ax.add_patch(Circle((x, top - head), head, facecolor='white', edgecolor=color, linewidth=lw * 1.1, zorder=z))
    ax.plot([x, x], [neck, hip], **line)
    ax.plot([x - height * 0.28, x + height * 0.28], [neck - height * 0.12, neck - height * 0.12], **line)
    ax.plot([x - height * 0.22, x, x + height * 0.22], [top - height, hip, top - height], **line)


def boundary_point(node, toward):
    """Punto del contorno del nodo en la dirección de `toward` (para conectores rectos)."""
    x, y, w, h = node['x'], node['y'], node['w'], node['h']
    dx, dy = toward[0] - x, toward[1] - y
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return x, y
    shape = node.get('shape', 'box')
    if shape in ('ellipse', 'circle', 'start', 'end', 'cloud'):
        rx, ry = (w / 2, h / 2) if shape in ('ellipse', 'cloud') else (min(w, h) / 2,) * 2
        t = 1 / math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2)
    elif shape == 'diamond':
        t = 1 / (abs(dx) / (w / 2) + abs(dy) / (h / 2))
    else:
        t = min(w / 2 / abs(dx) if dx else math.inf, h / 2 / abs(dy) if dy else math.inf)
    return x + dx * t, y + dy * t


def side_point(node, side, offset=0.0):
    """Punto de conexión en un lado (top/bottom/left/right) desplazado `offset` a lo largo del lado."""
    x, y, w, h = node['x'], node['y'], node['w'], node['h']
    shape = node.get('shape', 'box')
    if shape in CENTER_PORTS:
        offset = 0.0
    if shape == 'actor':
        figure = node.get('figure_h', h)
        top = y + h / 2
        if side == 'top':
            return x, top
        if side == 'bottom':
            return x, y - h / 2
        return (x + (1 if side == 'right' else -1) * node.get('figure_w', w) / 2, top - figure * 0.45)
    if side == 'top':
        return x + offset, y + h / 2
    if side == 'bottom':
        return x + offset, y - h / 2
    inset = min(0.22, h * 0.4) / 2 if shape == 'parallelogram' else 0.0
    if side == 'right':
        return x + w / 2 - inset, y + offset
    return x - w / 2 + inset, y + offset


# -------------------------------------------------------------- markers ---

# Longitud que se recorta del conector para que la punta quede limpia.
MARKER_INSET = {'arrow': 0.1, 'triangle': 0.15, 'diamond': 0.2, 'diamond_open': 0.2, 'open': 0.0, 'none': 0.0,
                'one': 0.0, 'only_one': 0.0, 'zero_or_one': 0.0, 'many': 0.0, 'one_or_many': 0.0, 'zero_or_many': 0.0, 'circle': 0.07}
MARKERS = tuple(MARKER_INSET)


def draw_marker(ax, tip, direction, kind, theme, color=None, z=4.0):
    """Punta en `tip`; `direction` es el vector unitario con el que el conector llega a la punta."""
    if kind in (None, 'none'):
        return
    color = color or theme.line
    ux, uy = direction
    px, py = -uy, ux
    tx, ty = tip

    def at(back, side=0.0):
        return tx - ux * back + px * side, ty - uy * back + py * side

    line = {'color': color, 'linewidth': theme.edge_lw, 'zorder': z, 'solid_capstyle': 'round'}
    if kind == 'arrow':
        ax.add_patch(Polygon([tip, at(0.1, 0.042), at(0.075), at(0.1, -0.042)], closed=True, facecolor=color, edgecolor=color, linewidth=0.6, zorder=z, joinstyle='miter'))
    elif kind == 'open':
        ax.plot(*zip(at(0.1, 0.05), tip, at(0.1, -0.05)), **line)
    elif kind == 'triangle':
        ax.add_patch(Polygon([tip, at(0.15, 0.075), at(0.15, -0.075)], closed=True, facecolor='white', edgecolor=color, linewidth=theme.edge_lw, zorder=z))
    elif kind in ('diamond', 'diamond_open'):
        ax.add_patch(Polygon([tip, at(0.1, 0.055), at(0.2), at(0.1, -0.055)], closed=True, facecolor=color if kind == 'diamond' else 'white',
                             edgecolor=color, linewidth=theme.edge_lw, zorder=z))
    elif kind == 'circle':
        cx, cy = at(0.035)
        ax.add_patch(Circle((cx, cy), 0.035, facecolor='white', edgecolor=color, linewidth=theme.edge_lw, zorder=z))
    else:
        # Notación pata de gallo (entidad-relación).
        if kind in ('many', 'one_or_many', 'zero_or_many'):
            ax.plot(*zip(at(0.0, 0.075), at(0.16), at(0.0, -0.075)), **line)
        bars = {'one': [0.09], 'only_one': [0.07, 0.12], 'zero_or_one': [0.07], 'one_or_many': [0.2], 'zero_or_many': [], 'many': []}[kind]
        for back in bars:
            ax.plot(*zip(at(back, 0.065), at(back, -0.065)), **line)
        if kind in ('zero_or_one', 'zero_or_many'):
            cx, cy = at(0.16 if kind == 'zero_or_one' else 0.25)
            ax.add_patch(Circle((cx, cy), 0.042, facecolor='white', edgecolor=color, linewidth=theme.edge_lw, zorder=z + 0.1))


def rounded_path(points, radius=CORNER_RADIUS):
    """Polilínea con las esquinas redondeadas."""
    verts, codes = [points[0]], [Path.MOVETO]
    for prev, corner, nxt in zip(points, points[1:], points[2:]):
        d1 = math.dist(prev, corner)
        d2 = math.dist(corner, nxt)
        r = min(radius, d1 / 2, d2 / 2)
        if r < 1e-6:
            verts.append(corner)
            codes.append(Path.LINETO)
            continue
        a = (corner[0] + (prev[0] - corner[0]) / d1 * r, corner[1] + (prev[1] - corner[1]) / d1 * r)
        b = (corner[0] + (nxt[0] - corner[0]) / d2 * r, corner[1] + (nxt[1] - corner[1]) / d2 * r)
        verts += [a, corner, b]
        codes += [Path.LINETO, Path.CURVE3, Path.CURVE3]
    verts.append(points[-1])
    codes.append(Path.LINETO)
    return Path(verts, codes)


def _unit(a, b):
    d = math.dist(a, b)
    return ((b[0] - a[0]) / d, (b[1] - a[1]) / d) if d > 1e-9 else (0.0, -1.0)


def _dedupe(points):
    out = [points[0]]
    for p in points[1:]:
        if math.dist(p, out[-1]) > 1e-6:
            out.append(p)
    # Quita puntos intermedios alineados.
    clean = [out[0]]
    for i in range(1, len(out) - 1):
        a, b, c = clean[-1], out[i], out[i + 1]
        if abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-9:
            clean.append(b)
    clean.append(out[-1])
    return clean


LINE_STYLES = {'solid': '-', 'dashed': (0, (5, 3)), 'dotted': (0, (1, 2.4))}


def draw_connector(ax, points, theme, start=None, end='arrow', style='solid', color=None, z=2.0, curved=False, lw=None):
    """Dibuja un conector por `points` con sus puntas; recorta el trazo bajo puntas huecas."""
    points = _dedupe(points)
    if len(points) < 2:
        return
    color = color or theme.line
    points = list(points)
    u_end = _unit(points[-2], points[-1])
    u_start = _unit(points[1], points[0])
    tip_end, tip_start = points[-1], points[0]
    cut_end, cut_start = MARKER_INSET.get(end or 'none', 0), MARKER_INSET.get(start or 'none', 0)
    if cut_end and math.dist(points[-2], points[-1]) > cut_end:
        points[-1] = (points[-1][0] - u_end[0] * cut_end, points[-1][1] - u_end[1] * cut_end)
    if cut_start and math.dist(points[0], points[1]) > cut_start:
        points[0] = (points[0][0] - u_start[0] * cut_start, points[0][1] - u_start[1] * cut_start)
    if curved and len(points) == 2:
        (x1, y1), (x2, y2) = points
        path = Path([points[0], ((x1 + x2) / 2, y1), ((x1 + x2) / 2, y2), points[1]], [Path.MOVETO, Path.CURVE4, Path.CURVE4, Path.CURVE4])
    else:
        path = rounded_path(points)
    ax.add_patch(PathPatch(path, facecolor='none', edgecolor=color, linewidth=lw or theme.edge_lw, linestyle=LINE_STYLES.get(style, '-'),
                           zorder=z, capstyle='round', joinstyle='round'))
    draw_marker(ax, tip_end, u_end, end, theme, color, z + 0.5)
    draw_marker(ax, tip_start, u_start, start, theme, color, z + 0.5)


def draw_label(ax, x, y, lines, theme, metrics, ha='center', va='center', z=6.0, small=True, bold=False, color=None, box=True):
    text = '\n'.join(lines)
    if not text:
        return
    ax.text(x, y, text, ha=ha, va=va, zorder=z, fontfamily=theme.font, fontsize=theme.font_size - (1 if small else 0),
            fontweight='bold' if bold else 'normal', color=color or theme.text, linespacing=1.15, parse_math=False,
            bbox={'boxstyle': 'round,pad=0.18,rounding_size=0.15', 'facecolor': theme.background, 'edgecolor': 'none'} if box else None)


def text(ax, x, y, value, theme, size=0, bold=False, italic=False, color=None, ha='center', va='center', z=5.0):
    ax.text(x, y, value, ha=ha, va=va, zorder=z, fontfamily=theme.font, fontsize=theme.font_size + size,
            fontweight='bold' if bold else 'normal', fontstyle='italic' if italic else 'normal',
            color=color or theme.text, linespacing=1.18, parse_math=False)


# --------------------------------------------------------------- canvas ---

class Bounds:
    def __init__(self):
        self.min_x = self.min_y = math.inf
        self.max_x = self.max_y = -math.inf

    def add(self, x, y):
        self.min_x, self.max_x = min(self.min_x, x), max(self.max_x, x)
        self.min_y, self.max_y = min(self.min_y, y), max(self.max_y, y)

    def add_box(self, x, y, w, h):
        self.add(x - w / 2, y - h / 2)
        self.add(x + w / 2, y + h / 2)


def make_canvas(bounds, dpi, margin=0.2):
    """Figura con ejes en pulgadas que cubren `bounds` más un margen."""
    min_x, max_x = bounds.min_x - margin, bounds.max_x + margin
    min_y, max_y = bounds.min_y - margin, bounds.max_y + margin
    width, height = max_x - min_x, max_y - min_y
    scale = min(1.0, MAX_FIGURE_INCHES / max(width, height))
    fig = plt.figure(figsize=(width * scale, height * scale), dpi=dpi, facecolor='white')
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(min_x, max_x)
    ax.set_ylim(min_y, max_y)
    ax.set_aspect('equal')
    ax.axis('off')
    return fig, ax


# --------------------------------------------------------------- layers ---

def _layers(order, pairs):
    """Capa de cada nodo por camino más largo, tras invertir las aristas que cierran ciclos."""
    succ = {n: [] for n in order}
    for a, b in pairs:
        if a != b:
            succ[a].append(b)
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
    for a, b in pairs:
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
    # Un nodo sin entradas se acerca a sus sucesores para no dejar conectores largos.
    for node in reversed(order):
        if not any(b == node for a, b in pairs if a != b) and forward[node]:
            rank[node] = max(rank[node], min(rank[c] for c in forward[node]) - 1)
    return rank


def _order_layers(nodes, order, pairs, rank):
    count = max(rank.values()) + 1
    layers = [[n for n in order if rank[n] == r] for r in range(count)]
    neighbours = {n: [] for n in order}
    for a, b in pairs:
        if a != b:
            neighbours[a].append(b)
            neighbours[b].append(a)

    def group_key(node_id):
        group = nodes[node_id].get('group')
        return nodes[node_id].get('group_order', 0) if group is not None else -1

    for sweep in range(10):
        sequence = range(1, count) if sweep % 2 == 0 else range(count - 2, -1, -1)
        for r in sequence:
            ref = {n: i for i, n in enumerate(layers[r - 1 if sweep % 2 == 0 else r + 1])}
            position = {n: i for i, n in enumerate(layers[r])}

            def barycenter(node_id):
                linked = [ref[m] for m in neighbours[node_id] if m in ref]
                return sum(linked) / len(linked) if linked else position[node_id]
            layers[r].sort(key=lambda n: (barycenter(n), nodes[n]['index']))
    for layer in layers:
        first, position = {}, {}
        for i, n in enumerate(layer):
            first.setdefault(group_key(n), i)
            position[n] = i
        layer.sort(key=lambda n: (first[group_key(n)], position[n]))
    return layers


class LayeredGraph:
    """
    Disposición y rutas de un grafo dirigido por capas.

    nodes: dict id → {'w','h','shape','group','index', ...}; recibe 'x','y' y 'rank'.
    edges: [{'from','to','label_lines', 'rank_from','rank_to' opcionales}]; recibe 'points' y 'label_at'.
    ports: 'bus' comparte el punto de conexión de cada lado (flujos, árboles);
           'spread' reparte los conectores a lo largo del lado (clases, entidades).
    """

    def __init__(self, nodes, edges, groups, direction, metrics, ports='bus', along_gap=None, label_room=0.0):
        self.nodes, self.edges, self.groups = nodes, edges, groups
        self.direction, self.metrics, self.ports = direction, metrics, ports
        self.tb = direction == 'TB'
        order = list(nodes)
        pairs = [(e.get('rank_from', e['from']), e.get('rank_to', e['to'])) for e in edges]
        self.rank = _layers(order, pairs)
        for node_id, node in nodes.items():
            node['rank'] = self.rank[node_id]
        self.layers = _order_layers(nodes, order, pairs, self.rank)
        self.along_gap = along_gap if along_gap is not None else (0.4 if self.tb else 0.32)
        self.label_room = label_room
        self.group_pad = 0.2 if groups else 0.0
        self.group_label = metrics.line + 0.06 if any(g.get('label') for g in groups.values()) else 0.0
        self._place()
        self._route()

    # Tamaños en coordenadas de disposición.
    def along_size(self, node):
        return node['w'] if self.tb else node['h']

    def across_size(self, node):
        return node['h'] if self.tb else node['w']

    def to_xy(self, a, c):
        return (a, -c) if self.tb else (c, -a)

    def from_xy(self, x, y):
        return (x, -y) if self.tb else (-y, x)

    def _gap_needs(self):
        """Hueco entre capas: cabe el rótulo más grande que lo cruza y un carril por conector."""
        needs = {}
        for edge in self.edges:
            ra, rb = self.rank[edge['from']], self.rank[edge['to']]
            if abs(ra - rb) != 1:
                continue
            gap = min(ra, rb)
            lines = edge.get('label_lines') or []
            if self.tb:
                label = len(lines) * self.metrics.small_line + 0.2 if lines else 0.0
            else:
                label = self.metrics.block_width(lines, small=True) + 0.3 if lines else 0.0
            entry = needs.setdefault(gap, [0.0, 0])
            entry[0] = max(entry[0], label)
            entry[1] += 1
        return needs

    def _place(self):
        nodes = self.nodes
        needs = self._gap_needs()
        base = 0.55 if self.tb else 0.6
        along_extent = []
        for layer in self.layers:
            sizes = [self.along_size(nodes[n]) for n in layer]
            gaps = sum(self.along_gap + (2 * self.group_pad if nodes[a].get('group') != nodes[b].get('group') else 0) for a, b in zip(layer, layer[1:]))
            along_extent.append(sum(sizes) + gaps)
        total = max(along_extent)
        across = 0.0
        self.layer_span = []
        for r, layer in enumerate(self.layers):
            depth = max(self.across_size(nodes[n]) for n in layer)
            cursor = (total - along_extent[r]) / 2
            for i, n in enumerate(layer):
                node = nodes[n]
                if i and node.get('group') != nodes[layer[i - 1]].get('group'):
                    cursor += 2 * self.group_pad
                size = self.along_size(node)
                node['a'], node['c'] = cursor + size / 2, across + depth / 2
                node['slot'] = i / (len(layer) - 1) if len(layer) > 1 else None
                cursor += size + self.along_gap
            self.layer_span.append((across, across + depth))
            label, count = needs.get(r, (0.0, 0))
            channels = max(0, count - 1) * 0.07
            group_extra = self.group_label + 2 * self.group_pad if self.groups else 0.0
            across += depth + max(base, label + channels + 0.35) + group_extra + self.label_room
        if self.groups:
            self._pack_groups()
        for node in nodes.values():
            node['x'], node['y'] = self.to_xy(node['a'], node['c'])

    def _pack_groups(self):
        """
        Cada grupo ocupa una columna propia en las capas que abarca, así dos marcos que
        comparten capas nunca se cruzan. Los nodos sueltos son columnas de un solo nodo.
        Las columnas se colocan de izquierda a derecha cerca de su posición previa.
        """
        columns = {}
        for node in self.nodes.values():
            key = ('group', node['group']) if node.get('group') is not None else ('node', node['id'])
            columns.setdefault(key, []).append(node)
        packed = []
        for key, members in columns.items():
            ranks = sorted({m['rank'] for m in members})
            pad = self.group_pad if key[0] == 'group' else 0.0
            widths = {r: sum(self.along_size(m) for m in members if m['rank'] == r) + self.along_gap * (sum(1 for m in members if m['rank'] == r) - 1) for r in ranks}
            inner = max(widths.values())
            packed.append({'members': members, 'lo': ranks[0], 'hi': ranks[-1], 'pad': pad, 'inner': inner, 'widths': widths,
                           'width': inner + 2 * pad, 'desired': sum(m['a'] for m in members) / len(members)})
        packed.sort(key=lambda col: col['desired'])
        gap = self.along_gap * 1.2
        placed = []
        for col in packed:
            start = col['desired'] - col['width'] / 2
            moved = True
            while moved:
                moved = False
                for other in placed:
                    shares_ranks = other['lo'] <= col['hi'] and col['lo'] <= other['hi']
                    if shares_ranks and start < other['end'] + gap and start + col['width'] > other['start'] - gap:
                        start = other['end'] + gap
                        moved = True
            col['start'], col['end'] = start, start + col['width']
            placed.append(col)
        offset = min(col['start'] for col in placed)
        for col in placed:
            for r, width in col['widths'].items():
                cursor = col['start'] - offset + col['pad'] + (col['inner'] - width) / 2
                for m in sorted((m for m in col['members'] if m['rank'] == r), key=lambda m: m['a']):
                    m['a'] = cursor + self.along_size(m) / 2
                    cursor += self.along_size(m) + self.along_gap
        for layer in self.layers:
            layer.sort(key=lambda n: self.nodes[n]['a'])
            for i, n in enumerate(layer):
                self.nodes[n]['slot'] = i / (len(layer) - 1) if len(layer) > 1 else None

    def _side(self, kind):
        """Lado en x/y de un lado lógico: down/up (en el sentido del flujo) o plus/minus (lateral)."""
        if self.tb:
            return {'down': 'bottom', 'up': 'top', 'plus': 'right', 'minus': 'left'}[kind]
        return {'down': 'right', 'up': 'left', 'plus': 'bottom', 'minus': 'top'}[kind]

    def _port(self, node, kind, offset=0.0):
        # En LR la coordenada "a" crece hacia abajo (y negativa).
        x, y = side_point(node, self._side(kind), offset if self.tb else -offset)
        return self.from_xy(x, y)

    def _blocked(self, node, positive):
        others = [n for n in self.layers[node['rank']] if self.nodes[n] is not node]
        return any((self.nodes[n]['a'] > node['a']) if positive else (self.nodes[n]['a'] < node['a']) for n in others)

    def _route(self):
        nodes, edges = self.nodes, self.edges
        pairs = {(e['from'], e['to']) for e in edges}
        # Lados donde se conecta cada conector entre capas vecinas.
        attach = {}
        for i, edge in enumerate(edges):
            a, b = nodes[edge['from']], nodes[edge['to']]
            edge['kind'] = 'self' if a is b else 'adjacent' if abs(a['rank'] - b['rank']) == 1 else 'lane'
            if edge['kind'] == 'adjacent':
                down = b['rank'] > a['rank']
                edge['sides'] = ('down', 'up') if down else ('up', 'down')
                attach.setdefault((edge['from'], edge['sides'][0]), []).append((b['a'], i, 0))
                attach.setdefault((edge['to'], edge['sides'][1]), []).append((a['a'], i, 1))
        offsets = {}
        for (node_id, side), items in attach.items():
            node = nodes[node_id]
            if self.ports == 'spread' and node.get('shape') not in CENTER_PORTS and len(items) > 1:
                items.sort()
                span = self.along_size(node) * 0.7
                for k, (_, i, end) in enumerate(items):
                    offsets[(i, end)] = -span / 2 + span * (k + 0.5) / len(items)
        if self.ports == 'bus':
            # Un par ida/vuelta no puede compartir el mismo trazo.
            for i, edge in enumerate(edges):
                if edge['kind'] == 'adjacent' and (edge['to'], edge['from']) in pairs:
                    shift = min(self.along_size(nodes[edge['from']]), self.along_size(nodes[edge['to']])) / 5
                    sign = -1 if self.rank[edge['to']] > self.rank[edge['from']] else 1
                    offsets[(i, 0)] = offsets[(i, 1)] = sign * shift

        # Carriles dentro de cada hueco entre capas.
        channels = {}
        for i, edge in enumerate(edges):
            if edge['kind'] != 'adjacent':
                continue
            a, b = nodes[edge['from']], nodes[edge['to']]
            pa = self._port(a, edge['sides'][0], offsets.get((i, 0), 0.0))
            pb = self._port(b, edge['sides'][1], offsets.get((i, 1), 0.0))
            # Casi alineados: se mueve el punto de llegada sobre su lado para evitar un escalón.
            if 0.01 <= abs(pa[0] - pb[0]) < 0.2 and b.get('shape') not in CENTER_PORTS and abs(pa[0] - b['a']) < self.along_size(b) / 2 - 0.08:
                pb = (pa[0], pb[1])
            edge['ports'] = (pa, pb)
            if abs(pa[0] - pb[0]) < 0.01:
                continue
            gap = min(a['rank'], b['rank'])
            # Comparten tramo solo los conectores del mismo origen y estilo.
            key = (edge['from'], edge['sides'][0], round(pa[0], 3), edge.get('style')) if self.ports == 'bus' else i
            channels.setdefault(gap, {}).setdefault(key, []).append(i)
        channel_of = {}
        for gap, groups in channels.items():
            start, end = self.layer_span[gap][1], self.layer_span[gap + 1][0]
            labelled = any(edges[i].get('label_lines') for members in groups.values() for i in members)
            keys = sorted(groups, key=lambda k: min(min(edges[i]['ports'][0][0], edges[i]['ports'][1][0]) for i in groups[k]))
            low, high = (start + 0.16, start + (end - start) * 0.42) if labelled else (start + 0.18, end - 0.18)
            for k, key in enumerate(keys):
                position = (low + high) / 2 if len(keys) == 1 else low + (high - low) * k / (len(keys) - 1)
                for i in groups[key]:
                    channel_of[i] = position

        lanes = {True: 0, False: 0}
        for i, edge in enumerate(edges):
            a, b = nodes[edge['from']], nodes[edge['to']]
            lines = edge.get('label_lines') or []
            if edge['kind'] == 'self':
                side = 'minus'
                half = self.across_size(a) / 4
                p1 = self._port(a, side)
                p1, p2 = (p1[0], p1[1] - half), (p1[0], p1[1] + half)
                loop = 0.32
                pts = [p1, (p1[0] - loop, p1[1]), (p2[0] - loop, p2[1]), p2]
                edge['label_at'] = (p1[0] - loop - 0.08, a['c'])
                edge['label_side'] = 'minus'
            elif edge['kind'] == 'adjacent':
                pa, pb = edge['ports']
                need = (len(lines) * self.metrics.small_line + 0.12) if self.tb else (self.metrics.block_width(lines, small=True) + 0.16)
                if i in channel_of:
                    mid = channel_of[i]
                    pts = [pa, (pa[0], mid), (pb[0], mid), pb]
                    lo, hi = self._label_span(a, b, mid, pb[1])
                    if hi - lo >= need:
                        edge['label_at'] = (pb[0], (lo + hi) / 2)
                    else:
                        edge['label_at'] = ((pa[0] + pb[0]) / 2, mid)
                else:
                    pts = [pa, pb]
                    lo, hi = self._label_span(a, b, pa[1], pb[1])
                    edge['label_at'] = ((pa[0] + pb[0]) / 2, (lo + hi) / 2)
            else:
                slot = a['slot'] if a['slot'] is not None else b['slot']
                reverse = b['rank'] < a['rank']
                preferred = slot >= 0.5 if slot is not None else reverse
                cost = {s: self._blocked(a, s) + self._blocked(b, s) for s in (True, False)}
                positive = preferred if cost[preferred] <= cost[not preferred] else not preferred
                lo, hi = sorted((a['rank'], b['rank']))
                band = [n for n in nodes.values() if lo <= n['rank'] <= hi]
                step = 0.32 + lanes[positive] * 0.2
                lanes[positive] += 1
                lane = (max(n['a'] + self.along_size(n) / 2 for n in band) + step) if positive else (min(n['a'] - self.along_size(n) / 2 for n in band) - step)
                pts = self._lane_exit(a, positive, lane, True) + list(reversed(self._lane_exit(b, positive, lane, False)))
                segs = list(zip(pts, pts[1:]))
                (x1, y1), (x2, y2) = max(segs, key=lambda s: math.dist(*s))
                edge['label_at'] = ((x1 + x2) / 2, (y1 + y2) / 2)
                edge['label_side'] = 'plus' if positive else 'minus'
            edge['points'] = [self.to_xy(*p) for p in pts]
            edge['label_xy'] = self.to_xy(*edge['label_at'])

    def _frame_edges(self, group):
        """Bordes (inicio, fin) del marco de un grupo en la coordenada entre capas."""
        members = [n for n in self.nodes.values() if n.get('group') == group]
        label = self.group_label if self.groups[group].get('label') else 0.0
        return (min(m['c'] - self.across_size(m) / 2 for m in members) - self.group_pad - label,
                max(m['c'] + self.across_size(m) / 2 for m in members) + self.group_pad)

    def _label_span(self, a, b, start, end):
        """Tramo libre de un conector para su rótulo: sin cruzar el borde de un grupo."""
        lo, hi = min(start, end), max(start, end)
        for node in (a, b):
            group = node.get('group')
            if group is None or a.get('group') == b.get('group'):
                continue
            first, last = self._frame_edges(group)
            if node['c'] >= hi or node['c'] > (lo + hi) / 2:
                hi = min(hi, first - 0.03) if first > lo else hi
            else:
                lo = max(lo, last + 0.03) if last < hi else lo
        return (lo, hi) if hi > lo else (min(start, end), max(start, end))

    def _lane_exit(self, node, positive, lane, outgoing):
        """Del nodo al carril: por su lado si nada lo tapa en su capa; si no, por el hueco entre capas."""
        if not self._blocked(node, positive):
            p = self._port(node, 'plus' if positive else 'minus')
            return [p, (lane, p[1])]
        layer = self.layer_span[node['rank']]
        if outgoing:
            p = self._port(node, 'down')
            gap = layer[1] + 0.16
        else:
            p = self._port(node, 'up')
            gap = layer[0] - 0.16
        return [p, (p[0], gap), (lane, gap)]

    def group_frames(self):
        """Marco (left, bottom, right, top) de cada grupo en x/y."""
        frames = {}
        for group_id, group in self.groups.items():
            members = [n for n in self.nodes.values() if n.get('group') == group_id]
            if not members:
                continue
            pad = self.group_pad
            left = min(n['x'] - n['w'] / 2 for n in members) - pad
            right = max(n['x'] + n['w'] / 2 for n in members) + pad
            bottom = min(n['y'] - n['h'] / 2 for n in members) - pad
            top = max(n['y'] + n['h'] / 2 for n in members) + pad + (self.group_label if group.get('label') else 0)
            frames[group_id] = (left, bottom, right, top)
        return frames

    def bounds(self):
        bounds = Bounds()
        for node in self.nodes.values():
            bounds.add_box(node['x'], node['y'], node['w'], node['h'])
        for edge in self.edges:
            for p in edge['points']:
                bounds.add(*p)
            lines = edge.get('label_lines') or []
            if lines:
                w = self.metrics.block_width(lines, small=True) + 0.15
                h = len(lines) * self.metrics.small_line + 0.1
                x, y = self.label_position(edge)[:2]
                ha = self.label_position(edge)[2]
                left = x if ha == 'left' else x - w if ha == 'right' else x - w / 2
                bounds.add(left, y - h / 2)
                bounds.add(left + w, y + h / 2)
        for left, bottom, right, top in self.group_frames().values():
            bounds.add(left, bottom)
            bounds.add(right, top)
        return bounds

    def label_position(self, edge):
        """(x, y, ha) del rótulo: los de carril o bucle van a un costado de la línea."""
        x, y = edge['label_xy']
        side = edge.get('label_side')
        if side and self.tb:
            return (x + 0.08, y, 'left') if side == 'plus' else (x - 0.08, y, 'right')
        return x, y, 'center'
