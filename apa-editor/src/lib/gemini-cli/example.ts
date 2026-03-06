import { GeminiCliClient } from "./index"

/**
 * Basic example of how to use the standalone Gemini CLI client
 */
async function main() {
	// Configure the client
	// It will automatically look for ~/.gemini/oauth_creds.json
	const client = new GeminiCliClient({
		apiModelId: "gemini-3-flash-preview", // Or "gemini-2.5-pro", "gemini-3-flash-preview", "gemini-3-pro-preview"
		temperature: 1.0,
	})

	console.log("--- Starting Gemini CLI Stream ---\n")

	try {
		const stream = client.createMessage(
			"You are an expert programmer. Answer concisely.",
			[
				{
					role: "user",
					content: "Can you explain the difference between a Promise and an Observable?"
				}
			]
		)

		for await (const chunk of stream) {
			if (chunk.type === "reasoning") {
				// Show thinking process if the model supports it
				process.stdout.write(`\n[Thinking]: ${chunk.reasoning}`)
			} else if (chunk.type === "text") {
				process.stdout.write(chunk.text || "")
			} else if (chunk.type === "usage") {
				console.log(`\n\n--- Usage Statistics ---`)
				console.log(`Input tokens: ${chunk.inputTokens}`)
				console.log(`Output tokens: ${chunk.outputTokens}`)
			}
		}

		console.log("\n\n--- Stream Complete ---")

	} catch (error) {
		console.error("\n\nAn error occurred:", error)
	}
}

main()
