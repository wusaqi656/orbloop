// =============================================================================
// Error translation — turn a raw upstream/provider failure into the three
// things a non-technical user can act on:
//
//   what you see (one unlabeled sentence) → 原因 (why) → 下一步 (a command)
//
// The raw error is NEVER swallowed: it stays on an indented line underneath for
// support/debugging. One table below is the only place each condition is worded
// (the desktop chat text is derived from it, so the CLI and the chat window
// cannot drift apart). Lines stay ≤ 80 terminal columns (CJK counts as 2).
//
// Covers: 402 insufficient balance (still not retried), 401/403 bad key,
// 404 model not found (prints the configured base URL + model name), 429 rate
// limit (quotes the provider's retry-after seconds), DNS failure vs connection
// refused vs timeout (three distinct causes and next steps), and a non-JSON
// reply (endpoint is probably not OpenAI-compatible).
// =============================================================================

import { displayWidth } from "../util/text-width.js";

type ModelErrorKind =
  | "balance"
  | "auth"
  | "model-not-found"
  | "rate-limited"
  | "dns"
  | "refused"
  | "timeout"
  | "invalid-json"
  | "context"
  | "server"
  | "unknown";

export interface ModelErrorContext {
  /** Configured base URL (the endpoint the request went to). */
  baseUrl?: string;
  /** Model name sent in the request body. */
  model?: string;
}

export interface ErrorGuidance {
  kind: ModelErrorKind;
  /** Short label reused by retry-progress lines ("余额不足"). */
  title: string;
  /** Full block, ready to print: what-you-see / 原因 / 下一步 / 命令 / 原文. */
  lines: string[];
  /** Same wording, flattened for the desktop chat bubble. */
  chatText: string;
  /** True when retrying cannot help (money/key/model-name problems). */
  fatal: boolean;
  /** Seconds the provider asked us to wait (429 retry-after), when present. */
  retryAfterSeconds?: number;
}

interface Template {
  kind: ModelErrorKind;
  title: string;
  phenomenon: string;
  cause: string;
  next: string;
  command: string;
  fatal: boolean;
  /** Extra context lines (current model / endpoint / compatible example). */
  extra?: string[];
}

const MAX_RAW_WIDTH = 76; // 4-space indent + 76 = 80 columns
const RAW_INDENT = "    ";

/** Collapse to one line and cut on TERMINAL width, keeping a visible ellipsis. */
export function oneLineRaw(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error ?? "")).replace(/\s+/g, " ").trim();
  const safe = text || "(no message)";
  let out = "";
  for (const ch of safe) {
    if (displayWidth(out + ch) > MAX_RAW_WIDTH - 1) return `${out}…`;
    out += ch;
  }
  return out;
}

function statusOf(error: unknown): number {
  const e = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const raw of [e?.status, e?.statusCode, e?.response?.status]) {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 100 && n <= 599) return n;
  }
  return 0;
}

/** `retry-after` in seconds: plain object, Headers, or response headers. */
function retryAfterOf(error: unknown): number | undefined {
  const sources = [
    (error as { headers?: unknown })?.headers,
    (error as { response?: { headers?: unknown } })?.response?.headers,
  ];
  for (const headers of sources) {
    if (!headers) continue;
    let raw: unknown;
    const getter = (headers as { get?: unknown }).get;
    if (typeof getter === "function") {
      try { raw = (getter as (k: string) => unknown).call(headers, "retry-after"); } catch { raw = undefined; }
    } else {
      const rec = headers as Record<string, unknown>;
      raw = rec["retry-after"] ?? rec["Retry-After"];
    }
    const n = Number(String(raw ?? "").trim());
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

/** Error codes anywhere in the cause/aggregate chain (undici wraps the socket error). */
function networkCodesOf(error: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object" || depth > 4 || seen.has(node)) return;
    seen.add(node);
    const rec = node as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof rec.code === "string") codes.push(rec.code.toUpperCase());
    walk(rec.cause, depth + 1);
    if (Array.isArray(rec.errors)) for (const e of rec.errors) walk(e, depth + 1);
  };
  walk(error, 0);
  return codes;
}

function messageOf(error: unknown): string {
  try {
    return (error instanceof Error ? error.message : String(error ?? "")) || "";
  } catch {
    return "";
  }
}

const TEMPLATES = {
  balance: {
    kind: "balance",
    title: "余额不足",
    phenomenon: "余额不足，这次调用没发出去（HTTP 402）",
    cause: "访问密钥（API key）背后的账户没钱了，充值前每次调用都会被拒",
    next: "到服务商后台充值，回来重新运行",
    command: "orbloop",
    fatal: true,
  },
  auth: {
    kind: "auth",
    title: "认证失败",
    phenomenon: "认证失败，这次调用没发出去（HTTP 401/403）",
    cause: "访问密钥（API key）不对、过期，或没有这个模型的权限",
    next: "在 orbloop 里打开模型配置页，重新填密钥",
    command: "/switch",
    fatal: true,
  },
  "model-not-found": {
    kind: "model-not-found",
    title: "模型名对不上",
    phenomenon: "模型服务商说找不到这个模型（HTTP 404）",
    cause: "模型名和接口地址（base URL，配置里那串网址）里有一个写错了",
    next: "在 orbloop 里打开模型配置页，把写错的那一项改回来",
    command: "/switch",
    fatal: false,
  },
  "rate-limited": {
    kind: "rate-limited",
    title: "被限流",
    phenomenon: "被限流了，这次调用没发出去（HTTP 429）",
    cause: "同一把密钥短时间请求太多",
    next: "等几十秒再运行；还失败就隔几分钟，或换一把密钥",
    command: "orbloop",
    fatal: false,
  },
  dns: {
    kind: "dns",
    title: "域名解析失败",
    phenomenon: "域名解析失败：这个网址找不到对应的服务器",
    cause: "域名拼错了，或这台机器连不上域名服务（DNS，把网址翻成地址的服务）",
    next: "先确认这台机器能上网，再核对接口地址里的域名",
    command: "/switch",
    fatal: false,
    extra: ["  · 用了代理：先确认代理开着，或先关掉再试一次"],
  },
  refused: {
    kind: "refused",
    title: "连接被拒绝",
    phenomenon: "连接被拒绝：请求发到了，对面没有接收",
    cause: "接口地址或端口写错，也可能被网络策略、代理挡住了",
    next: "先核对接口地址和端口；和配置不符就改回来",
    command: "/switch",
    fatal: false,
    extra: ["  · 地址和端口都对：换手机热点，或先关掉代理再试"],
  },
  timeout: {
    kind: "timeout",
    title: "等待超时",
    phenomenon: "等待超时：到时间上限还没收到回复",
    cause: "网络太慢，或服务商在排队；不是配置写错",
    next: "重新运行一次；连续超时就换个网络",
    command: "orbloop",
    fatal: false,
  },
  "invalid-json": {
    kind: "invalid-json",
    title: "返回不是 JSON",
    phenomenon: "返回的不是 JSON（程序读不懂的数据格式）",
    cause: "这个接口地址多半不是 OpenAI 兼容接口",
    next: "在 orbloop 里把接口地址改成兼容入口（通常以 /v1 结尾）",
    command: "/switch",
    fatal: false,
  },
  context: {
    kind: "context",
    title: "内容超长",
    phenomenon: "这次请求超出了模型一次能读完的长度",
    cause: "对话历史和文件内容太长，模型读不完",
    next: "会自动压缩历史再试；仍失败就把任务拆小",
    command: "orbloop",
    fatal: false,
  },
  server: {
    kind: "server",
    title: "服务商出错",
    phenomenon: "模型服务商内部出错了（HTTP 5xx）",
    cause: "问题在服务商那边，不是你的配置写错",
    next: "过几分钟再运行一次",
    command: "orbloop",
    fatal: false,
  },
  unknown: {
    kind: "unknown",
    title: "模型调用失败",
    phenomenon: "调用模型失败了，原因见下面那行原文",
    cause: "程序无法把这个错误归到已知类别",
    next: "按原文判断；不确定就重新运行一次",
    command: "orbloop",
    fatal: false,
  },
} satisfies Record<ModelErrorKind, Template>;

function pickKind(error: unknown): ModelErrorKind {
  const status = statusOf(error);
  if (status === 402) return "balance";
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "model-not-found";
  if (status === 429) return "rate-limited";
  if (status === 413) return "context";
  if (status >= 500 && status <= 599) return "server";

  const codes = networkCodesOf(error);
  if (codes.includes("ENOTFOUND") || codes.includes("EAI_AGAIN")) return "dns";
  if (codes.includes("ECONNREFUSED")) return "refused";
  if (codes.includes("ETIMEDOUT") || codes.includes("ESOCKETTIMEDOUT") || codes.includes("UND_ERR_CONNECT_TIMEOUT")) return "timeout";

  const msg = messageOf(error);
  const lower = msg.toLowerCase();
  // A non-JSON body: the SDK/JSON parser threw, or the body starts with markup.
  if (
    error instanceof SyntaxError ||
    /unexpected token|is not valid json|unexpected end of json|json\.parse/i.test(msg) ||
    /<!doctype|<html/i.test(msg)
  ) {
    return "invalid-json";
  }
  if (status === 400) return "unknown";
  if (lower.includes("insufficient") || msg.includes("余额")) return "balance";
  if (lower.includes("invalid api key") || lower.includes("authentication") || lower.includes("unauthorized")) return "auth";
  if (status === 402) return "balance";
  if (lower.includes("rate limit") || lower.includes("too many requests")) return "rate-limited";
  if (lower.includes("context length") || lower.includes("maximum context") || lower.includes("context too long")) return "context";
  if (lower.includes("timeout") || lower.includes("timed out")) return "timeout";
  if (codes.length > 0 && (lower.includes("fetch failed") || lower.includes("network"))) return "refused";
  if (lower.includes("fetch failed") || lower.includes("network")) return "dns";
  return "unknown";
}

function modelContextLines(ctx: ModelErrorContext | undefined, kind: ModelErrorKind): string[] {
  const out: string[] = [];
  const model = String(ctx?.model ?? "").trim();
  const baseUrl = String(ctx?.baseUrl ?? "").trim();
  if (kind === "model-not-found") {
    if (model) out.push(`  · 当前模型：${model}`);
    if (baseUrl) out.push(`  · 当前接口地址：${baseUrl}`);
  } else if ((kind === "dns" || kind === "refused" || kind === "invalid-json") && baseUrl) {
    out.push(`  · 当前接口地址：${baseUrl}`);
  } else if ((kind === "auth" || kind === "balance") && baseUrl) {
    out.push(`  · 当前接口地址：${baseUrl}`);
  }
  if (kind === "invalid-json") out.push("  · 兼容示例：https://api.deepseek.com/v1");
  return out;
}

/**
 * Translate a provider/network failure into the fixed what-you-see / 原因 /
 * 下一步 block. Pure: pass the configured endpoint + model name so the 404 hint
 * can name exactly which two values to fix.
 */
export function explainModelError(error: unknown, ctx: ModelErrorContext = {}): ErrorGuidance {
  const kind = pickKind(error);
  const template: Template = TEMPLATES[kind];
  const retryAfterSeconds = kind === "rate-limited" ? retryAfterOf(error) : undefined;
  // 429 is the one case where the wait belongs in both the cause and the step:
  // how long to wait, and what to do once that wait is over.
  const cause = retryAfterSeconds
    ? `${template.cause}；服务商要求先等 ${retryAfterSeconds} 秒`
    : template.cause;
  const next = retryAfterSeconds
    ? `等满 ${retryAfterSeconds} 秒再运行；还失败就隔几分钟，或换一把密钥`
    : template.next;
  const lines = [
    `  ✕ ${template.phenomenon}`,
    `  · 原因：${cause}`,
    ...modelContextLines(ctx, kind),
    ...(template.extra ?? []),
    `  · 下一步：${next}`,
    `  → ${template.command}`,
    `${RAW_INDENT}${oneLineRaw(error)}`,
  ];
  const chatText = `${template.phenomenon}。${next}：${template.command}`;
  return {
    kind,
    title: template.title,
    lines,
    chatText,
    fatal: template.fatal,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  };
}

/** Endpoint + model name actually in use, for the 404/auth hints. */
export function modelEndpointContext(
  config: unknown,
  providerName?: string,
  resolvedModel?: string,
): ModelErrorContext {
  const cfg = (config ?? {}) as {
    providers?: Array<{ name?: unknown; baseUrl?: unknown; models?: unknown }>;
    model?: { apiEndpoint?: unknown; model?: unknown };
  };
  const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
  const hit = providers.find((p) => p && typeof p.name === "string" && p.name === providerName);
  const models = Array.isArray(hit?.models) ? (hit?.models as unknown[]) : [];
  const baseUrl = String(hit?.baseUrl ?? cfg.model?.apiEndpoint ?? "");
  const model = String(resolvedModel ?? models[0] ?? cfg.model?.model ?? "");
  return { baseUrl, model };
}
