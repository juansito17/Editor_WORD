import { buildGeminiThinkingConfig } from '../llm/geminiThinking'
import { Readable } from "stream"
import { warn } from '../logger'
import { GeminiCliModelId, ModelInfo, ClineStorageMessage, ClineTool, ApiStreamChunk } from "./types"
import { assertPersonalEdition } from "@/lib/edition"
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
	fallbackModelIds?: GeminiCliModelId[]
	geminiCliOAuthPath?: string
	geminiCliProjectId?: string
	temperature?: number
	maxOutputTokens?: number
	thinkingBudget?: number
	enableGoogleSearch?: boolean
	/**
	 * Cuando es true, no espera el retry-after en rate limits —
	 * falla rápido para que el llamador (ej: GeminiCliProvider) pueda
	 * hacer su propio fallback inmediatamente (a REST API).
	 */
	failFastOnRateLimit?: boolean
}

const DEFAULT_FALLBACK_MODEL_IDS: GeminiCliModelId[] = [
	"gemini-2.5-flash",
	"gemini-2.5-pro",
]

const modelCooldownUntil = new Map<GeminiCliModelId, number>()

function getModelCooldownRemainingMs(modelId: GeminiCliModelId, now = Date.now()): number {
	const cooldownUntil = modelCooldownUntil.get(modelId) ?? 0
	return Math.max(0, cooldownUntil - now)
}

function getRetryAfterMs(error: any): number | null {
	const retryAfter =
		error?.headers?.["retry-after"] ||
		error?.headers?.["x-ratelimit-reset"] ||
		error?.headers?.["ratelimit-reset"] ||
		error?.retryAfter

	if (retryAfter === undefined || retryAfter === null) {
		return null
	}

	const retryValue = parseInt(String(retryAfter), 10)
	if (!Number.isFinite(retryValue) || retryValue <= 0) {
		return null
	}

	if (retryValue > Date.now() / 1000) {
		return Math.max(0, retryValue * 1000 - Date.now())
	}

	return retryValue * 1000
}

function registerModelCooldown(error: any, fallbackModelId: GeminiCliModelId): void {
	const status = error?.status ?? error?.response?.status
	const rawModelId = String(error?.model || error?.requestedModel || fallbackModelId)
	const resolvedModelId = getModel(rawModelId).id

	// Modelos inexistentes (404) o acceso denegado (403) → cooldown de 1 hora
	// para no seguir intentándolos en cada request durante esta sesión
	if (status === 404 || status === 403) {
		const oneHourMs = 60 * 60 * 1000
		modelCooldownUntil.set(resolvedModelId, Date.now() + oneHourMs)
		return
	}

	if (status !== 429) {
		return
	}

	const retryAfterMs = getRetryAfterMs(error)
	if (!retryAfterMs || retryAfterMs <= 0) {
		// 429 sin Retry-After explícito → cooldown mínimo de 60s
		const existingCooldown = modelCooldownUntil.get(resolvedModelId) ?? 0
		const minCooldown = Date.now() + 60_000
		if (minCooldown > existingCooldown) {
			modelCooldownUntil.set(resolvedModelId, minCooldown)
		}
		return
	}

	const cooldownUntil = Date.now() + retryAfterMs
	const existingCooldown = modelCooldownUntil.get(resolvedModelId) ?? 0

	if (cooldownUntil > existingCooldown) {
		modelCooldownUntil.set(resolvedModelId, cooldownUntil)
	}
}

function buildAllModelsCoolingDownError(modelIds: GeminiCliModelId[]): Error {
	const remainingTimes = modelIds
		.map((modelId) => getModelCooldownRemainingMs(modelId))
		.filter((remaining) => remaining > 0)

	const minRemainingMs = remainingTimes.length > 0 ? Math.min(...remainingTimes) : 0
	const retryAfterSeconds = Math.max(1, Math.ceil(minRemainingMs / 1000))
	const error = new Error(`Rate Limit Exceeded: todos los modelos disponibles están en enfriamiento. Reintenta en ${retryAfterSeconds}s.`)
		; (error as any).status = 429
		; (error as any).retryAfter = retryAfterSeconds
		; (error as any).requestedModel = modelIds[0]
	return error
}

export function __resetGeminiCliModelCooldowns(): void {
	modelCooldownUntil.clear()
}

export function __setGeminiCliModelCooldown(modelId: GeminiCliModelId, retryAfterSeconds: number): void {
	modelCooldownUntil.set(modelId, Date.now() + retryAfterSeconds * 1000)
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
		// Signs in with the server owner's Gemini CLI account: personal edition only.
		assertPersonalEdition("Gemini CLI")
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
		const modelSequence = this.getModelSequence()
		const availableModelSequence = modelSequence.filter((modelId) => getModelCooldownRemainingMs(modelId) === 0)
		let lastError: unknown = null

		if (availableModelSequence.length === 0) {
			throw buildAllModelsCoolingDownError(modelSequence)
		}

		for (let index = 0; index < availableModelSequence.length; index++) {
			const modelId = availableModelSequence[index]
			const isLastModel = index === availableModelSequence.length - 1
			// Si failFastOnRateLimit está activo, nunca esperamos el retry-after:
			// usamos maxRetries=1 en todos los modelos para fallar rápido
			// y ceder el control al fallback REST del llamador.
			const maxRetries = this.options.failFastOnRateLimit ? 1
				: isLastModel ? 2 : 1

			try {
				yield* withRetry(
					() => this._createMessageInternal(systemPrompt, messages, tools, signal, modelId),
					{ maxRetries, baseDelay: 2000, maxDelay: 10000, skipRateLimitRetries: true },
				)
				return
			} catch (error) {
				lastError = error
				registerModelCooldown(error, modelId)
				if (!this.shouldTryNextModel(error) || index === availableModelSequence.length - 1) {
					throw error
				}

				const failedModel = (error as any)?.requestedModel || modelId
				const errStatus = (error as any)?.status ?? (error as any)?.response?.status ?? '?'
				const errMsg = String((error as any)?.message ?? '').slice(0, 120)
				warn(
					`[GeminiCLI] Model ${failedModel} failed (HTTP ${errStatus}): ${errMsg} → falling back to ${availableModelSequence[index + 1]}`,
				)
			}
		}

		if (lastError) {
			throw lastError
		}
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

	private async *_createMessageInternal(
		systemPrompt: string,
		messages: ClineStorageMessage[],
		tools?: ClineTool[],
		signal?: AbortSignal,
		modelOverride?: GeminiCliModelId,
	): AsyncGenerator<ApiStreamChunk> {
		await this.oauthManager.initializeAuth()
		const projectId = await this.projectDiscovery.discoverProjectId(this.options.geminiCliProjectId)

		const contents = messages.map((m: any) => {
			if (m.parts && Array.isArray(m.parts) && m.parts.length > 0) {
				return {
					role: m.role === "assistant" || m.role === "model" ? "model" : "user",
					parts: m.parts,
				}
			}
			return convertAnthropicMessageToGemini(m)
		})
		const { id: modelId, info: modelInfo } = getModel(modelOverride || this.options.apiModelId)

		const generationConfig: any = {
			temperature: this.options.temperature ?? 1.0,
			topP: 0.95,
			topK: 64,
			maxOutputTokens: this.options.maxOutputTokens ?? modelInfo.maxTokens ?? 8192,
		}

		if (modelInfo.thinkingConfig?.supportsThinking) {
			const budget = this.options.thinkingBudget ?? modelInfo.thinkingConfig.thinkingBudget ?? 8192
			generationConfig.thinkingConfig = buildGeminiThinkingConfig(modelId, budget)
		}

		const googleTools: any[] = []
		if (tools && tools.length > 0) {
			googleTools.push({
				functionDeclarations: tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					parameters: tool.parametersJsonSchema || tool.parameters,
				})),
			})
		}
		if (this.options.enableGoogleSearch) {
			googleTools.push({ googleSearch: {} })
		}

		const fullSystemPrompt = systemPrompt || getGeminiSystemPrompt()
		const streamRequest: any = {
			model: modelId,
			project: projectId,
			request: {
				systemInstruction: { parts: [{ text: fullSystemPrompt }] },
				contents: [...contents],
				generationConfig,
			},
		}

		if (googleTools.length > 0) {
			streamRequest.request.tools = googleTools
			streamRequest.request.toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
		}

		let promptTokens = 0
		let outputTokens = 0
		let lastUsageMetadata: any = null

		try {
			const response = await this._makeStreamingRequest(streamRequest, signal)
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

	private getModelSequence(): GeminiCliModelId[] {
		const primaryModel = getModel(this.options.apiModelId).id
		const fallbackModelIds = this.options.fallbackModelIds?.length
			? this.options.fallbackModelIds
			: DEFAULT_FALLBACK_MODEL_IDS

		return Array.from(new Set([primaryModel, ...fallbackModelIds]))
	}

	private shouldTryNextModel(error: unknown): boolean {
		const status = (error as any)?.status ?? (error as any)?.response?.status
		const message = String((error as any)?.message ?? "")

		if (status === 429 || status === 503) {
			return true
		}

		return /resource_exhausted|rate.?limit|too many requests|quota exceeded|unavailable|overloaded/i.test(message)
	}

	private async _makeStreamingRequest(streamRequest: any, signal?: AbortSignal) {
		return this.oauthManager.getAuthClient().request({
			url: `${CODE_ASSIST_ENDPOINT}/${CODE_ASSIST_API_VERSION}:streamGenerateContent`,
			method: "POST",
			params: { alt: "sse" },
			headers: { "Content-Type": "application/json" },
			responseType: "stream",
			body: JSON.stringify(streamRequest),
			signal,
		})
	}

	private async *_processStreamResponse(readableStream: Readable): AsyncGenerator<InternalStreamChunk> {
		for await (const jsonData of parseSSEStream(readableStream)) {
			const candidate = jsonData.response?.candidates?.[0]
			// Extraer usageMetadata del nivel response O del nivel raíz (Gemini varía por versión)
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
				// Chunk de cierre: puede no tener parts pero sí usageMetadata y finishReason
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
			warn("[GeminiCLI] Token counting failed, using fallback", error)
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
			warn("[GeminiCLI] Quota retrieval failed", error)
			return null
		}
	}

	getModelInfo(): { id: GeminiCliModelId; info: ModelInfo } {
		return getModel(this.options.apiModelId)
	}
}
