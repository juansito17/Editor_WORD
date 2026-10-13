"""
diagram_theme.py
Aspecto común de los diagramas: colores, grosores y medidas de texto.

El estilo del documento decide la paleta: en color (SRS, plain) cada grupo o rama
tiene un tono suave con borde del mismo matiz; en grises (APA, IEEE) todo es blanco,
gris y negro para que se imprima bien.
"""
from matplotlib.colors import to_hex, to_rgb
from matplotlib.font_manager import FontProperties
from matplotlib.textpath import TextToPath

# (relleno, borde) por tono. El primero es el tono por defecto.
COLOR_SCHEMES = [
    ('#e8f0fb', '#2c62a8'),
    ('#e6f4ec', '#2b7a4b'),
    ('#fdf0e1', '#b45f12'),
    ('#efeafa', '#6a46a8'),
    ('#fbe9e8', '#ad3a33'),
    ('#e2f3f5', '#1b7f8c'),
    ('#f4f0e3', '#7a6a2c'),
    ('#eef0f3', '#4b5563'),
]
GRAY_SCHEMES = [
    ('#ffffff', '#000000'),
    ('#efefef', '#000000'),
    ('#dcdcdc', '#000000'),
    ('#f7f7f7', '#000000'),
]

_TTP = TextToPath()


def _blend(color, amount):
    """Mezcla un color con blanco (amount=1 → blanco)."""
    r, g, b = to_rgb(color)
    return to_hex((r + (1 - r) * amount, g + (1 - g) * amount, b + (1 - b) * amount))


def _valid_colors(value):
    if not isinstance(value, list):
        return []
    colors = []
    for item in value:
        try:
            to_rgb(item)
            colors.append(item)
        except (ValueError, TypeError):
            continue
    return colors


class Theme:
    def __init__(self, style, spec):
        self.color = style['palette'] == 'color'
        self.font = style['font']
        self.font_size = style['font_size']
        self.text = '#1f2933' if self.color else '#000000'
        self.muted = '#52606d' if self.color else '#333333'
        self.line = '#3e4c59' if self.color else '#000000'
        self.node_lw = 1.0
        self.edge_lw = 1.0
        self.group_fill = '#f5f7fa' if self.color else '#ffffff'
        self.group_edge = '#9aa5b1' if self.color else '#555555'
        self.background = 'white'
        shadow = spec.get('shadow')
        self.shadow = shadow if isinstance(shadow, bool) else self.color
        custom = _valid_colors(spec.get('colors'))
        if custom:
            self.schemes = [(_blend(c, 0.86), to_hex(to_rgb(c))) for c in custom]
        else:
            self.schemes = COLOR_SCHEMES if self.color else GRAY_SCHEMES

    def scheme(self, index):
        """(relleno, borde) del tono `index`."""
        return self.schemes[index % len(self.schemes)]

    def header(self, index):
        """(relleno, texto) de una cabecera destacada (clases, entidades, raíz de un árbol)."""
        if self.color:
            return self.scheme(index)[1], '#ffffff'
        return '#d9d9d9', '#000000'

    def resolve_color(self, value, default_index=0):
        """Un nodo puede pedir un tono por índice o un color propio (#hex o nombre)."""
        if isinstance(value, int) and not isinstance(value, bool):
            return self.scheme(value)
        if isinstance(value, str):
            try:
                return _blend(value, 0.86), to_hex(to_rgb(value))
            except ValueError:
                pass
        return self.scheme(default_index)


class Metrics:
    """Medidas reales del texto (en pulgadas) con la fuente del tema."""

    def __init__(self, theme):
        size = theme.font_size
        self.size = size
        self._props = {
            (False, False): FontProperties(family=theme.font, size=size),
            (True, False): FontProperties(family=theme.font, size=size, weight='bold'),
            (False, True): FontProperties(family=theme.font, size=size - 1),
            (True, True): FontProperties(family=theme.font, size=size - 1, weight='bold'),
        }
        self.line = size * 1.3 / 72
        self.small_line = (size - 1) * 1.3 / 72
        self._cache = {}

    def width(self, text, bold=False, small=False):
        key = (text, bold, small)
        if key not in self._cache:
            prop = self._props[(bold, small)]
            try:
                width, _, _ = _TTP.get_text_width_height_descent(text or ' ', prop, ismath=False)
            except Exception:
                width = len(text) * prop.get_size_in_points() * 0.55
            self._cache[key] = width / 72
        return self._cache[key]

    def wrap(self, text, max_width, bold=False, small=False):
        """Ajuste por palabras a un ancho en pulgadas; respeta los saltos de línea del texto."""
        lines = []
        for paragraph in str(text).split('\n'):
            words = paragraph.split()
            if not words:
                lines.append('')
                continue
            current = words[0]
            for word in words[1:]:
                trial = f'{current} {word}'
                if self.width(trial, bold, small) <= max_width:
                    current = trial
                else:
                    lines.append(current)
                    current = word
            lines.append(current)
        return lines

    def block_width(self, lines, bold=False, small=False):
        return max((self.width(line, bold, small) for line in lines), default=0.0)
