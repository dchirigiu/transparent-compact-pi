export interface LookupModelRef {
  provider: string;
  id: string;
}

export interface LookupModel extends LookupModelRef {}

export class LookupSubagentError extends Error {
  readonly subagentError = true;
  constructor(message: string) {
    super(message);
    this.name = "LookupSubagentError";
  }
}

export function parseModelRef(value: string | undefined): LookupModelRef | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) return undefined;
  return { provider: text.slice(0, slash), id: text.slice(slash + 1) };
}

/** Primary model first, then the configured fallback. Empty primary means the
 * session model, matching the original single-model behavior. If neither
 * configured model resolves, the session model remains the last resort. */
export function resolveLookupModels<M extends LookupModel>(opts: {
  lookupModel: string;
  lookupFallbackModel: string;
  sessionModel: M | undefined;
  find: (provider: string, id: string) => M | undefined;
}): M[] {
  const candidates: M[] = [];
  const seen = new Set<string>();
  const add = (model: M | undefined) => {
    if (!model) return;
    const key = `${model.provider}/${model.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(model);
  };
  const lookup = (value: string) => {
    const ref = parseModelRef(value);
    return ref ? opts.find(ref.provider, ref.id) : undefined;
  };

  if (opts.lookupModel.trim()) add(lookup(opts.lookupModel));
  else add(opts.sessionModel);
  add(lookup(opts.lookupFallbackModel));
  if (!candidates.length) add(opts.sessionModel);
  return candidates;
}

export interface LookupFailure<M extends LookupModel> {
  model: M;
  message: string;
  subagentError: boolean;
}

export type LookupRun<M extends LookupModel> =
  | { ok: true; answer: string; model: M }
  | { ok: false; aborted: boolean; failures: LookupFailure<M>[] };

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  return name === "AbortError" || code === "ABORT_ERR";
}

/** Try each candidate once, stopping at the first usable answer. */
export async function runLookupWithFallback<M extends LookupModel>(opts: {
  candidates: readonly M[];
  signal?: AbortSignal;
  attempt: (model: M) => Promise<string>;
}): Promise<LookupRun<M>> {
  const failures: LookupFailure<M>[] = [];
  for (const model of opts.candidates) {
    if (opts.signal?.aborted) return { ok: false, aborted: true, failures };
    try {
      const answer = await opts.attempt(model);
      if (answer === "(lookup subagent aborted)") return { ok: false, aborted: true, failures };
      return { ok: true, answer, model };
    } catch (error) {
      if (opts.signal?.aborted || isAbortError(error)) return { ok: false, aborted: true, failures };
      failures.push({
        model,
        message: error instanceof Error ? error.message : String(error),
        subagentError: error instanceof LookupSubagentError,
      });
    }
  }
  return { ok: false, aborted: false, failures };
}
