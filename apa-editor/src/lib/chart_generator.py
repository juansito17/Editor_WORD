"""
chart_generator.py
Genera gráficas académicas usando matplotlib.
Entrada: JSON por stdin con la especificación de la gráfica.
Salida: base64 PNG por stdout.

Las cadenas visibles se toman únicamente del JSON del modelo/usuario.

Estilo: `style` elige un preset ('apa', 'ieee', 'srs', 'plain'); el frontend lo
inyecta según el formato del documento. Campos sueltos del spec (`show_title`,
`font_family`, `frame`, `hatch`, `bar_edge`, `font_size`, `palette`) lo ajustan
a lo que pida el usuario.

Tipos soportados: bar, horizontal_bar, grouped_bar, stacked_bar, line, step,
scatter, pie, histogram, boxplot, heatmap, area, stacked_area,
violin, lollipop, bubble, dual_axis, forest_plot, subplots, y los diagramas
diagram, flowchart, state, class, er, sequence, usecase, tree, mindmap, timeline
y gantt (ver diagram_renderer.py y diagram_special.py)
"""
import sys
import json
import base64
import io

import matplotlib
matplotlib.use('Agg')  # Backend no interactivo — esencial para subprocess en Windows
import matplotlib.pyplot as plt
from matplotlib import ticker as mticker
import numpy as np

from diagram_renderer import DIAGRAM_RENDERERS

# Paleta de grises APA (publicación en blanco/negro por defecto)
APA_GRAYSCALE = ['#000000', '#3a3a3a', '#6d6d6d', '#9e9e9e', '#c4c4c4', '#e0e0e0']
APA_HATCHES = ['', '///', '...', 'xxx', '+++', '---']
DEFAULT_MARKERS = ['o', 's', '^', 'D', 'v', 'P']
DEFAULT_LINE_STYLES = ['-', '--', '-.', ':']
COLOR_PALETTE = ['#1565c0', '#c62828', '#2e7d32', '#ef6c00', '#6a1b9a', '#00838f']
SERIF_FONTS = ['Times New Roman', 'Times', 'Liberation Serif', 'DejaVu Serif']
SANS_FONTS = ['Arial', 'Helvetica', 'Liberation Sans', 'DejaVu Sans']

# Presets visuales por formato de documento.
# - apa:   APA 7 §7.22-7.36 — serif, sin marco superior/derecho, grises con tramas, título fuera de la imagen.
# - ieee:  serif compacto, marco completo, grises legibles en impresión, título en el caption ("Fig. N.").
# - srs:   documento técnico (IEEE 830, Arial) — sans-serif, marco completo, color.
# - plain: estilo matplotlib/Excel — sans-serif, color sólido sin contorno, título dentro de la imagen.
STYLE_PRESETS = {
    'apa': {'font': 'serif', 'frame': 'open', 'hatch': True, 'bar_edge': True,
            'show_title': False, 'palette': 'grayscale', 'font_size': 10.0, 'figsize': [6.5, 4.0]},
    'ieee': {'font': 'serif', 'frame': 'box', 'hatch': True, 'bar_edge': True,
             'show_title': False, 'palette': 'grayscale', 'font_size': 9.0, 'figsize': [6.5, 3.8]},
    'srs': {'font': 'sans-serif', 'frame': 'box', 'hatch': False, 'bar_edge': True,
            'show_title': False, 'palette': 'color', 'font_size': 9.0, 'figsize': [6.0, 3.6]},
    'plain': {'font': 'sans-serif', 'frame': 'box', 'hatch': False, 'bar_edge': False,
              'show_title': True, 'palette': 'color', 'font_size': 10.0, 'figsize': [6.5, 4.0]},
}
DEFAULT_STYLE = 'apa'

# Estilo activo de la figura en curso (lo fija resolve_style en main).
STYLE = dict(STYLE_PRESETS[DEFAULT_STYLE], hatch_forced=False)


def resolve_style(spec):
    """Preset del formato + ajustes explícitos del usuario/modelo."""
    preset_name = spec.get('style')
    if not isinstance(preset_name, str) or preset_name not in STYLE_PRESETS:
        preset_name = DEFAULT_STYLE
    style = dict(STYLE_PRESETS[preset_name], hatch_forced=False)
    font = spec.get('font_family')
    if font in ('serif', 'sans-serif'):
        style['font'] = font
    if spec.get('frame') in ('open', 'box'):
        style['frame'] = spec['frame']
    for key in ('show_title', 'bar_edge'):
        if isinstance(spec.get(key), bool):
            style[key] = spec[key]
    if isinstance(spec.get('hatch'), bool):
        style['hatch'] = spec['hatch']
        style['hatch_forced'] = spec['hatch']
    if spec.get('palette') in ('grayscale', 'color'):
        style['palette'] = spec['palette']
    font_size = spec.get('font_size')
    if isinstance(font_size, (int, float)) and not isinstance(font_size, bool) and 5 <= font_size <= 24:
        style['font_size'] = float(font_size)
    return style


def fs(delta=0):
    """Tamaño de fuente relativo al tamaño base del estilo activo."""
    return STYLE['font_size'] + delta


def hatch_for(spec, i):
    """Trama para la serie i: solo con la paleta por defecto, salvo que se pida explícitamente."""
    if not STYLE['hatch']:
        return ''
    if spec.get('colors') and not STYLE['hatch_forced']:
        return ''
    return APA_HATCHES[i % len(APA_HATCHES)]


def edge_color():
    return 'black' if STYLE['bar_edge'] else 'none'


def format_value(fmt, value):
    if fmt:
        return str(fmt).format(value)
    return f'{value:.2f}'.rstrip('0').rstrip('.')


def boxplot_label_kwargs(labels):
    """`labels` se renombró a `tick_labels` en Matplotlib 3.9."""
    major, minor = (int(part) for part in matplotlib.__version__.split('.')[:2])
    key = 'tick_labels' if (major, minor) >= (3, 9) else 'labels'
    return {key: labels or None}


def apply_chart_style(ax, fig):
    """Aplica el estilo activo (marco, fuentes y leyenda) a los ejes."""
    fig.patch.set_facecolor('white')
    ax.set_facecolor('white')
    open_frame = STYLE['frame'] == 'open'
    for side in ('top', 'right'):
        if open_frame:
            ax.spines[side].set_visible(False)
        else:
            ax.spines[side].set_linewidth(0.8)
    ax.spines['left'].set_linewidth(0.8)
    ax.spines['bottom'].set_linewidth(0.8)
    for item in [ax.xaxis.label, ax.yaxis.label]:
        item.set_fontfamily(STYLE['font'])
        item.set_fontsize(fs(1))
    for tick in ax.get_xticklabels() + ax.get_yticklabels():
        tick.set_fontfamily(STYLE['font'])
        tick.set_fontsize(fs(0))
    # Leyenda sin borde decorativo
    legend = ax.get_legend()
    if legend:
        legend.get_frame().set_linewidth(0.5)
        legend.get_frame().set_edgecolor('#aaaaaa')
        for text in legend.get_texts():
            text.set_fontfamily(STYLE['font'])
            text.set_fontsize(fs(0))


def repeat_or_slice(values, n):
    if not values:
        return [None] * n
    return (values * ((n // len(values)) + 1))[:n]


def get_line_markers(spec, n):
    markers = spec.get('markers')
    if isinstance(markers, list) and markers:
        return repeat_or_slice(markers, n)
    return repeat_or_slice(DEFAULT_MARKERS, n)


def get_line_styles(spec, n):
    styles = spec.get('line_styles')
    if isinstance(styles, list) and styles:
        return repeat_or_slice(styles, n)
    return repeat_or_slice(DEFAULT_LINE_STYLES, n)


def get_colors(spec, n):
    """Devuelve lista de colores de longitud n."""
    custom = spec.get('colors')
    if custom and isinstance(custom, list):
        return (custom * ((n // len(custom)) + 1))[:n]
    palette = COLOR_PALETTE if STYLE['palette'] == 'color' else APA_GRAYSCALE
    return (palette * ((n // len(palette)) + 1))[:n]


def get_series_labels(spec, count):
    """Only render legend text explicitly supplied by the model/user JSON."""
    raw_labels = spec.get('series_labels')
    if not isinstance(raw_labels, list):
        return [''] * count
    return [str(raw_labels[index]) if index < len(raw_labels) and raw_labels[index] is not None else ''
            for index in range(count)]


def get_declared_category_labels(spec, key, count, chart_type):
    """Return only labels explicitly present in the model/user JSON.

    Category positions are needed internally to draw several chart types, but
    their ordinal values must never become visible fallback text. A missing
    label array therefore means "draw no category tick labels", not 0/1/2.
    """
    raw_labels = spec.get(key)
    if raw_labels is None:
        return []
    if not isinstance(raw_labels, list):
        raise ValueError(f'{chart_type}: {key} debe ser un array cuando se especifica')
    if len(raw_labels) != count:
        raise ValueError(f'{chart_type}: {key} debe tener {count} elementos para los datos recibidos')
    return [str(label) if label is not None else '' for label in raw_labels]


def apply_category_ticks(ax, positions, labels, axis='x'):
    """Render categorical ticks only when their visible text was declared."""
    if labels:
        if axis == 'y':
            ax.set_yticks(positions)
            ax.set_yticklabels(labels)
        else:
            ax.set_xticks(positions)
            ax.set_xticklabels(labels)
    elif axis == 'y':
        ax.set_yticks([])
    else:
        ax.set_xticks([])


def should_render_legend(spec, labels):
    return bool(spec.get('legend', True)) and any(str(label).strip() for label in labels)


def normalize_matrix(data, chart_type):
    if not isinstance(data, list) or len(data) == 0:
        raise ValueError(f'{chart_type}: data debe ser un array no vacío')
    if not isinstance(data[0], list):
        raise ValueError(f'{chart_type}: data debe ser number[][]')
    width = len(data[0])
    if width == 0:
        raise ValueError(f'{chart_type}: cada serie debe contener al menos 1 dato')
    for i, row in enumerate(data):
        if not isinstance(row, list):
            raise ValueError(f'{chart_type}: cada serie debe ser un array')
        if len(row) != width:
            raise ValueError(f'{chart_type}: todas las series deben tener la misma longitud (error en serie {i + 1})')
    return data


def normalize_number_list(data, chart_type):
    if not isinstance(data, list) or len(data) == 0:
        raise ValueError(f'{chart_type}: data debe ser number[] no vacío')
    if isinstance(data[0], list):
        raise ValueError(f'{chart_type}: data debe ser number[]')
    return data


def apply_value_labels_to_bars(ax, bars, fmt):
    ymax = ax.get_ylim()[1] if ax.get_ylim() else 0
    margin = abs(ymax) * 0.01 if ymax else 0.05
    for bar in bars:
        h = bar.get_height()
        ax.text(
            bar.get_x() + bar.get_width() / 2,
            h + margin,
            format_value(fmt, h),
            ha='center',
            va='bottom',
            fontsize=fs(-1),
            fontfamily=STYLE['font']
        )


def apply_line_point_labels(ax, xs, ys, fmt):
    ymin, ymax = ax.get_ylim()
    margin = (ymax - ymin) * 0.01 if ymax != ymin else 0.05
    for x, y in zip(xs, ys):
        ax.text(x, y + margin, format_value(fmt, y), ha='center', va='bottom', fontsize=fs(-2), fontfamily=STYLE['font'])


def parse_line_input(spec):
    data = spec['data']
    labels = spec.get('labels')

    if isinstance(data, dict):
        x_values = data.get('x')
        series = data.get('series')
        if not isinstance(series, list) or len(series) == 0:
            raise ValueError('line: si data es objeto, debe incluir "series" no vacío')
        parsed = []
        for i, item in enumerate(series):
            if not isinstance(item, dict):
                raise ValueError(f'line: series[{i}] debe ser objeto {{name, data}}')
            y = item.get('data')
            if not isinstance(y, list) or len(y) == 0:
                raise ValueError(f'line: series[{i}].data debe ser number[] no vacío')
            parsed.append({
                'name': str(item.get('name', '')),
                'x': item.get('x', x_values),
                'y': y,
            })
        return parsed, labels

    if isinstance(data, list) and len(data) > 0 and isinstance(data[0], list):
        series_labels = get_series_labels(spec, len(data))
        x_values = spec.get('x')
        parsed = []
        for i, row in enumerate(normalize_matrix(data, 'line')):
            parsed.append({'name': str(series_labels[i]), 'x': x_values, 'y': row})
        return parsed, labels

    y_values = normalize_number_list(data, 'line')
    return [{'name': get_series_labels(spec, 1)[0], 'x': spec.get('x'), 'y': y_values}], labels


def ensure_x_values(x_values, length):
    if x_values is None:
        return list(range(length))
    if not isinstance(x_values, list):
        raise ValueError('x debe ser un array cuando se especifica')
    if len(x_values) != length:
        raise ValueError('x debe tener la misma longitud que los datos de cada serie')
    return x_values


def apply_axis_options(spec, ax):
    if spec.get('xlabel'):
        ax.set_xlabel(spec['xlabel'])
    if spec.get('ylabel'):
        ax.set_ylabel(spec['ylabel'])

    if isinstance(spec.get('xlim'), list) and len(spec['xlim']) == 2:
        ax.set_xlim(spec['xlim'][0], spec['xlim'][1])
    if isinstance(spec.get('ylim'), list) and len(spec['ylim']) == 2:
        ax.set_ylim(spec['ylim'][0], spec['ylim'][1])

    y_scale = spec.get('y_scale')
    if y_scale in ('linear', 'log'):
        ax.set_yscale(y_scale)

    if spec.get('invert_y'):
        ax.invert_yaxis()

    x_tick_rotation = spec.get('x_tick_rotation')
    if isinstance(x_tick_rotation, (int, float)):
        for tick in ax.get_xticklabels():
            tick.set_rotation(x_tick_rotation)

    y_tick_rotation = spec.get('y_tick_rotation')
    if isinstance(y_tick_rotation, (int, float)):
        for tick in ax.get_yticklabels():
            tick.set_rotation(y_tick_rotation)

    x_tick_step = spec.get('x_tick_step')
    if isinstance(x_tick_step, (int, float)) and x_tick_step > 0:
        ax.xaxis.set_major_locator(mticker.MultipleLocator(base=x_tick_step))

    y_tick_step = spec.get('y_tick_step')
    if isinstance(y_tick_step, (int, float)) and y_tick_step > 0:
        ax.yaxis.set_major_locator(mticker.MultipleLocator(base=y_tick_step))

    grid_cfg = spec.get('grid', False)
    if isinstance(grid_cfg, bool):
        if grid_cfg:
            ax.grid(True, axis='y', linestyle=':', linewidth=0.6, alpha=0.55)
        else:
            ax.grid(False)
    elif isinstance(grid_cfg, dict):
        axis = grid_cfg.get('axis', 'y')
        linestyle = grid_cfg.get('linestyle', ':')
        linewidth = grid_cfg.get('linewidth', 0.6)
        alpha = grid_cfg.get('alpha', 0.55)
        ax.grid(True, axis=axis, linestyle=linestyle, linewidth=linewidth, alpha=alpha)

    # Líneas de referencia horizontales
    hlines = spec.get('hlines', [])
    for hline in hlines:
        if not isinstance(hline, dict):
            continue
        y_val = hline.get('y')
        if y_val is None:
            continue
        ax.axhline(
            y=y_val,
            linestyle=hline.get('linestyle', '--'),
            color=hline.get('color', '#555555'),
            linewidth=float(hline.get('linewidth', 0.8)),
            label=hline.get('label')
        )

    # Líneas de referencia verticales
    vlines = spec.get('vlines', [])
    for vline in vlines:
        if not isinstance(vline, dict):
            continue
        x_val = vline.get('x')
        if x_val is None:
            continue
        ax.axvline(
            x=x_val,
            linestyle=vline.get('linestyle', ':'),
            color=vline.get('color', '#999999'),
            linewidth=float(vline.get('linewidth', 0.8)),
            label=vline.get('label')
        )

    # Regenerar leyenda si hlines/vlines tienen etiquetas
    if any(h.get('label') for h in hlines if isinstance(h, dict)) or \
       any(v.get('label') for v in vlines if isinstance(v, dict)):
        handles, lbls = ax.get_legend_handles_labels()
        if handles and spec.get('legend', True):
            ax.legend(handles, lbls, loc=spec.get('legend_loc', 'best'))

    # Anotaciones de texto
    annotations = spec.get('annotations', [])
    for ann in annotations:
        if not isinstance(ann, dict):
            continue
        x_ann = ann.get('x')
        y_ann = ann.get('y')
        text = ann.get('text', '')
        if x_ann is None or y_ann is None or not text:
            continue
        kwargs = dict(
            fontsize=float(ann.get('fontsize', fs(-1))),
            fontfamily=STYLE['font'],
            ha=ann.get('ha', 'center'),
            va=ann.get('va', 'bottom'),
        )
        arrowprops = ann.get('arrowprops')
        if arrowprops:
            ax.annotate(text, xy=(x_ann, y_ann),
                        xytext=ann.get('xytext', (x_ann, y_ann)),
                        arrowprops=arrowprops, **kwargs)
        else:
            ax.text(x_ann, y_ann, text, **kwargs)


def render_bar(spec, ax):
    data = normalize_number_list(spec['data'], 'bar')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'bar')
    positions = np.arange(len(data))
    colors = get_colors(spec, len(data))
    hatches = [hatch_for(spec, i) for i in range(len(data))]
    error = spec.get('error')
    bars = ax.bar(
        positions, data,
        color=colors, edgecolor=edge_color(), linewidth=0.6,
        yerr=error if error else None,
        capsize=4 if error else 0,
        error_kw={'ecolor': 'black', 'elinewidth': 0.8} if error else {}
    )
    for bar, hatch in zip(bars, hatches):
        bar.set_hatch(hatch)
    apply_category_ticks(ax, positions, labels)
    if spec.get('show_values'):
        apply_value_labels_to_bars(ax, bars, spec.get('value_format'))


def render_horizontal_bar(spec, ax):
    data = normalize_number_list(spec['data'], 'horizontal_bar')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'horizontal_bar')
    colors = get_colors(spec, len(data))
    y = np.arange(len(data))
    error = spec.get('error')
    bars = ax.barh(
        y, data,
        color=colors, edgecolor=edge_color(), linewidth=0.6,
        xerr=error if error else None,
        capsize=4 if error else 0,
        error_kw={'ecolor': 'black', 'elinewidth': 0.8} if error else {}
    )
    for bar, hatch in zip(bars, [hatch_for(spec, i) for i in range(len(data))]):
        bar.set_hatch(hatch)
    apply_category_ticks(ax, y, labels, axis='y')


def render_grouped_bar(spec, ax):
    data = normalize_matrix(spec['data'], 'grouped_bar')
    series_labels = get_series_labels(spec, len(data))
    labels = get_declared_category_labels(spec, 'labels', len(data[0]), 'grouped_bar')
    x = np.arange(len(data[0]))
    n = len(data)
    width = 0.8 / n
    colors = get_colors(spec, n)
    error = spec.get('error')  # number[][] — un array de errores por serie
    for i, (series, color) in enumerate(zip(data, colors)):
        offset = (i - n / 2 + 0.5) * width
        yerr_i = None
        if isinstance(error, list) and i < len(error):
            yerr_i = error[i]
        ax.bar(
            x + offset, series, width,
            label=series_labels[i],
            color=color, edgecolor=edge_color(), linewidth=0.6,
            hatch=hatch_for(spec, i),
            yerr=yerr_i,
            capsize=3 if yerr_i else 0,
            error_kw={'ecolor': 'black', 'elinewidth': 0.8} if yerr_i else {}
        )
    apply_category_ticks(ax, x, labels)
    if should_render_legend(spec, series_labels):
        ax.legend(loc=spec.get('legend_loc', 'best'))


def render_stacked_bar(spec, ax):
    data = normalize_matrix(spec['data'], 'stacked_bar')
    series_labels = get_series_labels(spec, len(data))
    labels = get_declared_category_labels(spec, 'labels', len(data[0]), 'stacked_bar')
    x = np.arange(len(data[0]))
    colors = get_colors(spec, len(data))
    cumulative = np.zeros(len(data[0]))
    for i, series in enumerate(data):
        bars = ax.bar(
            x,
            series,
            bottom=cumulative,
            label=series_labels[i],
            color=colors[i],
            edgecolor=edge_color(),
            linewidth=0.6,
            hatch=hatch_for(spec, i)
        )
        cumulative = cumulative + np.array(series)
        if spec.get('show_values'):
            apply_value_labels_to_bars(ax, bars, spec.get('value_format'))
    apply_category_ticks(ax, x, labels)
    if should_render_legend(spec, series_labels):
        ax.legend(loc=spec.get('legend_loc', 'best'))


def render_line(spec, ax):
    series_items, labels = parse_line_input(spec)
    colors = get_colors(spec, len(series_items))
    markers = get_line_markers(spec, len(series_items))
    styles = get_line_styles(spec, len(series_items))
    linewidth = float(spec.get('line_width', 1.2))
    marker_size = float(spec.get('marker_size', 5))
    show_markers = spec.get('show_markers', True)
    show_values = spec.get('show_values', False)
    value_fmt = spec.get('value_format')
    error = spec.get('error')  # number[] o number[][] — errores por serie

    has_multiple = len(series_items) > 1
    for i, item in enumerate(series_items):
        y_values = item['y']
        x_values = ensure_x_values(item.get('x'), len(y_values))
        marker = markers[i] if show_markers else None
        label = item['name'] if has_multiple and str(item['name']).strip() else None

        # Determinar error para esta serie
        yerr_i = None
        if isinstance(error, list) and len(error) > 0:
            if isinstance(error[0], list):
                yerr_i = error[i] if i < len(error) else None
            else:
                yerr_i = error  # mismo error para todas las series

        if yerr_i is not None:
            ax.errorbar(
                x_values, y_values,
                yerr=yerr_i,
                color=colors[i],
                marker=marker,
                linestyle=styles[i],
                linewidth=linewidth,
                markersize=marker_size,
                label=label,
                capsize=4,
                elinewidth=0.8,
                ecolor=colors[i]
            )
        else:
            ax.plot(
                x_values, y_values,
                color=colors[i],
                marker=marker,
                linestyle=styles[i],
                linewidth=linewidth,
                markersize=marker_size,
                label=label
            )
        if show_values:
            apply_line_point_labels(ax, x_values, y_values, value_fmt)

    if labels:
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels)
    if has_multiple and should_render_legend(spec, [item['name'] for item in series_items]):
        ax.legend(loc=spec.get('legend_loc', 'best'))


def render_step(spec, ax):
    data = spec['data']
    if isinstance(data, list) and data and isinstance(data[0], list):
        matrix = normalize_matrix(data, 'step')
        series_labels = get_series_labels(spec, len(matrix))
        colors = get_colors(spec, len(matrix))
        for i, row in enumerate(matrix):
            x = ensure_x_values(spec.get('x'), len(row))
            ax.step(
                x,
                row,
                where=str(spec.get('step_where', 'mid')),
                color=colors[i],
                linewidth=float(spec.get('line_width', 1.2)),
                label=series_labels[i]
            )
        if should_render_legend(spec, series_labels):
            ax.legend(loc=spec.get('legend_loc', 'best'))
    else:
        values = normalize_number_list(data, 'step')
        x = ensure_x_values(spec.get('x'), len(values))
        ax.step(
            x,
            values,
            where=str(spec.get('step_where', 'mid')),
            color=get_colors(spec, 1)[0],
            linewidth=float(spec.get('line_width', 1.2))
        )

    labels = spec.get('labels')
    if labels:
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels)


def render_scatter(spec, ax):
    data = spec['data']  # [[x,y], ...] o {'x': [...], 'y': [...]}
    alpha = float(spec.get('alpha', 0.85))
    size = float(spec.get('point_size', 40))
    if isinstance(data, dict) and isinstance(data.get('series'), list):
        series = data.get('series')
        colors = get_colors(spec, len(series))
        series_labels = [str(item.get('name', '')) if isinstance(item, dict) else '' for item in series]
        for i, item in enumerate(series):
            if not isinstance(item, dict):
                raise ValueError('scatter: cada serie debe ser objeto {x, y, name}')
            x_vals = item.get('x')
            y_vals = item.get('y')
            if not isinstance(x_vals, list) or not isinstance(y_vals, list):
                raise ValueError('scatter: cada serie debe incluir arrays x e y')
            if len(x_vals) != len(y_vals):
                raise ValueError('scatter: x e y deben tener la misma longitud en cada serie')
            ax.scatter(
                x_vals,
                y_vals,
                color=colors[i],
                edgecolors='black',
                linewidths=0.5,
                s=size,
                alpha=alpha,
                label=series_labels[i] or None
            )
        if should_render_legend(spec, series_labels):
            ax.legend(loc=spec.get('legend_loc', 'best'))
        return

    if isinstance(data, dict):
        x_vals = data['x']
        y_vals = data['y']
    elif isinstance(data[0], list):
        x_vals = [p[0] for p in data]
        y_vals = [p[1] for p in data]
    else:
        raise ValueError('scatter: data debe ser [[x,y],...] o {"x":[...],"y":[...]}')

    if len(x_vals) != len(y_vals):
        raise ValueError('scatter: x e y deben tener la misma longitud')
    color = get_colors(spec, 1)[0]
    ax.scatter(x_vals, y_vals, color=color, edgecolors='black', linewidths=0.5,
               s=size, alpha=alpha)
    if spec.get('trendline') and len(x_vals) >= 2:
        x_arr = np.array(x_vals)
        y_arr = np.array(y_vals)
        coeff = np.polyfit(x_arr, y_arr, 1)
        y_fit = coeff[0] * x_arr + coeff[1]
        ax.plot(x_arr, y_fit, color='#1f1f1f', linestyle='--', linewidth=1.0)


def render_pie(spec, ax):
    data = normalize_number_list(spec['data'], 'pie')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'pie')
    colors = get_colors(spec, len(data))
    hatches = [hatch_for(spec, i) for i in range(len(data))]
    wedges, texts, autotexts = ax.pie(
        data, labels=labels or None, colors=colors,
        autopct='%1.1f%%', startangle=90,
        wedgeprops={'edgecolor': 'black' if STYLE['bar_edge'] else 'white', 'linewidth': 0.6}
    )
    for wedge, hatch in zip(wedges, hatches):
        wedge.set_hatch(hatch)
    for text in texts + autotexts:
        text.set_fontfamily(STYLE['font'])
        text.set_fontsize(fs(0))
    ax.axis('equal')


def render_histogram(spec, ax):
    data = normalize_number_list(spec['data'], 'histogram')  # valores crudos
    bins = spec.get('bins', 'auto')
    color = get_colors(spec, 1)[0]
    ax.hist(data, bins=bins, color=color,
            edgecolor='black' if STYLE['bar_edge'] else 'white', linewidth=0.6,
            hatch=hatch_for(spec, 1))


def render_boxplot(spec, ax):
    data = spec['data']  # number[][] — un array por grupo
    if isinstance(data, list) and data and not isinstance(data[0], list):
        data = [data]
    data = normalize_matrix(data, 'boxplot')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'boxplot')
    bp = ax.boxplot(data, **boxplot_label_kwargs(labels), patch_artist=True,
                    medianprops={'color': 'black', 'linewidth': 1.2},
                    boxprops={'linewidth': 0.8},
                    whiskerprops={'linewidth': 0.8},
                    capprops={'linewidth': 0.8},
                    flierprops={'marker': 'o', 'markersize': 4,
                                'markerfacecolor': 'black', 'linewidth': 0.5})
    colors = get_colors(spec, len(data))
    for i, (patch, color) in enumerate(zip(bp['boxes'], colors)):
        patch.set_facecolor(color)
        patch.set_hatch(hatch_for(spec, i))
    if not labels:
        ax.set_xticks([])


def render_heatmap(spec, ax):
    data = normalize_matrix(spec['data'], 'heatmap')
    matrix = np.array(data)
    xlabels = get_declared_category_labels(spec, 'labels', matrix.shape[1], 'heatmap')
    ylabels = get_declared_category_labels(spec, 'series_labels', matrix.shape[0], 'heatmap')
    default_cmap = 'Blues' if STYLE['palette'] == 'color' else 'Greys'
    im = ax.imshow(matrix, cmap=spec.get('cmap') or default_cmap, aspect='auto')
    apply_category_ticks(ax, range(matrix.shape[1]), xlabels)
    apply_category_ticks(ax, range(matrix.shape[0]), ylabels, axis='y')
    if spec.get('show_colorbar', True):
        plt.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
    # Valores en celdas
    if spec.get('show_cell_values', True):
        for i in range(matrix.shape[0]):
            for j in range(matrix.shape[1]):
                val = matrix[i, j]
                text_color = 'white' if val > (matrix.max() * 0.6) else 'black'
                ax.text(j, i, f'{val:.2g}', ha='center', va='center',
                        fontsize=fs(-2), color=text_color, fontfamily=STYLE['font'])


def render_area(spec, ax):
    data = spec['data']
    labels = spec.get('labels')
    if isinstance(data, list) and data and isinstance(data[0], list):
        matrix = normalize_matrix(data, 'area')
        colors = get_colors(spec, len(matrix))
        series_labels = get_series_labels(spec, len(matrix))
        for i, row in enumerate(matrix):
            x = ensure_x_values(spec.get('x'), len(row))
            ax.fill_between(x, row, alpha=0.25, color=colors[i])
            ax.plot(x, row, color=colors[i], linewidth=float(spec.get('line_width', 1.2)), label=series_labels[i])
        if should_render_legend(spec, series_labels):
            ax.legend(loc=spec.get('legend_loc', 'best'))
    else:
        values = normalize_number_list(data, 'area')
        x = ensure_x_values(spec.get('x'), len(values))
        color = get_colors(spec, 1)[0]
        ax.fill_between(x, values, alpha=0.6, color=color)
        ax.plot(x, values, color=color, linewidth=float(spec.get('line_width', 1.2)))

    if labels:
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels)


def render_stacked_area(spec, ax):
    data = normalize_matrix(spec['data'], 'stacked_area')
    labels = spec.get('labels')
    series_labels = get_series_labels(spec, len(data))
    x = ensure_x_values(spec.get('x'), len(data[0]))
    colors = get_colors(spec, len(data))
    ax.stackplot(x, data, labels=series_labels, colors=colors, alpha=0.75)
    if labels:
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels)
    if should_render_legend(spec, series_labels):
        ax.legend(loc=spec.get('legend_loc', 'best'))


def render_violin(spec, ax):
    """Violin plot: distribución por grupo, más informativo que boxplot.
    data: number[][] — un array por grupo
    labels: string[]
    show_box: bool (default true) — boxplot interior
    show_points: bool (default false) — puntos individuales superpuestos
    """
    data = spec['data']
    if isinstance(data, list) and data and not isinstance(data[0], list):
        data = [data]
    data = normalize_matrix(data, 'violin')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'violin')
    show_box = spec.get('show_box', True)
    show_points = spec.get('show_points', False)

    positions = list(range(1, len(data) + 1))
    # Con boxplot interior, la caja ya marca mediana y extremos.
    parts = ax.violinplot(
        data,
        positions=positions,
        showmedians=not show_box,
        showextrema=not show_box
    )

    colors = get_colors(spec, len(data))
    for i, body in enumerate(parts['bodies']):
        body.set_facecolor(colors[i])
        body.set_edgecolor(edge_color())
        body.set_linewidth(0.8)
        body.set_alpha(0.75)
        body.set_hatch(hatch_for(spec, i))

    for key in ('cbars', 'cmins', 'cmaxes', 'cmedians'):
        if key in parts:
            parts[key].set_color('black')
            parts[key].set_linewidth(0.8)

    if show_box:
        ax.boxplot(
            data,
            positions=positions,
            widths=0.12,
            patch_artist=True,
            showfliers=False,
            manage_ticks=False,
            boxprops={'facecolor': 'white', 'edgecolor': 'black', 'linewidth': 0.8},
            medianprops={'color': 'black', 'linewidth': 1.2},
            whiskerprops={'color': 'black', 'linewidth': 0.8},
            capprops={'color': 'black', 'linewidth': 0.8},
            zorder=2,
        )

    if show_points:
        rng = np.random.default_rng(42)
        for i, group in enumerate(data):
            jitter = rng.uniform(-0.07, 0.07, size=len(group))
            ax.scatter(
                [positions[i]] * len(group) + jitter,
                group,
                color='black', s=8, alpha=0.5, zorder=3
            )

    apply_category_ticks(ax, positions, labels)


def render_lollipop(spec, ax):
    """Lollipop chart: alternativa limpia a barras para muchas categorías.
    data: number[]
    labels: string[]
    horizontal: bool (default false)
    show_values: bool
    """
    data = normalize_number_list(spec['data'], 'lollipop')
    labels = get_declared_category_labels(spec, 'labels', len(data), 'lollipop')
    horizontal = spec.get('horizontal', False)
    color = get_colors(spec, 1)[0]
    positions = np.arange(len(data))

    if horizontal:
        ax.hlines(positions, 0, data, colors=color, linewidth=1.2)
        ax.plot(data, positions, 'o', color=color, markersize=7,
                markeredgecolor='black', markeredgewidth=0.6)
        apply_category_ticks(ax, positions, labels, axis='y')
        ax.spines['left'].set_visible(False)
        ax.yaxis.set_tick_params(length=0)
    else:
        ax.vlines(positions, 0, data, colors=color, linewidth=1.2)
        ax.plot(positions, data, 'o', color=color, markersize=7,
                markeredgecolor='black', markeredgewidth=0.6)
        apply_category_ticks(ax, positions, labels)

    if spec.get('show_values'):
        fmt = spec.get('value_format')
        if horizontal:
            for pos, val in zip(positions, data):
                ax.text(val, pos, f' {format_value(fmt, val)}', va='center',
                        fontsize=fs(-2), fontfamily=STYLE['font'])
        else:
            ymin, ymax = ax.get_ylim()
            margin = (ymax - ymin) * 0.02 if ymax != ymin else 0.05
            for pos, val in zip(positions, data):
                ax.text(pos, val + margin, format_value(fmt, val), ha='center',
                        va='bottom', fontsize=fs(-2), fontfamily=STYLE['font'])


def render_bubble(spec, ax):
    """Bubble chart: scatter con tercera variable codificada como tamaño.
    data: {"x": [...], "y": [...], "size": [...], "labels": [...]}
    size_scale: número (multiplicador, default 300)
    alpha: transparencia (default 0.7)
    """
    data = spec.get('data')
    if not isinstance(data, dict):
        raise ValueError('bubble: data debe ser objeto {x, y, size}')
    x_vals = data.get('x')
    y_vals = data.get('y')
    size_vals = data.get('size')
    if not isinstance(x_vals, list) or not isinstance(y_vals, list) or not isinstance(size_vals, list):
        raise ValueError('bubble: data debe incluir arrays x, y y size')
    if not (len(x_vals) == len(y_vals) == len(size_vals)):
        raise ValueError('bubble: x, y y size deben tener la misma longitud')

    size_scale = float(spec.get('size_scale', 300))
    size_arr = np.array(size_vals, dtype=float)
    size_min, size_max = size_arr.min(), size_arr.max()
    if size_max > size_min:
        size_normalized = (size_arr - size_min) / (size_max - size_min)
    else:
        size_normalized = np.ones_like(size_arr)
    sizes = (size_normalized * size_scale) + (size_scale * 0.1)

    color = get_colors(spec, 1)[0]
    alpha = float(spec.get('alpha', 0.7))
    ax.scatter(x_vals, y_vals, s=sizes, color=color, edgecolors='black',
               linewidths=0.6, alpha=alpha)

    point_labels = data.get('labels', [])
    if point_labels:
        for xi, yi, lbl in zip(x_vals, y_vals, point_labels):
            ax.annotate(str(lbl), (xi, yi), textcoords='offset points',
                        xytext=(0, 6), ha='center', fontsize=fs(-2), fontfamily=STYLE['font'])


def render_dual_axis(spec, ax):
    """Dual Y-axis: combina dos tipos de gráfica con escalas distintas.
    left: sub-spec con chart_type, data, ylabel y opciones del eje izquierdo
    right: sub-spec con chart_type, data, ylabel y opciones del eje derecho
    labels: etiquetas del eje X compartido (se inyectan a ambos sub-specs)
    """
    left_spec = spec.get('left')
    right_spec = spec.get('right')
    if not isinstance(left_spec, dict) or not isinstance(right_spec, dict):
        raise ValueError('dual_axis: requiere campos "left" y "right" como objetos de spec')

    shared_labels = spec.get('labels')
    if shared_labels:
        if 'labels' not in left_spec:
            left_spec = {**left_spec, 'labels': shared_labels}
        if 'labels' not in right_spec:
            right_spec = {**right_spec, 'labels': shared_labels}

    left_type = left_spec.get('chart_type', 'bar')
    left_renderer = RENDERERS.get(left_type)
    if left_renderer is None:
        raise ValueError(f'dual_axis left: chart_type "{left_type}" no soportado')
    left_renderer(left_spec, ax)
    apply_axis_options(left_spec, ax)

    ax2 = ax.twinx()
    right_type = right_spec.get('chart_type', 'line')
    right_renderer = RENDERERS.get(right_type)
    if right_renderer is None:
        raise ValueError(f'dual_axis right: chart_type "{right_type}" no soportado')
    right_renderer(right_spec, ax2)
    apply_axis_options(right_spec, ax2)

    # Estilo completo al eje derecho (twinx no hereda apply_chart_style del ax principal)
    ax2.set_facecolor('white')
    ax2.spines['top'].set_visible(False)
    # El spine derecho es el eje Y secundario — se mantiene visible con el grosor del marco
    ax2.spines['right'].set_visible(True)
    ax2.spines['right'].set_linewidth(0.8)
    # El spine izquierdo en ax2 es redundante con ax (misma posición) — ocultarlo
    ax2.spines['left'].set_visible(False)
    ax2.spines['bottom'].set_linewidth(0.8)
    for item in [ax2.yaxis.label]:
        item.set_fontfamily(STYLE['font'])
        item.set_fontsize(fs(1))
    for tick in ax2.get_yticklabels():
        tick.set_fontfamily(STYLE['font'])
        tick.set_fontsize(fs(0))
    legend2 = ax2.get_legend()
    if legend2:
        legend2.get_frame().set_linewidth(0.5)
        legend2.get_frame().set_edgecolor('#aaaaaa')
        for text in legend2.get_texts():
            text.set_fontfamily(STYLE['font'])
            text.set_fontsize(fs(0))


def render_forest_plot(spec, ax):
    """Forest plot para meta-análisis: estudios con estimado de efecto e IC.
    data: {studies, effect, ci_lower, ci_upper, weights (opcional)}
    zero_line: bool (default true) — línea vertical en x=0
    summary: {effect, ci_lower, ci_upper, label} — diamante de efecto combinado (opcional)
    """
    data = spec.get('data')
    if not isinstance(data, dict):
        raise ValueError('forest_plot: data debe ser objeto {studies, effect, ci_lower, ci_upper}')

    studies = data.get('studies', [])
    effects = data.get('effect', [])
    ci_lower = data.get('ci_lower', [])
    ci_upper = data.get('ci_upper', [])
    weights = data.get('weights')

    n = len(studies)
    if not (n == len(effects) == len(ci_lower) == len(ci_upper)):
        raise ValueError('forest_plot: studies, effect, ci_lower y ci_upper deben tener la misma longitud')

    positions = list(range(n, 0, -1))  # de arriba hacia abajo
    weights_arr = np.array(weights, dtype=float) if weights else np.ones(n)
    marker_sizes = (weights_arr / weights_arr.max()) * 80 + 20

    for pos, eff, lo, hi, ms in zip(positions, effects, ci_lower, ci_upper, marker_sizes):
        ax.plot([lo, hi], [pos, pos], color='black', linewidth=0.8)
        ax.scatter([eff], [pos], s=ms, color='black', marker='s', zorder=5)

    # Etiquetas de estudios a la izquierda usando coordenadas de eje
    for i, (pos, study) in enumerate(zip(positions, studies)):
        ax.text(-0.02, pos, study, ha='right', va='center',
                fontsize=fs(-1), fontfamily=STYLE['font'],
                transform=ax.get_yaxis_transform())

    if spec.get('zero_line', True):
        ax.axvline(x=0, linestyle='--', color='#666666', linewidth=0.8)

    summary = spec.get('summary')
    if isinstance(summary, dict):
        s_eff = summary.get('effect', 0)
        s_lo = summary.get('ci_lower', 0)
        s_hi = summary.get('ci_upper', 0)
        # The model/user owns visible chart labels.  Do not localize a missing
        # summary label to Spanish (or any other language).
        s_label = summary.get('label')
        diamond_y = 0
        diamond = plt.Polygon(
            [[s_lo, diamond_y], [s_eff, diamond_y + 0.3],
             [s_hi, diamond_y], [s_eff, diamond_y - 0.3]],
            closed=True, color='black'
        )
        ax.add_patch(diamond)
        if isinstance(s_label, str) and s_label.strip():
            ax.text(-0.02, diamond_y, s_label, ha='right', va='center',
                    fontsize=fs(-1), fontfamily=STYLE['font'], fontstyle='italic',
                    transform=ax.get_yaxis_transform())
        positions.append(diamond_y)

    ax.set_yticks([])
    ax.spines['left'].set_visible(False)
    ax.set_ylim(min(positions) - 0.8, max(positions) + 0.8)


RENDERERS = {
    'bar': render_bar,
    'horizontal_bar': render_horizontal_bar,
    'grouped_bar': render_grouped_bar,
    'stacked_bar': render_stacked_bar,
    'line': render_line,
    'step': render_step,
    'scatter': render_scatter,
    'pie': render_pie,
    'histogram': render_histogram,
    'boxplot': render_boxplot,
    'heatmap': render_heatmap,
    'area': render_area,
    'stacked_area': render_stacked_area,
    # Nuevos tipos
    'violin': render_violin,
    'lollipop': render_lollipop,
    'bubble': render_bubble,
    'dual_axis': render_dual_axis,
    'forest_plot': render_forest_plot,
}


def render_subplots(spec, fig):
    """Múltiples gráficas en una figura con layout configurable.
    layout: [filas, columnas] (default [1, 2])
    panels: array de specs de gráfica individuales (cada una con su chart_type)
    shared_x: bool — compartir eje X entre paneles (default false)
    shared_y: bool — compartir eje Y entre paneles (default false)
    Cada panel puede tener title_panel para una etiqueta literal; si se omite,
    no se muestra ninguna etiqueta de panel.
    """
    layout = spec.get('layout', [1, 2])
    if not isinstance(layout, list) or len(layout) != 2:
        raise ValueError('subplots: layout debe ser [filas, columnas]')
    nrows, ncols = int(layout[0]), int(layout[1])
    panels = spec.get('panels', [])
    if not panels:
        raise ValueError('subplots: panels no puede estar vacío')

    shared_x = spec.get('shared_x', False)
    shared_y = spec.get('shared_y', False)

    axes = fig.subplots(nrows=nrows, ncols=ncols,
                        sharex=shared_x, sharey=shared_y)

    # Normalizar axes a lista plana
    if nrows == 1 and ncols == 1:
        axes_flat = [axes]
    elif nrows == 1 or ncols == 1:
        axes_flat = list(np.array(axes).flat)
    else:
        axes_flat = [ax for row in axes for ax in row]

    for idx, (panel, ax) in enumerate(zip(panels, axes_flat)):
        if not isinstance(panel, dict):
            continue
        panel_type = panel.get('chart_type', 'bar')
        renderer = RENDERERS.get(panel_type)
        if renderer is None:
            error_text = panel.get('error_text')
            if isinstance(error_text, str) and error_text.strip():
                ax.text(0.5, 0.5, error_text,
                        ha='center', va='center', transform=ax.transAxes, fontsize=fs(-1))
            continue

        try:
            renderer(panel, ax)
        except Exception:
            error_text = panel.get('error_text')
            if isinstance(error_text, str) and error_text.strip():
                ax.text(0.5, 0.5, error_text,
                        ha='center', va='center', transform=ax.transAxes, fontsize=fs(-2))

        apply_chart_style(ax, fig)
        apply_axis_options(panel, ax)

        # Panel labels are literal presentation data, never generated A/B/C.
        panel_label = panel.get('title_panel')
        if isinstance(panel_label, str) and panel_label.strip():
            ax.text(0.02, 0.97, panel_label,
                    transform=ax.transAxes,
                    fontsize=fs(0), fontfamily=STYLE['font'], fontstyle='italic',
                    va='top', ha='left')

    # Ocultar ejes sobrantes si panels < nrows*ncols
    for ax in axes_flat[len(panels):]:
        ax.set_visible(False)


def main():
    try:
        raw = sys.stdin.buffer.read().decode('utf-8')
        spec = json.loads(raw)
    except json.JSONDecodeError as e:
        print(f'JSON inválido: {e}', file=sys.stderr)
        sys.exit(1)

    chart_type = spec.get('chart_type', 'bar')

    STYLE.clear()
    STYLE.update(resolve_style(spec))
    plt.rcParams['font.family'] = STYLE['font']
    plt.rcParams['font.serif'] = SERIF_FONTS
    plt.rcParams['font.sans-serif'] = SANS_FONTS
    plt.rcParams['font.size'] = STYLE['font_size']
    title = spec.get('title')
    title = title.strip() if isinstance(title, str) and STYLE['show_title'] else ''

    figsize_raw = spec.get('figsize', STYLE['figsize'])
    if not isinstance(figsize_raw, list) or len(figsize_raw) != 2:
        print('figsize debe ser [ancho, alto] en pulgadas', file=sys.stderr)
        sys.exit(1)
    figsize = (float(figsize_raw[0]), float(figsize_raw[1]))
    dpi = int(spec.get('dpi', 300))
    dpi = max(120, min(600, dpi))

    # Diagramas: la figura toma el tamaño de su contenido.
    if chart_type in DIAGRAM_RENDERERS:
        try:
            fig = DIAGRAM_RENDERERS[chart_type](spec, STYLE, dpi)
        except Exception as e:
            print(f'Error al renderizar {chart_type}: {e}', file=sys.stderr)
            sys.exit(1)
        if title:
            fig.suptitle(title, fontsize=fs(2), fontfamily=STYLE['font'])
    # Subplots: manejo especial con figura completa en lugar de ax único
    elif chart_type == 'subplots':
        fig = plt.figure(figsize=figsize, facecolor='white', dpi=dpi)
        try:
            render_subplots(spec, fig)
            if title:
                fig.suptitle(title, fontsize=fs(2), fontfamily=STYLE['font'])
        except Exception as e:
            print(f'Error al renderizar subplots: {e}', file=sys.stderr)
            plt.close(fig)
            sys.exit(1)
    else:
        renderer = RENDERERS.get(chart_type)
        if renderer is None:
            supported = ', '.join([*RENDERERS.keys(), 'subplots', *DIAGRAM_RENDERERS.keys()])
            print(f'chart_type "{chart_type}" no soportado. Tipos: {supported}', file=sys.stderr)
            sys.exit(1)

        # dual_axis y forest_plot tienen sus propios campos de data
        needs_data = chart_type not in ('dual_axis', 'forest_plot')
        if needs_data and 'data' not in spec:
            print('Campo "data" es requerido', file=sys.stderr)
            sys.exit(1)

        fig, ax = plt.subplots(figsize=figsize, dpi=dpi)

        try:
            renderer(spec, ax)
        except Exception as e:
            print(f'Error al renderizar {chart_type}: {e}', file=sys.stderr)
            plt.close(fig)
            sys.exit(1)

        # El título solo se dibuja si el estilo lo pide (APA/IEEE lo llevan en el caption).
        apply_chart_style(ax, fig)
        apply_axis_options(spec, ax)
        if title:
            ax.set_title(title, fontsize=fs(2), fontfamily=STYLE['font'], pad=8)

        try:
            plt.tight_layout(pad=0.5)
        except Exception:
            pass  # tight_layout puede fallar con algunos chart types (pie), ignorar

    buf = io.BytesIO()
    fig.savefig(buf, format='png', dpi=dpi, bbox_inches='tight',
                facecolor='white', edgecolor='none')
    plt.close(fig)
    buf.seek(0)
    encoded = base64.b64encode(buf.read()).decode('ascii')
    sys.stdout.write(encoded)
    sys.stdout.flush()


if __name__ == '__main__':
    main()
