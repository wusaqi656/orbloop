// =============================================================================
// Error translation (1.25.9): every upstream failure is explained as
//   what you see (one unlabeled line) → 原因 (why) → 下一步 (a command)
// and the ORIGINAL error text is kept on an indented line.
//
// Reverse-verification contract: the raw message assertion (`原文`) and the
// "one block per failure streak" assertion both fail if the translation is
// removed or the old single-line `⟳ <raw>` output comes back.
// =============================================================================

import { test } from "node:test";
import assert from "node:assert/strict";

import { explainModelError, modelEndpointContext, oneLineRaw } from "../src/llm/error-guidance.js";
import { recoverFromModelError } from "../src/runtime/model-recovery.js";
import { displayWidth } from "../src/util/text-width.js";

const MAX_COLUMNS = 80;
const CTX = { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" };

function httpError(status: number, message: string, headers?: Record<string, string>): Error {
  return Object.assign(new Error(message), headers ? { status, headers } : { status });
}

function netError(message: string, code: string): Error {
  return Object.assign(new Error("fetch failed"), { cause: Object.assign(new Error(message), { code }) });
}

/** Every block: what you see → cause → next step → command → raw original. */
function assertStructure(lines: string[], label: string): void {
  assert.ok(lines.length >= 5, `${label}: needs phenomenon/cause/next/command/raw`);
  assert.match(lines[1], /^  · 原因：/, `${label}: second line states the cause`);
  assert.equal(lines[0].startsWith("  · "), false, `${label}: the first line is not a labelled field`);
  assert.doesNotMatch(lines[0], /现象：/, `${label}: the first line says it plainly, no label`);
  assert.ok(lines.some((l) => l.startsWith("  · 下一步：")), `${label}: a next step is given`);
  assert.ok(lines.some((l) => /^  → \S/.test(l)), `${label}: a copy-pasteable command is given`);
  const raw = lines[lines.length - 1];
  assert.match(raw, /^ {4}\S/, `${label}: the raw error stays on an indented line`);
  assert.deepEqual(
    lines.filter((l) => displayWidth(l) > MAX_COLUMNS),
    [],
    `${label}: every line must be ≤ ${MAX_COLUMNS} columns`,
  );
}

/** The single `下一步` line of a block. */
function stepOf(lines: string[]): string {
  const steps = lines.filter((l) => l.startsWith("  · 下一步："));
  assert.equal(steps.length, 1, `exactly one next step, got ${steps.length}`);
  return steps[0];
}

test("402 insufficient balance: translated, marked fatal, raw text preserved", () => {
  const raw = "402 Insufficient Balance";
  const g = explainModelError(httpError(402, raw), CTX);
  assert.equal(g.kind, "balance");
  assert.equal(g.fatal, true, "402 is still not retried");
  assertStructure(g.lines, "402");
  assert.match(g.lines.join("\n"), /余额不足/);
  assert.equal(g.lines[g.lines.length - 1].trim(), raw, "the provider's own message is not swallowed");
});

test("404 model-not-found names the configured base URL and model", () => {
  const g = explainModelError(httpError(404, "model not found"), CTX);
  assert.equal(g.kind, "model-not-found");
  assertStructure(g.lines, "404");
  const text = g.lines.join("\n");
  assert.ok(text.includes(CTX.baseUrl), `must print the base URL, got:\n${text}`);
  assert.ok(text.includes(CTX.model), `must print the model name, got:\n${text}`);
  assert.match(text, /base URL/, "the term is explained where it is used");
});

test("429 rate limit copies the provider's retry-after seconds into cause AND step", () => {
  const g = explainModelError(httpError(429, "rate limit", { "retry-after": "12" }), CTX);
  assert.equal(g.kind, "rate-limited");
  assert.equal(g.retryAfterSeconds, 12);
  assertStructure(g.lines, "429");
  assert.match(g.lines[1], /12 秒/, "the provider's number is quoted verbatim");
  // Three-part structure: the wait AND what to do after it.
  const step = stepOf(g.lines);
  assert.match(step, /12 秒/, "the step says how long to wait");
  assert.match(step, /再运行/, "the step says what to do once the wait is over");
  // Without a retry-after header the same three parts still exist.
  const noHeader = explainModelError(httpError(429, "rate limit"), CTX);
  assertStructure(noHeader.lines, "429 without retry-after");
  assert.match(stepOf(noHeader.lines), /等几十秒再运行/);
});

test("DNS failure, connection refused and timeout are three distinct explanations", () => {
  const dns = explainModelError(netError("getaddrinfo ENOTFOUND api.example.com", "ENOTFOUND"), CTX);
  const refused = explainModelError(netError("connect ECONNREFUSED 127.0.0.1:8080", "ECONNREFUSED"), CTX);
  const timeout = explainModelError(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }), CTX);

  assert.equal(dns.kind, "dns");
  assert.equal(refused.kind, "refused");
  assert.equal(timeout.kind, "timeout");
  const phenomena = [dns, refused, timeout].map((g) => g.lines[0]);
  assert.equal(new Set(phenomena).size, 3, "the three causes must not share one sentence");
  assert.match(dns.lines[0], /域名解析/);
  assert.match(refused.lines[0], /连接被拒绝/);
  assert.match(timeout.lines[0], /超时/);
  // Different causes need different actions, not one shared "check your config".
  const actions = [dns, refused, timeout].map((g) => stepOf(g.lines));
  assert.equal(new Set(actions).size, 3, "each network failure gets its own next step");
  // DNS: check the network first; proxy is called out separately.
  assert.match(actions[0], /上网/);
  assert.ok(dns.lines.includes("  · 如果用了代理：先关掉再试一次"), "the proxy case keeps the user's 如果…：… form");
  // Refused: address/port, then the network-policy case — no "the port is shut".
  assert.match(actions[1], /地址和端口/);
  assert.doesNotMatch(refused.lines.join("\n"), /端口没开/, "a refusal is not proof that the port is closed");
  assert.ok(
    refused.lines.includes("  · 如果地址和端口都对：那么换手机热点，或先关掉代理再试一次"),
    "the network-policy case keeps the user's 如果…：那么… form",
  );
  for (const g of [dns, refused, timeout]) assertStructure(g.lines, g.kind);
});

test("a non-JSON reply points at the OpenAI-compatible endpoint", () => {
  const g = explainModelError(new SyntaxError("Unexpected token '<', \"<!doctype\" is not valid JSON"), CTX);
  assert.equal(g.kind, "invalid-json");
  assertStructure(g.lines, "invalid-json");
  assert.match(g.lines.join("\n"), /OpenAI 兼容/);
  assert.match(g.lines.join("\n"), /\/v1/);
});

test("auth failure and unknown errors keep the same structure", () => {
  const auth = explainModelError(httpError(401, "invalid api key"), CTX);
  assert.equal(auth.kind, "auth");
  assert.equal(auth.fatal, true);
  assertStructure(auth.lines, "401");
  const unknown = explainModelError(new Error("boom"));
  assert.equal(unknown.kind, "unknown");
  assertStructure(unknown.lines, "unknown");
  assert.equal(unknown.lines[unknown.lines.length - 1].trim(), "boom");
});

test("very long raw errors are cut on display width, never on code units", () => {
  const g = explainModelError(new Error("错".repeat(200)), CTX);
  const raw = g.lines[g.lines.length - 1];
  assert.ok(displayWidth(raw) <= MAX_COLUMNS, `raw line must fit: ${displayWidth(raw)}`);
  assert.ok(raw.endsWith("…"), "truncation is visible");
  assert.equal(oneLineRaw(new Error("a\nb\tc")), "a b c", "multi-line raw errors collapse to one line");
});

test("modelEndpointContext reads the provider entry, else the legacy model config", () => {
  const fromProviders = modelEndpointContext(
    { providers: [{ name: "deepseek", baseUrl: "https://api.deepseek.com", models: ["deepseek-chat"] }], model: { apiEndpoint: "https://legacy", model: "legacy-model" } },
    "deepseek",
    undefined,
  );
  assert.deepEqual(fromProviders, { baseUrl: "https://api.deepseek.com", model: "deepseek-chat" });
  const legacy = modelEndpointContext({ providers: [], model: { apiEndpoint: "https://legacy", model: "legacy-model" } }, undefined, "resolved");
  assert.deepEqual(legacy, { baseUrl: "https://legacy", model: "resolved" });
});

// ---- integration with the recovery loop -------------------------------------

function recoveryHarness(error: unknown) {
  const logs: string[] = [];
  const chats: string[] = [];
  const sleeps: number[] = [];
  const input: any = {
    error,
    recoveryAttempts: 0,
    failedStrategies: [] as string[],
    turnCheckpoint: [] as any[],
    messages: [] as any[],
    colors: { r: "", y: "", g: "", D: "" },
    log: (l: string) => logs.push(l),
    logEvent: () => {},
    errToChat: (t: string) => chats.push(t),
    telemetry: { recordError: () => {} },
    memoryStorage: null,
    sessionId: "sess-1",
    modelContext: CTX,
    pushRecoveryMessage: () => {},
    sleep: async (ms: number) => { sleeps.push(ms); },
  };
  return { input, logs, chats, sleeps };
}

test("recovery prints the translated block once and keeps the raw error", async () => {
  const { input, logs, chats } = recoveryHarness(httpError(402, "402 Insufficient Balance"));
  const r = await recoverFromModelError(input);
  assert.equal(r.action, "break", "402 is not retried");
  const text = logs.join("\n");
  assert.match(text, /  ✕ 余额不足/, "the failure is explained, not just echoed");
  assert.match(text, /402 Insufficient Balance/, "the raw error stays for debugging");
  assert.ok(chats[0].includes("余额不足"), chats[0]);
});

test("a retried failure is explained once, then only progress lines", async () => {
  const { input, logs, sleeps } = recoveryHarness(httpError(503, "upstream unavailable"));
  const first = await recoverFromModelError(input);
  assert.equal(first.action, "continue");
  input.recoveryAttempts = first.recoveryAttempts;
  await recoverFromModelError(input);
  input.recoveryAttempts = 2;
  await recoverFromModelError(input);

  const phenomena = logs.filter((l) => l.startsWith("  ✕ "));
  assert.equal(phenomena.length, 1, `the same hint must not be repeated (got ${phenomena.length})`);
  assert.equal(sleeps.length, 3, "backoff still runs 1s → 2s → 4s");
  const rawLines = logs.filter((l) => l.startsWith("    upstream unavailable"));
  assert.equal(rawLines.length, 1, "the raw error is printed with the block, not on every retry");
});
