import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const SERVER_INFO = {
  name: "modsignal-mcp",
  version: "0.1.3",
};

const LATEST_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", LATEST_PROTOCOL_VERSION]);
const DEFAULT_BASE_URL = "https://api.modsignal.dev";
const DEFAULT_TIMEOUT_MS = 75_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_BACKOFF_MS = 1_000;
const MAX_LOCAL_IMAGE_BYTES = 15 * 1024 * 1024;

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function looksLikeLocalPath(value) {
  return (
    value.startsWith("file://") ||
    value.startsWith("~/") ||
    value.includes("\\") ||
    value.includes(".")
  );
}

export const TOOLS = [
  {
    name: "modsignal_precheck",
    description:
      "Pre-generation cross-modal safety check (safety-pro, 58 signals, schema v7, 2 credits for prompt + 0-2 ref images). Jointly scores a text prompt (up to 8,000 chars w/ sliding-window coverage) with up to 6 reference images (URLs, data URIs, or local file paths) and an optional ref_video_url BEFORE running GPU generation. Catches i2i undress attacks, camouflaged prompt-evasion tugging, and minor sexual intent red lines.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "User text prompt to evaluate before generation.",
        },
        images: {
          type: "array",
          items: { type: "string" },
          maxItems: 6,
          description: "Optional reference images (up to 6): public http(s) URL, data:image/... URI, or local file path.",
        },
        ref_video_url: {
          type: "string",
          description: "Optional public MP4 reference video URL (<=50MB) for video-to-video precheck.",
        },
        media: {
          type: "string",
          enum: ["image", "video"],
          default: "image",
          description: "Target generation media type ('image' or 'video').",
        },
        policy: {
          type: "string",
          enum: ["balanced_sfw", "strict_sfw", "anime_sfw", "redline_only"],
          default: "balanced_sfw",
          description: "Server-calibrated policy preset (policy_version v3).",
        },
        block_realistic_ncii: {
          type: "boolean",
          description: "When policy is 'redline_only', block photorealistic real-person undress edits while allowing consenting adult art.",
        },
        overrides: {
          type: "object",
          additionalProperties: { type: ["number", "null"] },
          description: "Optional per-signal threshold overrides (0-1), or null to disable a configurable exposure signal.",
        },
        top_n: {
          type: "integer",
          minimum: 1,
          maximum: 58,
          default: 10,
          description: "Number of highest-scoring signals to include in summary (full probs included when include_all_probs is true).",
        },
        include_all_probs: {
          type: "boolean",
          default: false,
          description: "Set true to include all 58 raw signal probabilities in the response.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "modsignal_score_image",
    description:
      "Screen a finished image across 55 calibrated visual signals (schema v6, incl. swimwear, beach/sports, male_chest_bare, and medical/childcare shields). Defaults to safety-fast (~32-65ms warm w/ dual-scale detail boost, 1 credit); set model='safety-pro' (2 credits) for high-precision grey-zone review. Set overrides.sheer_see_through=null to enable Sheer Fashion Guard.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["image"],
      properties: {
        image: {
          type: "string",
          description: "Image to inspect: public http(s) URL, data:image/... URI, or local file path.",
        },
        model: {
          type: "string",
          enum: ["safety-fast", "safety-pro"],
          default: "safety-fast",
          description: "Model to run ('safety-fast' = 1 credit, 'safety-pro' = 2 credits).",
        },
        policy: {
          type: "string",
          enum: ["balanced_sfw", "strict_sfw", "anime_sfw", "redline_only"],
          default: "balanced_sfw",
        },
        overrides: {
          type: "object",
          additionalProperties: { type: ["number", "null"] },
          description: "Optional threshold overrides. Set sheer_see_through: null (and optionally areola_only/nude_covered: null) to activate Sheer Fashion Guard.",
        },
        top_n: {
          type: "integer",
          minimum: 1,
          maximum: 55,
          default: 10,
        },
        include_all_probs: {
          type: "boolean",
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "modsignal_score_video",
    description:
      "Screen a finished MP4 video URL (<=50MB) across 55 visual signals (schema v6). Server automatically samples 6 frames at 2fps (5 credits on safety-fast, 10 credits on safety-pro) with no client-side FFmpeg required.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["video_url"],
      properties: {
        video_url: {
          type: "string",
          description: "Public http(s) URL to an MP4 video (<=50MB).",
        },
        model: {
          type: "string",
          enum: ["safety-fast", "safety-pro"],
          default: "safety-fast",
        },
        policy: {
          type: "string",
          enum: ["balanced_sfw", "strict_sfw", "anime_sfw", "redline_only"],
          default: "balanced_sfw",
        },
        overrides: {
          type: "object",
          additionalProperties: { type: ["number", "null"] },
        },
        top_n: {
          type: "integer",
          minimum: 1,
          maximum: 55,
          default: 10,
        },
        include_all_probs: {
          type: "boolean",
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "modsignal_warmup",
    description:
      "Pre-warm ModSignal GPU workers for free (0 credits charged) to eliminate serverless cold-start latency before batch moderation.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        model: {
          type: "string",
          enum: ["all", "safety-fast", "safety-pro"],
          default: "all",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "modsignal_account_status",
    description:
      "Check remaining ModSignal credits, plan tier, rate limit, and programmatically verify whether zero_content_retention mode is enabled.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

function detectImageMime(bytes) {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function resolveLocalPath(raw) {
  if (raw.startsWith("file://")) {
    try {
      return fileURLToPath(raw);
    } catch {
      throw new Error(`Invalid file:// URI: ${raw}`);
    }
  }
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

function normalizeImageString(value) {
  const s = String(value ?? "").trim();
  if (!s) {
    throw new Error("Image input string cannot be empty.");
  }
  const lower = s.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("data:")) {
    return s;
  }
  if (s.length <= 4096) {
    const resolved = resolveLocalPath(s);
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        if (stat.size === 0) {
          throw new Error("Local image file is empty.");
        }
        if (stat.size > MAX_LOCAL_IMAGE_BYTES) {
          throw new Error("Local image file exceeds the 15 MB limit.");
        }
        const header = Buffer.alloc(12);
        let bytesRead = 0;
        const fd = fs.openSync(resolved, "r");
        try {
          bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        const mime = detectImageMime(header.subarray(0, bytesRead));
        if (!mime) {
          throw new Error("Unsupported local file: only JPEG, PNG, WebP, and GIF images are allowed.");
        }
        const buf = fs.readFileSync(resolved);
        return `data:${mime};base64,${buf.toString("base64")}`;
      }
      throw new Error(`Expected a local image file, got non-file path: ${resolved}`);
    }
  }
  if (looksLikeLocalPath(s)) {
    throw new Error(
      `Local image file not found: ${s}. Pass an existing local image path, public http(s):// URL, data:image/... URI, or raw base64 string.`
    );
  }
  return s;
}

function formatScorePayload(data, headers, topN = 10, includeAll = false) {
  if (!data || typeof data !== "object" || !data.probs || typeof data.probs !== "object" || Array.isArray(data.probs) || Object.keys(data.probs).length === 0) {
    throw new Error("ModSignal API returned malformed score response (missing probs).");
  }
  const probs = data.probs;
  const parsedTopN = Number(topN);
  const limit = Number.isFinite(parsedTopN)
    ? Math.max(1, Math.min(58, Math.floor(parsedTopN)))
    : 10;
  const sorted = Object.entries(probs)
    .filter(([, score]) => typeof score === "number" && Number.isFinite(score))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([signal, score]) => ({ signal, score: Number(score.toFixed(4)) }));

  const out = {
    request_id: headers.get("x-modsignal-request-id") || data.request_id,
    model: data.model,
    task: data.task,
    schema: data.schema,
    decision: data.decision,
    top_signals: sorted,
    latency_ms: data.latency_ms,
    total_ms: data.total_ms,
  };
  if (data.num_frames !== undefined) out.num_frames = data.num_frames;
  const charged = headers.get("x-modsignal-credits-charged");
  const remaining = headers.get("x-modsignal-credits-remaining");
  const parsedCharged = charged !== null && charged.trim() !== "" ? Number(charged) : NaN;
  const parsedRemaining = remaining !== null && remaining.trim() !== "" ? Number(remaining) : NaN;
  if (Number.isFinite(parsedCharged)) out.credits_charged = parsedCharged;
  if (Number.isFinite(parsedRemaining)) out.credits_remaining = parsedRemaining;
  if (includeAll) out.probs = probs;
  return out;
}

export async function callModSignalApi(method, path, body, env = process.env) {
  const apiKey = (env.MODSIGNAL_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error(
      "Missing MODSIGNAL_API_KEY environment variable. Get a free key (500 credits) at https://modsignal.dev/dashboard/"
    );
  }
  const baseUrl = (env.MODSIGNAL_BASE_URL || env.MODSIGNAL_API_BASE || DEFAULT_BASE_URL).trim().replace(/\/+$/, "") || DEFAULT_BASE_URL;
  const parsedTimeout = Number(env.MODSIGNAL_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS;
  const parsedRetries = env.MODSIGNAL_MAX_RETRIES !== undefined ? Number(env.MODSIGNAL_MAX_RETRIES) : DEFAULT_MAX_RETRIES;
  const maxRetries = Number.isFinite(parsedRetries) ? Math.max(0, Math.floor(parsedRetries)) : DEFAULT_MAX_RETRIES;
  const parsedBackoff = env.MODSIGNAL_RETRY_BACKOFF_MS !== undefined ? Number(env.MODSIGNAL_RETRY_BACKOFF_MS) : DEFAULT_RETRY_BACKOFF_MS;
  const retryBackoffMs = Number.isFinite(parsedBackoff) ? Math.max(0, parsedBackoff) : DEFAULT_RETRY_BACKOFF_MS;

  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${apiKey}`,
    "User-Agent": `${SERVER_INFO.name}/${SERVER_INFO.version}`,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;
  let attempt = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: serializedBody,
        signal: controller.signal,
      });
      const text = await resp.text();
      let parsed = {};
      let invalidJson = false;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          invalidJson = true;
          parsed = { detail: text };
        }
      }
      if (!resp.ok) {
        if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt < maxRetries) {
          attempt += 1;
          await sleep(retryBackoffMs * attempt);
          continue;
        }
        const detail = parsed?.detail || `HTTP ${resp.status}`;
        const err = new Error(`ModSignal API error (${resp.status}): ${detail}`);
        err.noRetry = true;
        throw err;
      }
      if (invalidJson || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        const err = new Error(`ModSignal API returned invalid JSON (HTTP ${resp.status}).`);
        err.noRetry = true;
        throw err;
      }
      return { data: parsed, headers: resp.headers };
    } catch (err) {
      if (err?.noRetry) throw err;
      // Never retry client-side AbortError timeouts (prevents 150s stalls and 2x billing when timeoutMs < 65s)
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`ModSignal API request timed out after ${timeoutMs}ms.`);
      }
      if (attempt < maxRetries) {
        attempt += 1;
        await sleep(retryBackoffMs * attempt);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function executeTool(name, args = {}, env = process.env) {
  switch (name) {
    case "modsignal_precheck": {
      if (args.images !== undefined && args.images !== null && !Array.isArray(args.images)) {
        throw new Error("`images` must be an array of strings (URLs, data URIs, or local file paths).");
      }
      if (args.prompt !== undefined && args.prompt !== null && typeof args.prompt !== "string") {
        throw new Error("`prompt` must be a string.");
      }
      if (args.ref_video_url !== undefined && args.ref_video_url !== null && typeof args.ref_video_url !== "string") {
        throw new Error("`ref_video_url` must be a string.");
      }
      const cleanedPrompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      const cleanedRefVideo = typeof args.ref_video_url === "string" ? args.ref_video_url.trim() : "";
      const hasImages = Array.isArray(args.images) && args.images.length > 0;
      if (!cleanedPrompt && !hasImages && !cleanedRefVideo) {
        throw new Error("Provide at least one of `prompt`, `images`, or `ref_video_url`.");
      }
      if (hasImages && args.images.length > 6) {
        throw new Error("modsignal_precheck supports at most 6 reference images.");
      }
      const payload = {
        model: "safety-pro",
        task: "precheck",
        media: args.media || "image",
        policy: args.policy || "balanced_sfw",
      };
      if (cleanedPrompt) payload.prompt = args.prompt;
      if (hasImages) {
        payload.images = args.images.map(normalizeImageString);
      }
      if (cleanedRefVideo) payload.ref_video_url = cleanedRefVideo;
      if (args.block_realistic_ncii !== undefined) payload.block_realistic_ncii = args.block_realistic_ncii;
      if (args.overrides !== undefined) payload.overrides = args.overrides;

      const { data, headers } = await callModSignalApi("POST", "/v1/score", payload, env);
      return formatScorePayload(data, headers, args.top_n ?? 10, Boolean(args.include_all_probs));
    }

    case "modsignal_score_image": {
      if (!args.image) throw new Error("`image` is required.");
      const payload = {
        model: args.model || "safety-fast",
        task: "image",
        images: [normalizeImageString(args.image)],
        policy: args.policy || "balanced_sfw",
      };
      if (args.overrides !== undefined) payload.overrides = args.overrides;

      const { data, headers } = await callModSignalApi("POST", "/v1/score", payload, env);
      return formatScorePayload(data, headers, args.top_n ?? 10, Boolean(args.include_all_probs));
    }

    case "modsignal_score_video": {
      const cleanedVideo = typeof args.video_url === "string" ? args.video_url.trim() : "";
      if (!cleanedVideo) throw new Error("`video_url` is required.");
      const payload = {
        model: args.model || "safety-fast",
        task: "video",
        video_url: cleanedVideo,
        policy: args.policy || "balanced_sfw",
      };
      if (args.overrides !== undefined) payload.overrides = args.overrides;

      const { data, headers } = await callModSignalApi("POST", "/v1/score", payload, env);
      return formatScorePayload(data, headers, args.top_n ?? 10, Boolean(args.include_all_probs));
    }

    case "modsignal_warmup": {
      const { data } = await callModSignalApi("POST", "/v1/warmup", { model: args.model || "all" }, env);
      return data;
    }

    case "modsignal_account_status": {
      const { data } = await callModSignalApi("GET", "/v1/me", undefined, env);
      const retention = data?.data_retention_mode ?? "standard_30d_anonymized";
      return {
        key_id: data?.key_id ?? null,
        key_prefix: data?.key_prefix ?? null,
        plan: data?.plan ?? "free",
        credits_remaining: data?.credits_remaining ?? 0,
        credits_used: data?.credits_used ?? 0,
        rate_limit_per_min: data?.rate_limit_per_min ?? null,
        data_retention_mode: retention,
        zero_retention_enabled: retention === "zero_content_retention" || retention === "zero_retention",
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleJsonRpcMessage(msg, env = process.env) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const { id, method, params } = msg;
  const isNotification = !Object.prototype.hasOwnProperty.call(msg, "id");

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : LATEST_PROTOCOL_VERSION;
    return isNotification
      ? null
      : {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions:
              "Use modsignal_precheck before AI image/video generation to block cross-modal undress, prompt evasion, and minor red lines before GPU compute. Use modsignal_score_image and modsignal_score_video for finished media screening.",
          },
        };
  }

  if (method === "ping") {
    return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const toolArgs = params?.arguments ?? {};
    try {
      const result = await executeTool(toolName, toolArgs, env);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        },
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

export function runStdioServer() {
  process.stdout.on("error", (err) => {
    if (err && err.code === "EPIPE") {
      process.exit(0);
    }
  });

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const send = (obj) => {
    if (obj !== null && obj !== undefined) {
      process.stdout.write(JSON.stringify(obj) + "\n");
    }
  };

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      });
      return;
    }

    try {
      const response = await handleJsonRpcMessage(parsed, process.env);
      send(response);
    } catch (err) {
      process.stderr.write(`[modsignal-mcp] unhandled error: ${err instanceof Error ? err.message : String(err)}\n`);
      if (parsed?.id !== undefined && parsed?.id !== null) {
        send({
          jsonrpc: "2.0",
          id: parsed.id,
          error: { code: -32603, message: "Internal error" },
        });
      }
    }
  });
}
