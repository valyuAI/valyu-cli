# Changelog

## 1.5.2

### Added

- `valyu deepresearch create --ultrasearch` turns on Ultrasearch for a task. Use `--ultrasearch-max-usd <usd>` to set a spend cap (more than 0; it needs `--ultrasearch`). Ultrasearch works in heavy and max modes only. The API refuses it for backtest tasks.

## 1.5.1

### Changed

- Monitors work with every API key, including a `--cap` key: `valyu monitor create`, `--deep-research` and `--extract-schema` no longer need a key without a spend cap. A monitor's spend counts against the cap of the key that created it, so a capped key is the recommended way to bound what a monitor can spend.
- `create` and `resume` can return `402 spend_cap_reached` (raise the key's cap) or `402 insufficient_credits` (`valyu account topup <usd>`); the CLI adds the fix to the hint. `monitor get` / `list` print `Paused: spend cap reached` or `Paused: insufficient credits` when the system paused a monitor for credit.
- The agent skill and README document capped keys, the two `402` codes, `paused_reason` and the `monitor.paused` webhook event (`{type, monitor_id, paused_reason, paused_at}`).

## 1.5.0

### Added

- `valyu monitor` (alias `monitors`): standing queries over newly processed papers, preprints, clinical trials and patents. Each match becomes an alert, with optional email, a signed webhook, structured JSON or a DeepResearch task.
  - `create`, `list`, `get`, `update`, `pause`, `resume` and `delete` monitors; `webhook test` / `rotate`; `alerts list` / `get`; `feedback submit` / `get` / `delete` / `list`.
  - `--sources` pins what a monitor watches (for example `arxiv,pubmed,clinicaltrials,patents_us`). Without it a monitor watches, and is billed daily for, every offered source.
  - `--digest day|week|month` with `--digest-at`, `--digest-timezone` and `--digest-days` batches matches into one delivery per run. By default each match is delivered as it happens.
  - `--deep-research` (with `--mode`, `--research-query` and `--research-settings`) runs paid DeepResearch on each match, or once per digest run. It is off by default, and research options without it are rejected.
  - `--extract-schema '<json schema>'` reads each match into structured JSON, returned as the alert's `extracted`.
  - Webhooks are signed with Standard Webhooks headers; the agent skill reference shows how to verify them.
- Creating a monitor, or turning research or JSON output on, needs an API key without a spend cap; a capped key gets `403 monitoring_restricted`. Create monitors with your login key.
- Monitor is available on every plan until 1 January 2027, billed in credits. From then it needs a subscription plan.
- Agent skill reference `skills/valyu-cli/references/monitor.md`: commands, JSON usage, errors and webhook verification.

### Changed

- API errors in RFC 9457 form keep `hint`, `retryable`, `recovery` (such as `monitor_id` or `upgrade_url`), `field_errors` and `instance` in `--json` output, and print them as extra lines in the terminal. Errors from search, contents and DeepResearch are unchanged.
- Docs and the agent skill state prices in credits only.
