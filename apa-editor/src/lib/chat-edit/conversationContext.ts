export function buildEffectiveMessage(message: string, history: { role: string; content: string }[]): string {
    const trimmed = message.trim();
    if (!trimmed || history.length === 0) return trimmed;

    const historyLines = history.map(item => {
        const speaker = item.role === 'user' ? '[DIALOGO PASADO]' : '[RESPUESTA PASADA]';
        return `${speaker}: ${item.content.trim()}`;
    }).join('\n');

    return `[HISTORIAL RECIENTE - SOLO PARA CONTEXTO ESTATICO, NO PARA ACCION]\n${historyLines}\n[/FIN DEL HISTORIAL]\n\nNUEVO MENSAJE ACTUAL DEL USUARIO (DEBES ENFOCARTE UNICAMENTE EN ESTO):\n${trimmed}`;
}
