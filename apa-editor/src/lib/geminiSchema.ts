const GEMINI_UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
    'patternProperties',
    'additionalProperties',
    '$schema',
    '$id',
    '$ref',
    '$defs',
    'definitions',
    'examples',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'multipleOf',
    'pattern',
    'format',
    'minItems',
    'maxItems',
    'uniqueItems',
    'minProperties',
    'maxProperties',
    'not',
]);

const SCHEMA_META_KEYS = ['description', 'title', 'default'] as const;

type SchemaDefs = Map<string, unknown>;

function copySchemaMeta(from: Record<string, unknown>, to: Record<string, unknown>): void {
    for (const key of SCHEMA_META_KEYS) {
        if (from[key] !== undefined) to[key] = from[key];
    }
}

function decodeJsonPointerSegment(segment: string): string {
    return segment.replaceAll('~1', '/').replaceAll('~0', '~');
}

function extendSchemaDefs(
    defs: SchemaDefs | undefined,
    schema: Record<string, unknown>,
): SchemaDefs | undefined {
    const entries = [
        schema.$defs,
        schema.definitions,
    ].filter(
        (value): value is Record<string, unknown> =>
            Boolean(value) && typeof value === 'object' && !Array.isArray(value),
    );

    if (entries.length === 0) return defs;

    const next = defs ? new Map(defs) : new Map<string, unknown>();
    for (const entry of entries) {
        for (const [key, value] of Object.entries(entry)) {
            next.set(key, value);
        }
    }
    return next;
}

function tryResolveLocalRef(ref: string, defs: SchemaDefs | undefined): unknown {
    if (!defs) return undefined;
    const match = ref.match(/^#\/(?:\$defs|definitions)\/(.+)$/);
    if (!match) return undefined;
    return defs.get(decodeJsonPointerSegment(match[1] ?? ''));
}

function isNullSchema(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    if (record.const === null) return true;
    if (record.type === 'null') return true;
    if (Array.isArray(record.enum) && record.enum.length === 1 && record.enum[0] === null) return true;
    if (Array.isArray(record.type) && record.type.length === 1 && record.type[0] === 'null') return true;
    return false;
}

function tryFlattenLiteralVariants(variants: unknown[]): { type: string; enum: unknown[] } | null {
    if (variants.length === 0) return null;

    let commonType: string | null = null;
    const values: unknown[] = [];

    for (const variant of variants) {
        if (!variant || typeof variant !== 'object' || Array.isArray(variant)) return null;
        const record = variant as Record<string, unknown>;
        const literalValue = 'const' in record
            ? record.const
            : Array.isArray(record.enum) && record.enum.length === 1
                ? record.enum[0]
                : undefined;

        if (literalValue === undefined) return null;
        if (typeof record.type !== 'string') return null;

        if (commonType === null) commonType = record.type;
        else if (commonType !== record.type) return null;

        values.push(literalValue);
    }

    return commonType ? { type: commonType, enum: values } : null;
}

function sanitizeRequiredFields(schema: Record<string, unknown>): Record<string, unknown> {
    if (!Array.isArray(schema.required)) return schema;

    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
        if (schema.type === 'object') delete schema.required;
        return schema;
    }

    const properties = schema.properties as Record<string, unknown>;
    const required = schema.required.filter(
        (key): key is string => typeof key === 'string' && Object.hasOwn(properties, key),
    );

    if (required.length > 0) schema.required = required;
    else delete schema.required;

    return schema;
}

function flattenUnionFallback(
    obj: Record<string, unknown>,
    variants: unknown[],
): Record<string, unknown> | undefined {
    const objects = variants.filter(
        (variant): variant is Record<string, unknown> =>
            Boolean(variant) && typeof variant === 'object' && !Array.isArray(variant),
    );
    if (objects.length === 0) return undefined;
    if (objects.length === 1) {
        const merged = { ...objects[0] };
        copySchemaMeta(obj, merged);
        return merged;
    }

    const types = new Set(objects.map(variant => variant.type).filter(Boolean));
    if (types.size === 1) {
        const merged: Record<string, unknown> = { type: Array.from(types)[0] };
        copySchemaMeta(obj, merged);
        return merged;
    }

    const first = objects[0];
    const merged: Record<string, unknown> = first?.type ? { type: first.type } : {};
    copySchemaMeta(obj, merged);
    return merged;
}

function cleanSchemaWithDefs(
    schema: unknown,
    defs: SchemaDefs | undefined,
    refStack: Set<string> | undefined,
): unknown {
    if (!schema || typeof schema !== 'object') return schema;
    if (Array.isArray(schema)) {
        return schema.map(entry => cleanSchemaWithDefs(entry, defs, refStack));
    }

    const obj = schema as Record<string, unknown>;
    const nextDefs = extendSchemaDefs(defs, obj);
    const refValue = typeof obj.$ref === 'string' ? obj.$ref : undefined;

    if (refValue) {
        if (refStack?.has(refValue)) return {};
        const resolved = tryResolveLocalRef(refValue, nextDefs);
        if (!resolved) {
            const result: Record<string, unknown> = {};
            copySchemaMeta(obj, result);
            return result;
        }

        const nextStack = refStack ? new Set(refStack) : new Set<string>();
        nextStack.add(refValue);
        const cleaned = cleanSchemaWithDefs(resolved, nextDefs, nextStack);
        if (!cleaned || typeof cleaned !== 'object' || Array.isArray(cleaned)) return cleaned;

        const result = { ...(cleaned as Record<string, unknown>) };
        copySchemaMeta(obj, result);
        return result;
    }

    const cleaned: Record<string, unknown> = {};
    let cleanedAnyOf = Array.isArray(obj.anyOf)
        ? obj.anyOf.map(variant => cleanSchemaWithDefs(variant, nextDefs, refStack))
        : undefined;
    let cleanedOneOf = Array.isArray(obj.oneOf)
        ? obj.oneOf.map(variant => cleanSchemaWithDefs(variant, nextDefs, refStack))
        : undefined;

    for (const [key, value] of Object.entries(obj)) {
        if (GEMINI_UNSUPPORTED_SCHEMA_KEYWORDS.has(key)) continue;

        if (key === 'const') {
            cleaned.enum = [value];
            continue;
        }

        if (key === 'required' && Array.isArray(value) && value.length === 0) continue;

        if (key === 'type' && (Array.isArray(obj.anyOf) || Array.isArray(obj.oneOf))) continue;

        if (key === 'type' && Array.isArray(value) && value.every(entry => typeof entry === 'string')) {
            const types = value.filter(entry => entry !== 'null');
            cleaned.type = types.length === 1 ? types[0] : types;
            continue;
        }

        if (key === 'properties') {
            cleaned.properties = value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(
                    Object.entries(value as Record<string, unknown>).map(([name, propertyValue]) => [
                        name,
                        cleanSchemaWithDefs(propertyValue, nextDefs, refStack),
                    ]),
                )
                : {};
            continue;
        }

        if (key === 'items' && value) {
            cleaned.items = Array.isArray(value)
                ? value.map(entry => cleanSchemaWithDefs(entry, nextDefs, refStack))
                : typeof value === 'object'
                    ? cleanSchemaWithDefs(value, nextDefs, refStack)
                    : value;
            continue;
        }

        if (key === 'anyOf' && Array.isArray(value)) {
            const nonNull = (cleanedAnyOf ?? value).filter(variant => !isNullSchema(variant));
            const flattened = tryFlattenLiteralVariants(nonNull);
            if (flattened) {
                cleaned.type = flattened.type;
                cleaned.enum = flattened.enum;
            } else if (nonNull.length === 1) {
                return cleanSchemaWithDefs(nonNull[0], nextDefs, refStack);
            } else {
                cleanedAnyOf = nonNull;
                cleaned.anyOf = nonNull;
            }
            continue;
        }

        if (key === 'oneOf' && Array.isArray(value)) {
            const nonNull = (cleanedOneOf ?? value).filter(variant => !isNullSchema(variant));
            const flattened = tryFlattenLiteralVariants(nonNull);
            if (flattened) {
                cleaned.type = flattened.type;
                cleaned.enum = flattened.enum;
            } else if (nonNull.length === 1) {
                return cleanSchemaWithDefs(nonNull[0], nextDefs, refStack);
            } else {
                cleanedOneOf = nonNull;
                cleaned.oneOf = nonNull;
            }
            continue;
        }

        if (key === 'allOf' && Array.isArray(value)) {
            cleaned.allOf = value.map(variant => cleanSchemaWithDefs(variant, nextDefs, refStack));
            continue;
        }

        cleaned[key] = value;
    }

    if (Array.isArray(cleaned.anyOf)) {
        const flattened = flattenUnionFallback(cleaned, cleaned.anyOf);
        if (flattened) return sanitizeRequiredFields(flattened);
    }
    if (Array.isArray(cleaned.oneOf)) {
        const flattened = flattenUnionFallback(cleaned, cleaned.oneOf);
        if (flattened) return sanitizeRequiredFields(flattened);
    }

    return sanitizeRequiredFields(cleaned);
}

export function cleanSchemaForGemini(schema: unknown): unknown {
    if (!schema || typeof schema !== 'object') return schema;
    if (Array.isArray(schema)) return schema.map(cleanSchemaForGemini);
    const defs = extendSchemaDefs(undefined, schema as Record<string, unknown>);
    return cleanSchemaWithDefs(schema, defs, undefined);
}
