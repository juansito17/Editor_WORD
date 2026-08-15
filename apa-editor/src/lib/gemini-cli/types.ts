// Gemini CLI acepta los identificadores publicados por el servicio OAuth.
// Se mantiene como string para no bloquear modelos nuevos antes de publicar
// una versión del editor.
export type GeminiCliModelId = string

export interface ModelInfo {
	name?: string
	maxTokens?: number
	contextWindow?: number
	supportsImages?: boolean
	supportsPromptCache: boolean
	supportsReasoning?: boolean
	inputPrice?: number
	outputPrice?: number
	thinkingConfig?: {
		thinkingBudget?: number
		supportsThinking?: boolean
	}
	description?: string
}

export const geminiCliDefaultModelId: GeminiCliModelId = "gemini-2.5-flash"

export const geminiCliModels: Record<GeminiCliModelId, ModelInfo> = {
	"gemini-2.5-flash-lite": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 4096,
			supportsThinking: true,
		},
		description: "Gemini 2.5 Flash Lite",
	},
	"gemini-2.5-flash": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 8192,
			supportsThinking: true,
		},
		description: "Gemini 2.5 Flash",
	},
	"gemini-2.5-pro": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 16384,
			supportsThinking: true,
		},
		description: "Gemini 2.5 Pro",
	},

	"gemini-3.5-flash": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 8192,
			supportsThinking: true,
		},
		description: "Gemini 3.5 Flash",
	},
	"gemini-3.5-pro": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 16384,
			supportsThinking: true,
		},
		description: "Gemini 3.5 Pro",
	},
	"gemini-3.1-pro": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 16384,
			supportsThinking: true,
		},
		description: "Gemini 3.1 Pro",
	},
	"gemini-3.1-flash-lite": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 4096,
			supportsThinking: true,
		},
		description: "Gemini 3.1 Flash Lite",
	},
}

export interface ClineStorageMessage {
	role: "user" | "assistant"
	content: string | any[] // Simplified for standalone
}

export interface ClineTool {
	name: string
	description: string
	parameters?: any
	parametersJsonSchema?: any
}

export interface ApiStreamChunk {
	type: "reasoning" | "text" | "tool_calls" | "usage"
	reasoning?: string
	text?: string
	tool_call?: any
	signature?: string
	id?: string
	inputTokens?: number
	outputTokens?: number
	totalCost?: number
}
