import { type ResolvedKey, resolveApiKey } from './config.js';
import { type ErrorDetail, outputError } from './output.js';
import { VERSION } from './version.js';

// Overridable for staging / testing via VALYU_API_BASE.
export const VALYU_API_BASE = (process.env.VALYU_API_BASE || 'https://api.valyu.ai/v1').replace(
  /\/+$/,
  '',
);
export const PLATFORM_URL = 'https://platform.valyu.ai';
export const DOCS_URL = 'https://docs.valyu.ai';

export interface GlobalOpts {
  apiKey?: string;
  json?: boolean;
  quiet?: boolean;
  profile?: string;
}

export function requireApiKey(globalOpts: GlobalOpts): ResolvedKey {
  const resolved = resolveApiKey(globalOpts.apiKey, globalOpts.profile);
  if (!resolved) {
    outputError(
      {
        message: 'No API key found. Run `valyu login` to authenticate, or set VALYU_API_KEY.',
        code: 'not_authenticated',
      },
      { json: globalOpts.json },
    );
  }
  return resolved;
}

// Search type to API params mapping
const SEARCH_TYPE_CONFIGS: Record<string, { search_type: string; included_sources?: string[] }> = {
  web: { search_type: 'web' },
  news: { search_type: 'news' },
  paper: {
    search_type: 'proprietary',
    included_sources: [
      'valyu/valyu-arxiv',
      'valyu/valyu-biorxiv',
      'valyu/valyu-medrxiv',
      'valyu/valyu-pubmed',
    ],
  },
  bio: {
    search_type: 'proprietary',
    included_sources: [
      'valyu/valyu-pubmed',
      'valyu/valyu-biorxiv',
      'valyu/valyu-medrxiv',
      'valyu/valyu-clinical-trials',
      'valyu/valyu-drug-labels',
    ],
  },
  finance: {
    search_type: 'proprietary',
    included_sources: [
      'valyu/valyu-stocks',
      'valyu/valyu-sec-filings',
      'valyu/valyu-earnings-US',
      'valyu/valyu-balance-sheet-US',
      'valyu/valyu-income-statement-US',
      'valyu/valyu-cash-flow-US',
      'valyu/valyu-dividends-US',
      'valyu/valyu-insider-transactions-US',
      'valyu/valyu-crypto',
      'valyu/valyu-forex',
    ],
  },
  sec: {
    search_type: 'proprietary',
    included_sources: ['valyu/valyu-sec-filings'],
  },
  patent: {
    search_type: 'proprietary',
    included_sources: ['valyu/valyu-patents'],
  },
  economics: {
    search_type: 'proprietary',
    included_sources: [
      'valyu/valyu-bls',
      'valyu/valyu-fred',
      'valyu/valyu-world-bank',
      'valyu/valyu-worldbank-indicators',
      'valyu/valyu-usaspending',
    ],
  },
};

/** A parsed API error; the same shape `outputError` renders. */
export type ValyuApiError = ErrorDetail;

// Codes like `edit.in_progress`, `focus.ambiguous`, or RFC 9457 Monitor codes
// (`monitor_exists`, `subscription_required`) are stable API error codes that
// callers branch on, so they replace the generic `http_<status>` code.
function apiCode(body: Record<string, unknown> | undefined): string | undefined {
  const code = body?.code;
  if (typeof code !== 'string') return undefined;
  if (/^[a-z_]+\.[a-z_]+$/.test(code)) return code;
  if (typeof body?.detail === 'string' && /^[a-z0-9_]+$/.test(code)) return code;
  return undefined;
}

/**
 * Parse a non-2xx response body into a `ValyuApiError`.
 *
 * A 429 uses a different envelope to every other status:
 * `{"error":"rate_limited","message":"<human text>","retry_after":2,...}` -
 * here `error` is a machine code, not a display string, so `message` must
 * win. Every other status uses `detail ?? error ?? message`: an RFC 9457
 * body (the Monitor API) carries its human text in `detail`, and the
 * `{success:false,error:"<human text>"}` envelope search/contents/deepresearch
 * use has no `detail`, so its precedence is unchanged.
 */
async function parseErrorBody(res: Response): Promise<ValyuApiError> {
  let body: Record<string, unknown> | undefined;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = undefined;
  }

  if (res.status === 429) {
    const headerRetryAfter = Number(res.headers.get('retry-after'));
    const retryAfter =
      typeof body?.retry_after === 'number'
        ? body.retry_after
        : Number.isFinite(headerRetryAfter)
          ? headerRetryAfter
          : undefined;
    const message =
      (typeof body?.message === 'string' && body.message) ||
      (typeof body?.error === 'string' && body.error) ||
      `Too many requests; retry after ${retryAfter ?? 'a few'} seconds.`;
    const limit =
      body?.limit && typeof body.limit === 'object'
        ? (body.limit as { endpoint?: string; requests_per_second?: number })
        : undefined;
    return {
      message,
      code: apiCode(body) ?? 'http_429',
      retryAfter,
      plan: typeof body?.plan === 'string' ? body.plan : undefined,
      limit,
      upgradeUrl: typeof body?.upgrade_url === 'string' ? body.upgrade_url : undefined,
      contactUrl: typeof body?.contact_url === 'string' ? body.contact_url : undefined,
    };
  }

  const errorMsg =
    (typeof body?.detail === 'string' && body.detail) ||
    (typeof body?.error === 'string' && body.error) ||
    (typeof body?.message === 'string' && body.message) ||
    `HTTP ${res.status}: ${res.statusText}`;
  const error: ValyuApiError = { message: errorMsg, code: apiCode(body) ?? `http_${res.status}` };
  if (Array.isArray(body?.candidates)) error.candidates = body.candidates;
  addProblemDetails(error, body);
  return error;
}

/**
 * Copy the RFC 9457 extensions the Monitor API sends (`hint`, `retryable`,
 * `recovery`, `field_errors`, `instance`) onto the error, so agents can act on
 * them (`recovery.monitor_id`, `recovery.upgrade_url`, `recovery.not_members`).
 * Envelopes without these fields are left unchanged.
 */
function addProblemDetails(error: ValyuApiError, body: Record<string, unknown> | undefined): void {
  if (typeof body?.hint === 'string') error.hint = body.hint;
  if (typeof body?.retryable === 'boolean') error.retryable = body.retryable;
  if (typeof body?.instance === 'string') error.instance = body.instance;
  if (Array.isArray(body?.field_errors)) {
    error.fieldErrors = body.field_errors as Array<Record<string, unknown>>;
  }
  const recovery = body?.recovery;
  if (recovery && typeof recovery === 'object' && !Array.isArray(recovery)) {
    error.recovery = recovery as Record<string, unknown>;
    const upgradeUrl = error.recovery.upgrade_url;
    if (typeof upgradeUrl === 'string' && !error.upgradeUrl) error.upgradeUrl = upgradeUrl;
  }
}

function buildSearchConfig(search: {
  searchType?: string;
  includedSources?: string[];
  excludedSources?: string[];
  sourceBiases?: Record<string, number>;
  countryCode?: string;
  startDate?: string;
  endDate?: string;
}): Record<string, unknown> | undefined {
  const entries: [string, unknown][] = [];
  if (search.searchType) entries.push(['search_type', search.searchType]);
  if (search.includedSources?.length) entries.push(['included_sources', search.includedSources]);
  if (search.excludedSources?.length) entries.push(['excluded_sources', search.excludedSources]);
  if (search.sourceBiases && Object.keys(search.sourceBiases).length > 0) {
    entries.push(['source_biases', search.sourceBiases]);
  }
  if (search.countryCode) entries.push(['country_code', search.countryCode]);
  if (search.startDate) entries.push(['start_date', search.startDate]);
  if (search.endDate) entries.push(['end_date', search.endDate]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export class ValyuClient {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  private async get<T>(
    path: string,
    params?: Record<string, string>,
  ): Promise<{ data: T | null; error: ValyuApiError | null }> {
    try {
      const url = new URL(`${VALYU_API_BASE}${path}`);
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          if (v !== undefined) url.searchParams.set(k, v);
        }
      }
      const res = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          'x-api-key': this.apiKey,
          'User-Agent': `valyu-cli/${VERSION}`,
        },
      });

      if (!res.ok) {
        return { data: null, error: await parseErrorBody(res) };
      }

      const data = (await res.json()) as T;
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error';
      return { data: null, error: { message, code: 'network_error' } };
    }
  }

  private async del<T>(path: string): Promise<{ data: T | null; error: ValyuApiError | null }> {
    try {
      const res = await fetch(`${VALYU_API_BASE}${path}`, {
        method: 'DELETE',
        headers: {
          'x-api-key': this.apiKey,
          'User-Agent': `valyu-cli/${VERSION}`,
        },
      });

      if (!res.ok) {
        return { data: null, error: await parseErrorBody(res) };
      }

      const data = (await res.json()) as T;
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error';
      return { data: null, error: { message, code: 'network_error' } };
    }
  }

  private async request<T>(
    path: string,
    payload: Record<string, unknown>,
    method: 'POST' | 'PATCH' = 'POST',
    extraHeaders?: Record<string, string>,
  ): Promise<{ data: T | null; error: ValyuApiError | null }> {
    // Strip undefined values
    const body = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));

    try {
      const res = await fetch(`${VALYU_API_BASE}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'User-Agent': `valyu-cli/${VERSION}`,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        return { data: null, error: await parseErrorBody(res) };
      }

      const data = (await res.json()) as T;
      return { data, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error';
      return { data: null, error: { message, code: 'network_error' } };
    }
  }

  async validateKey(): Promise<{ valid: boolean; error?: string }> {
    const { error } = await this.request('/search', {
      query: 'test',
      search_type: 'web',
      max_num_results: 1,
    });
    if (error) {
      if (error.code === 'http_401' || error.code === 'http_403') {
        return { valid: false, error: 'Invalid or unauthorized API key' };
      }
      // Rate limit, etc. still means the key is recognized
      return { valid: true };
    }
    return { valid: true };
  }

  async search(params: {
    query: string;
    searchType: string;
    maxNumResults?: number;
    maxPrice?: number;
    relevanceThreshold?: number;
    includedSources?: string[];
    excludedSources?: string[];
    sourceBiases?: Record<string, number>;
    instructions?: string;
    responseLength?: string | number;
    startDate?: string;
    endDate?: string;
    countryCode?: string;
    fastMode?: boolean;
    urlOnly?: boolean;
    isToolCall?: boolean;
    searchTypeOverride?: string;
    /** True when the caller named a search type, rather than falling back to web. */
    explicitSearchType?: boolean;
  }): Promise<{ data: SearchResult | null; error: ValyuApiError | null }> {
    const preset = SEARCH_TYPE_CONFIGS[params.searchType] ?? { search_type: 'web' };
    // User-supplied sources / search_type override the preset.
    //
    // When no search type was chosen, `web` is only a fallback, not an
    // instruction - so it must not override an explicit source selection. The
    // API rejects `web` alongside dataset ids and infers the right scope when
    // the field is omitted, so drop it in that case. An explicitly chosen type
    // (positional or --search-type) is always honoured.
    const scopeIsImplicit = !params.explicitSearchType && !params.searchTypeOverride;
    const hasChosenSources = Boolean(params.includedSources?.length);
    const search_type =
      params.searchTypeOverride ??
      (scopeIsImplicit && hasChosenSources ? undefined : preset.search_type);
    const included_sources = params.includedSources?.length
      ? params.includedSources
      : preset.included_sources;

    const payload: Record<string, unknown> = {
      query: params.query,
      max_num_results: params.maxNumResults ?? 10,
      max_price: params.maxPrice,
      relevance_threshold: params.relevanceThreshold,
      search_type,
      included_sources,
      excluded_sources: params.excludedSources?.length ? params.excludedSources : undefined,
      source_biases:
        params.sourceBiases && Object.keys(params.sourceBiases).length
          ? params.sourceBiases
          : undefined,
      instructions: params.instructions,
      response_length: params.responseLength,
      start_date: params.startDate,
      end_date: params.endDate,
      country_code: params.countryCode,
      fast_mode: params.fastMode || undefined,
      url_only: params.urlOnly || undefined,
      is_tool_call: params.isToolCall,
    };

    return this.request<SearchResult>('/search', payload);
  }

  async *streamAnswer(params: {
    query: string;
    fastMode?: boolean;
    searchType?: string;
    includedSources?: string[];
    excludedSources?: string[];
    sourceBiases?: Record<string, number>;
    countryCode?: string;
    startDate?: string;
    endDate?: string;
    dataMaxPrice?: number;
    structuredOutput?: Record<string, unknown>;
    systemInstructions?: string;
  }): AsyncGenerator<AnswerChunk> {
    const payload: Record<string, unknown> = {
      query: params.query,
      search_type: params.searchType ?? 'all',
      data_max_price: params.dataMaxPrice ?? 1.0,
      included_sources: params.includedSources?.length ? params.includedSources : undefined,
      excluded_sources: params.excludedSources?.length ? params.excludedSources : undefined,
      source_biases:
        params.sourceBiases && Object.keys(params.sourceBiases).length
          ? params.sourceBiases
          : undefined,
      country_code: params.countryCode,
      start_date: params.startDate,
      end_date: params.endDate,
      structured_output: params.structuredOutput,
      system_instructions: params.systemInstructions,
      ...(params.fastMode ? { fast_mode: true } : {}),
    };

    let res: Response;
    try {
      res = await fetch(`${VALYU_API_BASE}/answer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          Accept: 'text/event-stream',
          'User-Agent': `valyu-cli/${VERSION}`,
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      yield { type: 'error', error: err instanceof Error ? err.message : 'Network error' };
      return;
    }

    if (!res.ok) {
      const detail = await parseErrorBody(res);
      yield {
        type: 'error',
        error: detail.message,
        retryAfter: detail.retryAfter,
        upgradeUrl: detail.upgradeUrl,
        contactUrl: detail.contactUrl,
      };
      return;
    }

    const reader = res.body?.getReader();
    if (!reader) {
      yield { type: 'error', error: 'No response body' };
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const dataStr = line.slice(6).trim();
        if (dataStr === '[DONE]') {
          yield { type: 'done' };
          continue;
        }

        try {
          const parsed = JSON.parse(dataStr) as Record<string, unknown>;

          if (Array.isArray(parsed.search_results) && !('success' in parsed)) {
            yield {
              type: 'search_results',
              searchResults: parsed.search_results as AnswerSource[],
            };
          } else if (parsed.choices) {
            const delta = (parsed.choices as Array<{ delta?: { content?: string } }>)[0]?.delta;
            if (delta?.content) yield { type: 'content', content: delta.content };
          } else if ('success' in parsed) {
            const cost = parsed.cost as Record<string, number> | undefined;
            yield {
              type: 'metadata',
              cost: cost?.total_deduction_dollars,
              contents: parsed.contents as string | undefined,
              warnings: Array.isArray(parsed.warnings)
                ? (parsed.warnings as ApiWarning[])
                : undefined,
            };
          }
        } catch {
          // Skip a malformed SSE data line.
        }
      }
    }
  }

  async contents(params: {
    urls: string[];
    summary?: boolean;
    summaryInstructions?: string;
    responseLength?: string | number;
    structuredOutput?: Record<string, unknown>;
    extractEffort?: 'auto' | 'normal' | 'high';
    screenshot?: boolean;
    async?: boolean;
    webhookUrl?: string;
    maxPriceDollars?: number;
  }): Promise<{ data: ContentsResult | null; error: ValyuApiError | null }> {
    // The `summary` field is overloaded: bool (basic AI summary), string (custom
    // AI summary instructions), or object (JSON schema for structured extraction).
    // JSON schema goes through `summary`, not a separate `structured_output` field.
    let summaryValue: unknown;
    if (params.structuredOutput) {
      summaryValue = params.structuredOutput;
    } else if (params.summaryInstructions) {
      summaryValue = params.summaryInstructions;
    } else if (params.summary === true) {
      summaryValue = true;
    }
    return this.request<ContentsResult>('/contents', {
      urls: params.urls,
      response_length: params.responseLength ?? 'medium',
      extract_effort: params.extractEffort ?? 'auto',
      summary: summaryValue,
      screenshot: params.screenshot || undefined,
      async: params.async || undefined,
      webhook_url: params.webhookUrl,
      max_price_dollars: params.maxPriceDollars,
    });
  }

  async createResearch(params: {
    query: string;
    mode?: string;
    outputFormats?: Array<string | Record<string, unknown>>;
    researchStrategy?: string;
    reportFormat?: string;
    search?: {
      searchType?: string;
      includedSources?: string[];
      excludedSources?: string[];
      sourceBiases?: Record<string, number>;
      countryCode?: string;
      startDate?: string;
      endDate?: string;
    };
    urls?: string[];
    files?: Array<{ data: string; filename: string; mediaType: string; context?: string }>;
    metadata?: Record<string, string | number | boolean>;
    tools?: {
      code_execution?: boolean;
      screenshots?: boolean;
      browser_use?: boolean;
      ultrasearch?: boolean | { max_usd: number };
    };
    mcpServers?: Array<Record<string, unknown>>;
    previousReports?: string[];
    webhookUrl?: string;
    alertEmail?: string | { email: string; custom_url?: string };
    deliverables?: Array<string | Record<string, unknown>>;
    hitl?: {
      planning_questions?: boolean;
      plan_review?: boolean;
      source_review?: boolean;
      outline_review?: boolean;
    };
  }): Promise<{ data: ResearchTask | null; error: ValyuApiError | null }> {
    const search = params.search && buildSearchConfig(params.search);
    const body: Record<string, unknown> = {
      query: params.query,
      mode: params.mode ?? 'fast',
      output_formats: params.outputFormats ?? ['markdown', 'pdf'],
      research_strategy: params.researchStrategy,
      report_format: params.reportFormat,
      search,
      urls: params.urls?.length ? params.urls : undefined,
      files: params.files?.length ? params.files : undefined,
      metadata:
        params.metadata && Object.keys(params.metadata).length ? params.metadata : undefined,
      tools: params.tools,
      mcp_servers: params.mcpServers?.length ? params.mcpServers : undefined,
      previous_reports: params.previousReports?.length ? params.previousReports : undefined,
      webhook_url: params.webhookUrl,
      alert_email: params.alertEmail,
      deliverables: params.deliverables?.length ? params.deliverables : undefined,
      hitl: params.hitl,
    };
    return this.request<ResearchTask>('/deepresearch/tasks', body);
  }

  async getResearchStatus(
    id: string,
    version?: number,
  ): Promise<{ data: ResearchStatus | null; error: ValyuApiError | null }> {
    const result = await this.get<ResearchStatus>(
      `/deepresearch/tasks/${id}/status`,
      version !== undefined ? { version: String(version) } : undefined,
    );
    if (result.data?.active_edit) result.data.active_edit = toEditRecord(result.data.active_edit);
    return result;
  }

  // ─── DeepResearch report editing ──────────────────────────────────────────

  async editResearch(
    id: string,
    params: {
      instruction: string;
      target?: ResearchEditTarget;
      focus?: ResearchEditFocus;
      baseVersion?: number;
      citations?: 'stable' | 'compact';
      waitSeconds?: number;
      idempotencyKey?: string;
    },
  ): Promise<{ data: ResearchEdit | null; error: ValyuApiError | null }> {
    // The endpoint rejects unknown fields, so only send what the caller set.
    // `request` drops undefined values.
    const result = await this.request<ResearchEdit>(
      `/deepresearch/tasks/${id}/edit`,
      {
        instruction: params.instruction,
        target: params.target,
        focus: params.focus,
        base_version: params.baseVersion,
        citations: params.citations,
        wait_seconds: params.waitSeconds,
      },
      'POST',
      params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : undefined,
    );
    return { ...result, data: result.data && toEditRecord(result.data) };
  }

  async getResearchEdit(
    id: string,
    editId: string,
  ): Promise<{ data: ResearchEdit | null; error: ValyuApiError | null }> {
    const result = await this.get<ResearchEdit>(`/deepresearch/tasks/${id}/edits/${editId}`);
    return { ...result, data: result.data && toEditRecord(result.data) };
  }

  async listResearchEdits(
    id: string,
  ): Promise<{ data: ResearchEditList | null; error: ValyuApiError | null }> {
    const result = await this.get<ResearchEditList>(`/deepresearch/tasks/${id}/edits`);
    const data = result.data && {
      deepresearch_id: result.data.deepresearch_id,
      edits: Array.isArray(result.data.edits) ? result.data.edits.map(toEditRecord) : [],
    };
    return { ...result, data };
  }

  async listResearchVersions(
    id: string,
  ): Promise<{ data: ResearchVersionList | null; error: ValyuApiError | null }> {
    const result = await this.get<ResearchVersionList>(`/deepresearch/tasks/${id}/versions`);
    const data = result.data && {
      deepresearch_id: result.data.deepresearch_id,
      head: result.data.head,
      versions: Array.isArray(result.data.versions) ? result.data.versions.map(toVersionEntry) : [],
    };
    return { ...result, data };
  }

  async restoreResearchVersion(
    id: string,
    version: number,
  ): Promise<{ data: ResearchVersionRestore | null; error: ValyuApiError | null }> {
    return this.request<ResearchVersionRestore>(
      `/deepresearch/tasks/${id}/versions/${version}/restore`,
      {},
    );
  }

  async listResearch(
    limit?: number,
  ): Promise<{ data: ResearchListResult | null; error: ValyuApiError | null }> {
    return this.get<ResearchListResult>(
      '/deepresearch/list',
      limit ? { limit: String(limit) } : undefined,
    );
  }

  async cancelResearch(
    id: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/tasks/${id}/cancel`, {});
  }

  async respondResearch(
    id: string,
    interactionId: string,
    response: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/tasks/${id}/respond`, {
      interaction_id: interactionId,
      response,
    });
  }

  async updateResearch(
    id: string,
    instruction: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/tasks/${id}/update`, {
      instruction,
    });
  }

  async deleteResearch(
    id: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.del<Record<string, unknown>>(`/deepresearch/tasks/${id}/delete`);
  }

  async toggleResearchPublic(
    id: string,
    isPublic: boolean,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/tasks/${id}/public`, {
      public: isPublic,
    });
  }

  // ─── DeepResearch Workflows ───────────────────────────────────────────────
  // Workflows are templated, versioned deep-research starting points. List and
  // inspect curated (Valyu) or org-owned templates, preview the resolved task,
  // then run one via POST /deepresearch/tasks with workflow_id + workflow_params.

  async listWorkflows(params?: {
    vertical?: string;
    scope?: string;
    query?: string;
    tags?: string[];
    limit?: number;
    expand?: boolean;
  }): Promise<{ data: WorkflowListResult | null; error: ValyuApiError | null }> {
    const qs: Record<string, string> = {};
    if (params?.vertical) qs.vertical = params.vertical;
    if (params?.scope) qs.scope = params.scope;
    if (params?.query) qs.q = params.query;
    if (params?.tags?.length) qs.tags = params.tags.join(',');
    if (params?.limit) qs.limit = String(params.limit);
    if (params?.expand) qs.expand = 'true';
    return this.get<WorkflowListResult>('/workflows', Object.keys(qs).length ? qs : undefined);
  }

  async getWorkflow(
    slug: string,
    version?: number,
  ): Promise<{ data: WorkflowDetail | null; error: ValyuApiError | null }> {
    return this.get<WorkflowDetail>(
      `/workflows/${encodeURIComponent(slug)}`,
      version != null ? { version: String(version) } : undefined,
    );
  }

  async listWorkflowVersions(
    slug: string,
  ): Promise<{ data: WorkflowVersionsResult | null; error: ValyuApiError | null }> {
    return this.get<WorkflowVersionsResult>(`/workflows/${encodeURIComponent(slug)}/versions`);
  }

  async getWorkflowVersion(
    slug: string,
    version: number,
  ): Promise<{ data: WorkflowDetail | null; error: ValyuApiError | null }> {
    return this.get<WorkflowDetail>(`/workflows/${encodeURIComponent(slug)}/versions/${version}`);
  }

  async previewWorkflow(
    slug: string,
    workflowParams?: Record<string, unknown>,
    version?: number,
  ): Promise<{ data: WorkflowPreviewResult | null; error: ValyuApiError | null }> {
    return this.request<WorkflowPreviewResult>(`/workflows/${encodeURIComponent(slug)}/preview`, {
      workflow_params: workflowParams ?? {},
      workflow_version: version,
    });
  }

  async createWorkflow(
    body: Record<string, unknown>,
  ): Promise<{ data: WorkflowDetail | null; error: ValyuApiError | null }> {
    return this.request<WorkflowDetail>('/workflows', body);
  }

  async updateWorkflow(
    slug: string,
    body: Record<string, unknown>,
  ): Promise<{ data: WorkflowDetail | null; error: ValyuApiError | null }> {
    return this.request<WorkflowDetail>(`/workflows/${encodeURIComponent(slug)}`, body, 'PATCH');
  }

  async deleteWorkflow(
    slug: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.del<Record<string, unknown>>(`/workflows/${encodeURIComponent(slug)}`);
  }

  // Run a workflow: creates a normal deep-research task from the template. Only
  // sends optional overrides when provided so the template's own recommended
  // mode / output formats apply by default.
  async runWorkflow(params: {
    slug: string;
    workflowParams?: Record<string, unknown>;
    version?: number;
    mode?: string;
    webhookUrl?: string;
    alertEmail?: string | { email: string; custom_url?: string };
  }): Promise<{ data: ResearchTask | null; error: ValyuApiError | null }> {
    return this.request<ResearchTask>('/deepresearch/tasks', {
      workflow_id: params.slug,
      workflow_params:
        params.workflowParams && Object.keys(params.workflowParams).length
          ? params.workflowParams
          : undefined,
      workflow_version: params.version,
      mode: params.mode,
      webhook_url: params.webhookUrl,
      alert_email: params.alertEmail,
    });
  }

  // ─── Contents async jobs ──────────────────────────────────────────────────

  async getContentsJob(
    jobId: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.get<Record<string, unknown>>(`/contents/jobs/${jobId}`);
  }

  // ─── DeepResearch Batch ───────────────────────────────────────────────────

  async createBatch(params: {
    name?: string;
    mode?: string;
    outputFormats?: Array<string | Record<string, unknown>>;
    search?: {
      searchType?: string;
      includedSources?: string[];
      excludedSources?: string[];
      sourceBiases?: Record<string, number>;
      countryCode?: string;
      startDate?: string;
      endDate?: string;
    };
    webhookUrl?: string;
    alertEmail?: string | { email: string; custom_url?: string };
    mcpServers?: Array<Record<string, unknown>>;
    metadata?: Record<string, string | number | boolean>;
  }): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>('/deepresearch/batches', {
      name: params.name,
      mode: params.mode ?? 'standard',
      output_formats: params.outputFormats ?? ['markdown'],
      search: params.search && buildSearchConfig(params.search),
      webhook_url: params.webhookUrl,
      alert_email: params.alertEmail,
      mcp_servers: params.mcpServers?.length ? params.mcpServers : undefined,
      metadata:
        params.metadata && Object.keys(params.metadata).length ? params.metadata : undefined,
    });
  }

  async listBatches(
    limit?: number,
  ): Promise<{ data: Record<string, unknown>[] | null; error: ValyuApiError | null }> {
    return this.get<Record<string, unknown>[]>(
      '/deepresearch/batches',
      limit ? { limit: String(limit) } : undefined,
    );
  }

  async getBatchStatus(
    id: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.get<Record<string, unknown>>(`/deepresearch/batches/${id}`);
  }

  // Batch tasks endpoint accepts rich per-task config. Minimal form: [{query: "..."}].
  async addBatchTasks(
    id: string,
    tasks: Array<Record<string, unknown>>,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/batches/${id}/tasks`, { tasks });
  }

  async listBatchTasks(
    id: string,
    params?: {
      status?: string;
      limit?: number;
      lastKey?: string;
      includeOutput?: boolean;
    },
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    const qs: Record<string, string> = {};
    if (params?.status) qs.status = params.status;
    if (params?.limit) qs.limit = String(params.limit);
    if (params?.lastKey) qs.last_key = params.lastKey;
    if (params?.includeOutput) qs.include_output = 'true';
    return this.get<Record<string, unknown>>(
      `/deepresearch/batches/${id}/tasks`,
      Object.keys(qs).length ? qs : undefined,
    );
  }

  async cancelBatch(
    id: string,
  ): Promise<{ data: Record<string, unknown> | null; error: ValyuApiError | null }> {
    return this.request<Record<string, unknown>>(`/deepresearch/batches/${id}/cancel`, {});
  }

  async listDatasources(
    category?: string,
  ): Promise<{ data: DatasourcesResult | null; error: ValyuApiError | null }> {
    return this.get<DatasourcesResult>('/datasources', category ? { category } : undefined);
  }

  async listDatasourceCategories(): Promise<{
    data: DatasourceCategoriesResult | null;
    error: ValyuApiError | null;
  }> {
    return this.get<DatasourceCategoriesResult>('/datasources/categories');
  }

  // ─── Monitor API (/v1/monitor) ────────────────────────────────────────────

  async createMonitor(
    body: MonitorCreatePayload,
  ): Promise<{ data: Monitor | null; error: ValyuApiError | null }> {
    return this.request<Monitor>('/monitor', body as unknown as Record<string, unknown>);
  }

  async listMonitors(params?: {
    limit?: number;
    offset?: number;
  }): Promise<{ data: MonitorListResult | null; error: ValyuApiError | null }> {
    const qs: Record<string, string> = {};
    if (params?.limit !== undefined) qs.limit = String(params.limit);
    if (params?.offset !== undefined) qs.offset = String(params.offset);
    return this.get<MonitorListResult>('/monitor', Object.keys(qs).length ? qs : undefined);
  }

  async getMonitor(
    monitorId: string,
  ): Promise<{ data: Monitor | null; error: ValyuApiError | null }> {
    return this.get<Monitor>(`/monitor/${encodeURIComponent(monitorId)}`);
  }

  async updateMonitor(
    monitorId: string,
    body: MonitorUpdatePayload,
  ): Promise<{ data: Monitor | null; error: ValyuApiError | null }> {
    return this.request<Monitor>(
      `/monitor/${encodeURIComponent(monitorId)}`,
      body as unknown as Record<string, unknown>,
      'PATCH',
    );
  }

  async deleteMonitor(
    monitorId: string,
  ): Promise<{ data: MonitorDeleteResult | null; error: ValyuApiError | null }> {
    return this.del<MonitorDeleteResult>(`/monitor/${encodeURIComponent(monitorId)}`);
  }

  async testMonitorWebhook(
    monitorId: string,
  ): Promise<{ data: MonitorWebhookTestResult | null; error: ValyuApiError | null }> {
    return this.request<MonitorWebhookTestResult>(
      `/monitor/${encodeURIComponent(monitorId)}/webhook/test`,
      {},
    );
  }

  async rotateMonitorWebhookSecret(
    monitorId: string,
  ): Promise<{ data: Monitor | null; error: ValyuApiError | null }> {
    return this.request<Monitor>(`/monitor/${encodeURIComponent(monitorId)}/webhook/rotate`, {});
  }

  async listMonitorAlerts(params?: {
    monitorId?: string;
    status?: string;
    since?: string;
    until?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ data: MonitorAlertsListResult | null; error: ValyuApiError | null }> {
    const qs: Record<string, string> = {};
    if (params?.monitorId) qs.monitor_id = params.monitorId;
    if (params?.status) qs.status = params.status;
    if (params?.since) qs.since = params.since;
    if (params?.until) qs.until = params.until;
    if (params?.limit !== undefined) qs.limit = String(params.limit);
    if (params?.offset !== undefined) qs.offset = String(params.offset);
    return this.get<MonitorAlertsListResult>(
      '/monitor/alerts',
      Object.keys(qs).length ? qs : undefined,
    );
  }

  async getMonitorAlert(
    alertId: string,
  ): Promise<{ data: MonitorAlert | null; error: ValyuApiError | null }> {
    return this.get<MonitorAlert>(`/monitor/alerts/${encodeURIComponent(alertId)}`);
  }

  async submitMonitorFeedback(
    alertId: string,
    body: { is_match: boolean; feedback?: string | null },
  ): Promise<{ data: MonitorFeedback | null; error: ValyuApiError | null }> {
    return this.request<MonitorFeedback>(
      `/monitor/alerts/${encodeURIComponent(alertId)}/feedback`,
      body,
    );
  }

  async getMonitorFeedback(
    alertId: string,
  ): Promise<{ data: { feedback: MonitorFeedback | null } | null; error: ValyuApiError | null }> {
    return this.get<{ feedback: MonitorFeedback | null }>(
      `/monitor/alerts/${encodeURIComponent(alertId)}/feedback`,
    );
  }

  async deleteMonitorFeedback(
    alertId: string,
  ): Promise<{ data: MonitorFeedbackDeleteResult | null; error: ValyuApiError | null }> {
    return this.del<MonitorFeedbackDeleteResult>(
      `/monitor/alerts/${encodeURIComponent(alertId)}/feedback`,
    );
  }

  async listMonitorFeedback(
    monitorId: string,
    limit?: number,
  ): Promise<{ data: MonitorFeedbackListResult | null; error: ValyuApiError | null }> {
    return this.get<MonitorFeedbackListResult>(
      `/monitor/${encodeURIComponent(monitorId)}/feedback`,
      limit !== undefined ? { limit: String(limit) } : undefined,
    );
  }
}

// Streaming answer types
export interface AnswerSource {
  title: string;
  url: string;
}

export type AnswerChunk =
  | { type: 'search_results'; searchResults: AnswerSource[] }
  | { type: 'content'; content: string }
  | { type: 'metadata'; cost?: number; contents?: string; warnings?: ApiWarning[] }
  | { type: 'done' }
  | { type: 'error'; error: string; retryAfter?: number; upgradeUrl?: string; contactUrl?: string };

// Response types

/** Something the API skipped or adjusted. Older responses send plain strings. */
export type ApiWarning =
  | string
  | { type: string; message: string; detail?: Record<string, unknown> };

export interface SearchResultItem {
  title: string;
  url: string;
  content: unknown; // string for web/paper, number for prices, array for structured data
  source: string;
  relevance_score?: number;
}

export interface SearchResult {
  success?: boolean;
  results: SearchResultItem[];
  total_results?: number;
  results_by_source?: Record<string, number>;
  query?: string;
  total_deduction_dollars?: number;
  warnings?: ApiWarning[];
}

export interface AnswerResult {
  success?: boolean;
  answer?: string;
  output?: string;
  sources?: Array<{ title: string; url: string }>;
  data_type?: string;
  total_deduction_dollars?: number;
}

export interface ContentsItem {
  title?: string;
  url: string;
  content: string;
  summary?: string;
  length?: number;
  data_type?: string;
  error?: string;
}

export interface ContentsResult {
  success?: boolean;
  results: ContentsItem[];
  urls_requested: number;
  urls_processed: number;
  urls_failed: number;
  total_cost?: number;
}

export interface ResearchTask {
  deepresearch_id?: string;
  id?: string;
  task_id?: string;
  status: string;
  query?: string;
  input?: string;
  mode?: string;
  research_mode?: string;
  model?: string;
  created_at?: string | number;
  public?: boolean;
  /** Present when the task is queued behind the plan's concurrency cap. */
  message?: string;
  warnings?: ApiWarning[];
}

export interface ResearchStatus {
  deepresearch_id?: string;
  id?: string;
  task_id?: string;
  status: 'queued' | 'running' | 'awaiting_input' | 'completed' | 'failed' | 'cancelled' | 'paused';
  query?: string;
  input?: string;
  mode?: string;
  research_mode?: string;
  output?: string;
  output_type?: string;
  structured_output?: Record<string, unknown>;
  pdf_url?: string;
  images?: Array<{ image_id: string; title: string; image_url: string }>;
  deliverables?: Array<{
    id: string;
    type: string;
    status: string;
    title: string;
    url: string;
    error?: string;
  }>;
  sources?: Array<{
    title: string;
    url: string;
    snippet?: string;
    source?: string;
  }>;
  progress?: { current_step: number; total_steps: number };
  interaction?: {
    interaction_id: string;
    type: 'planning_questions' | 'plan_review' | 'source_review' | 'outline_review';
    data: Record<string, unknown>;
  };
  cost?: number;
  usage?: { search_cost: number; ai_cost: number; total_cost: number };
  created_at?: string | number;
  completed_at?: string | number;
  error?: string;
  public?: boolean;
  warnings?: ApiWarning[];
  /** Completed tasks: whether the report can be edited. */
  editable?: boolean;
  /** Head version, or the requested version when read with `?version=N`. */
  version?: number;
  version_count?: number;
  revised_at?: string | null;
  active_edit?: ResearchEdit | null;
  /** Returned when a specific version is requested. */
  is_latest?: boolean;
}

// ─── DeepResearch report editing ──────────────────────────────────────────────

export type ResearchEditTarget =
  | { kind: 'report' }
  | { kind: 'deliverable'; deliverable_id: string };

export interface ResearchEditFocus {
  start_char?: number;
  end_char?: number;
  text?: string;
  prefix?: string;
  suffix?: string;
  section?: string;
  scope?: 'strict' | 'prefer';
}

export type ResearchEditStatus = 'running' | 'applied' | 'declined' | 'failed';

export interface ResearchEdit {
  edit_id: string;
  deepresearch_id: string;
  status: ResearchEditStatus;
  target?: ResearchEditTarget;
  instruction?: string;
  base_version?: number;
  version?: number | null;
  focus?: ResearchEditFocus | null;
  created_at?: string;
  completed_at?: string | null;
  retry_after_seconds?: number | null;
  progress?: { step?: string } | null;
  summary?: string | null;
  changes?: Array<Record<string, unknown>>;
  unapplied?: Array<string | Record<string, unknown>>;
  stats?: Record<string, unknown> | null;
  warnings?: ApiWarning[];
  decline?: { code: string; message: string; suggestion?: string | null } | null;
  error?: { code?: string; message?: string; retryable?: boolean } | null;
  citations?: string | null;
  mode?: string | null;
  pdf_url?: string | null;
}

export interface ResearchEditList {
  deepresearch_id: string;
  edits: ResearchEdit[];
}

export interface ResearchVersion {
  version: number;
  kind: 'original' | 'edit' | 'restore';
  target?: ResearchEditTarget | null;
  created_at: string;
  edit_id?: string | null;
  instruction?: string | null;
  summary?: string | null;
  stats?: Record<string, unknown> | null;
  is_head: boolean;
  pdf_url?: string | null;
  restored_from?: number | null;
}

/** The documented fields of an edit record; output carries only these. */
const EDIT_RECORD_FIELDS = [
  'edit_id',
  'deepresearch_id',
  'status',
  'target',
  'instruction',
  'focus',
  'base_version',
  'version',
  'created_at',
  'completed_at',
  'retry_after_seconds',
  'summary',
  'changes',
  'unapplied',
  'stats',
  'warnings',
  'decline',
  'error',
  'citations',
  'mode',
  'pdf_url',
] as const;

/** The documented fields of a version entry; output carries only these. */
const VERSION_FIELDS = [
  'version',
  'kind',
  'target',
  'created_at',
  'edit_id',
  'instruction',
  'summary',
  'stats',
  'is_head',
  'pdf_url',
  'restored_from',
] as const;

function pickFields(source: unknown, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!source || typeof source !== 'object') return out;
  const record = source as Record<string, unknown>;
  for (const key of fields) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  return out;
}

/** An edit record with only its documented fields (`progress` carries only `step`). */
export function toEditRecord(source: unknown): ResearchEdit {
  const record = pickFields(source, EDIT_RECORD_FIELDS);
  const progress = (source as { progress?: unknown } | null)?.progress;
  if (progress && typeof progress === 'object' && 'step' in progress) {
    record.progress = { step: (progress as { step: unknown }).step };
  }
  return record as unknown as ResearchEdit;
}

/** A version entry with only its documented fields. */
export function toVersionEntry(source: unknown): ResearchVersion {
  return pickFields(source, VERSION_FIELDS) as unknown as ResearchVersion;
}

export interface ResearchVersionList {
  deepresearch_id: string;
  head: number;
  versions: ResearchVersion[];
}

export interface ResearchVersionRestore {
  version: number;
  restored_from: number;
}

export interface ResearchListItem {
  deepresearch_id: string;
  query?: string;
  title?: string;
  status: string;
  created_at: number | string;
  public: boolean;
}

// List response can be a direct array or wrapped in {data: [...]}
export type ResearchListResult =
  | ResearchListItem[]
  | { success: boolean; data: ResearchListItem[] };

export interface Datasource {
  id: string;
  name: string;
  description: string;
  category: string;
  type: string;
  topics: string[];
  example_queries: string[];
  pricing: { cpm: number };
  update_frequency?: string;
  size?: number;
  coverage?: { start_date?: string | null; end_date?: string | null };
}

export interface DatasourceCategory {
  id: string;
  name: string;
  description: string;
  dataset_count: number;
}

export interface DatasourcesResult {
  datasources: Datasource[];
}

export interface DatasourceCategoriesResult {
  categories: DatasourceCategory[];
}

// ─── DeepResearch Workflows ───────────────────────────────────────────────────

export interface WorkflowVariable {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'date' | 'enum';
  required?: boolean;
  placeholder?: string;
  help?: string;
  examples?: string[];
  validation?: {
    min_length?: number;
    max_length?: number;
    pattern?: string;
    enum?: string[];
  };
}

export interface WorkflowDeliverable {
  type: string;
  description: string;
}

export interface WorkflowTools {
  code_execution?: boolean;
  screenshots?: boolean;
  browser_use?: boolean;
  charts?: boolean;
}

// List item; template fields (prompt/strategy/...) present only with ?expand=true.
export interface Workflow {
  slug: string;
  version: number;
  vertical: string | null;
  tags: string[];
  title: string;
  subtitle: string | null;
  description: string | null;
  popular: boolean;
  recommended_mode: 'fast' | 'standard' | 'heavy' | 'max';
  estimated_time: string | null;
  is_valyu: boolean;
  owner_org_id: string | null;
  variables: WorkflowVariable[];
  deliverables: WorkflowDeliverable[];
  created_at: string;
  updated_at: string;
  prompt?: string;
  strategy?: string;
  report_format?: string;
  tools?: WorkflowTools;
}

// Detail / create / update response: template fields always present.
export interface WorkflowDetail extends Workflow {
  prompt: string;
  strategy: string;
  report_format: string;
  tools: WorkflowTools;
  changelog: string | null;
}

export interface WorkflowListResult {
  workflows: Workflow[];
  total: number;
  next_cursor: string | null;
  verticals: string[];
}

export interface WorkflowVersionSummary {
  version: number;
  recommended_mode: 'fast' | 'standard' | 'heavy' | 'max';
  estimated_time: string | null;
  changelog: string | null;
  created_at: string;
  is_current: boolean;
}

export interface WorkflowVersionsResult {
  slug: string;
  versions: WorkflowVersionSummary[];
}

export interface WorkflowPreviewResult {
  workflow: { slug: string; version: number };
  resolved: {
    input: string;
    research_strategy: string;
    report_format: string;
    deliverables: WorkflowDeliverable[];
    mode: string;
    tools: WorkflowTools;
  };
  estimated_credits: number | null;
}

// ─── Monitor API types (academic sources + general fields) ─────────────────

/**
 * A digest batches matches and delivers them once per run. `null` delivers
 * each match as it happens. `{}` on create is a daily digest at 09:00 UTC.
 */
export interface MonitorDigestPayload {
  every?: 'day' | 'week' | 'month';
  /** `HH:00`, 24-hour. */
  at?: string;
  /** IANA timezone name. */
  timezone?: string;
  /** Week: 1 (Mon) to 7 (Sun). Month: 1 to 28. Null or absent for `day`. */
  days?: number[] | null;
}

/** Any object turns DeepResearch on (`{}` uses the defaults); `null` turns it off. */
export interface MonitorDeepResearchPayload {
  mode?: 'instant' | 'fast' | 'standard' | 'heavy' | 'max';
  query?: string | null;
  settings?: Record<string, unknown>;
}

export interface MonitorExtract {
  schema: Record<string, unknown>;
}

export interface MonitorCreatePayload {
  query: string;
  name?: string | null;
  sources?: string[] | null;
  active?: boolean;
  webhook_url?: string | null;
  pause_at?: string | null;
  email_alerts?: boolean;
  email_recipients?: string[] | null;
  digest?: MonitorDigestPayload | null;
  deep_research?: MonitorDeepResearchPayload | null;
  extract?: MonitorExtract | null;
}

export interface MonitorUpdatePayload {
  query?: string;
  name?: string | null;
  sources?: string[] | null;
  active?: boolean;
  webhook_url?: string | null;
  pause_at?: string | null;
  email_alerts?: boolean;
  email_recipients?: string[] | null;
  digest?: MonitorDigestPayload | null;
  deep_research?: MonitorDeepResearchPayload | null;
  extract?: MonitorExtract | null;
}

export interface MonitorDigest {
  every: 'day' | 'week' | 'month';
  at: string;
  timezone: string;
  days: number[] | null;
  /** UTC ISO 8601 time of the next run, null while paused. */
  next_run_at: string | null;
}

export interface MonitorDeepResearch {
  mode: string;
  query: string | null;
  settings: Record<string, unknown>;
}

/** Known values, kept open so a reason the API adds later still parses. */
export type MonitorPausedReason =
  | 'spend_cap_reached'
  | 'insufficient_credits'
  | 'subscription_required'
  | (string & {});

export interface Monitor {
  id: string;
  name: string | null;
  query: string;
  sources?: string[] | null;
  active: boolean;
  /**
   * Why the system paused the monitor: `spend_cap_reached` (the creating key's
   * spend cap), `insufficient_credits` (the organisation's balance) or, from
   * 1 January 2027, `subscription_required` (no subscription plan). Other
   * values may be added. Null while active and when you paused it yourself.
   */
  paused_reason?: MonitorPausedReason | null;
  webhook_url: string | null;
  pause_at?: string | null;
  email_alerts?: boolean;
  email_recipients?: string[] | null;
  /** Null: each match is delivered as it happens. */
  digest: MonitorDigest | null;
  /** Null: no research. */
  deep_research: MonitorDeepResearch | null;
  extract?: MonitorExtract | null;
  /** Charged per UTC day while active; JSON output is charged on top, per match. */
  pricing?: { daily_credits: number };
  webhook_secret?: string;
  created_at: string;
  updated_at: string;
}

export interface MonitorListResult {
  monitors: Monitor[];
  has_more: boolean;
}

export interface MonitorDeleteResult {
  id: string;
  deleted: boolean;
}

export interface MonitorWebhookTestResult {
  delivered: boolean;
  status_code: number | null;
  error: string | null;
}

export interface MonitorAlertItem {
  title: string | null;
  url: string | null;
  authors: string[];
  published_at: string | null;
  doi: string | null;
  source: string | null;
  categories: string[];
  journal: string | null;
}

export interface MonitorFeedback {
  alert_id: string;
  item_title: string | null;
  is_match: boolean;
  feedback: string;
  created_at: string;
}

export interface MonitorClinicalTrial {
  nct_id: string | null;
  is_new: boolean | null;
  overall_status: string | null;
  phases: string[];
  study_type: string | null;
  enrollment: number | null;
  sponsor: string | null;
  first_post_date: string | null;
  primary_completion_date: string | null;
  completion_date: string | null;
  results_first_post_date: string | null;
  has_results: boolean | null;
  changes: { field: string; from: unknown; to: unknown }[] | null;
}

export interface MonitorPatent {
  patent_uid: string | null;
  patent_number: string | null;
  kind_code: string | null;
  assignee: string | null;
  filing_date: string | null;
  ipc: string | null;
}

export interface MonitorAlert {
  id: string;
  monitor_id: string | null;
  monitor_name: string | null;
  query: string;
  clinical_trial?: MonitorClinicalTrial;
  patent?: MonitorPatent;
  item: MonitorAlertItem;
  score: number | null;
  status: string;
  status_reason: string | null;
  deepresearch_id: string | null;
  extracted?: unknown;
  matched_at: string;
  started_at: string | null;
  feedback?: MonitorFeedback | null;
}

export interface MonitorAlertsListResult {
  alerts: MonitorAlert[];
  has_more: boolean;
}

export interface MonitorFeedbackListResult {
  feedback: MonitorFeedback[];
  has_more: boolean;
}

export interface MonitorFeedbackDeleteResult {
  alert_id: string;
  deleted: boolean;
}
