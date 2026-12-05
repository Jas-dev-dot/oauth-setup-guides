// Guide schema: shared by the library JSON files, the generating agent's
// submit_guide tool, and the validator. One schema keeps every guide comparable.

const evidence = {
  type: "array",
  description: "Evidence for this claim. At least one entry.",
  items: {
    type: "object",
    properties: {
      label: { type: "string", enum: ["tested", "documented", "reported", "unverified"] },
      url: { type: "string", description: "Source URL (required for documented/reported)" },
      date: { type: "string", description: "YYYY-MM-DD the source was read or the step was tested" },
      note: { type: "string" },
    },
    required: ["label"],
  },
};

const owner = { type: "string", enum: ["agent", "human", "wait"] };

export const GUIDE_SCHEMA = {
  type: "object",
  properties: {
    app: {
      type: "object",
      properties: {
        name: { type: "string" },
        website: { type: "string" },
        category: { type: "string" },
        composio_toolkit: { type: "string", description: "Composio toolkit slug, or empty if none found" },
        composio_managed_oauth: {
          type: "string",
          enum: ["yes", "no", "unknown"],
          description: "Whether Composio provides a managed OAuth app for this toolkit",
        },
        oauth_supported: { type: "boolean" },
        authorize_url: { type: "string", description: "The provider's OAuth authorize endpoint, from its docs" },
        console_url: { type: "string", description: "The developer console page where the OAuth app is created" },
      },
      required: ["name", "website", "composio_managed_oauth", "oauth_supported"],
    },
    use_case: { type: "string", description: "The common agent use case this guide scores" },
    verdict: {
      type: "object",
      properties: {
        difficulty: { type: "integer", minimum: 1, maximum: 5 },
        difficulty_label: {
          type: "string",
          enum: ["Self-serve", "Self-serve with friction", "Reviewed", "Gated review", "Audited / contractual"],
        },
        difficulty_reason: { type: "string", description: "The gate that sets the score" },
        time_to_first_connection: { type: "string", description: "e.g. '~30 min'" },
        time_to_production: { type: "string", description: "Range from official sources, e.g. 'Up to 12 weeks'" },
        hands_on_effort: { type: "string" },
        biggest_blocker: { type: "string" },
        advice: { type: "string", description: "One or two plain-English sentences" },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
      },
      required: [
        "difficulty", "difficulty_label", "difficulty_reason", "time_to_first_connection",
        "time_to_production", "hands_on_effort", "biggest_blocker", "advice", "confidence",
      ],
    },
    alternatives: {
      type: "array",
      items: {
        type: "object",
        properties: { path: { type: "string" }, difficulty: { type: "integer" }, note: { type: "string" } },
        required: ["path", "difficulty", "note"],
      },
    },
    need_own_app: {
      type: "object",
      properties: {
        summary: { type: "string" },
        reasons: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "reasons"],
    },
    stages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          unlocks: { type: "string" },
          restrictions: { type: "array", items: { type: "string" } },
          time: { type: "string" },
        },
        required: ["id", "name", "unlocks", "restrictions", "time"],
      },
    },
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          item: { type: "string" },
          stage: { type: "string", description: "Stage id" },
          owner,
          evidence,
        },
        required: ["item", "stage", "owner", "evidence"],
      },
    },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          stage: { type: "string", description: "Stage id" },
          owner,
          title: { type: "string" },
          time: { type: "string" },
          instruction: { type: "string" },
          done_when: { type: "string" },
          evidence,
        },
        required: ["stage", "owner", "title", "time", "instruction", "done_when", "evidence"],
      },
    },
    scopes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          scope: { type: "string" },
          purpose: { type: "string" },
          review_risk: { type: "string", enum: ["low", "medium", "high", "very high", "unknown"] },
          note: { type: "string" },
        },
        required: ["scope", "purpose", "review_risk"],
      },
    },
    blockers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          symptom: { type: "string" },
          cause: { type: "string" },
          fix: { type: "string" },
          owner,
        },
        required: ["symptom", "cause", "fix", "owner"],
      },
    },
    rejection_reasons: { type: "array", items: { type: "string" } },
    agent_builder_notes: { type: "array", items: { type: "string" } },
    composio: {
      type: "object",
      properties: {
        redirect_uri: { type: "string" },
        notes: { type: "string" },
      },
      required: ["redirect_uri", "notes"],
    },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: { title: { type: "string" }, url: { type: "string" }, read: { type: "string" } },
        required: ["title", "url"],
      },
    },
    tested: {
      type: "array",
      description: "Actions actually performed and observed. Empty if nothing was tested.",
      items: {
        type: "object",
        properties: { action: { type: "string" }, result: { type: "string" }, date: { type: "string" } },
        required: ["action", "result"],
      },
    },
    unverified: {
      type: "array",
      items: {
        type: "object",
        properties: { claim: { type: "string" }, how_to_confirm: { type: "string" } },
        required: ["claim", "how_to_confirm"],
      },
    },
  },
  required: [
    "app", "use_case", "verdict", "alternatives", "need_own_app", "stages", "requirements", "steps",
    "scopes", "blockers", "rejection_reasons", "agent_builder_notes", "composio", "sources", "tested", "unverified",
  ],
};

// Small recursive validator for the subset of JSON Schema used above.
// Returns a list of problems; empty means valid.
export function validate(value, schema = GUIDE_SCHEMA, path = "guide") {
  const errors = [];
  const t = schema.type;
  if (t === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: expected object`];
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${path}.${key}: missing`);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in value) errors.push(...validate(value[key], sub, `${path}.${key}`));
    }
  } else if (t === "array") {
    if (!Array.isArray(value)) return [`${path}: expected array`];
    value.forEach((item, i) => errors.push(...validate(item, schema.items, `${path}[${i}]`)));
  } else if (t === "string") {
    if (typeof value !== "string") return [`${path}: expected string`];
    if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: must be one of ${schema.enum.join(", ")}`);
  } else if (t === "integer") {
    if (!Number.isInteger(value)) return [`${path}: expected integer`];
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  } else if (t === "boolean") {
    if (typeof value !== "boolean") return [`${path}: expected boolean`];
  }
  return errors;
}

export function slugify(name) {
  return String(name)
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\.(com|io|dev|app|ai|co|net|org)(\/.*)?$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
