import { Readable } from "stream"
import * as crypto from "crypto"
import { GeminiCliModelId, ModelInfo, ClineStorageMessage, ClineTool, ApiStreamChunk } from "./types"
import { sanitizeGeminiSchema } from "./schemaSanitizer"
import {
	OAuthManager,
	CodeAssistClient,
	ProjectDiscovery,
	parseSSEStream,
	getModel,
	handleApiError,
	convertAnthropicMessageToGemini,
	getGeminiSystemPrompt,
	withRetry,
} from "./utils"

const CODE_ASSIST_ENDPOINT = "https://cloudcode-pa.googleapis.com"
const CODE_ASSIST_API_VERSION = "v1internal"

export interface GeminiCliClientOptions {
	apiModelId?: string
	geminiCliOAuthPath?: string
	geminiCliProjectId?: string
	temperature?: number
	maxOutputTokens?: number
	thinkingBudget?: number
	thinkingLevel?: string
	enableGoogleSearch?: boolean
}

interface InternalStreamChunk {
	type: "reasoning" | "text" | "tool_calls" | "system"
	content?: string | null
	tool_call?: any
	signature?: string
	id?: string
	usageMetadata?: any
	finishReason?: string | null
}

/**
 * Client for Google's Gemini API via OAuth (Gemini CLI style).
 */
export class GeminiCliClient {
	private options: GeminiCliClientOptions
	private oauthManager: OAuthManager
	private codeAssistClient: CodeAssistClient
	private projectDiscovery: ProjectDiscovery

	constructor(options: GeminiCliClientOptions = {}) {
		this.options = options
		this.oauthManager = new OAuthManager(options.geminiCliOAuthPath)
		this.codeAssistClient = new CodeAssistClient(
			this.oauthManager.getAuthClient(),
			CODE_ASSIST_ENDPOINT,
			CODE_ASSIST_API_VERSION,
		)
		this.projectDiscovery = new ProjectDiscovery(this.codeAssistClient)
	}

	/**
	 * Create a streaming message using the Gemini CLI OAuth API
	 */
	async *createMessage(systemPrompt: string, messages: ClineStorageMessage[], tools?: ClineTool[], signal?: AbortSignal): AsyncGenerator<ApiStreamChunk> {
		yield* withRetry(
			() => this._createMessageInternal(systemPrompt, messages, tools, signal),
			{ maxRetries: 2, baseDelay: 2000, maxDelay: 10000 },
		)
	}

	/**
	 * Generate a complete (non-streaming) response from the Gemini API
	 */
	async generateContent(systemPrompt: string, messages: ClineStorageMessage[], tools?: ClineTool[], signal?: AbortSignal): Promise<{ text: string; reasoning?: string; inputTokens: number; outputTokens: number }> {
		let fullText = ""
		let fullReasoning = ""
		let inputTokens = 0
		let outputTokens = 0

		for await (const chunk of this.createMessage(systemPrompt, messages, tools, signal)) {
			if (chunk.type === "text") {
				fullText += chunk.text || ""
			} else if (chunk.type === "reasoning") {
				fullReasoning += chunk.reasoning || ""
			} else if (chunk.type === "usage") {
				inputTokens = chunk.inputTokens || 0
				outputTokens = chunk.outputTokens || 0
			}
		}

		return {
			text: fullText,
			...(fullReasoning ? { reasoning: fullReasoning } : {}),
			inputTokens,
			outputTokens,
		}
	}

	private async *_createMessageInternal(systemPrompt: string, messages: ClineStorageMessage[], tools?: ClineTool[], signal?: AbortSignal): AsyncGenerator<ApiStreamChunk> {
		await this.oauthManager.initializeAuth()
		const projectId = await this.projectDiscovery.discoverProjectId(this.options.geminiCliProjectId)

		const contents = messages.map(convertAnthropicMessageToGemini)
		const { id: modelId, info: modelInfo } = getModel(this.options.apiModelId)

		const generationConfig: any = {
			temperature: this.options.temperature ?? 1.0,
			topP: 0.95,
			topK: 64,
			maxOutputTokens: this.options.maxOutputTokens ?? modelInfo.maxTokens ?? 8192,
		}

		if (modelId.startsWith("gemini-3") && this.options.thinkingLevel) {
			generationConfig.thinkingConfig = {
				thinkingLevel: this.options.thinkingLevel,
				includeThoughts: true,
			}
		} else if (modelInfo.thinkingConfig?.supportsThinking) {
			generationConfig.thinkingConfig = {
				thinkingBudget: this.options.thinkingBudget ?? modelInfo.thinkingConfig.thinkingBudget ?? 8192,
				includeThoughts: true,
			}
		}

		const googleTools: any[] = []

		if (tools && tools.length > 0) {
			googleTools.push({
				functionDeclarations: tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					parameters: sanitizeGeminiSchema(tool.parametersJsonSchema || tool.parameters),
				})),
			})
		}

		if (this.options.enableGoogleSearch) {
			googleTools.push({ googleSearch: {} })
		}

		const fullSystemPrompt = `${getGeminiSystemPrompt()}\n\n${systemPrompt}`
		const promptId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now())
		const streamRequest: any = {
			model: modelId,
			project: projectId,
			user_prompt_id: promptId,
			enabled_credit_types: ["GOOGLE_ONE_AI"],
			request: {
				systemInstruction: { parts: [{ text: fullSystemPrompt }] },
				contents: [...contents],
				generationConfig,
			},
		}

		if (googleTools.length > 0) {
			streamRequest.request.tools = googleTools
		}

		let promptTokens = 0
		let outputTokens = 0
		let lastUsageMetadata: any = null

		try {
			const response = await this._makeStreamingRequest(streamRequest, modelId, signal)
			const stream = this._processStreamResponse(response.data as Readable) as AsyncGenerator<InternalStreamChunk>

			for await (const chunk of stream) {
				const chunkId = chunk.id || (response as any).headers?.["x-goog-trace-id"]

				if (chunk.type === "reasoning") {
					yield { type: "reasoning", reasoning: chunk.content || "", signature: chunk.signature, id: chunkId }
				} else if (chunk.type === "text") {
					yield { type: "text", text: chunk.content || "", signature: chunk.signature, id: chunkId }
				} else if (chunk.type === "tool_calls") {
					yield { type: "tool_calls", tool_call: chunk.tool_call, signature: chunk.signature, id: chunkId }
				}

				if (chunk.usageMetadata) {
					lastUsageMetadata = chunk.usageMetadata
					promptTokens = chunk.usageMetadata.promptTokenCount || promptTokens
					outputTokens = chunk.usageMetadata.candidatesTokenCount || outputTokens
				}
			}

			if (lastUsageMetadata) {
				yield {
					type: "usage",
					inputTokens: promptTokens,
					outputTokens: outputTokens,
					totalCost: 0,
					id: (response as any).headers?.["x-goog-trace-id"],
				}
			}
		} catch (error: any) {
			error.requestedModel = modelId
			handleApiError(error)
		}
	}

	private async _makeStreamingRequest(streamRequest: any, modelId?: string, signal?: AbortSignal) {
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
			"User-Agent": `GeminiCLI/0.56.0/${modelId || "gemini-2.5-pro"} (${process.platform}; ${process.arch}; cli)`,
		}
		return this.oauthManager.getAuthClient().request({
			url: `${CODE_ASSIST_ENDPOINT}/${CODE_ASSIST_API_VERSION}:streamGenerateContent`,
			method: "POST",
			params: { alt: "sse" },
			headers,
			responseType: "stream",
			body: JSON.stringify(streamRequest),
			signal,
		})
	}

	private async *_processStreamResponse(readableStream: Readable): AsyncGenerator<InternalStreamChunk> {
		for await (const jsonData of parseSSEStream(readableStream)) {
			const candidate = jsonData.response?.candidates?.[0]
			const usageMetadata = jsonData.response?.usageMetadata || jsonData.usageMetadata || null
			const finishReason = candidate?.finishReason || null

			if (candidate?.content?.parts) {
				for (const part of candidate.content.parts) {
					if (part.thought) {
						if (part.text) {
							yield {
								type: "reasoning",
								content: part.text,
								signature: part.thoughtSignature,
								id: jsonData.response?.responseId || jsonData.traceId,
								usageMetadata,
								finishReason: null,
							}
						}
					} else if (part.text) {
						yield {
							type: "text",
							content: part.text,
							signature: part.thoughtSignature,
							id: jsonData.response?.responseId || jsonData.traceId,
							usageMetadata,
							finishReason,
						}
					} else if (part.functionCall) {
						yield {
							type: "tool_calls",
							tool_call: {
								function: {
									id: jsonData.response?.responseId || jsonData.traceId,
									name: part.functionCall.name,
									arguments: JSON.stringify(part.functionCall.args),
								},
							},
							signature: part.thoughtSignature,
							id: jsonData.response?.responseId || jsonData.traceId,
							usageMetadata,
							finishReason,
						}
					}
				}
			} else {
				yield {
					type: "system",
					content: null,
					usageMetadata,
					finishReason,
					id: jsonData.response?.responseId || jsonData.traceId,
				}
			}

			if (finishReason) {
				break
			}
		}
	}

	async countTokens(content: Array<any>): Promise<number> {
		try {
			await this.oauthManager.initializeAuth()
			await this.projectDiscovery.discoverProjectId(this.options.geminiCliProjectId)

			const { id: model } = getModel(this.options.apiModelId)
			const geminiContent = content.map((block) => {
				if (typeof block === "string") {
					return { text: block }
				}
				return convertAnthropicMessageToGemini(block as any).parts
			})

			const flattenedParts = geminiContent.flat()
			return await this.codeAssistClient.countTokens(model, [{ parts: flattenedParts }])
		} catch (error) {
			console.warn("[GeminiCLI] Token counting failed, using fallback", error)
			return this.estimateTokens(content)
		}
	}

	private estimateTokens(content: Array<any>): number {
		const totalChars = content.reduce((total, block) => {
			if (typeof block === "string") {
				return total + block.length
			} else if (block && typeof block === "object") {
				try {
					return total + JSON.stringify(block).length
				} catch {
					return total
				}
			}
			return total
		}, 0)
		return Math.ceil(totalChars / 4)
	}

	async getQuota(): Promise<any> {
		try {
			await this.oauthManager.initializeAuth()
			const projectId = await this.projectDiscovery.discoverProjectId(this.options.geminiCliProjectId)
			return await this.codeAssistClient.retrieveUserQuota(projectId)
		} catch (error) {
			console.warn("[GeminiCLI] Quota retrieval failed", error)
			return null
		}
	}

	getModelInfo(): { id: GeminiCliModelId; info: ModelInfo } {
		return getModel(this.options.apiModelId)
	}
}
