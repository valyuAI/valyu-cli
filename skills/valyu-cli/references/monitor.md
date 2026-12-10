# Monitor

A monitor is a standing query. Every newly processed item from the sources it watches is scored against it, and each match is recorded as an **alert**. An alert can also send an email, fire a signed webhook, carry structured JSON read from the item (`extracted`) or, if you turn it on, start a DeepResearch task.

```bash
valyu monitor create "in vivo CRISPR base editing" --sources arxiv,pubmed --webhook-url https://example.com/hooks/valyu -q
```

## Before you create one

- **Plan:** Monitor is available on every plan until 1 January 2027, billed in credits; from then it needs a subscription plan. From 1 January 2027 every `monitor` command without a subscription plan, `create` and `resume` included, returns `403 subscription_required` with `recovery.upgrade_url`, and the organisation's existing monitors pause with `paused_reason: "subscription_required"`.
- **Any key works, and a capped key is the recommended way to bound spend.** A key minted with `valyu account keys create --cap <usd>` can create monitors, turn `--deep-research` on and set `--extract-schema`. A monitor's spend (daily source charges, JSON output, research it starts) counts against the cap of the key that created it.
- **Paused for credit:** when the creating key's cap or the organisation's balance cannot pay a charge, the monitor pauses itself instead of stopping silently. `paused_reason` says why (`spend_cap_reached`, `insufficient_credits`, or from 1 January 2027 `subscription_required`; `null` while active and when you paused it), `valyu monitor get` prints `Paused: spend cap reached`, `Paused: insufficient credits` or `Paused: by you`, the owner gets one email and a webhook gets one `monitor.paused` event. Raise the key's cap on the platform API keys page (https://platform.valyu.ai/user/account/apikeys) or `valyu account topup <usd>`, then `valyu monitor resume <id>`.
- **Cost:** an active monitor is billed every day for each source it watches. Omitting `--sources` (or `update --clear-sources`) watches **every** source on offer, so it costs the most. Pin the sources you need, and pause monitors you are not using.
- **Two independent choices, both off by default.** `digest` decides when you hear about matches: off (`null`) delivers each match as it happens, on batches them into one delivery per run. `deep_research` decides whether a paid DeepResearch task runs: off (`null`), or on with one report per match (no digest) or one per digest run. `valyu monitor get` prints them as `Delivery:` and `DeepResearch:`.
- **DeepResearch turns on only with `--deep-research`.** `--mode`, `--research-query` and `--research-settings` without it are rejected before any request, so they never start paid research by accident. Research is billed as a normal DeepResearch task.
- **A digest without research is free.** `--digest day` with research off groups each run's matches into one `monitor.digest` webhook (`deepresearch_id: null`) and, with `--email-alerts`, one digest email per run.

## Commands

| Command | Does |
|---|---|
| `valyu monitor create "<query>" [options]` | Create a monitor (each match as it happens, no research, unless you pass `--digest` / `--deep-research`) |
| `valyu monitor list [-n 50] [--offset 0]` | List the organisation's monitors, newest first |
| `valyu monitor get <id>` | Read one monitor |
| `valyu monitor update <id> [options]` | Change only the flags you pass |
| `valyu monitor pause <id>` / `resume <id>` | Stop or restart matching and daily billing. `resume` returns `402` when today's charge cannot be paid |
| `valyu monitor delete <id>` | Delete it (its alerts stay readable) |
| `valyu monitor webhook test <id>` | Send one signed `monitor.test` event now |
| `valyu monitor webhook rotate <id>` | New webhook secret; the old one stops working at once |
| `valyu monitor alerts list [--monitor-id <id>] [--status <s>] [--since <iso>] [--until <iso>]` | Matched alerts, newest first |
| `valyu monitor alerts get <alert-id>` | Read one alert |
| `valyu monitor feedback submit <alert-id> --match` / `--no-match [--feedback "..."]` | Mark an alert as a good match or a false positive |
| `valyu monitor feedback get` / `delete <alert-id>` | Read or remove that feedback |
| `valyu monitor feedback list <monitor-id>` | All feedback for one monitor |

`monitors` is an alias of `monitor`.

### create / update options

| Option | Meaning |
|---|---|
| `--name <name>` | Label (1-120 chars). Not used for matching. `update --clear-name` removes it |
| `--sources <list>` | Comma-separated sources to pin, e.g. `arxiv,pubmed,biorxiv,medrxiv,chemrxiv,clinicaltrials,patents_us,patents_eu`. The server validates them, so a source it does not offer comes back as `400 invalid_request` naming the ones it does |
| `--clear-sources` (update) | Remove the pins: watch, and pay for, every offered source |
| `--paused` (create) | Create it paused |
| `--webhook-url <https url>` | Signed webhook per event. `update --clear-webhook` removes the URL and secret |
| `--pause-at <iso>` | Auto-pause at this time (with timezone). `update --clear-pause-at` removes it |
| `--email-alerts` / `--no-email-alerts` | Email each match, or one digest email per run for a digest with research off (not with a digest and research both on) |
| `--email-recipients <emails>` | Organisation members to email (default: the monitor's owner). `update --clear-email-recipients` reverts to the owner |
| `--digest day\|week\|month` | Batch matches into one delivery per run (`digest.every`) |
| `--digest-at HH:00` | Digest hour, 24-hour (default `09:00`) |
| `--digest-timezone <iana>` | Digest timezone (default `UTC`) |
| `--digest-days 1,4` | Weekly: 1 (Mon) to 7 (Sun). Monthly: 1 to 28. Default `1`; not for `day` |
| `--no-digest` (update) | Turn the digest off: each match as it happens (`digest: null`) |
| `--deep-research` | Turn paid DeepResearch on (`deep_research: {}`), or change its options on a monitor that has it on |
| `--no-deep-research` (update) | Turn DeepResearch off (`deep_research: null`); its stored mode, brief and settings come back if you turn it on again |
| `--mode instant\|fast\|standard\|heavy\|max` | DeepResearch mode (default `standard`). Needs `--deep-research` |
| `--research-query <text>` | Custom research brief (up to 10,000 chars). Needs `--deep-research` |
| `--research-settings <json>` | JSON object of extra DeepResearch task fields. Needs `--deep-research`. On `update` it replaces the stored settings whole |
| `--extract-schema <json>` | JSON output: read each match into this JSON Schema (`"type": "object"` or `"array"` at the top, at least one property, at most 5,000 chars). 2 credits per match. Not with `--digest` or `--deep-research` |
| `--clear-extract` (update) | Turn JSON output off |

Any digest flag sends a `digest` object, so `--digest-at 18:00` alone is a daily digest at 18:00; on `update` the keys merge into the stored schedule and turn a digest on if the monitor had none. Research turns on only with `--deep-research`, on `create` and `update` alike; on `update`, `--deep-research --mode fast` changes only the mode of a monitor that already has research on. `--no-digest` and `--no-deep-research` reject the options they would contradict.

## Agent usage

Every command prints JSON when stdout is not a terminal, with `--json`, or with `-q` (no spinners).

```bash
# Create (each match as it happens, no research), keep the id and the webhook secret (the secret is shown only in this response)
OUT=$(valyu monitor create "solid-state battery electrolytes" --sources arxiv,chemrxiv \
  --webhook-url https://example.com/hooks/valyu -q)
ID=$(echo "$OUT" | jq -r .id)
SECRET=$(echo "$OUT" | jq -r .webhook_secret)

# Check the webhook works before relying on it
valyu monitor webhook test "$ID" -q          # {"delivered":true,"status_code":200,"error":null}

# Read new matches since a checkpoint
valyu monitor alerts list --monitor-id "$ID" --since 2026-12-01T00:00:00Z -q | jq '.alerts[] | {id, score, title: .item.title, url: .item.url}'

# Free daily digest: one digest email per run at 09:00 London time, no research
valyu monitor update "$ID" --digest day --digest-at 09:00 --digest-timezone Europe/London --email-alerts -q
valyu monitor get "$ID" -q | jq '{digest, deep_research}'
# {"digest":{"every":"day","at":"09:00","timezone":"Europe/London","days":null,"next_run_at":"..."},"deep_research":null}

# Turn paid research on (one report per digest run), then off again
valyu monitor update "$ID" --no-email-alerts --deep-research --mode fast -q
valyu monitor update "$ID" --no-deep-research -q

# Back to each match as it happens
valyu monitor update "$ID" --no-digest -q

# Why is it paused? null means you paused it
valyu monitor get "$ID" -q | jq '{active, paused_reason}'
# {"active":false,"paused_reason":"spend_cap_reached"}

# Teach the matcher
valyu monitor feedback submit <alert-id> --no-match --feedback "Review article, not primary research" -q

# Structured JSON per match instead of research (2 credits per match)
TRIALS=$(valyu monitor create "Phase 3 trials of GLP-1 drugs" --sources clinicaltrials -q \
  --extract-schema '{"type":"object","properties":{"sponsor":{"type":"string"},"drug":{"type":"string"},"enrollment":{"type":"integer","nullable":true}}}' \
  | jq -r .id)
valyu monitor alerts list --monitor-id "$TRIALS" -q | jq '.alerts[] | {id, title: .item.title, extracted}'
```

Alert `status` values: `alert_only` (research off), `scheduled` (waiting for the next digest run), `starting`, `started` (`deepresearch_id` is set), `failed`, `skipped`.

## Errors

Monitor errors are RFC 9457 problem details. With `--json` (or `-q`, or piped stdout) the CLI writes them to stderr with every field kept:

```json
{
  "error": {
    "message": "You already have a monitor with this query and these settings.",
    "code": "monitor_exists",
    "hint": "Change the existing monitor (PATCH /v1/monitor/{id}), or give the new one different settings.",
    "retryable": false,
    "recovery": { "monitor_id": "8f3c2a10-5b1e-4c3a-9d2e-7a1b6c0d4e11" },
    "instance": "tx_..."
  }
}
```

`instance` is the request's transaction id; quote it when you contact support. For the two `402` codes the CLI adds the command that fixes it to `hint`. In a terminal the same fields print as `Hint:`, `Existing monitor:`, `Upgrade:`, `Not members:`, `Field <name>:` and `Request ID:` lines.

| Code | Status | What to do |
|---|---|---|
| `invalid_request` | 400 | Fix the fields named in `field_errors` (dotted paths such as `digest.at` or `deep_research.settings`) |
| `subscription_required` | 403 | From 1 January 2027 only: any monitor command without a subscription plan. Choose a plan at `recovery.upgrade_url`, then retry |
| `spend_cap_reached` | 402 | `create` / `resume`: the key's spend cap cannot pay today's charge. Raise the key's cap on the platform API keys page, or use a key with room left |
| `insufficient_credits` | 402 | `create` / `resume`: the organisation's balance cannot pay today's charge. `valyu account topup <usd>`, then retry |
| `monitor_not_found` / `alert_not_found` | 404 | Check the id with `valyu monitor list` / `alerts list` |
| `monitor_exists` | 409 | A monitor with this query and settings exists: `valyu monitor update <recovery.monitor_id> ...`. On a retried `create` the first call succeeded and its webhook secret was lost with that response: run `valyu monitor webhook rotate <recovery.monitor_id>` for a new one |
| `monitor_limit_reached` | 409 | Delete a monitor first |
| `webhook_not_configured` | 409 | Set `--webhook-url` before `webhook test` / `rotate` |
| `email_recipient_not_member` | 422 | Invite the addresses in `recovery.not_members`, or drop them |
| `upstream_unavailable` / `upstream_error` / `internal_error` | 5xx | `retryable: true`; nothing was changed, retry shortly |

## Verifying webhooks

Monitor webhooks follow [Standard Webhooks](https://www.standardwebhooks.com). Each POST carries:

| Header | Value |
|---|---|
| `webhook-id` | Delivery id. Use it to drop duplicates |
| `webhook-timestamp` | Unix seconds |
| `webhook-signature` | `v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<raw body>">` |
| `X-Valyu-Event` | `monitor.alert`, `monitor.digest`, `monitor.paused` or `monitor.test` |

The HMAC key is the `webhook_secret` (64 hex characters) **base64-decoded**, exactly as the Standard Webhooks libraries do, so you can pass the secret to them as it is (there is no `whsec_` prefix). Verify against the raw request body before parsing it, reject old timestamps, and return a `2xx` quickly.

```ts
import crypto from 'node:crypto';

export function verifyValyuWebhook(
  rawBody: string,
  headers: Record<string, string | undefined>,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatures = headers['webhook-signature'];
  if (!id || !timestamp || !signatures) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest('base64');
  return signatures.split(' ').some((entry) => {
    const [version, signature] = entry.split(',');
    return (
      version === 'v1' &&
      signature?.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    );
  });
}
```

With a library instead: `new Webhook(secret).verify(rawBody, headers)` from the `standardwebhooks` package (npm or PyPI).

`valyu monitor webhook rotate <id>` returns a new secret and invalidates the old one immediately, so update your receiver at the same time.

When the system pauses a monitor because the creating key's spend cap or the organisation's balance cannot pay, the webhook gets one `monitor.paused` event per pause:

```json
{"type": "monitor.paused", "monitor_id": "8f3c2a10-5b1e-4c3a-9d2e-7a1b6c0d4e11", "paused_reason": "spend_cap_reached", "paused_at": "2026-12-10T00:05:00Z"}
```
