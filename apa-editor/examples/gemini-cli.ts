import { GeminiCliClient } from "../src/lib/gemini-cli"

/**
 * Basic example of how to use the Gemini CLI client
 */
async function main() {
	const modelId = process.argv[2] || "auto"
	console.log(`--- Starting Gemini CLI Stream with model: ${modelId} ---\n`)

	const client = new GeminiCliClient({
		apiModelId: modelId,
		temperature: 1.0,
	})

	try {
		const stream = client.createMessage(
			"You are an expert assistant. Answer clearly and concisely in Spanish.",
			[
				{
					role: "user",
					content: "Explica brevemente la diferencia entre un Promise y un Observable en JavaScript."
				}
			]
		)

		for await (const chunk of stream) {
			if (chunk.type === "reasoning") {
				process.stdout.write(`\n[Thinking]: ${chunk.reasoning}`)
			} else if (chunk.type === "text") {
				process.stdout.write(chunk.text || "")
			} else if (chunk.type === "usage") {
				console.log(`\n\n--- Estadísticas de Uso ---`)
				console.log(`Tokens de entrada: ${chunk.inputTokens}`)
				console.log(`Tokens de salida: ${chunk.outputTokens}`)
			}
		}

		console.log("\n\n--- Stream Completado con Éxito ---")
	} catch (error) {
		console.error("\n\nError durante la ejecución:", error)
	}
}

main()
