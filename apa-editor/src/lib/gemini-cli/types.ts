export type GeminiCliModelId =
	| "auto"
	| "flash-lite"
	| "flash"
	| "pro"
	| "gemini-3.1-flash-lite"
	| "gemini-2.5-flash"
	| "gemini-2.5-pro"
	| "gemini-2.0-flash"
	| (string & {})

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
		supportsThinkingLevel?: boolean
	}
	description?: string
}

export const geminiCliDefaultModelId: GeminiCliModelId = "auto"

export const geminiCliModels: Record<string, ModelInfo> = {
	"auto": {
		maxTokens: 65536,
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
		description: "Auto (Gemini CLI Default)",
	},
	"flash-lite": {
		maxTokens: 65536,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 4096,
			supportsThinking: true,
			supportsThinkingLevel: true,
		},
		description: "Gemini Flash Lite (Alias)",
	},
	"flash": {
		maxTokens: 65536,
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
		description: "Gemini Flash (Alias)",
	},
	"pro": {
		maxTokens: 65536,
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
		description: "Gemini Pro (Alias)",
	},
	"gemini-3.1-flash-lite": {
		maxTokens: 65536,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		inputPrice: 0,
		outputPrice: 0,
		thinkingConfig: {
			thinkingBudget: 4096,
			supportsThinking: true,
			supportsThinkingLevel: true,
		},
		description: "Gemini 3.1 Flash Lite",
	},
	"gemini-2.5-flash": {
		maxTokens: 65536,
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
		maxTokens: 65536,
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
	"gemini-2.0-flash": {
		maxTokens: 8192,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: false,
		inputPrice: 0,
		outputPrice: 0,
		description: "Gemini 2.0 Flash",
	},
}

// Gemini 3 usa thinkingLevel; no debe enviarse thinkingBudget simultáneamente.
geminiCliModels['gemini-2.5-flash-lite'] = { ...geminiCliModels['gemini-2.5-flash'], description: 'Gemini 2.5 Flash Lite' }
for (const id of ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview']) {
	geminiCliModels[id] = {
		maxTokens: 65536,
		contextWindow: 1_048_576,
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoning: true,
		thinkingConfig: { thinkingBudget: 8192, supportsThinking: true, supportsThinkingLevel: true },
		description: id,
	}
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
