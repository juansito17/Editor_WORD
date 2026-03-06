# Gemini CLI Standalone

Standalone Node.js library to use Google's Gemini models through OAuth — **no API key required**. Leverages the same free-tier infrastructure as the official [Gemini CLI](https://github.com/google-gemini/gemini-cli).

## Features
- **OAuth2 Authentication** — Uses your existing `gemini auth` credentials
- **Streaming & Non-Streaming** — Real-time streaming or complete responses
- **Thinking/Reasoning** — Configurable `thinkingBudget` for chain-of-thought
- **Tool Integration** — Custom function declarations + Google Search built-in
- **AbortSignal** — Cancel requests in-flight
- **Retry Logic** — Automatic retry with exponential backoff on rate limits
- **Free Tier** — No billing required, uses Google's managed project

## Prerequisites
1. Install the official Gemini CLI: `npm install -g @google/gemini-cli`
2. Authenticate: `gemini auth`

This creates `~/.gemini/oauth_creds.json` which this library uses automatically.

## Installation
```bash
npm install
```

## Available Models

| Model | ID | Thinking Budget |
|---|---|---|
| Gemini 2.5 Flash | `gemini-2.5-flash` *(default)* | 8,192 tokens |
| Gemini 2.5 Pro | `gemini-2.5-pro` | 16,384 tokens |
| Gemini 3 Flash | `gemini-3-flash-preview` | 8,192 tokens |
| Gemini 3 Pro | `gemini-3-pro-preview` | 16,384 tokens |

## Usage

### Streaming Response
```typescript
import { GeminiCliClient } from './index';

const client = new GeminiCliClient({
    apiModelId: "gemini-2.5-flash",
    thinkingBudget: 8192,  // Optional: control reasoning depth
});

const stream = client.createMessage(
    "You are a helpful assistant.",
    [{ role: "user", content: "Explain async/await in TypeScript" }]
);

for await (const chunk of stream) {
    if (chunk.type === "reasoning") {
        console.log(`[Thinking]: ${chunk.reasoning}`);
    } else if (chunk.type === "text") {
        process.stdout.write(chunk.text || "");
    } else if (chunk.type === "usage") {
        console.log(`Tokens: ${chunk.inputTokens} in / ${chunk.outputTokens} out`);
    }
}
```

### Non-Streaming Response
```typescript
const result = await client.generateContent(
    "You are a helpful assistant.",
    [{ role: "user", content: "What is 2+2?" }]
);

console.log(result.text);         // "4"
console.log(result.reasoning);    // Chain-of-thought (if model supports it)
console.log(result.inputTokens);  // Token usage
console.log(result.outputTokens);
```

### With Tools (Function Calling)
```typescript
const tools = [{
    name: "get_weather",
    description: "Get current weather for a location",
    parameters: {
        type: "object",
        properties: {
            city: { type: "string", description: "City name" }
        },
        required: ["city"]
    }
}];

const stream = client.createMessage(
    "You can check the weather.",
    [{ role: "user", content: "What's the weather in Tokyo?" }],
    tools
);

for await (const chunk of stream) {
    if (chunk.type === "tool_calls") {
        const fn = chunk.tool_call.function;
        console.log(`Tool: ${fn.name}, Args: ${fn.arguments}`);
        // → Tool: get_weather, Args: {"city":"Tokyo"}
    }
}
```

### With AbortSignal (Cancellation)
```typescript
const controller = new AbortController();

// Cancel after 5 seconds
setTimeout(() => controller.abort(), 5000);

const stream = client.createMessage(
    "You are a helpful assistant.",
    [{ role: "user", content: "Write a very long essay" }],
    undefined,         // no tools
    controller.signal  // AbortSignal
);
```

### Environment Variables
| Variable | Description |
|---|---|
| `GOOGLE_CLOUD_PROJECT` | Override project ID (for standard tier) |
| `CODE_ASSIST_ENDPOINT` | Override API endpoint URL |

## API Reference

### `GeminiCliClient(options?)`
| Option | Type | Default | Description |
|---|---|---|---|
| `apiModelId` | `string` | `"gemini-2.5-flash"` | Model to use |
| `thinkingBudget` | `number` | Model default | Max thinking tokens |
| `temperature` | `number` | `1.0` | Response randomness |
| `maxOutputTokens` | `number` | Model default | Max output length |
| `geminiCliOAuthPath` | `string` | `~/.gemini/oauth_creds.json` | Credentials path |
| `geminiCliProjectId` | `string` | Auto-discovered | Google Cloud project |

### Methods
| Method | Returns | Description |
|---|---|---|
| `createMessage(prompt, messages, tools?, signal?)` | `AsyncGenerator<ApiStreamChunk>` | Streaming response |
| `generateContent(prompt, messages, tools?, signal?)` | `Promise<{text, reasoning?, inputTokens, outputTokens}>` | Complete response |
| `countTokens(content)` | `Promise<number>` | Count tokens |
| `getQuota()` | `Promise<any>` | Get usage quota |
| `getModelInfo()` | `{id, info}` | Current model info |

## Attribution
Inspired by and uses concepts from the [Google Gemini CLI](https://github.com/google-gemini/gemini-cli).
