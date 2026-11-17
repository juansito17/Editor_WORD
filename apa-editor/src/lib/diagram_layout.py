"""
diagram_layout.py
Motor común de los diagramas: formas, puntas de flecha, conectores y disposición por
capas (Sugiyama simplificado) con rutas ortogonales.

Todas las medidas están en pulgadas. La disposición trabaja en coordenadas propias
(a = a lo largo de la capa, c = a través de las capas, creciendo en el sentido del
flujo) y las convierte a x/y al final, así TB y LR comparten el mismo código.
"""
import itertools
import math
import random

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


def as_direction(spec, chart_type, default, auto=False):
    direction = str(spec.get('direction', default)).upper()
    if direction not in (('TB', 'LR', 'AUTO') if auto else ('TB', 'LR')):
        options = '"TB" (arriba-abajo), "LR" (izquierda-derecha)' + (' o "auto" (según el espacio de la página)' if auto else '')
        raise ValueError(f'{chart_type}: "direction" debe ser {options}')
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
    # El paralelogramo tiene los lados inclinados: el punto sigue la inclinación a esa altura.
    if shape != 'parallelogram':
        return (x + w / 2 if side == 'right' else x - w / 2), y + offset
    skew = min(0.22, h * 0.4)
    if side == 'right':
        return x + w / 2 - skew * (0.5 - offset / h), y + offset
    return x - w / 2 + skew * (0.5 + offset / h), y + offset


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


def _group_key(node):
    return node.get('group_order', 0) if node.get('group') is not None else -1


def _cluster(layer, nodes):
    """Junta en cada capa los nodos de un mismo grupo, conservando el orden relativo."""
    first = {}
    for i, n in enumerate(layer):
        first.setdefault(_group_key(nodes[n]), i)
    position = {n: i for i, n in enumerate(layer)}
    layer.sort(key=lambda n: (first[_group_key(nodes[n])], position[n]))


def _pair_crossings(upper, lower, links):
    """Cruces entre dos capas vecinas: pares de conectores con los extremos en orden inverso."""
    pu = {n: i for i, n in enumerate(upper)}
    pl = {n: i for i, n in enumerate(lower)}
    ends = sorted((pu[a], pl[b]) for a, b in links if a in pu and b in pl)
    # Inversiones estrictas de la secuencia inferior (árbol de Fenwick).
    tree = [0] * (len(lower) + 1)
    count = 0
    for seen, (_, b) in enumerate(ends):
        i, below = b + 1, 0
        while i > 0:
            below += tree[i]
            i -= i & -i
        count += seen - below
        i = b + 1
        while i <= len(lower):
            tree[i] += 1
            i += i & -i
    return count


def _order_layers(nodes, order, pairs, rank):
    """
    Orden dentro de cada capa que minimiza los cruces: barridos de baricentro alternos,
    trasposición de vecinos y se conserva el mejor orden visto. Todos los pares van entre
    capas vecinas (los conectores largos ya pasan por nodos virtuales).
    """
    count = max(rank.values()) + 1
    layers = [[n for n in order if rank[n] == r] for r in range(count)]
    up = {n: [] for n in order}
    down = {n: [] for n in order}
    links = {r: [] for r in range(count)}
    for a, b in pairs:
        if rank[a] > rank[b]:
            a, b = b, a
        if rank[b] - rank[a] == 1:
            down[a].append(b)
            up[b].append(a)
            links[rank[a]].append((a, b))

    def total(current):
        return sum(_pair_crossings(current[r], current[r + 1], links[r]) for r in range(count - 1))

    def pair_cost(pos, u, v):
        """Cruces entre los conectores de u y los de v cuando u queda a la izquierda de v."""
        cost = 0
        for linked in (up, down):
            right = [pos[m] for m in linked[v]]
            cost += sum(1 for m in linked[u] for y in right if pos[m] > y)
        return cost

    def positions(current):
        return {n: i for layer in current for i, n in enumerate(layer)}

    def transpose(current):
        pos = positions(current)
        for _ in range(12):
            improved = False
            for layer in current:
                for i in range(len(layer) - 1):
                    u, v = layer[i], layer[i + 1]
                    if _group_key(nodes[u]) == _group_key(nodes[v]) and pair_cost(pos, v, u) < pair_cost(pos, u, v):
                        layer[i], layer[i + 1] = v, u
                        pos[u], pos[v] = i + 1, i
                        improved = True
            if not improved:
                break

    def sift(current):
        """Prueba cada nodo en cada posición de su bloque de grupo y se queda con la mejor."""
        pos = positions(current)
        for layer in current:
            for n in list(layer):
                key = _group_key(nodes[n])
                original = layer.index(n)
                layer.pop(original)
                # Coste de cada hueco i: los de la izquierda quedan antes que n y los demás después.
                cost = sum(pair_cost(pos, n, w) for w in layer)
                costs = [cost]
                for w in layer:
                    cost += pair_cost(pos, w, n) - pair_cost(pos, n, w)
                    costs.append(cost)
                spots = [i for i in range(len(layer) + 1)
                         if (i > 0 and _group_key(nodes[layer[i - 1]]) == key) or (i < len(layer) and _group_key(nodes[layer[i]]) == key)]
                best = original
                for i in spots:
                    if costs[i] < costs[best]:
                        best = i
                layer.insert(best, n)
                for i, m in enumerate(layer):
                    pos[m] = i

    def improve(layers):
        for layer in layers:
            _cluster(layer, nodes)
        best, best_count = [list(layer) for layer in layers], total(layers)
        stale = 0
        for sweep in range(16):
            if best_count == 0 or stale >= 4:
                break
            downward = sweep % 2 == 0
            for r in (range(1, count) if downward else range(count - 2, -1, -1)):
                ref = {n: i for i, n in enumerate(layers[r - 1 if downward else r + 1])}
                position = {n: i for i, n in enumerate(layers[r])}
                linked = up if downward else down

                def barycenter(node_id):
                    around = [ref[m] for m in linked[node_id] if m in ref]
                    return sum(around) / len(around) if around else position[node_id]
                layers[r].sort(key=lambda n: (barycenter(n), position[n]))
                _cluster(layers[r], nodes)
            transpose(layers)
            if len(nodes) <= 80:
                sift(layers)
            current = total(layers)
            stale += 1
            if current < best_count:
                best, best_count, stale = [list(layer) for layer in layers], current, 0
        if len(nodes) > 80 and best_count:
            # Grafos grandes: un único repaso fino al final.
            sift(best)
            transpose(best)
            best_count = total(best)
        return best, best_count

    # Varios órdenes de partida (el del usuario primero) y se queda el de menos cruces.
    best, best_count = improve(layers)
    starts = [[list(reversed(layer)) for layer in layers], _dfs_layers(order, down, rank, count)]
    shuffle = random.Random(7)
    for _ in range(12 if len(order) <= 40 else 3 if len(order) <= 120 else 0):
        starts.append([shuffle.sample(layer, len(layer)) for layer in layers])
    for start in starts:
        if best_count == 0:
            break
        candidate, candidate_count = improve(start)
        if candidate_count < best_count:
            best, best_count = candidate, candidate_count
    return best


def _dfs_layers(order, down, rank, count):
    """Orden de partida en profundidad: cada subárbol queda contiguo."""
    seen, layers = set(), [[] for _ in range(count)]

    def visit(node_id):
        stack = [node_id]
        while stack:
            n = stack.pop()
            if n in seen:
                continue
            seen.add(n)
            layers[rank[n]].append(n)
            stack.extend(reversed(down[n]))
    for n in order:
        if not any(n in down[m] for m in order if rank[m] == rank[n] - 1):
            visit(n)
    for n in order:
        visit(n)
    return layers


def _pack_line(desired, weights, seps):
    """
    Posiciones lo más cerca posible de `desired` (mínimos cuadrados ponderados) que
    respetan el orden y la separación mínima `seps` entre vecinos (regresión isotónica).
    """
    offsets = [0.0]
    for sep in seps:
        offsets.append(offsets[-1] + sep)
    blocks = []
    for d, w, o in zip(desired, weights, offsets):
        blocks.append([(d - o) * w, w, 1])
        while len(blocks) > 1 and blocks[-2][0] / blocks[-2][1] > blocks[-1][0] / blocks[-1][1]:
            s, w2, c = blocks.pop()
            blocks[-1][0] += s
            blocks[-1][1] += w2
            blocks[-1][2] += c
    values = []
    for s, w, c in blocks:
        values += [s / w] * c
    return [v + o for v, o in zip(values, offsets)]


def _simplify(points):
    """Quita puntos repetidos y los intermedios de tramos rectos."""
    out = []
    for p in points:
        if out and math.dist(out[-1], p) < 1e-6:
            continue
        if len(out) >= 2:
            (x1, y1), (x2, y2) = out[-2], out[-1]
            if (abs(x1 - x2) < 1e-6 and abs(x2 - p[0]) < 1e-6) or (abs(y1 - y2) < 1e-6 and abs(y2 - p[1]) < 1e-6):
                out[-1] = p
                continue
        out.append(p)
    return out


def _channel_crossings(upper, lower):
    """Cruces si el tramo horizontal `upper` va por encima de `lower` en el hueco entre capas."""
    count = sum(1 for x in upper['bottom'] if lower['lo'] + 0.01 < x < lower['hi'] - 0.01)
    return count + sum(1 for x in lower['top'] if upper['lo'] + 0.01 < x < upper['hi'] - 0.01)


def _channel_order(keys, shape):
    """Orden de arriba abajo de los tramos horizontales de un hueco con el mínimo de cruces."""
    cost = {(p, q): _channel_crossings(shape[p], shape[q]) for p in keys for q in keys if p != q}

    def score(sequence):
        return sum(cost[(p, q)] for i, p in enumerate(sequence) for q in sequence[i + 1:])
    if len(keys) <= 7:
        best, best_score = list(keys), score(keys)
        for sequence in itertools.permutations(keys):
            if best_score == 0:
                break
            current = score(sequence)
            if current < best_score:
                best, best_score = list(sequence), current
        return best
    # Muchos tramos: inserción voraz y luego intercambio de vecinos.
    best = []
    for key in keys:
        # Coste de insertar en el hueco i: los anteriores quedan encima de `key`, los demás debajo.
        cost_at = sum(cost[(key, q)] for q in best)
        spot, spot_cost = 0, cost_at
        for i, q in enumerate(best, 1):
            cost_at += cost[(q, key)] - cost[(key, q)]
            if cost_at < spot_cost:
                spot, spot_cost = i, cost_at
        best.insert(spot, key)
    improved = True
    while improved:
        improved = False
        for i in range(len(best) - 1):
            if cost[(best[i + 1], best[i])] < cost[(best[i], best[i + 1])]:
                best[i], best[i + 1] = best[i + 1], best[i]
                improved = True
    return best


class LayeredGraph:
    """
    Disposición y rutas de un grafo dirigido por capas.

    nodes: dict id → {'w','h','shape','group','index', ...}; recibe 'x','y' y 'rank'.
    edges: [{'from','to','label_lines', 'rank_from','rank_to' opcionales}]; recibe 'points' y 'label_at'.
    ports: 'bus' comparte el punto de conexión de cada lado (flujos, árboles);
           'spread' reparte los conectores a lo largo del lado (clases, entidades).

    Los conectores que saltan varias capas pasan por nodos virtuales (uno por capa
    intermedia) que se ordenan y colocan como los demás, así nunca rodean el diagrama
    ni atraviesan otros conectores para llegar a su destino.
    """

    def __init__(self, nodes, edges, groups, direction, metrics, ports='bus', along_gap=None, label_room=0.0, wrap=None):
        self.nodes, self.edges, self.groups = nodes, edges, groups
        self.wrap = wrap
        self.direction, self.metrics, self.ports = direction, metrics, ports
        self.tb = direction == 'TB'
        order = list(nodes)
        pairs = [(e.get('rank_from', e['from']), e.get('rank_to', e['to'])) for e in edges]
        self.rank = _layers(order, pairs)
        for node_id, node in nodes.items():
            node['rank'] = self.rank[node_id]
        self.along_gap = along_gap if along_gap is not None else (0.4 if self.tb else 0.32)
        self.label_room = label_room
        self.group_pad = 0.2 if groups else 0.0
        self.group_label = metrics.line + 0.06 if any(g.get('label') for g in groups.values()) else 0.0
        self._split(pairs)
        ranks = {n: node['rank'] for n, node in self.all.items()}
        self.layers = _order_layers(self.all, list(self.all), [(l['from'], l['to']) for l in self.links], ranks)
        self._place()
        self._route()

    def _split(self, pairs):
        """
        Parte cada conector hacia adelante en tramos entre capas vecinas, con un nodo virtual
        por capa intermedia. Un nodo virtual dentro de las capas de un grupo de su extremo
        se queda en ese grupo, para no salir del marco y volver a entrar. Los retornos largos
        (contra el flujo) van por un carril lateral.
        """
        self.all = dict(self.nodes)
        self.links = []
        spans = {}
        for node in self.nodes.values():
            if node.get('group') is not None:
                lo, hi = spans.get(node['group'], (node['rank'], node['rank']))
                spans[node['group']] = (min(lo, node['rank']), max(hi, node['rank']))
        for i, (edge, (upper, lower)) in enumerate(zip(self.edges, pairs)):
            a, b = self.nodes[edge['from']], self.nodes[edge['to']]
            edge['lane'] = False
            if a is b:
                continue
            if self.rank[upper] > self.rank[lower] and abs(a['rank'] - b['rank']) > 1:
                edge['lane'] = True
                continue
            step = 1 if b['rank'] > a['rank'] else -1
            chain = [edge['from']]
            for r in range(a['rank'] + step, b['rank'], step):
                group = None
                for end in sorted((a, b), key=lambda n: abs(n['rank'] - r)):
                    lo, hi = spans.get(end.get('group'), (1, 0))
                    if lo <= r <= hi:
                        group = end['group']
                        break
                dummy_id = f'\0{i}:{r}'
                self.all[dummy_id] = {'id': dummy_id, 'dummy': True, 'shape': 'dummy', 'w': 0.0, 'h': 0.0, 'rank': r, 'group': group,
                                      'group_order': self.groups[group]['order'] if group is not None else -1, 'index': len(self.all)}
                chain.append(dummy_id)
            chain.append(edge['to'])
            parts = len(chain) - 1
            for k, (u, v) in enumerate(zip(chain, chain[1:])):
                self.links.append({'from': u, 'to': v, 'edge': i, 'part': k, 'parts': parts})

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
        for link in self.links:
            ra, rb = self.all[link['from']]['rank'], self.all[link['to']]['rank']
            gap = min(ra, rb)
            lines = (self.edges[link['edge']].get('label_lines') or []) if link['parts'] == 1 else []
            if self.tb:
                label = len(lines) * self.metrics.small_line + 0.2 if lines else 0.0
            else:
                label = self.metrics.block_width(lines, small=True) + 0.3 if lines else 0.0
            if lines:
                # Sitio para la punta (flecha, pata de gallo, multiplicidad) sin que el rótulo la toque.
                label += self._tip_room(self.edges[link['edge']], 'end') + 0.1
            entry = needs.setdefault(gap, [0.0, 0])
            entry[0] = max(entry[0], label)
            entry[1] += 1
        return needs

    def _tip_room(self, edge, end):
        """Largo que un rótulo deja libre junto a un extremo con punta o multiplicidad."""
        marker = edge.get(end)
        note = edge.get('end_text' if end == 'end' else 'start_text')
        return 0.32 if (marker and marker != 'none') or note else 0.08

    def _separation(self, u, v):
        """Distancia mínima entre los centros de dos vecinos de capa."""
        nu, nv = self.all[u], self.all[v]
        virtual = nu.get('dummy', False) + nv.get('dummy', False)
        gap = self.along_gap if not virtual else max(0.3, self.along_gap * 0.6) if virtual == 1 else 0.28
        if nu.get('group') != nv.get('group'):
            gap += 2 * self.group_pad
        return (self.along_size(nu) + self.along_size(nv)) / 2 + gap

    def _place(self):
        nodes = self.all
        needs = self._gap_needs()
        base = 0.55 if self.tb else 0.6
        along_extent = []
        for layer in self.layers:
            along_extent.append(sum(self._separation(a, b) for a, b in zip(layer, layer[1:]))
                                + (self.along_size(nodes[layer[0]]) + self.along_size(nodes[layer[-1]])) / 2 if layer else 0.0)
        total = max(along_extent)
        # Lados de cada nodo con conectores: hacia la capa anterior (up) o la siguiente (down).
        faces = {n: set() for n in nodes}
        for link in self.links:
            u, v = link['from'], link['to']
            if nodes[u]['rank'] > nodes[v]['rank']:
                u, v = v, u
            faces[u].add('down')
            faces[v].add('up')
        across = 0.0
        self.layer_span = []
        for r, layer in enumerate(self.layers):
            depth = max((self.across_size(nodes[n]) for n in layer), default=0.0)
            cursor = (total - along_extent[r]) / 2
            for i, n in enumerate(layer):
                node = nodes[n]
                if i:
                    cursor += self._separation(layer[i - 1], n) - self.along_size(nodes[layer[i - 1]]) / 2 - self.along_size(node) / 2
                size = self.along_size(node)
                # Un nodo más bajo que su capa se pega al lado de sus conectores: líneas cortas.
                slack = depth - self.across_size(node)
                offset = slack if faces[n] == {'down'} else 0.0 if faces[n] in ({'up'}, set()) else slack / 2
                node['a'], node['c'] = cursor + size / 2, across + self.across_size(node) / 2 + offset
                cursor += size
            self.layer_span.append((across, across + depth))
            label, count = needs.get(r, (0.0, 0))
            channels = max(0, count - 1) * 0.1
            group_extra = self.group_label + 2 * self.group_pad if self.groups else 0.0
            across += depth + max(base, label + channels + 0.35) + group_extra + self.label_room
        self._straighten()
        if self.groups:
            self._pack_groups()
        for node in nodes.values():
            node['x'], node['y'] = self.to_xy(node['a'], node['c'])

    def _straighten(self, bounds=None):
        """
        Acerca cada nodo a la media de sus vecinos (barridos alternos) sin alterar el orden
        ni la separación mínima: conectores rectos y conectores largos sin quiebres.
        bounds: id → (columna, inicio, fin); cada tramo de capa de una columna se mueve sin salir de ella.
        """
        up = {n: [] for n in self.all}
        down = {n: [] for n in self.all}
        for link in self.links:
            u, v = link['from'], link['to']
            if self.all[u]['rank'] > self.all[v]['rank']:
                u, v = v, u
            down[u].append(v)
            up[v].append(u)
        plan = [up, down] * 4 + [None, None]
        for sweep, linked in enumerate(plan):
            layers = self.layers if sweep % 2 == 0 else self.layers[::-1]
            for layer in layers:
                if not layer:
                    continue
                desired, weights = [], []
                for n in layer:
                    node = self.all[n]
                    around = (up[n] + down[n]) if linked is None else linked[n]
                    if around:
                        desired.append(sum(self.all[m]['a'] for m in around) / len(around))
                        weights.append(len(around) * (4.0 if node.get('dummy') else 1.0))
                    else:
                        desired.append(node['a'])
                        weights.append(0.3)
                runs = [[0]]
                for k in range(1, len(layer)):
                    if bounds is not None and bounds[layer[k]][0] != bounds[layer[k - 1]][0]:
                        runs.append([])
                    runs[-1].append(k)
                for run in runs:
                    row = [layer[k] for k in run]
                    seps = [self._separation(a, b) for a, b in zip(row, row[1:])]
                    placed = _pack_line([desired[k] for k in run], [weights[k] for k in run], seps)
                    if bounds is not None:
                        _, lo, hi = bounds[row[0]]
                        left = placed[0] - self.along_size(self.all[row[0]]) / 2
                        right = placed[-1] + self.along_size(self.all[row[-1]]) / 2
                        shift = lo - left if left < lo else hi - right if right > hi else 0.0
                        placed = [a + shift for a in placed]
                    for n, a in zip(row, placed):
                        self.all[n]['a'] = a
        if bounds is not None:
            return
        shift = min(node['a'] - self.along_size(node) / 2 for node in self.all.values())
        for node in self.all.values():
            node['a'] -= shift

    def _pack_groups(self):
        """
        Cada grupo ocupa una columna propia en las capas que abarca, así dos marcos que
        comparten capas nunca se cruzan. Los nodos sueltos son columnas de un solo nodo.
        Las columnas se colocan de izquierda a derecha cerca de su posición previa.
        """
        columns = {}
        for node in self.all.values():
            key = ('group', node['group']) if node.get('group') is not None else ('node', node['id'])
            columns.setdefault(key, []).append(node)
        packed = []
        for key, members in columns.items():
            ranks = sorted({m['rank'] for m in members})
            pad = self.group_pad if key[0] == 'group' else 0.0
            widths = {}
            for r in ranks:
                row = sorted((m for m in members if m['rank'] == r), key=lambda m: m['a'])
                widths[r] = sum(self.along_size(m) for m in row) + sum(self._separation(p['id'], q['id']) - (self.along_size(p) + self.along_size(q)) / 2
                                                                       for p, q in zip(row, row[1:]))
            inner = max(widths.values())
            packed.append({'members': members, 'lo': ranks[0], 'hi': ranks[-1], 'pad': pad, 'inner': inner, 'widths': widths,
                           'width': inner + 2 * pad, 'desired': sum(m['a'] for m in members) / len(members),
                           'virtual': all(m.get('dummy') for m in members)})
        packed.sort(key=lambda col: col['desired'])
        placed = []
        for col in packed:
            start = col['desired'] - col['width'] / 2
            moved = True
            while moved:
                moved = False
                for other in placed:
                    gap = self.along_gap * (0.5 if col['virtual'] or other['virtual'] else 1.2)
                    shares_ranks = other['lo'] <= col['hi'] and col['lo'] <= other['hi']
                    if shares_ranks and start < other['end'] + gap and start + col['width'] > other['start'] - gap:
                        start = other['end'] + gap
                        moved = True
            col['start'], col['end'] = start, start + col['width']
            placed.append(col)
        offset = min(col['start'] for col in placed)
        bounds = {}
        for number, col in enumerate(placed):
            lo = col['start'] - offset + col['pad']
            for m in col['members']:
                bounds[m['id']] = (number, lo, lo + col['inner'])
            for r, width in col['widths'].items():
                cursor = col['start'] - offset + col['pad'] + (col['inner'] - width) / 2
                row = sorted((m for m in col['members'] if m['rank'] == r), key=lambda m: m['a'])
                for k, m in enumerate(row):
                    if k:
                        cursor += self._separation(row[k - 1]['id'], m['id']) - (self.along_size(row[k - 1]) + self.along_size(m)) / 2
                    m['a'] = cursor + self.along_size(m) / 2
                    cursor += self.along_size(m)
        for layer in self.layers:
            layer.sort(key=lambda n: self.all[n]['a'])
        self._straighten(bounds)

    def _side(self, kind):
        """Lado en x/y de un lado lógico: down/up (en el sentido del flujo) o plus/minus (lateral)."""
        if self.tb:
            return {'down': 'bottom', 'up': 'top', 'plus': 'right', 'minus': 'left'}[kind]
        return {'down': 'right', 'up': 'left', 'plus': 'bottom', 'minus': 'top'}[kind]

    def _port(self, node, kind, offset=0.0):
        # En LR la coordenada "a" crece hacia abajo (y negativa).
        x, y = side_point(node, self._side(kind), offset if self.tb else -offset)
        return self.from_xy(x, y)

    def _ports(self):
        """Punto de conexión de cada tramo; en 'spread' las herencias hacia un mismo padre comparten punta."""
        nodes, links = self.all, self.links
        attach, trees = {}, {}
        for j, link in enumerate(links):
            a, b = nodes[link['from']], nodes[link['to']]
            link['sides'] = ('down', 'up') if b['rank'] > a['rank'] else ('up', 'down')
            edge = self.edges[link['edge']]
            tree = self.ports == 'spread' and link['part'] == link['parts'] - 1 and edge.get('end') == 'triangle'
            link['tree'] = ('tree', link['to'], link['sides'][1], edge.get('style')) if tree else None
            attach.setdefault((link['from'], link['sides'][0]), []).append((b['a'], (j,), 0))
            if tree:
                trees.setdefault(link['tree'], []).append(j)
            else:
                attach.setdefault((link['to'], link['sides'][1]), []).append((a['a'], (j,), 1))
        for key, members in trees.items():
            centre = sum(nodes[links[j]['from']]['a'] for j in members) / len(members)
            attach.setdefault((key[1], key[2]), []).append((centre, tuple(members), 1))
        offsets = {}
        for (node_id, side), items in attach.items():
            node = nodes[node_id]
            if self.ports == 'spread' and node.get('shape') not in CENTER_PORTS and len(items) > 1:
                items.sort(key=lambda item: (item[0], item[1]))
                span = self.along_size(node) * 0.7
                for k, (_, members, end) in enumerate(items):
                    for j in members:
                        offsets[(j, end)] = -span / 2 + span * (k + 0.5) / len(items)
        if self.ports == 'bus':
            # Llegadas a un mismo lado que no comparten trazo: las de distinto estilo (el punteado
            # quedaría oculto) y las que llevan rótulo (dos «No» fundidos no dicen de dónde vienen).
            for (node_id, side), items in attach.items():
                node = nodes[node_id]
                styles = {}
                for other, members, end in items:
                    if end == 1:
                        edge = self.edges[links[members[0]]['edge']]
                        key = ('label', links[members[0]]['edge']) if edge.get('label_lines') else edge.get('style')
                        styles.setdefault(key, []).append((other, members))
                if len(styles) < 2 or node.get('shape') in CENTER_PORTS or node.get('dummy'):
                    continue
                ordered = sorted(styles.values(), key=lambda group: sum(o for o, _ in group) / len(group))
                span = self.along_size(node) * 0.5
                for k, group in enumerate(ordered):
                    for _, members in group:
                        for j in members:
                            offsets[(j, 1)] = -span / 2 + span * k / (len(ordered) - 1)
            # Un par ida/vuelta no puede compartir el mismo trazo.
            pairs = {(e['from'], e['to']) for e in self.edges}
            for j, link in enumerate(links):
                edge = self.edges[link['edge']]
                if link['parts'] == 1 and (edge['to'], edge['from']) in pairs:
                    shift = min(self.along_size(nodes[edge['from']]), self.along_size(nodes[edge['to']])) / 5
                    sign = -1 if nodes[edge['to']]['rank'] > nodes[edge['from']]['rank'] else 1
                    offsets[(j, 0)] = offsets[(j, 1)] = sign * shift
        # Un nodo virtual casi alineado con el punto de conexión real se corre hasta él: sin escalón.
        for j, link in enumerate(links):
            for end, other in ((0, 1), (1, 0)):
                virtual, real = nodes[link[('from', 'to')[end]]], nodes[link[('from', 'to')[other]]]
                if virtual.get('dummy') and not real.get('dummy'):
                    target = self._port(real, link['sides'][other], offsets.get((j, other), 0.0))[0]
                    if abs(target - virtual['a']) < 0.25 and self._room(virtual, target):
                        virtual['a'] = target
                        virtual['x'], virtual['y'] = self.to_xy(virtual['a'], virtual['c'])
        sides = {}
        for (node_id, side), items in attach.items():
            sides[(node_id, side)] = len(items)
        for j, link in enumerate(links):
            a, b = nodes[link['from']], nodes[link['to']]
            pa = self._port(a, link['sides'][0], offsets.get((j, 0), 0.0))
            pb = self._port(b, link['sides'][1], offsets.get((j, 1), 0.0))
            # Casi alineados: se mueve sobre su lado el extremo que no comparte ese lado con otros.
            if 0.01 <= abs(pa[0] - pb[0]) < 0.2:
                free_b = link['tree'] is None and (self.ports == 'spread' or sides[(link['to'], link['sides'][1])] == 1)
                free_a = self.ports == 'spread' or sides[(link['from'], link['sides'][0])] == 1
                if free_b and b.get('shape') not in CENTER_PORTS and abs(pa[0] - b['a']) < self.along_size(b) / 2 - 0.08:
                    pb = (pa[0], pb[1])
                elif free_a and a.get('shape') not in CENTER_PORTS and abs(pb[0] - a['a']) < self.along_size(a) / 2 - 0.08:
                    pa = (pb[0], pa[1])
            link['ports'] = (pa, pb)

    def _room(self, node, a):
        """¿Cabe `node` en la posición `a` de su capa sin acercarse demasiado a sus vecinos?"""
        for n in self.layers[node['rank']]:
            other = self.all[n]
            if other is not node and abs(other['a'] - a) < self.along_size(other) / 2 + 0.15:
                return False
        return True

    def _channels(self):
        """Altura del tramo horizontal de cada tramo con quiebre, ordenados para no cruzarse."""
        nodes, links = self.all, self.links
        channels = {}
        for j, link in enumerate(links):
            pa, pb = link['ports']
            if abs(pa[0] - pb[0]) < 0.01:
                continue
            gap = min(nodes[link['from']]['rank'], nodes[link['to']]['rank'])
            # Comparten tramo los conectores del mismo origen y estilo (bus) o de una misma herencia.
            if link['tree'] is not None:
                key = link['tree']
            elif self.ports == 'bus':
                key = (link['from'], link['sides'][0], round(pa[0], 3), self.edges[link['edge']].get('style'))
            else:
                key = j
            channels.setdefault(gap, {}).setdefault(key, []).append(j)
        channel_of = {}
        for gap, groups in channels.items():
            start, end = self.layer_span[gap][1], self.layer_span[gap + 1][0]
            labelled = any(self.edges[links[j]['edge']].get('label_lines') and links[j]['parts'] == 1 for members in groups.values() for j in members)
            shape = {}
            for key, members in groups.items():
                top, bottom = set(), set()
                for j in members:
                    pa, pb = links[j]['ports']
                    upper, lower = (pa, pb) if nodes[links[j]['from']]['rank'] == gap else (pb, pa)
                    top.add(round(upper[0], 4))
                    bottom.add(round(lower[0], 4))
                xs = top | bottom
                shape[key] = {'top': top, 'bottom': bottom, 'lo': min(xs), 'hi': max(xs)}
            keys = sorted(groups, key=lambda k: (shape[k]['lo'], shape[k]['hi']))
            keys = _channel_order(keys, shape)
            # Con rótulos, los carriles se juntan cerca del origen y dejan el resto del hueco al texto.
            low, high = (start + 0.16, min(start + 0.16 + 0.12 * (len(groups) - 1), start + (end - start) * 0.42)) if labelled else (start + 0.18, end - 0.18)
            for k, key in enumerate(keys):
                position = (low + high) / 2 if len(keys) == 1 else low + (high - low) * k / (len(keys) - 1)
                for j in groups[key]:
                    channel_of[j] = position
        return channel_of

    def _route(self):
        nodes, edges, links = self.all, self.edges, self.links
        self._ports()
        channel_of = self._channels()
        paths, lanes = {}, {True: 0, False: 0}
        for j, link in enumerate(links):
            pa, pb = link['ports']
            mid = channel_of.get(j)
            link['points'] = [pa, (pa[0], mid), (pb[0], mid), pb] if mid is not None else [pa, pb]
            paths.setdefault(link['edge'], []).append(link)
        if self.folds():
            self._fold()
        for i, edge in enumerate(edges):
            a, b = nodes[edge['from']], nodes[edge['to']]
            lines = edge.get('label_lines') or []
            if a is b:
                side = 'minus'
                half = self.across_size(a) / 4
                p1 = self._port(a, side)
                p1, p2 = (p1[0], p1[1] - half), (p1[0], p1[1] + half)
                loop = 0.32
                pts = [p1, (p1[0] - loop, p1[1]), (p2[0] - loop, p2[1]), p2]
                edge['label_at'] = (p1[0] - loop - 0.08, a['c'])
                edge['label_side'] = 'minus'
            elif edge['lane']:
                pts, positive = self._lane(a, b, lanes)
                segs = list(zip(pts, pts[1:]))
                (x1, y1), (x2, y2) = max(segs, key=lambda s: math.dist(*s))
                edge['label_at'] = ((x1 + x2) / 2, (y1 + y2) / 2)
                edge['label_side'] = 'plus' if positive else 'minus'
            elif len(paths[i]) == 1 and paths[i][0].get('turn'):
                pts = paths[i][0]['points']
                (x1, y1), (x2, y2) = paths[i][0]['track']
                edge['label_at'] = ((x1 + x2) / 2, (y1 + y2) / 2)
            elif len(paths[i]) == 1:
                link = paths[i][0]
                pts = link['points']
                pa, pb = link['ports']
                need = (len(lines) * self.metrics.small_line + 0.12) if self.tb else (self.metrics.block_width(lines, small=True) + 0.16)
                if len(pts) == 4:
                    mid = pts[1][1]
                    lo, hi = self._label_span(a, b, mid, pb[1])
                    room = self._tip_room(edge, 'end')
                    lo, hi = (lo + 0.04, hi - room) if pb[1] > mid else (lo + room, hi - 0.04)
                    if hi - lo >= need:
                        edge['label_at'] = (pb[0], (lo + hi) / 2)
                    else:
                        edge['label_at'] = ((pa[0] + pb[0]) / 2, mid)
                else:
                    lo, hi = self._label_span(a, b, pa[1], pb[1])
                    near_lo, near_hi = ('start', 'end') if pb[1] > pa[1] else ('end', 'start')
                    if hi - lo - self._tip_room(edge, near_lo) - self._tip_room(edge, near_hi) >= need:
                        lo, hi = lo + self._tip_room(edge, near_lo), hi - self._tip_room(edge, near_hi)
                    edge['label_at'] = ((pa[0] + pb[0]) / 2, (lo + hi) / 2)
            else:
                pts = _simplify([p for link in paths[i] for p in link['points']])
                # El rótulo va en el tramo más largo que corre a través de las capas, en un punto
                # donde no toque ninguna caja (normalmente el hueco entre dos capas).
                segs = list(zip(pts, pts[1:]))
                through = sorted([s for s in segs if abs(s[0][0] - s[1][0]) < 1e-6] or segs, key=lambda s: -math.dist(*s))
                (x1, y1), (x2, y2) = through[0]
                edge['label_at'] = self._free_spot(through, lines) or ((x1 + x2) / 2, (y1 + y2) / 2)
            edge['points'] = [self.to_xy(*p) for p in _simplify(pts)]
            edge['label_xy'] = self.to_xy(*edge['label_at'])

    # ----------------------------------------------------------- filas (wrap) ---

    def folds(self):
        """¿Se reparten las capas en varias filas? Solo en LR, sin grupos ni retornos por carril."""
        return bool(self.wrap) and not self.tb and not self.groups and self.wrap < len(self.layers)             and not any(e.get('lane') for e in self.edges)

    def _band_members(self, k, band):
        return [self.all[n] for r in range(band * k, min(len(self.layers), (band + 1) * k)) for n in self.layers[r]]

    def _turn_gap(self, count, labels):
        return 0.55 + 0.14 * max(0, count - 1) + labels

    def clean_fold(self, k):
        """¿Cada salto de fila es un único conector entre dos pasos reales? (proceso lineal)."""
        for last in range(k - 1, len(self.layers) - 1, k):
            turns = [l for l in self.links if min(self.all[l['from']]['rank'], self.all[l['to']]['rank']) == last]
            if len(turns) != 1 or any(self.all[turns[0][end]].get('dummy') for end in ('from', 'to')):
                return False
        return True

    def fold_extent(self, k):
        """(ancho, alto) aproximados en pulgadas si las capas se reparten de a `k` por fila."""
        bands = math.ceil(len(self.layers) / k)
        width = height = 0.0
        for band in range(bands):
            members = self._band_members(k, band)
            first, last = band * k, min(len(self.layers), (band + 1) * k) - 1
            width = max(width, self.layer_span[last][1] - self.layer_span[first][0])
            height += max(m['a'] + self.along_size(m) / 2 for m in members) - min(m['a'] - self.along_size(m) / 2 for m in members)
            if band < bands - 1:
                turns = [l for l in self.links if min(self.all[l['from']]['rank'], self.all[l['to']]['rank']) == last]
                labels = max((len(self.edges[l['edge']].get('label_lines') or []) * self.metrics.small_line for l in turns), default=0.0)
                height += self._turn_gap(len(turns), labels)
        return width + 0.6, height

    def _fold(self):
        """
        Reparte las capas en filas de `wrap` capas que se leen de izquierda a derecha, una
        debajo de otra. Cada fila se traslada entera (sus conectores no cambian) y los que
        pasan de una fila a la siguiente bajan por los costados y el hueco entre filas.
        """
        k, nodes = self.wrap, self.all
        bands = math.ceil(len(self.layers) / k)
        band_of = lambda rank: rank // k
        turns = {}
        for link in self.links:
            ra, rb = nodes[link['from']]['rank'], nodes[link['to']]['rank']
            if band_of(ra) != band_of(rb):
                link['turn'] = True
                turns.setdefault(band_of(min(ra, rb)), []).append(link)
        offset, gaps = 0.0, {}
        for band in range(bands):
            members = self._band_members(k, band)
            lo = min(m['a'] - self.along_size(m) / 2 for m in members)
            hi = max(m['a'] + self.along_size(m) / 2 for m in members)
            da, dc = offset - lo, -self.layer_span[band * k][0]
            for m in members:
                m['a'] += da
                m['c'] += dc
                m['x'], m['y'] = self.to_xy(m['a'], m['c'])
            for link in self.links:
                if not link.get('turn') and band_of(nodes[link['from']]['rank']) == band:
                    link['points'] = [(a + da, c + dc) for a, c in link['points']]
                    link['ports'] = tuple((a + da, c + dc) for a, c in link['ports'])
            offset += hi - lo
            if band < bands - 1:
                crossing = turns.get(band, [])
                labels = max((len(self.edges[l['edge']].get('label_lines') or []) * self.metrics.small_line for l in crossing), default=0.0)
                gaps[band] = (offset, labels)
                offset += self._turn_gap(len(crossing), labels)
        for band, crossing in turns.items():
            self._route_turns(band, crossing, *gaps[band])

    def _route_turns(self, band, crossing, gap_start, labels):
        nodes, k = self.all, self.wrap
        upper_band, lower_band = self._band_members(k, band), self._band_members(k, band + 1)
        right = max(m['c'] + self.across_size(m) / 2 for m in upper_band)
        left = min(m['c'] - self.across_size(m) / 2 for m in lower_band)

        def ends(link):
            u, v = nodes[link['from']], nodes[link['to']]
            return (u, v, False) if u['rank'] < v['rank'] else (v, u, True)
        by_u = sorted(crossing, key=lambda l: ends(l)[0]['a'])
        by_v = sorted(crossing, key=lambda l: ends(l)[1]['a'])
        for link in crossing:
            u, v, backwards = ends(link)
            track = gap_start + 0.25 + labels + 0.14 * by_u[::-1].index(link)
            below = any(nodes[n]['a'] > u['a'] for n in self.layers[u['rank']] if nodes[n] is not u)
            above = any(nodes[n]['a'] < v['a'] for n in self.layers[v['rank']] if nodes[n] is not v)
            if len(crossing) == 1 and not below and not above:
                # Vía libre: del borde inferior del último paso al superior del primero de la fila siguiente.
                pu, pv = self._port(u, 'plus'), self._port(v, 'minus')
                pts = [pu, (track, pu[1]), (track, pv[1]), pv]
            else:
                pu, pv = self._port(u, 'down'), self._port(v, 'up')
                xr = right + 0.22 + 0.12 * (len(crossing) - 1 - by_u.index(link))
                xl = left - 0.22 - 0.12 * by_v.index(link)
                pts = [pu, (pu[0], xr), (track, xr), (track, xl), (pv[0], xl), pv]
            link['track'] = (pts[1], pts[2]) if len(pts) == 4 else (pts[2], pts[3])
            link['points'] = pts[::-1] if backwards else pts

    def _free_spot(self, segments, lines):
        """Punto de los tramos, lo más centrado posible, donde el rótulo no pisa ninguna caja."""
        if not lines:
            return None
        width = self.metrics.block_width(lines, small=True) + 0.2
        height = len(lines) * self.metrics.small_line + 0.12
        half_a, half_c = (width / 2, height / 2) if self.tb else (height / 2, width / 2)
        boxes = [(n['a'] - self.along_size(n) / 2, n['a'] + self.along_size(n) / 2, n['c'] - self.across_size(n) / 2, n['c'] + self.across_size(n) / 2)
                 for n in self.nodes.values()]
        for (a1, c1), (a2, c2) in segments:
            for t in (0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.12, 0.88):
                a, c = a1 + (a2 - a1) * t, c1 + (c2 - c1) * t
                if not any(a - half_a < hi_a and lo_a < a + half_a and c - half_c < hi_c and lo_c < c + half_c
                           for lo_a, hi_a, lo_c, hi_c in boxes):
                    return a, c
        return None

    def _blocked(self, node, positive):
        others = [n for n in self.layers[node['rank']] if self.all[n] is not node]
        return any((self.all[n]['a'] > node['a']) if positive else (self.all[n]['a'] < node['a']) for n in others)

    def _lane(self, a, b, lanes):
        """Retorno largo por un carril al costado de las capas que salta, del lado menos estorbado."""
        def slot(node):
            row = [n for n in self.layers[node['rank']] if not self.all[n].get('dummy')]
            return row.index(node['id']) / (len(row) - 1) if len(row) > 1 else None
        position = slot(a) if slot(a) is not None else slot(b)
        preferred = position >= 0.5 if position is not None else True
        cost = {s: self._blocked(a, s) + self._blocked(b, s) for s in (True, False)}
        positive = preferred if cost[preferred] <= cost[not preferred] else not preferred
        lo, hi = sorted((a['rank'], b['rank']))
        band = [n for n in self.all.values() if lo <= n['rank'] <= hi]
        step = 0.32 + lanes[positive] * 0.2
        lanes[positive] += 1
        lane = (max(n['a'] + self.along_size(n) / 2 for n in band) + step) if positive else (min(n['a'] - self.along_size(n) / 2 for n in band) - step)
        return self._lane_exit(a, positive, lane, True) + list(reversed(self._lane_exit(b, positive, lane, False))), positive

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


# ------------------------------------------------------------- dirección ---

# Espacio de una figura en la página (pulgadas): el ancho de texto más estrecho de los
# formatos (SRS en A4) y el alto de una página menos el título y la nota de la figura.
FIT_WIDTH, FIT_HEIGHT = 5.8, 8.0


def _fit(size):
    """(escala a la que cabe en la página, alto de página que ocupa a esa escala)."""
    width, height = size
    scale = min(1.0, FIT_WIDTH / width, FIT_HEIGHT / height)
    return scale, height * scale


def _graph_size(graph):
    bounds = graph.bounds()
    return bounds.max_x - bounds.min_x + 0.4, bounds.max_y - bounds.min_y + 0.4


def layout_graph(spec, chart_type, default, nodes, edges, groups, metrics, prefer='TB', **options):
    """
    LayeredGraph con la dirección del spec: "TB", "LR" (con "wrap": capas por fila) o
    "auto", que prueba vertical, horizontal y horizontal en varias filas y se queda con la
    que mantiene el texto legible ocupando menos alto de página (a igualdad, `prefer`).
    """
    direction = as_direction(spec, chart_type, default, auto=True)
    wrap = spec.get('wrap')
    if wrap is not None and (isinstance(wrap, bool) or not isinstance(wrap, int) or wrap < 1):
        raise ValueError(f'{chart_type}: "wrap" debe ser un entero positivo (pasos por fila, solo con direction "LR")')
    if direction != 'AUTO':
        return LayeredGraph(nodes, edges, groups, direction, metrics, wrap=wrap if direction == 'LR' else None, **options)
    tb = LayeredGraph(nodes, edges, groups, 'TB', metrics, **options)
    candidates = {('TB', None): _graph_size(tb)}
    lr = LayeredGraph(nodes, edges, groups, 'LR', metrics, **options)
    candidates[('LR', None)] = _graph_size(lr)
    lr.wrap = 2
    if lr.folds() and len(lr.layers) > 3:
        for k in range(len(lr.layers) - 1, 1, -1):
            if lr.clean_fold(k):
                candidates[('LR', k)] = lr.fold_extent(k)
    lr.wrap = None
    order = [(prefer, None)] + [key for key in candidates if key != (prefer, None)]
    best = order[0]
    for key in order[1:]:
        scale, used = _fit(candidates[key])
        best_scale, best_used = _fit(candidates[best])
        # Cambia si se lee mucho mejor, o si se lee casi igual ocupando bastante menos página.
        if scale > best_scale * 1.15 or (scale >= best_scale * 0.92 and used <= best_used * 0.75):
            best = key
    if best == ('LR', None):
        return lr
    return LayeredGraph(nodes, edges, groups, best[0], metrics, wrap=best[1], **options)
