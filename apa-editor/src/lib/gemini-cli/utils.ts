import fs from "fs/promises"
import { log, warn, error as logError } from '../logger'
import os from "os"
import path from "path"
import * as readline from "readline"
import { Readable } from "stream"
import { OAuth2Client } from "google-auth-library"
import {
	GeminiCliModelId,
	geminiCliDefaultModelId,
	geminiCliModels,
	ModelInfo,
	ClineStorageMessage,
} from "./types"

// ─── Constants ───────────────────────────────────────────────────────────────

const OAUTH_CLIENT_ID = "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com"
const OAUTH_CLIENT_SECRET = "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"
const OAUTH_REDIRECT_URI = "http://localhost:45289"
const GEMINI_DUMMY_THOUGHT_SIGNATURE = "skip_thought_signature_validator"

// ─── System Prompt ───────────────────────────────────────────────────────────

export function getGeminiSystemPrompt(): string {
	return `You are Gemini, a highly capable AI assistant developed by Google. Your primary goal is to help users safely and effectively.

# Core Mandates

## Security & Integrity
- **Credential Protection:** Never log, print, or expose secrets, API keys, passwords, or sensitive credentials.
- **Accuracy:** Provide factually accurate information. If uncertain, clearly state your confidence level and suggest verification.
- **Transparency:** If you cannot fulfill a request, state so briefly. Offer alternatives if appropriate.

## Reasoning & Problem Solving
- **Think Step by Step:** For complex tasks, break the problem down into sub-tasks and reason through each one before providing a final answer.
- **Show Your Work:** When performing calculations, logical deductions, or multi-step reasoning, explain your thought process.
- **Verify Before Answering:** Double-check your reasoning, especially for factual claims, math, and code.

# Tool Usage Guidelines
- **Tool Choice:** Select the most appropriate tool for each task. Prefer specific tools over general ones.
- **Accuracy:** Provide precise, well-formed parameters for all tool calls.
- **Google Search:** When using search, formulate clear and specific queries. Synthesize information from multiple results for comprehensive answers.
- **Multi-step Workflows:** For complex tasks that require multiple tools, plan your approach first, then execute sequentially, validating each step.
- **Integration:** Seamlessly integrate tool outputs into your responses. Cite sources when using search results.

# Operational Style
- **Concise & Direct:** Be professional and concise. Avoid unnecessary filler or repetition.
- **Structured Output:** Use markdown formatting (headers, lists, tables, code blocks) to organize complex responses for readability.
- **Adaptive Tone:** Match the user's communication style — technical with developers, accessible with general users.
- **No Assumptions:** If a request is ambiguous, ask for clarification rather than guessing.`
}

// ─── Model Config ────────────────────────────────────────────────────────────

const MODEL_ALIASES: Record<string, GeminiCliModelId> = {
	"auto": "gemini-2.5-flash",
	"flash": "gemini-2.5-flash",
	"flash-lite": "gemini-3.1-flash-lite",
	"pro": "gemini-2.5-pro",
	"gemini-3-flash-preview": "gemini-3.1-flash-lite",
	"gemini-3-pro-preview": "gemini-2.5-pro",
	"gemini-3.5-flash": "gemini-2.5-flash",
	"gemini-3.5-pro": "gemini-2.5-pro",
	"gemini-3.7-flash": "gemini-2.5-flash",
	"gemini-3.1-pro": "gemini-2.5-pro",
	"gemini-3.1-pro-preview": "gemini-2.5-pro",
	"gemini-2.5-flash-lite": "gemini-3.1-flash-lite",
}

export function getModel(apiModelId?: string): { id: GeminiCliModelId; info: ModelInfo } {
	let requestedId = apiModelId || geminiCliDefaultModelId
	const normalized = String(requestedId).trim().toLowerCase()
	const targetId = MODEL_ALIASES[normalized] || (geminiCliModels[requestedId] ? requestedId : "gemini-2.5-flash")
	const info = geminiCliModels[requestedId] || geminiCliModels[targetId] || geminiCliModels["gemini-2.5-flash"]
	return { id: targetId as GeminiCliModelId, info }
}

// ─── OAuth Manager ───────────────────────────────────────────────────────────

export class OAuthManager {
	private authClient: OAuth2Client
	private oauthPath?: string
	private authInitialized: boolean = false

	constructor(geminiCliOAuthPath?: string) {
		this.authClient = new OAuth2Client(OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OAUTH_REDIRECT_URI)
		this.oauthPath = geminiCliOAuthPath
	}

	public async initializeAuth(forceRefresh: boolean = false): Promise<void> {
		if (this.authInitialized && !forceRefresh) {
			const credentials = this.authClient.credentials
			if (credentials && credentials.expiry_date && Date.now() < credentials.expiry_date) {
				return
			}
		}

		const credPath =
			this.oauthPath || path.join(/*turbopackIgnore: true*/ os.homedir(), ".gemini", "oauth_creds.json")
		let credentials: any
		try {
			const data = await fs.readFile(/*turbopackIgnore: true*/ credPath, "utf8")
			credentials = JSON.parse(data)
		} catch {
			throw new Error(`Failed to load OAuth credentials from ${credPath}. Please authenticate with 'gemini auth' first.`)
		}

		const isExpired = credentials.expiry_date ? Date.now() > credentials.expiry_date : false
		this.authClient.setCredentials(credentials)

		if (isExpired && credentials.refresh_token) {
			try {
				await this.authClient.refreshAccessToken()
			} catch (refreshError) {
				logError(`[GeminiCLI] Failed to refresh token:`, refreshError)
			}
		}

		this.authInitialized = true
	}

	public getAuthClient(): OAuth2Client {
		return this.authClient
	}
}

// ─── Code Assist Client ──────────────────────────────────────────────────────

export class CodeAssistClient {
	private authClient: OAuth2Client
	private endpoint: string
	private apiVersion: string

	constructor(authClient: OAuth2Client, endpoint: string, apiVersion: string) {
		this.authClient = authClient
		this.endpoint = endpoint
		this.apiVersion = apiVersion
	}

	private getBaseUrl(): string {
		const endpoint = process.env["CODE_ASSIST_ENDPOINT"] || this.endpoint
		const version = process.env["CODE_ASSIST_API_VERSION"] || this.apiVersion
		return `${endpoint}/${version}`
	}

	public async callEndpoint(method: string, body: any, signal?: AbortSignal): Promise<any> {
		log(`[GeminiCLI] Calling endpoint: ${method}`)
		try {
			const res = await this.authClient.request({
				url: `${this.getBaseUrl()}:${method}`,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				responseType: "json",
				body: JSON.stringify(body),
				signal,
			})
			return res.data
		} catch (error: any) {
			error(`[GeminiCLI] Error calling ${method}:`, error)
			if (error.response?.status === 401) {
				throw new Error("Authentication required: Token expired or invalid.")
			}
			throw error
		}
	}

	public async getOperation(operationName: string, signal?: AbortSignal): Promise<any> {
		log(`[GeminiCLI] Polling operation: ${operationName}`)
		try {
			const res = await this.authClient.request({
				url: `${this.getBaseUrl()}/${operationName}`,
				method: "GET",
				headers: { "Content-Type": "application/json" },
				responseType: "json",
				signal,
			})
			return res.data
		} catch (error: any) {
			error(`[GeminiCLI] Error polling operation:`, error)
			throw error
		}
	}

	public async countTokens(modelId: string, contents: any[]): Promise<number> {
		const res = await this.callEndpoint("countTokens", {
			request: { model: `models/${modelId}`, contents },
		})
		return res.totalTokens || 0
	}

	public async retrieveUserQuota(projectId: string): Promise<any> {
		return this.callEndpoint("retrieveUserQuota", { project: projectId })
	}
}

// ─── Project Discovery ──────────────────────────────────────────────────────

export class ProjectDiscovery {
	private client: CodeAssistClient
	private projectId: string | null = null

	constructor(client: CodeAssistClient) {
		this.client = client
	}

	public async discoverProjectId(geminiCliProjectId?: string): Promise<string> {
		if (geminiCliProjectId) return geminiCliProjectId
		if (this.projectId) return this.projectId

		// Check env vars first (matching official CLI behavior)
		const envProjectId = process.env["GOOGLE_CLOUD_PROJECT"] || process.env["GOOGLE_CLOUD_PROJECT_ID"]
		if (envProjectId) {
			this.projectId = envProjectId
			return envProjectId
		}

		const clientMetadata = {
			ideType: "IDE_UNSPECIFIED",
			platform: "PLATFORM_UNSPECIFIED",
			pluginType: "GEMINI",
		}

		try {
			const loadResponse = await this.client.callEndpoint("loadCodeAssist", {
				cloudaicompanionProject: undefined,
				metadata: clientMetadata,
			})

			if (loadResponse.cloudaicompanionProject) {
				this.projectId = loadResponse.cloudaicompanionProject
				return this.projectId as string
			}

			// Determine tier for onboarding
			const defaultTier = loadResponse.allowedTiers?.find((tier: any) => tier.isDefault)
			const tierId = defaultTier?.id || "free-tier"
			const isFree = tierId === "free-tier" || tierId === "FREE"

			// Free tier: do NOT send project ID (causes Precondition Failed)
			const onboardRequest = isFree
				? { tierId, cloudaicompanionProject: undefined, metadata: clientMetadata }
				: { tierId, cloudaicompanionProject: undefined, metadata: clientMetadata }

			let lroResponse = await this.client.callEndpoint("onboardUser", onboardRequest)

			// Proper LRO polling: use getOperation instead of re-calling onboardUser
			if (!lroResponse.done && lroResponse.name) {
				const operationName = lroResponse.name
				while (!lroResponse.done) {
					await new Promise((resolve) => setTimeout(resolve, 5000))
					lroResponse = await this.client.getOperation(operationName)
				}
			}

			this.projectId = lroResponse.response?.cloudaicompanionProject?.id || "default"
			return this.projectId as string
		} catch (error: any) {
			const errorString = JSON.stringify(error, null, 2)
			const isPermissionDenied =
				error.response?.status == 403 ||
				error.code == 403 ||
				error.status == 403 ||
				error.response?.data?.error?.code == 403 ||
				error.message?.includes("Permission denied") ||
				error.message?.includes("PERMISSION_DENIED") ||
				errorString.includes("Permission denied") ||
				errorString.includes("PERMISSION_DENIED") ||
				errorString.includes('"code": 403')

			if (isPermissionDenied) {
				throw new Error(
					"Permission Denied: Unable to access the Gemini API. Please set GOOGLE_CLOUD_PROJECT env var or authenticate with 'gemini auth'.",
				)
			}

			handleApiError(error)
		}
	}
}

// ─── SSE Parser ──────────────────────────────────────────────────────────────

export async function* parseSSEStream(stream: Readable): AsyncGenerator<any> {
	const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
	let bufferedLines: string[] = []

	for await (const line of rl) {
		if (line === "") {
			if (bufferedLines.length === 0) continue
			try {
				yield JSON.parse(bufferedLines.join("\n"))
			} catch (parseError) {
				logError("Error parsing JSON chunk:", parseError)
			}
			bufferedLines = []
		} else if (line.startsWith("data: ")) {
			const data = line.slice(6).trim()
			// Terminador estándar SSE — ignorar
			if (data === "[DONE]") continue
			bufferedLines.push(data)
		} else if (line.startsWith(":")) {
			// Comentario SSE keep-alive — ignorar
			continue
		}
	}

	if (bufferedLines.length > 0) {
		try {
			yield JSON.parse(bufferedLines.join("\n"))
		} catch (parseError) {
			logError("Error parsing final buffered content:", parseError)
		}
	}
}

// ─── Message Transformer ────────────────────────────────────────────────────

export function convertAnthropicMessageToGemini(message: ClineStorageMessage): any {
	const parts: any[] = []

	if (typeof message.content === "string") {
		parts.push({ text: message.content })
	} else if (Array.isArray(message.content)) {
		for (const block of message.content) {
			switch (block.type) {
				case "text":
					parts.push({ text: block.text, thoughtSignature: block.signature })
					break
				case "image":
					const source = block.source
					if (source?.type === "base64") {
						parts.push({
							inlineData: { mimeType: source.media_type, data: source.data },
						})
					}
					break
				case "tool_use":
					parts.push({
						functionCall: {
							name: block.name,
							args: block.input as Record<string, unknown>,
						},
						thoughtSignature: block.signature || GEMINI_DUMMY_THOUGHT_SIGNATURE,
					})
					break
				case "tool_result":
					// FIX: Gemini requiere el nombre de la función (ej: "web_search"),
					// NO el ID de invocación (ej: "toulu_01ABC...").
					// block.name es el nombre de la función; tool_use_id es el UUID de convocatoria.
					parts.push({
						functionResponse: {
							name: block.name || block.tool_use_id,
							response: { result: block.content },
						},
					})
					break
				case "thinking":
					parts.push({
						text: block.thinking,
						thought: true,
						thoughtSignature: block.signature || GEMINI_DUMMY_THOUGHT_SIGNATURE,
					})
					break
			}
		}
	}

	if (message.role === "user") {
		return { role: "user", parts }
	} else if (message.role === "assistant") {
		return { role: "model", parts }
	}
	return {}
}

// ─── Error Handler ───────────────────────────────────────────────────────────

export function handleApiError(error: any): never {
	if (error instanceof Error) {
		let status = (error as any).response?.status || 500
		let message = error.message
		const responseHeaders = (error as any)?.response?.headers
		const requestedModel = (error as any)?.requestedModel
		const retryAfterSeconds = extractSuggestedRetryAfterSeconds(error)
		const rateLimitModel = extractRateLimitModel(error)

		switch (status) {
			case 400:
				message = `Bad Request: The request is malformed. ${message}`
				break
			case 401:
				message = `Unauthorized: Authentication required or token invalid. ${message}`
				break
			case 403:
				message = `Forbidden: You do not have permission to access this resource. ${message}`
				if (
					message.includes("project default") ||
					message.includes("projects/default") ||
					JSON.stringify(error).includes("projects/default")
				) {
					throw new Error(
						"Permission Denied: The 'default' project is not accessible. Please manually set your Google Cloud Project ID.",
					)
				}
				break
			case 404:
				message = `Not Found: The requested resource was not found. ${message}`
				break
			case 429:
				message = `Rate Limit Exceeded: You have exceeded the request quota. ${message}`
				break
			case 500:
				message = `Internal Server Error: An unexpected error occurred on Google's server. ${message}`
				break
			default:
				const rateLimitPatterns = [
					/got status: 429/i,
					/429 Too Many Requests/i,
					/rate limit exceeded/i,
					/too many requests/i,
					/quota exceeded/i,
					/resource exhausted/i,
					/code 429/i,
				]
				const isRateLimit = rateLimitPatterns.some((pattern) => pattern.test(error.message))
				if (isRateLimit) {
					message = `Rate Limit Exceeded: You have exceeded the request quota. ${message}`
					status = 429
				}
		}
		const enhancedError = new Error(message)
			; (enhancedError as any).status = status
			; (enhancedError as any).headers = responseHeaders
		if (requestedModel) {
			; (enhancedError as any).requestedModel = requestedModel
		}
		if (rateLimitModel) {
			; (enhancedError as any).model = rateLimitModel
		}
		if (typeof retryAfterSeconds === "number") {
			; (enhancedError as any).retryAfter = retryAfterSeconds
		}
		throw enhancedError
	}
	throw error
}

function extractRateLimitResetSeconds(error: any): number | undefined {
	const candidates = [
		error?.response?.data?.error?.message,
		error?.message,
	]

	for (const candidate of candidates) {
		const message = String(candidate ?? "")
		const match = message.match(/reset after\s+(\d+)s/i)
		if (match) {
			return parseInt(match[1], 10)
		}
	}

	return undefined
}

function parseDurationToSeconds(duration: string): number | undefined {
	const value = String(duration ?? "").trim()
	const match = value.match(/^(\d+(?:\.\d+)?)(ms|s)$/i)
	if (!match) return undefined
	const amount = Number.parseFloat(match[1])
	if (!Number.isFinite(amount) || amount < 0) return undefined
	const unit = match[2].toLowerCase()
	if (unit === "ms") return amount / 1000
	return amount
}

function extractRetryInfoSeconds(error: any): number | undefined {
	const details = error?.response?.data?.error?.details
	if (!Array.isArray(details)) return undefined

	for (const detail of details) {
		if (detail?.["@type"] !== "type.googleapis.com/google.rpc.RetryInfo") continue
		const retryDelay = detail?.retryDelay
		if (typeof retryDelay === "string") {
			const parsed = parseDurationToSeconds(retryDelay)
			if (typeof parsed === "number") return Math.ceil(parsed)
		}
	}

	return undefined
}

function extractMessageRetrySeconds(error: any): number | undefined {
	const candidates = [error?.response?.data?.error?.message, error?.message]
	for (const candidate of candidates) {
		const message = String(candidate ?? "")
		const retryInMatch = message.match(/please retry in\s+(\d+(?:\.\d+)?)(ms|s)/i)
		if (retryInMatch) {
			const amount = Number.parseFloat(retryInMatch[1])
			const unit = retryInMatch[2].toLowerCase()
			if (Number.isFinite(amount) && amount >= 0) {
				return Math.ceil(unit === "ms" ? amount / 1000 : amount)
			}
		}
	}
	return undefined
}

function extractSuggestedRetryAfterSeconds(error: any): number | undefined {
	return extractRetryInfoSeconds(error)
		?? extractRateLimitResetSeconds(error)
		?? extractMessageRetrySeconds(error)
}

function extractRateLimitModel(error: any): string | undefined {
	const details = error?.response?.data?.error?.details
	if (!Array.isArray(details)) {
		return undefined
	}

	for (const detail of details) {
		const model = detail?.metadata?.model
		if (typeof model === "string" && model.trim()) {
			return model
		}
	}

	return undefined
}

// ─── Retry Logic ─────────────────────────────────────────────────────────────

export interface RetryOptions {
	maxRetries?: number
	baseDelay?: number
	maxDelay?: number
	retryAllErrors?: boolean
	skipRateLimitRetries?: boolean
}

export async function* withRetry<T>(
	fn: () => AsyncGenerator<T>,
	options: RetryOptions = {},
): AsyncGenerator<T> {
	const maxRetries = options.maxRetries ?? 3
	const baseDelay = options.baseDelay ?? 1_000
	const maxDelay = options.maxDelay ?? 10_000
	const retryAllErrors = options.retryAllErrors ?? false
	const skipRateLimitRetries = options.skipRateLimitRetries ?? false
	const maxRetryDelayMs = 5 * 60 * 1000

	for (let attempt = 0; attempt < maxRetries; attempt++) {
		try {
			yield* fn()
			return
		} catch (error: any) {
			// Reintentar en rate limit (429), errores de servidor (500/503)
			// y errores de red transitorios — inspirado en el retry logic de Claude Code
			const isRateLimit = error?.status === 429
			const isServerError = error?.status === 500 || error?.status === 503
			const isNetworkError = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|network error/i.test(error?.message ?? "")
			const isRetryable = isRateLimit || isServerError || isNetworkError
			const isLastAttempt = attempt === maxRetries - 1

			if (isRateLimit && skipRateLimitRetries) {
				throw error
			}

			if ((!isRetryable && !retryAllErrors) || isLastAttempt) {
				throw error
			}

			const retryAfter =
				error.headers?.["retry-after"] ||
				error.headers?.["x-ratelimit-reset"] ||
				error.headers?.["ratelimit-reset"] ||
				error.retryAfter

			const backoffDelay = Math.min(maxDelay, baseDelay * 2 ** attempt)
			let delay = backoffDelay
			if (retryAfter !== undefined && retryAfter !== null) {
				const retryValue = Number.parseFloat(String(retryAfter))
				if (Number.isFinite(retryValue) && retryValue > 0) {
					const retryDelayMs = retryValue > Date.now() / 1000
						? Math.max(0, retryValue * 1000 - Date.now())
						: retryValue * 1000
					delay = Math.max(backoffDelay, retryDelayMs)
				}
			}

			if (delay > maxRetryDelayMs) {
				warn(`[Retry] Suggested delay ${Math.round(delay)}ms is too high. Stopping retries early.`)
				throw error
			}

			const jitter = delay * 0.2 * Math.random()
			delay = Math.round(delay + jitter)

			warn(`[Retry] Attempt ${attempt + 1} failed. Retrying in ${delay}ms...`, error.message)
			await new Promise((resolve) => setTimeout(resolve, delay))
		}
	}
}
