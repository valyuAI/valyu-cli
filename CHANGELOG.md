# Changelog

## 1.5.0

### Added

- `valyu monitor` (alias `monitors`): standing queries over newly processed papers, preprints, clinical trials and patents. Each match becomes an alert, with optional email, a signed webhook, structured JSON or a DeepResearch task.
  - `create`, `list`, `get`, `update`, `pause`, `resume` and `delete` monitors; `webhook test` / `rotate`; `alerts list` / `get`; `feedback submit` / `get` / `delete` / `list`.
  - `--sources` pins what a monitor watches (for example `arxiv,pubmed,clinicaltrials,patents_us`). Without it a monitor watches, and is billed daily for, every offered source.
  - `--digest day|week|month` with `--digest-at`, `--digest-timezone` and `--digest-days` batches matches into one delivery per run. By default each match is delivered as it happens.
  - `--deep-research` (with `--mode`, `--research-query` and `--research-settings`) runs paid DeepResearch on each match, or once per digest run. It is off by default, and research options without it are rejected.
  - `--extract-schema '<json schema>'` reads each match into structured JSON, returned as the alert's `extracted`.
  - Webhooks are signed with Standard Webhooks headers; the agent skill reference shows how to verify them.
- Monitors work with every API key. A monitor's spend counts against the spend cap of the key that created it, and `monitor get` / `list` show why a monitor is paused (spend cap reached, insufficient credits, or paused by you).
- Monitor is available on every plan until 1 January 2027, billed in credits. From then it needs a subscription plan.
- Agent skill reference `skills/valyu-cli/references/monitor.md`: commands, JSON usage, errors and webhook verification.

### Changed

- API errors in RFC 9457 form keep `hint`, `retryable`, `recovery` (such as `monitor_id` or `upgrade_url`), `field_errors` and `instance` in `--json` output, and print them as extra lines in the terminal. Errors from search, contents and DeepResearch are unchanged.
- Docs and the agent skill state prices in credits only.
