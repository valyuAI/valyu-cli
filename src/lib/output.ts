import pc from 'picocolors';

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export interface OutputOptions {
  json?: boolean;
  exitCode?: number;
}

function shouldOutputJson(json?: boolean): boolean {
  if (json) return true;
  if (!process.stdout.isTTY) return true;
  return false;
}

export function outputResult(data: unknown, opts: OutputOptions = {}): void {
  if (shouldOutputJson(opts.json)) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    if (typeof data === 'string') {
      console.log(data);
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
  }
  if (opts.exitCode !== undefined) {
    process.exit(opts.exitCode);
  }
}

/**
 * The messages in a response's `warnings` list. Items are `{type, message, detail?}`
 * objects; older responses send plain strings. Anything else is skipped.
 */
export function warningMessages(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  return warnings
    .map((w) => (typeof w === 'string' ? w : (w as { message?: unknown } | null)?.message))
    .filter((m): m is string => typeof m === 'string' && m.trim() !== '');
}

/** Print each warning on stderr, keeping stdout clean. */
export function printWarnings(warnings: unknown): void {
  for (const message of warningMessages(warnings)) {
    console.error(`${pc.yellow('Warning:')} ${message}`);
  }
}

export interface ErrorDetail {
  message: string;
  code?: string;
  /** Seconds to wait before retrying. Present only on a 429. */
  retryAfter?: number;
  /** The caller's current plan name. Present only on a 429. */
  plan?: string;
  /** Which bucket was limited and its sustained rate. Present only on a 429. */
  limit?: { endpoint?: string; requests_per_second?: number };
  /** Self-serve upgrade link. Present on a 429 for payg/tier_1/tier_2. */
  upgradeUrl?: string;
  /** Sales contact link. Present on a 429 for tier_3/enterprise/custom plans. */
  contactUrl?: string;
  /** Possible matches for an ambiguous edit focus (422 `focus.ambiguous`). */
  candidates?: unknown[];
  /** RFC 9457 `hint`: what to do next. */
  hint?: string;
  /** RFC 9457 `retryable`: whether the same request may succeed if retried. */
  retryable?: boolean;
  /** RFC 9457 `recovery`: machine-usable values (e.g. `monitor_id`, `upgrade_url`, `not_members`). */
  recovery?: Record<string, unknown>;
  /** RFC 9457 `field_errors`: the request fields that were rejected. */
  fieldErrors?: Array<Record<string, unknown>>;
  /** RFC 9457 `instance`: the request's transaction id, for support. */
  instance?: string;
}

const RECOVERY_LABELS: Record<string, string> = {
  monitor_id: 'Existing monitor',
  not_members: 'Not members',
  upgrade_url: 'Upgrade',
};

function displayValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(displayValue).join(', ');
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function printProblemDetails(error: ErrorDetail): void {
  if (error.hint) console.error(`  ${pc.dim('Hint:')} ${error.hint}`);
  for (const fe of error.fieldErrors ?? []) {
    const field = typeof fe.field === 'string' ? fe.field : 'request';
    console.error(`  ${pc.dim(`Field ${field}:`)} ${displayValue(fe.error ?? fe.message ?? '')}`);
  }
  for (const [key, value] of Object.entries(error.recovery ?? {})) {
    // The upgrade link is already printed from `upgradeUrl`.
    if (key === 'upgrade_url' && error.upgradeUrl === value) continue;
    console.error(`  ${pc.dim(`${RECOVERY_LABELS[key] ?? key}:`)} ${displayValue(value)}`);
  }
  if (error.retryable) console.error(`  ${pc.dim('Retryable:')} yes`);
  if (error.instance) console.error(`  ${pc.dim('Request ID:')} ${error.instance}`);
}

function printCandidates(candidates: unknown[] | undefined): void {
  if (!candidates?.length) return;
  console.error(`  ${pc.dim('Possible matches:')}`);
  for (const raw of candidates) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const where = typeof c.section === 'string' && c.section ? ` in "${c.section}"` : '';
    const range =
      typeof c.start_char === 'number' && typeof c.end_char === 'number'
        ? `chars ${c.start_char}-${c.end_char}`
        : 'match';
    const before = typeof c.prefix === 'string' ? c.prefix.slice(-40) : '';
    const after = typeof c.suffix === 'string' ? c.suffix.slice(0, 40) : '';
    const context =
      before || after ? `  ${pc.dim(`...${before}[...]${after}...`.replace(/\s+/g, ' '))}` : '';
    console.error(`    ${pc.dim('\u00b7')} ${range}${where}${context}`);
  }
  console.error(
    `  ${pc.dim('Pick one with --start-char and --end-char, or add --prefix / --suffix.')}`,
  );
}

export function outputError(error: ErrorDetail, opts: OutputOptions = {}): never {
  const exitCode = opts.exitCode ?? 1;
  if (shouldOutputJson(opts.json)) {
    console.error(
      JSON.stringify(
        {
          error: {
            message: error.message,
            code: error.code ?? 'unknown',
            ...(error.retryAfter !== undefined ? { retry_after: error.retryAfter } : {}),
            ...(error.plan !== undefined ? { plan: error.plan } : {}),
            ...(error.limit !== undefined ? { limit: error.limit } : {}),
            ...(error.upgradeUrl !== undefined ? { upgrade_url: error.upgradeUrl } : {}),
            ...(error.contactUrl !== undefined ? { contact_url: error.contactUrl } : {}),
            ...(error.candidates !== undefined ? { candidates: error.candidates } : {}),
            ...(error.hint !== undefined ? { hint: error.hint } : {}),
            ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
            ...(error.recovery !== undefined ? { recovery: error.recovery } : {}),
            ...(error.fieldErrors !== undefined ? { field_errors: error.fieldErrors } : {}),
            ...(error.instance !== undefined ? { instance: error.instance } : {}),
          },
        },
        null,
        2,
      ),
    );
  } else {
    console.error(`${pc.red('Error:')} ${error.message}`);
    if (error.upgradeUrl) {
      console.error(`  ${pc.dim('Upgrade:')} ${error.upgradeUrl}`);
    } else if (error.contactUrl) {
      console.error(`  ${pc.dim('Contact:')} ${error.contactUrl}`);
    }
    printCandidates(error.candidates);
    printProblemDetails(error);
  }
  process.exit(exitCode);
}
