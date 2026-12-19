import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monitorCommand } from '../commands/monitor/index.js';
import { ValyuClient } from '../lib/client.js';
import { outputError } from '../lib/output.js';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const MONITOR_ID = '8f3c2a10-5b1e-4c3a-9d2e-7a1b6c0d4e11';
const ALERT_ID = 'c41d9e02-7f6a-4b8e-a1d3-5e2f9c0b7a64';

const SAMPLE_MONITOR = {
  id: MONITOR_ID,
  name: 'CRISPR delivery',
  query: 'in vivo CRISPR base editing',
  sources: ['arxiv', 'pubmed', 'patents_us'],
  active: true,
  webhook_url: 'https://example.com/hooks/valyu',
  email_alerts: true,
  email_recipients: ['alice@example.com'],
  digest: null,
  deep_research: null,
  created_at: '2026-10-28T10:00:00Z',
  updated_at: '2026-10-28T10:00:00Z',
};

function makeResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    body: null,
    headers: { get: () => null },
  };
}

describe('ValyuClient monitor methods', () => {
  let client: ValyuClient;

  beforeEach(() => {
    client = new ValyuClient('val_test_key');
    mockFetch.mockReset();
  });

  it('creates, lists, gets, updates (with explicit null), tests/rotates webhook, and deletes', async () => {
    mockFetch
      .mockResolvedValueOnce(
        makeResponse({ ...SAMPLE_MONITOR, webhook_secret: 's'.repeat(64) }, 201),
      )
      .mockResolvedValueOnce(makeResponse({ monitors: [SAMPLE_MONITOR], has_more: false }))
      .mockResolvedValueOnce(makeResponse(SAMPLE_MONITOR))
      .mockResolvedValueOnce(makeResponse({ ...SAMPLE_MONITOR, email_recipients: null }))
      .mockResolvedValueOnce(
        makeResponse({ delivered: false, status_code: 500, error: 'http 500' }),
      )
      .mockResolvedValueOnce(makeResponse({ ...SAMPLE_MONITOR, webhook_secret: 'n'.repeat(64) }))
      .mockResolvedValueOnce(makeResponse({ id: MONITOR_ID, deleted: true }));

    const created = await client.createMonitor({
      query: 'in vivo CRISPR base editing',
      sources: ['arxiv', 'pubmed', 'patents_us'],
      email_alerts: true,
      email_recipients: ['alice@example.com'],
      extract: { schema: { type: 'object', properties: { method: { type: 'string' } } } },
      digest: null,
      deep_research: null,
    });
    expect(created.error).toBeNull();
    expect(created.data?.webhook_secret).toHaveLength(64);
    expect(mockFetch.mock.calls[0][0]).toContain('/monitor');

    const listed = await client.listMonitors({ limit: 20, offset: 0 });
    expect(listed.data?.monitors).toHaveLength(1);
    expect(mockFetch.mock.calls[1][0]).toContain('/monitor?limit=20&offset=0');

    const got = await client.getMonitor(MONITOR_ID);
    expect(got.data?.id).toBe(MONITOR_ID);

    const updated = await client.updateMonitor(MONITOR_ID, { email_recipients: null });
    expect(updated.data?.email_recipients).toBeNull();
    expect(mockFetch.mock.calls[3][1].method).toBe('PATCH');
    expect(JSON.parse(mockFetch.mock.calls[3][1].body)).toEqual({ email_recipients: null });

    const tested = await client.testMonitorWebhook(MONITOR_ID);
    expect(tested.data?.delivered).toBe(false);
    expect(tested.data?.status_code).toBe(500);

    const rotated = await client.rotateMonitorWebhookSecret(MONITOR_ID);
    expect(rotated.data?.webhook_secret).toBe('n'.repeat(64));

    const deleted = await client.deleteMonitor(MONITOR_ID);
    expect(deleted.data?.deleted).toBe(true);
    expect(mockFetch.mock.calls[6][1].method).toBe('DELETE');
  });

  it('lists and gets alerts, and submits/gets/lists/deletes feedback', async () => {
    const alert = {
      id: ALERT_ID,
      monitor_id: MONITOR_ID,
      monitor_name: 'CRISPR delivery',
      query: 'in vivo CRISPR base editing',
      item: {
        title: 'Paper',
        url: 'https://arxiv.org/abs/2610.31703',
        authors: [],
        published_at: null,
        doi: null,
        source: 'arxiv',
        categories: [],
        journal: null,
      },
      score: 0.95,
      status: 'started',
      status_reason: null,
      deepresearch_id: 'dr_1',
      matched_at: '2026-10-28T11:37:00Z',
      started_at: '2026-10-28T11:37:36Z',
    };
    const fb = {
      alert_id: ALERT_ID,
      item_title: 'Paper',
      is_match: true,
      feedback: 'Good match',
      created_at: '2026-10-28T12:00:00Z',
    };

    mockFetch
      .mockResolvedValueOnce(makeResponse({ alerts: [alert], has_more: false }))
      .mockResolvedValueOnce(makeResponse(alert))
      .mockResolvedValueOnce(makeResponse(fb))
      .mockResolvedValueOnce(makeResponse({ feedback: fb }))
      .mockResolvedValueOnce(makeResponse({ feedback: [fb], has_more: false }))
      .mockResolvedValueOnce(makeResponse({ alert_id: ALERT_ID, deleted: true }));

    const alerts = await client.listMonitorAlerts({
      monitorId: MONITOR_ID,
      status: 'started',
      since: '2026-10-01T00:00:00+00:00',
    });
    expect(alerts.data?.alerts).toHaveLength(1);
    expect(mockFetch.mock.calls[0][0]).toContain('since=2026-10-01T00%3A00%3A00%2B00%3A00');

    const one = await client.getMonitorAlert(ALERT_ID);
    expect(one.data?.deepresearch_id).toBe('dr_1');

    const submitted = await client.submitMonitorFeedback(ALERT_ID, {
      is_match: true,
      feedback: 'Good match',
    });
    expect(submitted.data?.is_match).toBe(true);

    const fetched = await client.getMonitorFeedback(ALERT_ID);
    expect(fetched.data?.feedback?.alert_id).toBe(ALERT_ID);

    const listed = await client.listMonitorFeedback(MONITOR_ID, 50);
    expect(listed.data?.feedback).toHaveLength(1);

    const deleted = await client.deleteMonitorFeedback(ALERT_ID);
    expect(deleted.data?.deleted).toBe(true);
  });
});

// The Monitor API's RFC 9457 envelope. `recovery` carries the value an agent
// needs to self-heal, so losing it anywhere between the HTTP body and stderr
// leaves the caller stuck.
const PROBLEMS = [
  {
    name: '402 spend_cap_reached surfaces the hint and code',
    status: 402,
    body: {
      type: 'https://docs.valyu.ai/errors/spend_cap_reached',
      title: 'Spend cap reached',
      status: 402,
      code: 'spend_cap_reached',
      detail: "This API key's spend cap cannot cover today's monitor charge.",
      hint: "Raise the key's spend cap, or use another key.",
      retryable: false,
      instance: 'tx_cap_1',
    },
    expectText: "Raise the key's spend cap",
    expectJson: (e: Record<string, unknown>) => expect(e.code).toBe('spend_cap_reached'),
  },
  {
    name: '403 subscription_required surfaces recovery.upgrade_url',
    status: 403,
    body: {
      code: 'subscription_required',
      detail: 'Monitor needs a subscription plan from 1 January 2027.',
      hint: 'Choose a plan to use monitors.',
      retryable: false,
      instance: 'tx_sub_1',
      recovery: { upgrade_url: 'https://platform.valyu.ai/user/account/billing?tab=plan' },
    },
    expectText: 'https://platform.valyu.ai/user/account/billing?tab=plan',
    expectJson: (e: Record<string, unknown>) => {
      expect(e.recovery).toEqual({
        upgrade_url: 'https://platform.valyu.ai/user/account/billing?tab=plan',
      });
      expect(e.upgrade_url).toBe('https://platform.valyu.ai/user/account/billing?tab=plan');
    },
  },
  {
    name: '409 monitor_exists surfaces recovery.monitor_id',
    status: 409,
    body: {
      code: 'monitor_exists',
      detail: 'You already have a monitor with this query and these settings.',
      hint: 'Change the existing monitor (PATCH /v1/monitor/{id}).',
      retryable: false,
      instance: 'tx_dup_1',
      recovery: { monitor_id: MONITOR_ID },
    },
    expectText: MONITOR_ID,
    expectJson: (e: Record<string, unknown>) =>
      expect(e.recovery).toEqual({ monitor_id: MONITOR_ID }),
  },
  {
    name: '422 email_recipient_not_member surfaces recovery.not_members',
    status: 422,
    body: {
      code: 'email_recipient_not_member',
      detail: 'Not a member of your organisation: bob@example.com.',
      hint: 'Invite them first, or remove the address.',
      retryable: false,
      instance: 'tx_members_1',
      field_errors: [{ field: 'email_recipients', error: 'not a member: bob@example.com' }],
      recovery: { not_members: ['bob@example.com'] },
    },
    expectText: 'bob@example.com',
    expectJson: (e: Record<string, unknown>) => {
      expect(e.recovery).toEqual({ not_members: ['bob@example.com'] });
      expect(e.field_errors).toEqual([
        { field: 'email_recipients', error: 'not a member: bob@example.com' },
      ]);
    },
  },
];

describe('Monitor API errors reach stderr with their RFC 9457 fields', () => {
  let stderr: string[];
  const originalIsTTY = process.stdout.isTTY;

  beforeEach(() => {
    mockFetch.mockReset();
    stderr = [];
    vi.spyOn(console, 'error').mockImplementation((msg: string) => {
      stderr.push(msg);
    });
    vi.spyOn(process, 'exit').mockImplementation((() => undefined as never) as typeof process.exit);
  });

  afterEach(() => {
    Object.defineProperty(process.stdout, 'isTTY', { value: originalIsTTY, configurable: true });
    vi.restoreAllMocks();
  });

  it.each(PROBLEMS)('$name (--json)', async ({ status, body, expectJson }) => {
    mockFetch.mockResolvedValueOnce(makeResponse(body, status));
    const { error } = await new ValyuClient('val_test_key').createMonitor({ query: 'q' });
    expect(error).not.toBeNull();
    outputError(error ?? { message: 'missing' }, { json: true });

    const parsed = JSON.parse(stderr.join('\n')).error;
    expect(parsed.message).toBe(body.detail);
    expect(parsed.code).toBe(body.code);
    expect(parsed.hint).toBe(body.hint);
    expect(parsed.retryable).toBe(false);
    expect(parsed.instance).toBe(body.instance);
    expectJson(parsed);
  });

  it.each(PROBLEMS)('$name (human)', async ({ status, body, expectText }) => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    mockFetch.mockResolvedValueOnce(makeResponse(body, status));
    const { error } = await new ValyuClient('val_test_key').createMonitor({ query: 'q' });
    outputError(error ?? { message: 'missing' }, { json: false });

    const text = stderr.join('\n');
    expect(text).toContain(body.detail);
    expect(text).toContain(body.hint);
    expect(text).toContain(expectText);
    expect(text).toContain(body.instance);
  });

  it('keeps the error/message precedence of non-RFC 9457 envelopes', async () => {
    mockFetch.mockResolvedValueOnce(
      makeResponse({ success: false, error: 'Insufficient credits', message: 'other' }, 402),
    );
    const { error } = await new ValyuClient('val_test_key').search({
      query: 'q',
      searchType: 'web',
    });
    expect(error).toEqual({ message: 'Insufficient credits', code: 'http_402' });
  });
});

describe('valyu monitor create/update digest and DeepResearch flags', () => {
  const originalKey = process.env.VALYU_API_KEY;

  async function run(...args: string[]): Promise<Record<string, unknown> | undefined> {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(makeResponse(SAMPLE_MONITOR));
    await monitorCommand.parseAsync(args, { from: 'user' });
    const call = mockFetch.mock.calls[0];
    return call ? JSON.parse(call[1].body) : undefined;
  }

  beforeEach(() => {
    process.env.VALYU_API_KEY = 'val_test_key';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((() => undefined as never) as typeof process.exit);
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.VALYU_API_KEY;
    else process.env.VALYU_API_KEY = originalKey;
    vi.restoreAllMocks();
  });

  it('sends research only with --deep-research, so research options alone never start paid DeepResearch', async () => {
    // Regression: any deep_research object turns research on, so a create that
    // sent one by default (or for --mode alone) would bill every match.
    const plain = await run('create', 'q');
    expect(plain).not.toHaveProperty('deep_research');
    expect(plain).not.toHaveProperty('digest');
    expect(plain).not.toHaveProperty('enabled');
    expect((await run('create', 'q', '--deep-research'))?.deep_research).toEqual({});
    expect(
      (await run('create', 'q', '--deep-research', '--mode', 'fast', '--research-query', 'brief'))
        ?.deep_research,
    ).toEqual({ mode: 'fast', query: 'brief' });
    expect(await run('create', 'q', '--mode', 'heavy')).toBeUndefined();
    expect(await run('update', MONITOR_ID, '--mode', 'heavy')).toBeUndefined();
    expect(
      await run('update', MONITOR_ID, '--no-deep-research', '--research-query', 'x'),
    ).toBeUndefined();
  });

  it('maps digest flags to the digest object, never to the legacy deep_research schedule', async () => {
    // Regression: the schedule used to live in deep_research (run/run_at/...);
    // sending it there now is the legacy form and mixing it with digest is a 400.
    const body = await run(
      'create',
      'q',
      '--digest',
      'week',
      '--digest-at',
      '18:00',
      '--digest-timezone',
      'Europe/London',
      '--digest-days',
      '1,4',
      '--email-alerts',
    );
    expect(body?.digest).toEqual({
      every: 'week',
      at: '18:00',
      timezone: 'Europe/London',
      days: [1, 4],
    });
    expect(body).not.toHaveProperty('deep_research');
    expect((await run('create', 'q', '--digest-at', '07:00'))?.digest).toEqual({ at: '07:00' });
    expect(await run('create', 'q', '--digest', 'hourly')).toBeUndefined();
    expect(await run('create', 'q', '--digest', 'day', '--digest-days', '2')).toBeUndefined();
  });

  it('update sends explicit nulls to turn the digest and research off, and leaves them alone otherwise', async () => {
    // Regression: --no-digest / --no-deep-research must reach the API as JSON
    // null (off), not be dropped as undefined (no change).
    const off = await run('update', MONITOR_ID, '--no-digest', '--no-deep-research');
    expect(off).toEqual({ digest: null, deep_research: null });
    expect((await run('update', MONITOR_ID, '--digest-timezone', 'UTC'))?.digest).toEqual({
      timezone: 'UTC',
    });
    const nameOnly = await run('update', MONITOR_ID, '--name', 'x');
    expect(nameOnly).toEqual({ name: 'x' });
    expect(await run('update', MONITOR_ID, '--no-digest', '--digest-at', '09:00')).toBeUndefined();
  });

  it('passes sources the server accepts (including legacy ids) straight through', async () => {
    expect((await run('create', 'q', '--sources', 'Patents, arxiv,arxiv'))?.sources).toEqual([
      'patents',
      'arxiv',
    ]);
    const feedbackSubmit = monitorCommand.commands
      .find((c) => c.name() === 'feedback')
      ?.commands.find((c) => c.name() === 'submit');
    const optionFlags = feedbackSubmit?.options.map((o) => o.long) ?? [];
    expect(optionFlags).toContain('--feedback');
    expect(optionFlags).not.toContain('--note');
  });
});

describe('valyu monitor get shows delivery and research in words', () => {
  const originalKey = process.env.VALYU_API_KEY;
  const originalIsTTY = process.stdout.isTTY;
  let stdout: string[];

  async function show(monitor: Record<string, unknown>): Promise<string> {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(makeResponse({ ...SAMPLE_MONITOR, ...monitor }));
    stdout = [];
    await monitorCommand.parseAsync(['get', MONITOR_ID], { from: 'user' });
    return stripVTControlCharacters(stdout.join('\n'));
  }

  beforeEach(() => {
    process.env.VALYU_API_KEY = 'val_test_key';
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    vi.spyOn(console, 'log').mockImplementation((msg: string) => {
      stdout.push(msg);
    });
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.VALYU_API_KEY;
    else process.env.VALYU_API_KEY = originalKey;
    Object.defineProperty(process.stdout, 'isTTY', { value: originalIsTTY, configurable: true });
    vi.restoreAllMocks();
  });

  it('renders null digest and research as per-match delivery with research off', async () => {
    // Regression: the renderer read deep_research.enabled and crashed on the
    // new response, where both features are null when off.
    const text = await show({ digest: null, deep_research: null });
    expect(text).toContain('Delivery:      each match as it happens');
    expect(text).toContain('DeepResearch:  off');
  });

  it('renders a set digest and research by cadence, time, timezone and mode', async () => {
    const daily = await show({
      digest: {
        every: 'day',
        at: '09:00',
        timezone: 'Europe/London',
        days: null,
        next_run_at: null,
      },
      deep_research: { mode: 'fast', query: null, settings: {} },
    });
    expect(daily).toContain('daily digest at 09:00 Europe/London');
    expect(daily).toContain('DeepResearch:  fast');
    const weekly = await show({
      digest: {
        every: 'week',
        at: '18:00',
        timezone: 'UTC',
        days: [1, 4],
        next_run_at: '2026-12-14T18:00:00Z',
      },
    });
    expect(weekly).toContain('weekly digest on Mon, Thu at 18:00 UTC (next 2026-12-14T18:00:00Z)');
  });
});

describe('valyu monitor shows why a monitor is paused and how to pay for a refused resume', () => {
  const originalKey = process.env.VALYU_API_KEY;
  const originalIsTTY = process.stdout.isTTY;
  let out: string[];

  async function cli(body: Record<string, unknown>, status: number, ...args: string[]) {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(makeResponse(body, status));
    out = [];
    await monitorCommand.parseAsync(args, { from: 'user' });
    return stripVTControlCharacters(out.join('\n'));
  }

  beforeEach(() => {
    process.env.VALYU_API_KEY = 'val_test_key';
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    const push = (msg: string) => {
      out.push(msg);
    };
    vi.spyOn(console, 'log').mockImplementation(push);
    vi.spyOn(console, 'error').mockImplementation(push);
    vi.spyOn(process, 'exit').mockImplementation((() => undefined as never) as typeof process.exit);
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.VALYU_API_KEY;
    else process.env.VALYU_API_KEY = originalKey;
    Object.defineProperty(process.stdout, 'isTTY', { value: originalIsTTY, configurable: true });
    vi.restoreAllMocks();
  });

  it('names the pause reason, so a monitor the system paused is not mistaken for one the owner paused', async () => {
    // Regression: a paused monitor rendered only [paused], so a monitor stopped
    // by its key's cap looked like a user pause and was never fixed.
    const get = (m: Record<string, unknown>) =>
      cli({ ...SAMPLE_MONITOR, ...m }, 200, 'get', MONITOR_ID);
    expect(await get({ active: false, paused_reason: 'spend_cap_reached' })).toContain(
      'Paused:        spend cap reached',
    );
    expect(await get({ active: false, paused_reason: 'insufficient_credits' })).toContain(
      'Paused:        insufficient credits',
    );
    expect(await get({ active: false, paused_reason: 'subscription_required' })).toContain(
      'Paused:        needs a subscription plan',
    );
    expect(await get({ active: false, paused_reason: null })).toContain('Paused:        by you');
    // A reason the API adds later still renders rather than crashing or hiding.
    expect(await get({ active: false, paused_reason: 'source_retired' })).toContain(
      'Paused:        source retired',
    );
    expect(await get({ active: true, paused_reason: null })).not.toContain('Paused:');
  });

  it('adds the CLI fix to a 402 on resume and create, keeping the API hint', async () => {
    // Regression: a refused resume printed only the API text, with no command
    // to raise the cap or top up.
    const cap = await cli(
      { code: 'spend_cap_reached', detail: 'Spend cap reached', hint: 'API hint.' },
      402,
      'resume',
      MONITOR_ID,
    );
    expect(cap).toContain('API hint.');
    expect(cap).toContain('https://platform.valyu.ai/user/account/apikeys');
    const credits = await cli(
      { code: 'insufficient_credits', detail: 'Insufficient credits' },
      402,
      'create',
      'q',
    );
    expect(credits).toContain('valyu account topup');
  });
});
