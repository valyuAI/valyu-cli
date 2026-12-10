import { Command } from '@commander-js/extra-typings';
import pc from 'picocolors';
import type {
  GlobalOpts,
  Monitor,
  MonitorAlert,
  MonitorClinicalTrial,
  MonitorCreatePayload,
  MonitorDeepResearchPayload,
  MonitorDigest,
  MonitorDigestPayload,
  MonitorFeedback,
  MonitorPatent,
  MonitorUpdatePayload,
} from '../../lib/client.js';
import { requireApiKey, ValyuClient } from '../../lib/client.js';
import type { ErrorDetail } from '../../lib/output.js';
import { outputError, outputResult } from '../../lib/output.js';
import { createSpinner } from '../../lib/spinner.js';

// Shown in --help only. The server validates sources, so ids it offers later
// (and legacy ids it still accepts) pass straight through.
const EXAMPLE_SOURCES =
  'arxiv, pubmed, biorxiv, medrxiv, chemrxiv, clinicaltrials, patents_us, patents_eu';
const SOURCES_HELP = `Comma-separated sources to pin, e.g. ${EXAMPLE_SOURCES}. Omit to watch every offered source; each watched source is billed daily while the monitor is active`;

const DR_MODES = ['instant', 'fast', 'standard', 'heavy', 'max'] as const;
const DIGEST_EVERY = ['day', 'week', 'month'] as const;
const ALERT_STATUSES = [
  'alert_only',
  'scheduled',
  'starting',
  'started',
  'failed',
  'skipped',
] as const;

function parseSources(raw: string): string[] {
  const list = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) {
    throw new Error('--sources must contain at least one source.');
  }
  return [...new Set(list)];
}

function parseDigestDays(raw: string): number[] {
  const parts = raw.split(',').map((s) => s.trim());
  const days = parts.map(Number);
  if (!parts.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 28)) {
    throw new Error(
      '--digest-days must be comma-separated integers: 1 (Mon) to 7 (Sun) for a weekly digest, 1 to 28 for a monthly one.',
    );
  }
  return days;
}

interface DigestOpts {
  /** A cadence on create and update; false from --no-digest (update only). */
  digest?: string | boolean;
  digestAt?: string;
  digestTimezone?: string;
  digestDays?: string;
}

/**
 * The `digest` to send: an object batches matches into one delivery per run,
 * `null` (--no-digest) delivers each match as it happens, undefined changes
 * nothing. Any schedule flag implies a digest, so `--digest-at 18:00` alone is
 * a daily digest at 18:00; on `update` the keys merge into the stored schedule
 * (and turn a digest on if the monitor had none).
 */
export function buildDigest(opts: DigestOpts): MonitorDigestPayload | null | undefined {
  const scheduled =
    opts.digestAt !== undefined ||
    opts.digestTimezone !== undefined ||
    opts.digestDays !== undefined;
  if (opts.digest === false) {
    if (scheduled) {
      throw new Error(
        '--no-digest turns the digest off; drop --digest-at, --digest-timezone and --digest-days.',
      );
    }
    return null;
  }
  if (opts.digest === undefined && !scheduled) return undefined;

  const digest: MonitorDigestPayload = {};
  if (typeof opts.digest === 'string') {
    if (!(DIGEST_EVERY as readonly string[]).includes(opts.digest)) {
      throw new Error(`Invalid --digest '${opts.digest}'. Valid: ${DIGEST_EVERY.join(', ')}`);
    }
    digest.every = opts.digest as (typeof DIGEST_EVERY)[number];
  }
  if (opts.digestAt !== undefined) digest.at = opts.digestAt;
  if (opts.digestTimezone !== undefined) digest.timezone = opts.digestTimezone;
  if (opts.digestDays !== undefined) {
    if (digest.every === 'day') {
      throw new Error(
        '--digest-days is for --digest week or month; a daily digest runs every day.',
      );
    }
    digest.days = parseDigestDays(opts.digestDays);
  }
  return digest;
}

interface DeepResearchOpts {
  /** True from --deep-research; false from --no-deep-research (update only). */
  deepResearch?: boolean;
  mode?: string;
  researchQuery?: string;
  researchSettings?: string;
}

/**
 * The `deep_research` to send: an object turns paid DeepResearch on, `null`
 * (--no-deep-research) turns it off, undefined changes nothing.
 *
 * Any `deep_research` object turns research on, so the research options
 * (--mode, --research-query, --research-settings) need --deep-research on
 * `create` and `update` alike: a typo'd `update --mode fast` must not start
 * paid research on an alert-only monitor. On a monitor with research already
 * on, `--deep-research --mode fast` changes only the mode (keys merge).
 */
export function buildDeepResearch(
  opts: DeepResearchOpts,
): MonitorDeepResearchPayload | null | undefined {
  const options = [
    opts.mode !== undefined && '--mode',
    opts.researchQuery !== undefined && '--research-query',
    opts.researchSettings !== undefined && '--research-settings',
  ].filter((o): o is string => Boolean(o));
  if (opts.deepResearch === false) {
    if (options.length) {
      throw new Error(`--no-deep-research turns research off; drop ${options.join(', ')}.`);
    }
    return null;
  }
  if (!opts.deepResearch) {
    if (options.length) {
      throw new Error(
        `${options.join(', ')} only apply with research on: add --deep-research (paid DeepResearch, billed per task).`,
      );
    }
    return undefined;
  }

  const dr: MonitorDeepResearchPayload = {};
  if (opts.mode !== undefined) {
    if (!(DR_MODES as readonly string[]).includes(opts.mode)) {
      throw new Error(`Invalid --mode '${opts.mode}'. Valid: ${DR_MODES.join(', ')}`);
    }
    dr.mode = opts.mode as (typeof DR_MODES)[number];
  }
  if (opts.researchQuery !== undefined) dr.query = opts.researchQuery;
  if (opts.researchSettings !== undefined) {
    try {
      const parsed = JSON.parse(opts.researchSettings) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('must be a JSON object');
      }
      dr.settings = parsed as Record<string, unknown>;
    } catch (err) {
      throw new Error(
        `Invalid --research-settings JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      );
    }
  }
  return dr;
}

function printOutput<T>(data: T, globalOpts: GlobalOpts, render: (d: T) => string): void {
  if (globalOpts.json || !process.stdout.isTTY) {
    outputResult(data, { json: true });
    return;
  }
  console.log(render(data));
}

function parseExtractSchema(raw: string): { schema: Record<string, unknown> } {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('must be a JSON object');
    }
    return { schema: parsed as Record<string, unknown> };
  } catch (err) {
    throw new Error(
      `Invalid --extract-schema JSON: ${err instanceof Error ? err.message : 'parse error'}`,
    );
  }
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const CADENCE = { day: 'daily', week: 'weekly', month: 'monthly' } as const;

/** "each match as it happens", or e.g. "weekly digest on Mon, Thu at 09:00 Europe/London". */
export function describeDelivery(digest: MonitorDigest | null | undefined): string {
  if (!digest) return 'each match as it happens';
  const days = digest.days?.length
    ? digest.every === 'week'
      ? ` on ${digest.days.map((d) => WEEKDAYS[d - 1] ?? String(d)).join(', ')}`
      : ` on day ${digest.days.join(', ')}`
    : '';
  const next = digest.next_run_at ? ` (next ${digest.next_run_at})` : '';
  const cadence = CADENCE[digest.every] ?? digest.every;
  return `${cadence} digest${days} at ${digest.at} ${digest.timezone}${next}`;
}

const PAUSED_REASONS: Record<string, string> = {
  spend_cap_reached: "spend cap reached (the creating key's cap cannot pay today's charge)",
  insufficient_credits:
    "insufficient credits (the organisation's balance cannot pay today's charge)",
  subscription_required:
    'needs a subscription plan (choose a plan, then `valyu monitor resume <id>`)',
};

/** Why a paused monitor is paused; an unknown future reason is shown as sent. */
export function describePause(m: Pick<Monitor, 'active' | 'paused_reason'>): string | null {
  if (m.active) return null;
  if (!m.paused_reason) return 'by you';
  return PAUSED_REASONS[m.paused_reason] ?? m.paused_reason.replace(/_/g, ' ');
}

// What to run when a create or resume is refused because today's charge cannot
// be paid. The API's own hint is kept; this adds the CLI command for the fix.
const PAYMENT_ADVICE: Record<string, string> = {
  spend_cap_reached:
    "This API key's spend cap cannot cover the monitor's charge for today. Raise the key's cap at https://platform.valyu.ai/user/account/apikeys (see its spend with `valyu account keys`), or use a key with room left, then retry.",
  insufficient_credits:
    "Your organisation's credit balance cannot cover the monitor's charge for today. Top up with `valyu account topup <usd>` (check with `valyu account balance`), then retry.",
};

/** Add the CLI fix for a 402 `spend_cap_reached` / `insufficient_credits` to the error's hint. */
export function withPaymentAdvice(error: ErrorDetail): ErrorDetail {
  const advice = error.code ? PAYMENT_ADVICE[error.code] : undefined;
  if (!advice) return error;
  return { ...error, hint: error.hint ? `${error.hint} ${advice}` : advice };
}

function formatMonitor(m: Monitor): string {
  const pause = describePause(m);
  const status = m.active ? pc.green('active') : pc.yellow('paused');
  const lines = [
    `${pc.bold(m.name || '(unnamed)')}  ${pc.dim(m.id)}  [${status}]`,
    ...(pause ? [`  ${pc.dim('Paused:')}        ${pause}`] : []),
    `  ${pc.dim('Query:')}         ${m.query}`,
    `  ${pc.dim('Sources:')}       ${m.sources?.length ? m.sources.join(', ') : 'all offered'}`,
    ...(m.pricing
      ? [`  ${pc.dim('Daily cost:')}    ${m.pricing.daily_credits} credits while active`]
      : []),
    `  ${pc.dim('Delivery:')}      ${describeDelivery(m.digest)}`,
    `  ${pc.dim('DeepResearch:')}  ${m.deep_research ? m.deep_research.mode : 'off'}`,
  ];
  if (m.deep_research?.query) {
    lines.push(`  ${pc.dim('Research brief:')} ${m.deep_research.query}`);
  }
  if (m.extract) {
    lines.push(`  ${pc.dim('JSON output:')}   ${JSON.stringify(m.extract.schema)}`);
  }
  if (m.webhook_url) lines.push(`  ${pc.dim('Webhook:')}       ${m.webhook_url}`);
  if (m.pause_at) lines.push(`  ${pc.dim('Auto-pause:')}    ${m.pause_at}`);
  if (m.email_alerts !== undefined) {
    const recips = m.email_recipients?.length ? m.email_recipients.join(', ') : 'owner';
    lines.push(`  ${pc.dim('Email alerts:')}  ${m.email_alerts ? `on (${recips})` : 'off'}`);
  }
  if (m.webhook_secret) {
    lines.push(`  ${pc.yellow('Webhook secret (shown once):')} ${m.webhook_secret}`);
  }
  lines.push(`  ${pc.dim(`Created ${m.created_at} · Updated ${m.updated_at}`)}`);
  return lines.join('\n');
}

/** One line of a clinical trial alert's facts, and one per tracked change since its previous revision. */
function clinicalTrialLines(ct: MonitorClinicalTrial): string[] {
  const facts = [
    ct.nct_id,
    ct.is_new == null ? null : ct.is_new ? 'new registration' : 'update',
    ct.overall_status,
    ct.phases?.length ? ct.phases.join('/') : null,
    ct.enrollment != null ? `enrollment ${ct.enrollment}` : null,
    ct.has_results ? 'results posted' : null,
    ct.sponsor,
  ].filter(Boolean);
  const changes = (ct.changes ?? []).map(
    (c) => `${c.field}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`,
  );
  return [facts.join(' | '), ...changes];
}

/** One line of a patent alert's facts. */
function patentLine(p: MonitorPatent): string {
  return [
    p.patent_uid,
    p.kind_code,
    p.assignee,
    p.filing_date ? `filed ${p.filing_date}` : null,
    p.ipc ? `IPC ${p.ipc}` : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

function formatAlert(a: MonitorAlert): string {
  const lines = [
    `${pc.bold(a.item.title || '(untitled)')}  ${pc.dim(a.id)}`,
    `  ${pc.dim('Status:')} ${a.status}${a.status_reason ? ` (${a.status_reason})` : ''}  ${pc.dim('Score:')} ${a.score != null ? a.score.toFixed(2) : '-'}  ${pc.dim('Source:')} ${a.item.source || 'unknown'}`,
    `  ${pc.dim('Matched:')} ${a.matched_at}${a.deepresearch_id ? `  ${pc.dim('DeepResearch:')} ${pc.cyan(a.deepresearch_id)}` : ''}`,
  ];
  if (a.item.url) lines.push(`  ${pc.dim('URL:')} ${a.item.url}`);
  if (a.clinical_trial) {
    const [facts, ...changes] = clinicalTrialLines(a.clinical_trial);
    lines.push(`  ${pc.dim('Trial:')} ${facts}`);
    for (const change of changes) lines.push(`  ${pc.dim('Changed:')} ${change}`);
  }
  if (a.patent) lines.push(`  ${pc.dim('Patent:')} ${patentLine(a.patent)}`);
  if (a.extracted !== undefined && a.extracted !== null) {
    lines.push(`  ${pc.dim('Extracted:')} ${JSON.stringify(a.extracted)}`);
  }
  return lines.join('\n');
}

function formatFeedback(f: MonitorFeedback): string {
  const verdict = f.is_match ? pc.green('match') : pc.red('not a match');
  return `${pc.dim(f.alert_id)}  [${verdict}]  ${f.item_title || '(untitled)'}${f.feedback ? ` - ${f.feedback}` : ''}`;
}

// ─── create ───────────────────────────────────────────────────────────────

const createCmd = new Command('create')
  .description(
    "Create a standing monitor. Delivers each match as it happens, alert-only, by default; --digest batches matches on a schedule and --deep-research runs paid DeepResearch. Without --sources it watches (and bills daily for) every offered source. Works with any API key; its spend counts against the key's spend cap",
  )
  .argument('<query>', 'Standing query describing what to watch for (1-2,000 chars)')
  .option('--name <name>', 'Optional human-readable label (1-120 chars)')
  .option('--sources <sources>', SOURCES_HELP)
  .option('--paused', 'Create the monitor paused (active=false)')
  .option('--webhook-url <url>', 'HTTPS URL for signed webhook alerts')
  .option('--pause-at <iso>', 'ISO 8601 timestamp with timezone when monitor auto-pauses')
  .option(
    '--email-alerts',
    'Email every match as it happens (one digest email per run with --digest and no research)',
  )
  .option('--email-recipients <emails>', 'Comma-separated org member emails for alert emails')
  .option(
    '--digest <every>',
    `Batch matches into a digest every ${DIGEST_EVERY.join(', ')} instead of delivering each as it happens`,
  )
  .option('--digest-at <hour>', 'Digest hour, HH:00 24-hour (default 09:00; implies a digest)')
  .option(
    '--digest-timezone <iana>',
    'IANA timezone for the digest (default UTC; implies a digest)',
  )
  .option(
    '--digest-days <days>',
    'Comma-separated digest days: 1 (Mon) to 7 (Sun) weekly, 1 to 28 monthly (default 1)',
  )
  .option(
    '--deep-research',
    'Run paid DeepResearch (billed per task): one report per match, or one per digest run with --digest',
  )
  .option('--mode <mode>', `DeepResearch mode: ${DR_MODES.join(', ')} (needs --deep-research)`)
  .option(
    '--research-query <text>',
    'Custom DeepResearch brief, up to 10,000 chars (needs --deep-research)',
  )
  .option(
    '--research-settings <json>',
    'JSON object of extra DeepResearch task settings (needs --deep-research)',
  )
  .option(
    '--extract-schema <json>',
    'JSON Schema for structured JSON output per match (not with --digest or --deep-research)',
  )
  .action(async (query, opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    let payload: MonitorCreatePayload;
    try {
      payload = { query };
      if (opts.name !== undefined) payload.name = opts.name;
      if (opts.sources !== undefined) payload.sources = parseSources(opts.sources);
      if (opts.paused) payload.active = false;
      if (opts.webhookUrl !== undefined) payload.webhook_url = opts.webhookUrl;
      if (opts.pauseAt !== undefined) payload.pause_at = opts.pauseAt;
      if (opts.emailAlerts) payload.email_alerts = true;
      if (opts.emailRecipients !== undefined) {
        payload.email_recipients = opts.emailRecipients
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      const digest = buildDigest(opts);
      if (digest) payload.digest = digest;
      const dr = buildDeepResearch(opts);
      if (dr) payload.deep_research = dr;
      if (opts.extractSchema !== undefined) {
        payload.extract = parseExtractSchema(opts.extractSchema);
      }
    } catch (err) {
      outputError(
        { message: err instanceof Error ? err.message : String(err), code: 'invalid_option' },
        { json: globalOpts.json },
      );
      return;
    }

    const spinner = createSpinner('Creating monitor...', globalOpts.json || globalOpts.quiet);
    const client = new ValyuClient(key);
    const { data, error } = await client.createMonitor(payload);
    if (error || !data) {
      spinner.fail('Failed to create monitor');
      outputError(withPaymentAdvice(error ?? { message: 'Failed to create monitor' }), {
        json: globalOpts.json,
      });
      return;
    }
    spinner.stop('Monitor created');
    printOutput(data, globalOpts, formatMonitor);
  });

// ─── list ─────────────────────────────────────────────────────────────────

const listCmd = new Command('list')
  .description('List your organization monitors, newest first')
  .option('-n, --limit <number>', 'Max monitors to return (1-100, default 50)')
  .option('--offset <number>', 'Pagination offset (0-10,000, default 0)')
  .action(async (opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    const spinner = createSpinner('Loading monitors...', globalOpts.json || globalOpts.quiet);
    const client = new ValyuClient(key);
    const { data, error } = await client.listMonitors({
      limit: opts.limit ? Number(opts.limit) : undefined,
      offset: opts.offset ? Number(opts.offset) : undefined,
    });
    if (error || !data) {
      spinner.fail('Failed to list monitors');
      outputError(error ?? { message: 'Failed to list monitors' }, { json: globalOpts.json });
      return;
    }
    spinner.stop(`Loaded ${data.monitors.length} monitor(s)`);
    printOutput(data, globalOpts, (d) => {
      if (!d.monitors.length) return pc.dim('No monitors found.');
      const suffix = d.has_more ? `\n\n${pc.dim('More available: pass --offset.')}` : '';
      return d.monitors.map(formatMonitor).join('\n\n') + suffix;
    });
  });

// ─── get ──────────────────────────────────────────────────────────────────

const getCmd = new Command('get')
  .description('Get details for a single monitor')
  .argument('<id>', 'Monitor UUID')
  .action(async (id, _opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    const client = new ValyuClient(key);
    const { data, error } = await client.getMonitor(id);
    if (error || !data) {
      outputError(error ?? { message: 'Failed to get monitor' }, { json: globalOpts.json });
      return;
    }
    printOutput(data, globalOpts, formatMonitor);
  });

// ─── update ───────────────────────────────────────────────────────────────

const updateCmd = new Command('update')
  .description('Update a monitor (only provided flags change)')
  .argument('<id>', 'Monitor UUID')
  .option('--query <query>', 'Updated standing query')
  .option('--name <name>', 'Updated label')
  .option('--clear-name', 'Remove the monitor label')
  .option('--sources <sources>', SOURCES_HELP)
  .option(
    '--clear-sources',
    'Remove source pins (sources=null): watches, and bills daily for, every offered source',
  )
  .option('--webhook-url <url>', 'Updated HTTPS webhook URL')
  .option('--clear-webhook', 'Remove webhook URL and secret')
  .option('--pause-at <iso>', 'Updated auto-pause ISO 8601 timestamp')
  .option('--clear-pause-at', 'Remove scheduled auto-pause')
  .option(
    '--email-alerts',
    'Enable email alerts (one digest email per run for a digest with research off)',
  )
  .option('--no-email-alerts', 'Disable email alerts')
  .option('--email-recipients <emails>', 'Comma-separated org member emails')
  .option('--clear-email-recipients', 'Revert email alerts to monitor owner only')
  .option(
    '--digest <every>',
    `Batch matches into a digest every ${DIGEST_EVERY.join(', ')} (turns a digest on)`,
  )
  .option('--digest-at <hour>', 'Digest hour, HH:00 24-hour (turns a digest on)')
  .option('--digest-timezone <iana>', 'IANA timezone for the digest (turns a digest on)')
  .option('--digest-days <days>', 'Comma-separated digest days: 1-7 weekly, 1-28 monthly')
  .option('--no-digest', 'Turn the digest off: deliver each match as it happens')
  .option('--deep-research', 'Turn paid DeepResearch on, or change its options (billed per task)')
  .option('--no-deep-research', 'Turn DeepResearch off (alerts, emails and webhooks only)')
  .option('--mode <mode>', `DeepResearch mode: ${DR_MODES.join(', ')} (needs --deep-research)`)
  .option('--research-query <text>', 'Custom DeepResearch brief (needs --deep-research)')
  .option(
    '--research-settings <json>',
    'JSON object replacing DeepResearch settings whole (needs --deep-research)',
  )
  .option('--extract-schema <json>', 'Updated JSON Schema for structured JSON output per match')
  .option('--clear-extract', 'Remove JSON output extraction (sets extract=null)')
  .action(async (id, opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    let patch: MonitorUpdatePayload;
    try {
      patch = {};
      if (opts.query !== undefined) patch.query = opts.query;
      if (opts.clearName) patch.name = null;
      else if (opts.name !== undefined) patch.name = opts.name;
      if (opts.clearSources) patch.sources = null;
      else if (opts.sources !== undefined) patch.sources = parseSources(opts.sources);
      if (opts.clearWebhook) patch.webhook_url = null;
      else if (opts.webhookUrl !== undefined) patch.webhook_url = opts.webhookUrl;
      if (opts.clearPauseAt) patch.pause_at = null;
      else if (opts.pauseAt !== undefined) patch.pause_at = opts.pauseAt;
      if (opts.emailAlerts !== undefined) patch.email_alerts = opts.emailAlerts;
      if (opts.clearEmailRecipients) patch.email_recipients = null;
      else if (opts.emailRecipients !== undefined) {
        patch.email_recipients = opts.emailRecipients
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      const digest = buildDigest(opts);
      if (digest !== undefined) patch.digest = digest;
      const dr = buildDeepResearch(opts);
      if (dr !== undefined) patch.deep_research = dr;
      if (opts.clearExtract) patch.extract = null;
      else if (opts.extractSchema !== undefined) {
        patch.extract = parseExtractSchema(opts.extractSchema);
      }
      if (Object.keys(patch).length === 0) {
        throw new Error('Provide at least one flag to update.');
      }
    } catch (err) {
      outputError(
        { message: err instanceof Error ? err.message : String(err), code: 'invalid_option' },
        { json: globalOpts.json },
      );
      return;
    }

    const client = new ValyuClient(key);
    const { data, error } = await client.updateMonitor(id, patch);
    if (error || !data) {
      outputError(withPaymentAdvice(error ?? { message: 'Failed to update monitor' }), {
        json: globalOpts.json,
      });
      return;
    }
    printOutput(data, globalOpts, formatMonitor);
  });

// ─── pause / resume / delete ──────────────────────────────────────────────

const pauseCmd = new Command('pause')
  .description('Pause an active monitor')
  .argument('<id>', 'Monitor UUID')
  .action(async (id, _opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    const client = new ValyuClient(key);
    const { data, error } = await client.updateMonitor(id, { active: false });
    if (error || !data) {
      outputError(error ?? { message: 'Failed to pause monitor' }, { json: globalOpts.json });
      return;
    }
    printOutput(data, globalOpts, formatMonitor);
  });

const resumeCmd = new Command('resume')
  .description(
    "Resume a paused monitor. Refused (402) when the key's spend cap or the balance cannot pay today's charge",
  )
  .argument('<id>', 'Monitor UUID')
  .action(async (id, _opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    const client = new ValyuClient(key);
    const { data, error } = await client.updateMonitor(id, { active: true });
    if (error || !data) {
      outputError(withPaymentAdvice(error ?? { message: 'Failed to resume monitor' }), {
        json: globalOpts.json,
      });
      return;
    }
    printOutput(data, globalOpts, formatMonitor);
  });

const deleteCmd = new Command('delete')
  .description('Delete a monitor (existing alerts remain readable)')
  .argument('<id>', 'Monitor UUID')
  .action(async (id, _opts, cmd) => {
    const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
    const { key } = requireApiKey(globalOpts);
    const client = new ValyuClient(key);
    const { data, error } = await client.deleteMonitor(id);
    if (error || !data) {
      outputError(error ?? { message: 'Failed to delete monitor' }, { json: globalOpts.json });
      return;
    }
    printOutput(data, globalOpts, (d) =>
      d.deleted ? pc.green(`Deleted monitor ${d.id}`) : `Monitor ${d.id} was not deleted.`,
    );
  });

// ─── webhook subcommands ──────────────────────────────────────────────────

const webhookCmd = new Command('webhook')
  .description('Test or rotate a monitor webhook')
  .addCommand(
    new Command('test')
      .description('Send one signed monitor.test event to the monitor webhook')
      .argument('<id>', 'Monitor UUID')
      .action(async (id, _opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.testMonitorWebhook(id);
        if (error || !data) {
          outputError(error ?? { message: 'Failed to test webhook' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, (d) =>
          d.delivered
            ? pc.green(`Delivered (HTTP ${d.status_code ?? 200})`)
            : pc.red(
                `Delivery failed (HTTP ${d.status_code ?? 'unreachable'}): ${d.error ?? 'unknown error'}`,
              ),
        );
      }),
  )
  .addCommand(
    new Command('rotate')
      .description('Rotate the webhook signing secret (invalidates old secret immediately)')
      .argument('<id>', 'Monitor UUID')
      .action(async (id, _opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.rotateMonitorWebhookSecret(id);
        if (error || !data) {
          outputError(error ?? { message: 'Failed to rotate webhook secret' }, {
            json: globalOpts.json,
          });
          return;
        }
        printOutput(data, globalOpts, formatMonitor);
      }),
  );

// ─── alerts subcommands ───────────────────────────────────────────────────

const alertsCmd = new Command('alerts')
  .description('List or inspect matched monitor alerts')
  .addCommand(
    new Command('list')
      .description('List matched alerts, newest first')
      .option('--monitor-id <id>', 'Filter by monitor UUID')
      .option('--status <status>', `Filter by status (${ALERT_STATUSES.join(', ')})`)
      .option('--since <iso>', 'Inclusive ISO 8601 date/time lower bound')
      .option('--until <iso>', 'Exclusive ISO 8601 date/time upper bound')
      .option('-n, --limit <number>', 'Max alerts (1-100, default 50)')
      .option('--offset <number>', 'Pagination offset (0-100,000, default 0)')
      .action(async (opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        if (opts.status && !(ALERT_STATUSES as readonly string[]).includes(opts.status)) {
          outputError(
            {
              message: `Invalid --status '${opts.status}'. Valid: ${ALERT_STATUSES.join(', ')}`,
              code: 'invalid_option',
            },
            { json: globalOpts.json },
          );
          return;
        }
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.listMonitorAlerts({
          monitorId: opts.monitorId,
          status: opts.status,
          since: opts.since,
          until: opts.until,
          limit: opts.limit ? Number(opts.limit) : undefined,
          offset: opts.offset ? Number(opts.offset) : undefined,
        });
        if (error || !data) {
          outputError(error ?? { message: 'Failed to list alerts' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, (d) => {
          if (!d.alerts.length) return pc.dim('No alerts found.');
          return d.alerts.map(formatAlert).join('\n\n');
        });
      }),
  )
  .addCommand(
    new Command('get')
      .description('Read a single monitor alert')
      .argument('<alert-id>', 'Alert UUID')
      .action(async (alertId, _opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.getMonitorAlert(alertId);
        if (error || !data) {
          outputError(error ?? { message: 'Failed to get alert' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, formatAlert);
      }),
  );

// ─── feedback subcommands ─────────────────────────────────────────────────

const feedbackCmd = new Command('feedback')
  .description('Submit, inspect, delete, or list alert match feedback')
  .addCommand(
    new Command('submit')
      .description('Submit or replace feedback on an alert')
      .argument('<alert-id>', 'Alert UUID')
      .option('--match', 'Mark alert as a good match')
      .option('--no-match', 'Mark alert as a false positive')
      .option('--feedback <text>', 'Optional explanation (up to 1,000 chars)')
      .action(async (alertId, opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        if (opts.match === undefined) {
          outputError(
            { message: 'Specify either --match or --no-match.', code: 'invalid_option' },
            { json: globalOpts.json },
          );
          return;
        }
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.submitMonitorFeedback(alertId, {
          is_match: opts.match,
          ...(opts.feedback !== undefined ? { feedback: opts.feedback } : {}),
        });
        if (error || !data) {
          outputError(error ?? { message: 'Failed to submit feedback' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, formatFeedback);
      }),
  )
  .addCommand(
    new Command('get')
      .description('Read feedback recorded for an alert')
      .argument('<alert-id>', 'Alert UUID')
      .action(async (alertId, _opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.getMonitorFeedback(alertId);
        if (error || !data) {
          outputError(error ?? { message: 'Failed to get feedback' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, (d) =>
          d.feedback ? formatFeedback(d.feedback) : pc.dim('No feedback recorded.'),
        );
      }),
  )
  .addCommand(
    new Command('delete')
      .description('Delete feedback recorded for an alert')
      .argument('<alert-id>', 'Alert UUID')
      .action(async (alertId, _opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.deleteMonitorFeedback(alertId);
        if (error || !data) {
          outputError(error ?? { message: 'Failed to delete feedback' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, (d) =>
          d.deleted
            ? pc.green(`Removed feedback for ${d.alert_id}`)
            : pc.dim(`No feedback existed for ${d.alert_id}`),
        );
      }),
  )
  .addCommand(
    new Command('list')
      .description('List feedback entries for a monitor, newest first')
      .argument('<monitor-id>', 'Monitor UUID')
      .option('-n, --limit <number>', 'Max entries (1-1,000, default 100)')
      .action(async (monitorId, opts, cmd) => {
        const globalOpts = cmd.optsWithGlobals() as GlobalOpts;
        const { key } = requireApiKey(globalOpts);
        const client = new ValyuClient(key);
        const { data, error } = await client.listMonitorFeedback(
          monitorId,
          opts.limit ? Number(opts.limit) : undefined,
        );
        if (error || !data) {
          outputError(error ?? { message: 'Failed to list feedback' }, { json: globalOpts.json });
          return;
        }
        printOutput(data, globalOpts, (d) => {
          if (!d.feedback.length) return pc.dim('No feedback recorded.');
          return d.feedback.map(formatFeedback).join('\n');
        });
      }),
  );

export const monitorCommand = new Command('monitor')
  .alias('monitors')
  .description('Manage standing Monitors, alerts, webhooks, and match feedback')
  .addCommand(createCmd)
  .addCommand(listCmd)
  .addCommand(getCmd)
  .addCommand(updateCmd)
  .addCommand(pauseCmd)
  .addCommand(resumeCmd)
  .addCommand(deleteCmd)
  .addCommand(webhookCmd)
  .addCommand(alertsCmd)
  .addCommand(feedbackCmd);
