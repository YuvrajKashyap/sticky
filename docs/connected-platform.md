# Sticky Connected Platform

## Runtime Boundaries

Sticky is canonical. Google Tasks and Google Calendar are separate live sources:
connecting them never imports, copies, or mirrors anything into Sticky.

- Web requests authenticate with the Supabase session cookie or bearer token.
- Agent requests authenticate with a revocable, hashed Sticky API credential.
- Every mutation receives actor, request, scope, and idempotency context.
- Browser writes use `/api/v1/web/commands`; browser DML grants are revoked.
- Agent and provider writes use the same domain/repository boundary.
- Postgres triggers enqueue outbox work in the same transaction as list/task changes.
- Realtime Broadcast invalidates TanStack Query caches in open browsers.

## Public Endpoints

- `/api/health`: deployment and dependency health.
- `/api/v1/*`: authenticated versioned REST/RPC surface.
- `/api/mcp`: stateless Streamable HTTP MCP endpoint.
- `/api/webhooks/google/oauth`: Google OAuth callback.
- `/api/webhooks/*`: provider callback boundary.

Responses use `{ data, meta }`. Errors use
`{ error: { code, message, details, requestId } }`. Mutating agent, webhook,
workflow, and synchronization requests require an idempotency key.

## Data And Security

All app tables live in `sticky.*`. Owner-scoped data retains RLS for reads and
Realtime. Server-only integration credentials, API credential hashes,
idempotency records, and outbox rows have no public policies. Google refresh
tokens are encrypted with AES-256-GCM using `INTEGRATION_ENCRYPTION_KEY`.

The connected-platform migrations are additive. They add record versions,
reminders, legacy push-subscription storage, delivery receipts, integration
mappings and sync state, transactional outbox events, scoped API credentials,
and richer activity metadata without resetting existing lists or tasks. Sticky
does not expose or deliver web-push reminders.

## External Activation

Core Sticky can run with the base production environment. Provider connections
remain visibly disconnected until their credentials are supplied:

- Google Tasks and Calendar: live access through Google OAuth. An agent also
  needs the separate Google permissions described below.
- Poke task access: a one-time Sticky key connected to
  `https://sticky.yuvrajkashyap.com/api/mcp`. The first authenticated request
  binds that key to the `X-Poke-User-Id` supplied by Poke.
- Poke reminder delivery: `POKE_API_KEY` from Poke Kitchen.

Reminders are never automatic. A task has none until someone chooses one, and
choosing Off removes them all. A reminder more than 48 hours late is marked
failed instead of being sent.

The daily agenda is one message a day with Today and Overdue sections, at the
time and timezone set in Connections.

Poke reminders and agendas use one global key, so they are delivered only for the
account whose `sticky.users.role` is `owner`.

## Agent Permissions

Sticky and Google permissions are separate. `tasks:*` and `calendar:*` cover
Sticky only. Google needs `google:read`, `google:write`, or `google:destructive`.
Google starts off on the consent screen and when a new key is created, and only a
signed-in person can connect or disconnect Google.

The MCP tools `undo_recurring_completion` and `advance_recurring_tasks` no longer
exist. Use `set_occurrence_status` to correct one day. `delete_task` takes
`scope`: `occurrence` (the default) removes one day and `routine` ends the repeat.

## Cleanup

Undo records, finished request records, and other expired housekeeping rows are
removed after 60 days. Tasks, lists, events, and routine history are never
removed by cleanup.

Disconnecting an integration stops synchronization or delivery and never
deletes canonical Sticky data.

## Release Gates

Run `npm run verify`, then deploy and run `npm run launch:check` and
`npm run test:production-smoke`. A signed-in release check should exercise one
create, reload, edit, complete, restore, and delete lifecycle and confirm that
an API-created task appears in an already-open browser without a reload.
