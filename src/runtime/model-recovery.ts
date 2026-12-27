import { reportError } from "../util/error-report.js";

// Model-call error recovery extracted from queryLoop (Phase 7).
// Classifies provider errors, decides fatal vs recoverable, performs context
// rollback / exponential backoff / strategy-switch messages and persists the
// final failure memory. Callers pass all UI/logging/persistence side effects.
//
// User-facing copy comes from ONE place — src/llm/error-guidance.ts — so the
// CLI, the desktop chat bubble and the retry progress line can never describe
// the same failure in two different ways.
import { classifyError } from "../llm/retry.js";
import { explainModelError, type ModelErrorContext } from "../llm/error-guidance.js";
import { slicePairSafe } from "../llm/sanitize.js";

export interface ModelRecoveryInput {
  error: any;
  recoveryAttempts: number;
  /** Failure memory for this turn; mutated with the root cause. */
  failedStrategies: string[];
  /** Pre-step message snapshot used for context-overflow rollback. */
  turnCheckpoint: any[];
  messages: any[];
  colors: { r: string; y: string; g?: string; D?: string };
  log: (line: string) => void;
  logEvent: (type: string, payload: any) => void;
  errToChat: (text: string) => void;
  telemetry: { recordError: (rootCause: string) => void };
  memoryStorage?: { write: (entry: any) => any; flushToDisk?: () => void } | null;
  sessionId: string;
  /** Push a [RECOVERY] user message (strips dangling tool_calls first, same as repl). */
  pushRecoveryMessage: (content: string) => void;
  /** Endpoint/model actually used, so a 404 hint can name what to change. */
  modelContext?: ModelErrorContext;
  /** Test seam for backoff. */
  sleep?: (ms: number) => Promise<void>;
}

export interface ModelRecoveryResult {
  action: "continue" | "break";
  recoveryAttempts: number;
  delayMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function recoverFromModelError(input: ModelRecoveryInput): Promise<ModelRecoveryResult> {
  const { error: e, messages, colors: A, log: ln } = input;
  let recoveryAttempts = input.recoveryAttempts;
  const cls = classifyError(e);
  const errMsg = cls.message || e?.message || String(e);
  const guidance = explainModelError(e, input.modelContext);
  // The full explanation block (what you see / 原因 / 下一步) is printed once per
  // failure streak: repeating it on every backoff attempt is noise, and the same
  // sentence twice is a bug.
  // Fatal kinds always get the block — they end the turn immediately, so there
  // is nothing to repeat.
  if (recoveryAttempts === 0 || guidance.fatal) {
    for (const line of guidance.lines) ln(line);
  } else {
    ln(`  ${A.y}⟳ ${guidance.title}（第 ${recoveryAttempts + 1} 次）${A.r}`);
  }
  input.logEvent("SYSTEM_ERROR", { code: cls.kind, message: errMsg.slice(0, 200), recoverable: cls.retryable });

  // ---- Error root cause analysis (via classifyError) ----
  const isCtx = cls.kind === "context" || errMsg.toLowerCase().includes("context") || errMsg.includes("413");
  const isAuth = cls.kind === "auth";
  const isBalance = cls.kind === "balance";
  const isTransient = cls.kind === "transient";
  const rootCause = isCtx ? "Context overflow" : isAuth ? "Authentication failed" : isBalance ? "Insufficient balance" : isTransient ? "Transient provider error" : "Message format error";
  input.failedStrategies.push(rootCause.slice(0, 60));

  // Auth failure → fatal, tell the user how to fix it.
  if (isAuth) {
    input.errToChat(guidance.chatText);
    return { action: "break", recoveryAttempts };
  }

  // Balance exhausted → fatal (no retry; money won't reappear during backoff).
  if (isBalance) {
    input.errToChat(guidance.chatText);
    return { action: "break", recoveryAttempts };
  }

  // ---- Recovery: analyze + switch strategy + rollback ----
  if (recoveryAttempts < 3) {
    recoveryAttempts++;
    // Context overflow → rollback + compress.
    if (isCtx) {
      input.logEvent("LLM_INVALID_REQUEST", { kind: "context", statusCode: cls.statusCode, message: errMsg.slice(0, 200), retryable: false });
      ln(`  ${A.y}⟳ 上下文超出上限 — 回滚并压缩后重试...${A.r}`);
      if (input.turnCheckpoint.length > 0) {
        messages.length = 0;
        messages.push(...input.turnCheckpoint.slice(-20));
        for (const m of messages) {
          if (m.role === "tool" && m.content?.length > 500) m.content = slicePairSafe(m.content, 0, 250) + "...";
        }
      }
      return { action: "continue", recoveryAttempts, delayMs: 0 };
    }
    // Transient (5xx/429/network) → exponential backoff 1s → 2s → 4s.
    if (isTransient) {
      const delay = 1000 * Math.pow(2, recoveryAttempts - 1);
      ln(`  ${A.y}⟳ ${(delay / 1000).toFixed(1)} 秒后自动重试（第 ${recoveryAttempts}/3 次）${A.r}`);
      await (input.sleep ?? defaultSleep)(delay);
      return { action: "continue", recoveryAttempts, delayMs: delay };
    }
    // Content/format errors → inject analysis prompt to force strategy switch.
    input.logEvent("LLM_INVALID_REQUEST", { kind: cls.kind, statusCode: cls.statusCode, message: errMsg.slice(0, 200), retryable: cls.retryable });
    ln(`  ${A.y}⟳ 换个做法重试（第 ${recoveryAttempts}/3 次）${A.r}`);
    input.pushRecoveryMessage(`[RECOVERY] Error: ${rootCause}. Failed strategies so far: ${input.failedStrategies.join(" | ")}. Analyze the root cause and use a DIFFERENT approach.`);
    return { action: "continue", recoveryAttempts, delayMs: 0 };
  }

  // Max recoveries → persist failure memory.
  ln(`  ${A.r}✕ 已经重试 ${recoveryAttempts} 次仍然失败${A.r}`);
  input.telemetry.recordError(rootCause);
  input.errToChat(`模型调用失败、重试后仍无效：${rootCause}（${errMsg.slice(0,160)}）。`);
  try {
    input.memoryStorage?.write({ fact: `Avoid: ${rootCause}`, category: "correction", scope: `project:${input.sessionId}`, source: { agentId: "coordinator", sessionId: input.sessionId }, confidence: "auto_high" } as any);
    input.memoryStorage?.flushToDisk?.();
  } catch  (__orbloopErr) { reportError("runtime.model-recovery", __orbloopErr);  /* memory persistence must not mask the original failure */ }
  return { action: "break", recoveryAttempts };
}
