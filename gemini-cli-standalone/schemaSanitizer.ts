/**
 * Schema Sanitizer for Google Gemini Code Assist API
 */
export function sanitizeGeminiSchema(schema: any): any {
	if (!schema || typeof schema !== "object") {
		return schema
	}

	if (Array.isArray(schema)) {
		return schema.map(sanitizeGeminiSchema)
	}

	const clean: any = {}

	if (!schema.type && (schema.properties || schema.required)) {
		clean.type = "object"
	}

	for (const [key, value] of Object.entries(schema)) {
		if (
			key === "$schema" ||
			key === "exclusiveMinimum" ||
			key === "exclusiveMaximum" ||
			key === "minimum" ||
			key === "maximum" ||
			key === "minLength" ||
			key === "maxLength" ||
			key === "minItems" ||
			key === "maxItems" ||
			key === "uniqueItems" ||
			key === "pattern" ||
			key === "additionalProperties" ||
			key === "default" ||
			key === "examples" ||
			key === "title" ||
			key === "$id" ||
			key === "$comment" ||
			key === "$defs" ||
			key === "definitions"
		) {
			continue
		}

		if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
			clean.properties = {}
			for (const [propName, propSchema] of Object.entries(value)) {
				clean.properties[propName] = sanitizeGeminiSchema(propSchema)
			}
			continue
		}

		if (key === "items" && value) {
			clean.items = sanitizeGeminiSchema(value)
			continue
		}

		if (key === "anyOf" && Array.isArray(value)) {
			clean.anyOf = value.map(sanitizeGeminiSchema)
			continue
		}

		if (key === "oneOf" && Array.isArray(value)) {
			clean.oneOf = value.map(sanitizeGeminiSchema)
			continue
		}

		if (key === "allOf" && Array.isArray(value)) {
			clean.allOf = value.map(sanitizeGeminiSchema)
			continue
		}

		if (key === "type") {
			if (typeof value === "string") {
				clean.type = value.toLowerCase()
			} else if (Array.isArray(value)) {
				const nonNull = value.find((t: string) => t !== "null")
				clean.type = (nonNull || "string").toLowerCase()
				if (value.includes("null")) {
					clean.nullable = true
				}
			}
			continue
		}

		if (key === "enum" && Array.isArray(value)) {
			clean.enum = value
			continue
		}

		if (key === "required" && Array.isArray(value)) {
			clean.required = value
			continue
		}

		if (key === "description" && typeof value === "string") {
			clean.description = value
			continue
		}

		if (key === "format" && typeof value === "string") {
			clean.format = value
			continue
		}

		if (key === "nullable" && typeof value === "boolean") {
			clean.nullable = value
			continue
		}
	}

	if (clean.type === "object" && !clean.properties) {
		clean.properties = {}
	}

	return clean
}
