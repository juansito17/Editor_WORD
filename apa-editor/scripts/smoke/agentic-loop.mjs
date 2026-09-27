const url = "http://localhost:3000/api/chat-edit";

const payload = {
    message: "Verifica el link en las referencias. Si está roto (como es obvio), busca de forma autónoma en internet un informe real sobre el comportamiento del e-commerce en Colombia en 2024 para reemplazarlo.",
    blocks: [
        {
            id: "test-block-1",
            type: "Reference",
            text: "Cámara Colombiana de Comercio Electrónico. (2024). Reporte de Ecommerce. https://esta-url-es-completamente-falsa-y-dara-error-123.com/reporte.pdf",
            metadata: {
                type: "WebPage"
            }
        }
    ],
    history: [],
    provider: "gemini-cli", // Usar CLI como proxy o gemini-api
    apiKey: process.env.GEMINI_API_KEY || "", // Se sobreescribe si la API del servidor ya tiene una
    copilotModel: "gpt-4o",
    cliFallbackToApiEnabled: true,
    streaming: true
};

async function test() {
    console.log("Iniciando test del Agentic Tool Loop...");
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });

    if (!res.ok) {
        console.error("Error HTTP:", res.status, await res.text());
        return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let done = false;
    while (!done) {
        const { value, done: doneReading } = await reader.read();
        done = doneReading;
        if (value) {
            const chunk = decoder.decode(value, { stream: true });
            const events = chunk.split("\n\n");
            for (const event of events) {
                if (event.startsWith("data: ")) {
                    try {
                        const data = JSON.parse(event.slice(6));
                        if (data.status) {
                            console.log("🔄 ESTADO DEL AGENTE:", data.status);
                        }
                        if (data.blocks) {
                            console.log("✅ RESPUESTA FINAL JSON PARSEADA:", JSON.stringify(data.blocks, null, 2));
                        }
                        if (data.explanation) {
                            console.log("💬 RESPUESTA TEXTUAL:", data.explanation);
                        }
                        if (data.error) {
                            console.error("💥 ERROR DEVUELTO:", data.error);
                        }
                    } catch (_error) {
                        // fragmentos de json no parseables
                    }
                }
            }
        }
    }
    console.log("Test finalizado.");
}

test().catch(console.error);
