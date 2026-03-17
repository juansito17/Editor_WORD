"""
chart_generator.py
Genera gráficas con estilo APA 7 usando matplotlib.
Entrada: JSON por stdin con la especificación de la gráfica.
Salida: base64 PNG por stdout.
"""
import sys
import json
import base64
import io

import matplotlib
matplotlib.use('Agg')  # Backend no interactivo — esencial para subprocess en Windows
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
import numpy as np

# Paleta de grises APA (publicación en blanco/negro por defecto)
APA_GRAYSCALE = ['#000000', '#3a3a3a', '#6d6d6d', '#9e9e9e', '#c4c4c4', '#e0e0e0']
APA_HATCHES = ['', '///', '...', 'xxx', '+++', '---']


def apply_apa_style(ax, fig):
    """Aplica estilo APA 7 §7.22-7.36 a los ejes."""
    fig.patch.set_facecolor('white')
    ax.set_facecolor('white')
    ax.grid(False)
    # Solo spines izquierdo e inferior
    ax.spines['top'].set_visible(False)
    ax.spines['right'].set_visible(False)
    ax.spines['left'].set_linewidth(0.8)
    ax.spines['bottom'].set_linewidth(0.8)
    # Fuente serif (Times New Roman o equivalente del sistema)
    for item in [ax.xaxis.label, ax.yaxis.label]:
        item.set_fontfamily('serif')
        item.set_fontsize(11)
    for tick in ax.get_xticklabels() + ax.get_yticklabels():
        tick.set_fontfamily('serif')
        tick.set_fontsize(10)
    # Leyenda sin borde decorativo
    legend = ax.get_legend()
    if legend:
        legend.get_frame().set_linewidth(0.5)
        legend.get_frame().set_edgecolor('#aaaaaa')
        for text in legend.get_texts():
            text.set_fontfamily('serif')
            text.set_fontsize(10)


def get_colors(spec, n):
    """Devuelve lista de colores de longitud n."""
    custom = spec.get('colors')
    if custom and isinstance(custom, list):
        return (custom * ((n // len(custom)) + 1))[:n]
    return (APA_GRAYSCALE * ((n // len(APA_GRAYSCALE)) + 1))[:n]


def render_bar(spec, ax):
    data = spec['data']
    if not isinstance(data[0], (int, float)):
        raise ValueError('bar: data debe ser number[]')
    labels = spec.get('labels', [str(i) for i in range(len(data))])
    colors = get_colors(spec, len(data))
    hatches = [APA_HATCHES[i % len(APA_HATCHES)] for i in range(len(data))]
    bars = ax.bar(labels, data, color=colors, edgecolor='black', linewidth=0.6)
    for bar, hatch in zip(bars, hatches):
        bar.set_hatch(hatch)


def render_grouped_bar(spec, ax):
    data = spec['data']  # number[][] — filas = series, columnas = categorías
    if not isinstance(data[0], list):
        raise ValueError('grouped_bar: data debe ser number[][] (filas=series, columnas=categorías)')
    series_labels = spec.get('series_labels', [f'Serie {i+1}' for i in range(len(data))])
    labels = spec.get('labels', [str(i) for i in range(len(data[0]))])
    x = np.arange(len(labels))
    n = len(data)
    width = 0.8 / n
    colors = get_colors(spec, n)
    for i, (series, color) in enumerate(zip(data, colors)):
        offset = (i - n / 2 + 0.5) * width
        bars = ax.bar(x + offset, series, width, label=series_labels[i],
                      color=color, edgecolor='black', linewidth=0.6,
                      hatch=APA_HATCHES[i % len(APA_HATCHES)])
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.legend()


def render_line(spec, ax):
    data = spec['data']
    labels = spec.get('labels')
    if isinstance(data[0], list):
        # Multi-series
        series_labels = spec.get('series_labels', [f'Serie {i+1}' for i in range(len(data))])
        x = list(range(len(data[0])))
        colors = get_colors(spec, len(data))
        markers = ['o', 's', '^', 'D', 'v', 'P']
        for i, (series, color, label) in enumerate(zip(data, colors, series_labels)):
            ax.plot(x, series, color=color, marker=markers[i % len(markers)],
                    linewidth=1.2, markersize=5, label=label)
        ax.legend()
        if labels:
            ax.set_xticks(range(len(labels)))
            ax.set_xticklabels(labels)
    else:
        x = list(range(len(data)))
        color = get_colors(spec, 1)[0]
        ax.plot(x, data, color=color, marker='o', linewidth=1.2, markersize=5)
        if labels:
            ax.set_xticks(range(len(labels)))
            ax.set_xticklabels(labels)


def render_scatter(spec, ax):
    data = spec['data']  # [[x,y], ...] o {'x': [...], 'y': [...]}
    if isinstance(data, dict):
        x_vals = data['x']
        y_vals = data['y']
    elif isinstance(data[0], list):
        x_vals = [p[0] for p in data]
        y_vals = [p[1] for p in data]
    else:
        raise ValueError('scatter: data debe ser [[x,y],...] o {"x":[...],"y":[...]}')
    color = get_colors(spec, 1)[0]
    ax.scatter(x_vals, y_vals, color=color, edgecolors='black', linewidths=0.5,
               s=40, alpha=0.85)


def render_pie(spec, ax):
    data = spec['data']
    labels = spec.get('labels', [str(i) for i in range(len(data))])
    colors = get_colors(spec, len(data))
    hatches = [APA_HATCHES[i % len(APA_HATCHES)] for i in range(len(data))]
    wedges, texts, autotexts = ax.pie(
        data, labels=labels, colors=colors,
        autopct='%1.1f%%', startangle=90,
        wedgeprops={'edgecolor': 'black', 'linewidth': 0.6}
    )
    for wedge, hatch in zip(wedges, hatches):
        wedge.set_hatch(hatch)
    for text in texts + autotexts:
        text.set_fontfamily('serif')
        text.set_fontsize(10)
    ax.axis('equal')


def render_histogram(spec, ax):
    data = spec['data']  # valores crudos
    bins = spec.get('bins', 'auto')
    color = get_colors(spec, 1)[0]
    ax.hist(data, bins=bins, color=color, edgecolor='black', linewidth=0.6,
            hatch=APA_HATCHES[1])


def render_boxplot(spec, ax):
    data = spec['data']  # number[][] — un array por grupo
    if not isinstance(data[0], list):
        data = [data]
    labels = spec.get('labels', [str(i+1) for i in range(len(data))])
    bp = ax.boxplot(data, labels=labels, patch_artist=True,
                    medianprops={'color': 'black', 'linewidth': 1.2},
                    boxprops={'linewidth': 0.8},
                    whiskerprops={'linewidth': 0.8},
                    capprops={'linewidth': 0.8},
                    flierprops={'marker': 'o', 'markersize': 4,
                                'markerfacecolor': 'black', 'linewidth': 0.5})
    colors = get_colors(spec, len(data))
    for patch, color, hatch in zip(bp['boxes'], colors, APA_HATCHES):
        patch.set_facecolor(color)
        patch.set_hatch(hatch)


def render_heatmap(spec, ax):
    data = spec['data']  # number[][] — filas × columnas
    matrix = np.array(data)
    xlabels = spec.get('labels', [str(i) for i in range(matrix.shape[1])])
    ylabels = spec.get('series_labels', [str(i) for i in range(matrix.shape[0])])
    im = ax.imshow(matrix, cmap='Greys', aspect='auto')
    ax.set_xticks(range(matrix.shape[1]))
    ax.set_xticklabels(xlabels)
    ax.set_yticks(range(matrix.shape[0]))
    ax.set_yticklabels(ylabels)
    plt.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
    # Valores en celdas
    for i in range(matrix.shape[0]):
        for j in range(matrix.shape[1]):
            val = matrix[i, j]
            text_color = 'white' if val > (matrix.max() * 0.6) else 'black'
            ax.text(j, i, f'{val:.2g}', ha='center', va='center',
                    fontsize=8, color=text_color, fontfamily='serif')


def render_area(spec, ax):
    data = spec['data']
    labels = spec.get('labels')
    x = list(range(len(data)))
    color = get_colors(spec, 1)[0]
    ax.fill_between(x, data, alpha=0.6, color=color)
    ax.plot(x, data, color=color, linewidth=1.2)
    if labels:
        ax.set_xticks(range(len(labels)))
        ax.set_xticklabels(labels)


RENDERERS = {
    'bar': render_bar,
    'grouped_bar': render_grouped_bar,
    'line': render_line,
    'scatter': render_scatter,
    'pie': render_pie,
    'histogram': render_histogram,
    'boxplot': render_boxplot,
    'heatmap': render_heatmap,
    'area': render_area,
}


def main():
    try:
        raw = sys.stdin.buffer.read().decode('utf-8')
        spec = json.loads(raw)
    except json.JSONDecodeError as e:
        print(f'JSON inválido: {e}', file=sys.stderr)
        sys.exit(1)

    chart_type = spec.get('chart_type', 'bar')
    renderer = RENDERERS.get(chart_type)
    if renderer is None:
        supported = ', '.join(RENDERERS.keys())
        print(f'chart_type "{chart_type}" no soportado. Tipos: {supported}', file=sys.stderr)
        sys.exit(1)

    if 'data' not in spec:
        print('Campo "data" es requerido', file=sys.stderr)
        sys.exit(1)

    figsize = tuple(spec.get('figsize', [6.5, 4.0]))
    fig, ax = plt.subplots(figsize=figsize, dpi=300)

    try:
        renderer(spec, ax)
    except Exception as e:
        print(f'Error al renderizar {chart_type}: {e}', file=sys.stderr)
        plt.close(fig)
        sys.exit(1)

    if spec.get('xlabel'):
        ax.set_xlabel(spec['xlabel'])
    if spec.get('ylabel'):
        ax.set_ylabel(spec['ylabel'])

    # Nota: el título NO va dentro de la imagen en APA 7 — va en el bloque Figure
    apply_apa_style(ax, fig)

    try:
        plt.tight_layout(pad=0.5)
    except Exception:
        pass  # tight_layout puede fallar con algunos chart types (pie), ignorar

    buf = io.BytesIO()
    fig.savefig(buf, format='png', dpi=300, bbox_inches='tight',
                facecolor='white', edgecolor='none')
    plt.close(fig)
    buf.seek(0)
    encoded = base64.b64encode(buf.read()).decode('ascii')
    sys.stdout.write(encoded)
    sys.stdout.flush()


if __name__ == '__main__':
    main()
