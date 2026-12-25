import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const migrationsDir = path.join(root, "supabase", "migrations");

// Every Sticky table and how it is protected. "server" tables have no policy
// and no browser grant: only the service role can touch them.
const expectedTables = {
  allowed_emails: "server",
  api_credentials: "owner",
  calendar_events: "owner",
  calendars: "owner",
  deleted_snapshots: "server",
  idempotency_records: "server",
  integration_accounts: "owner",
  integration_calendar_links: "owner",
  integration_calendar_sync_state: "owner",
  integration_event_links: "owner",
  integration_list_links: "owner",
  integration_sync_state: "owner",
  integration_task_links: "owner",
  lists: "owner",
  notification_deliveries: "owner",
  oauth_codes: "server",
  oauth_grants: "server",
  oauth_refresh_tokens: "server",
  outbox_events: "server",
  push_subscriptions: "owner",
  routine_schedule_versions: "owner",
  routine_templates: "owner",
  subtasks: "owner",
  task_activity: "owner",
  task_recurrence_rules: "owner",
  task_reminders: "owner",
  tasks: "owner",
  user_preferences: "owner",
  user_state: "owner",
  users: "owner",
};

// Browsers write through the web command route, so only these stay callable.
const authenticatedRpcAllowlist = new Set([
  "bootstrap_current_user",
  "is_active_user",
  "reconcile_my_routines",
]);

const requiredHardeningMigration =
  "20260614031937_sticky_harden_security_definer_search_paths.sql";

const failures = [];
const passes = [];

function pass(message) {
  passes.push(message);
  console.log(`PASS ${message}`);
}

function fail(message) {
  failures.push(message);
  console.log(`FAIL ${message}`);
}

/** Split on top-level semicolons, leaving quoted text and $$ bodies whole and dropping comments. */
function splitStatements(sql) {
  const statements = [];
  let current = "";
  let index = 0;
  while (index < sql.length) {
    const rest = sql.slice(index);
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end;
      continue;
    }
    if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", index + 2);
      index = end === -1 ? sql.length : end + 2;
      continue;
    }
    const quote = rest.match(/^\$(?:[a-z_][a-z0-9_]*)?\$/i)?.[0] ?? (/^['"]/.test(rest) ? rest[0] : null);
    if (quote) {
      const end = sql.indexOf(quote, index + quote.length);
      const next = end === -1 ? sql.length : end + quote.length;
      current += sql.slice(index, next);
      index = next;
      continue;
    }
    if (sql[index] === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
    } else {
      current += sql[index];
    }
    index += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

/** The statement without its function body or literals, so words inside code are not read as DDL. */
function outline(statement) {
  return statement.replace(/\$([a-z_][a-z0-9_]*)?\$[\s\S]*?\$\1\$/gi, "$body$").replace(/\s+/g, " ").trim();
}

function names(value) {
  return value.split(",").map((name) => name.trim().replace(/"/g, "").toLowerCase()).filter(Boolean);
}

const typeAliases = [
  [/^timestamp with time zone/, "timestamptz"],
  [/^time without time zone/, "time"],
  [/^(int|int4)(?=$|\[)/, "integer"],
  [/^int8(?=$|\[)/, "bigint"],
  [/^bool(?=$|\[)/, "boolean"],
];

/** "p_id uuid default null, p_at timestamptz" and "uuid, timestamp with time zone" give the same key. */
function signature(name, args) {
  const types = [];
  let depth = 0;
  let part = "";
  for (const character of `${args},`) {
    if (character === "," && depth === 0) {
      let type = part.trim().toLowerCase().replace(/\s+(default\b|=)[\s\S]*$/, "").replace(/^(in|variadic)\s+/, "");
      // "name type" drops the name; a bare multi-word type keeps its first word.
      if (/^[a-z_]\w* \S/.test(type) && !/^(timestamp|time|double|character|bit) /.test(type)) type = type.replace(/^\w+ /, "");
      for (const [pattern, replacement] of typeAliases) type = type.replace(pattern, replacement);
      if (type) types.push(type);
      part = "";
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    part += character;
  }
  return `${name.toLowerCase()}(${types.join(", ")})`;
}

/** Every sticky.name(args) in a clause, with balanced parentheses. */
function functionReferences(clause) {
  const found = [];
  const pattern = /sticky\.([a-z_][a-z0-9_]*)\s*\(/gi;
  let match;
  while ((match = pattern.exec(clause))) {
    let depth = 1;
    let end = pattern.lastIndex;
    while (end < clause.length && depth > 0) {
      if (clause[end] === "(") depth += 1;
      if (clause[end] === ")") depth -= 1;
      end += 1;
    }
    found.push({ key: signature(match[1], clause.slice(pattern.lastIndex, end - 1)), end });
    pattern.lastIndex = end;
  }
  return found;
}

/** Replay the migrations' function statements to learn the final definitions and grants. */
function replayFunctions(statements) {
  const functions = new Map();
  for (const statement of statements) {
    const text = outline(statement);
    if (/^create (or replace )?function sticky\./i.test(text)) {
      const [{ key, end }] = functionReferences(text);
      const options = text.slice(end);
      functions.set(key, {
        // A replacement keeps its grants in Postgres. Requiring a fresh revoke
        // is stricter and keeps every migration readable on its own.
        grants: new Set(["public"]),
        definer: /\bsecurity definer\b/i.test(options),
        emptySearchPath: /\bset search_path (=|to) ''/i.test(options),
      });
      continue;
    }
    if (/^drop function/i.test(text)) {
      for (const { key } of functionReferences(text)) functions.delete(key);
      continue;
    }
    if (/^alter function sticky\./i.test(text)) {
      const [{ key, end }] = functionReferences(text);
      const known = functions.get(key);
      if (!known) { fail(`alter function names an unknown function sticky.${key}`); continue; }
      const options = text.slice(end);
      if (/\bsecurity definer\b/i.test(options)) known.definer = true;
      if (/\bsecurity invoker\b/i.test(options)) known.definer = false;
      if (/\bset search_path (=|to) ''/i.test(options)) known.emptySearchPath = true;
      continue;
    }
    const change = text.match(/^(grant|revoke) (?:execute|all(?: privileges)?) on (all functions in schema sticky|functions? [\s\S]+) (?:to|from) ([a-z_", ]+)$/i);
    if (!change) continue;
    const keys = /^all functions/i.test(change[2]) ? [...functions.keys()] : functionReferences(change[2]).map(({ key }) => key);
    for (const key of keys) {
      const known = functions.get(key);
      if (!known) { fail(`${change[1].toLowerCase()} names an unknown function sticky.${key}`); continue; }
      for (const role of names(change[3])) {
        if (change[1].toLowerCase() === "grant") known.grants.add(role);
        else known.grants.delete(role);
      }
    }
  }
  return functions;
}

function report(problems, success) {
  if (problems.length) problems.forEach(fail);
  else pass(success);
}

function checkObjectScope(outlines) {
  const tables = new Set();
  const badSchemas = [];
  const grantsToAnon = [];
  for (const text of outlines) {
    const schema = text.match(/^create schema (?:if not exists )?([a-z_][a-z0-9_]*)/i);
    if (schema && schema[1].toLowerCase() !== "sticky") badSchemas.push(`migration creates non-Sticky schema ${schema[1]}`);
    const created = text.match(/^create (?:unlogged )?table (?:if not exists )?(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)/i);
    if (created) tables.add(`${(created[1] ?? "public").toLowerCase()}.${created[2].toLowerCase()}`);
    const dropped = text.match(/^drop table (?:if exists )?([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)/i);
    if (dropped) tables.delete(dropped[1].toLowerCase());
    if (/^grant\b/i.test(text) && /\bto\b.*\banon\b/i.test(text)) grantsToAnon.push(`migration grants privileges to anon: ${text}`);
  }
  report(badSchemas, "migrations only create the Sticky schema");
  report([...tables].filter((table) => !table.startsWith("sticky.")).map((table) => `migration creates table outside sticky.*: ${table}`),
    "all app tables are created in sticky.*");
  report([
    ...Object.keys(expectedTables).filter((table) => !tables.has(`sticky.${table}`)).map((table) => `missing expected table creation for sticky.${table}`),
    ...[...tables].filter((table) => table.startsWith("sticky.") && !(table.slice(7) in expectedTables)).map((table) => `${table} is not listed in expectedTables; decide how it is protected`),
  ], `all ${Object.keys(expectedTables).length} Sticky tables are present and accounted for`);
  report(grantsToAnon, "migrations do not grant Sticky privileges to anon");
}

function checkRls(outlines) {
  const enabled = new Set();
  const policies = new Map();
  const problems = [];
  for (const text of outlines) {
    const rls = text.match(/^alter table (?:only )?sticky\.([a-z0-9_]+) (enable|disable) row level security/i);
    if (rls) {
      if (rls[2].toLowerCase() === "enable") enabled.add(rls[1].toLowerCase());
      else enabled.delete(rls[1].toLowerCase());
    }
    const policy = text.match(/^(create|drop) policy (?:if exists )?("[^"]+"|\S+) on sticky\.([a-z0-9_]+)/i);
    if (policy) {
      const table = policy[3].toLowerCase();
      if (!policies.has(table)) policies.set(table, new Set());
      if (policy[1].toLowerCase() === "create") policies.get(table).add(policy[2]);
      else policies.get(table).delete(policy[2]);
    }
  }
  for (const [table, access] of Object.entries(expectedTables)) {
    if (!enabled.has(table)) problems.push(`missing RLS enablement for sticky.${table}`);
    const count = policies.get(table)?.size ?? 0;
    if (access === "server" && count) problems.push(`server-only table sticky.${table} has a row policy`);
    if (access === "owner" && !count) problems.push(`sticky.${table} has no owner policy`);
  }
  report(problems, "every Sticky table enables RLS and matches its owner or server-only policy");
}

function checkFunctions(statements) {
  const functions = [...replayFunctions(statements)].sort(([first], [second]) => first.localeCompare(second));
  report(functions.filter(([, item]) => item.definer && !item.emptySearchPath).map(([key]) => `security-definer function sticky.${key} does not use search_path = ''`),
    "final security-definer functions use empty pinned search paths");
  report(functions.filter(([, item]) => item.grants.has("public") || item.grants.has("anon")).map(([key]) => `final execute grants leave sticky.${key} callable by public or anon`),
    `final execute grants leave none of ${functions.length} Sticky functions callable by public or anon`);
  const callable = new Set(functions.filter(([, item]) => item.grants.has("authenticated")).map(([key]) => key.split("(")[0]));
  report([
    ...[...callable].filter((name) => !authenticatedRpcAllowlist.has(name)).map((name) => `sticky.${name} is unexpectedly executable by authenticated`),
    ...[...authenticatedRpcAllowlist].filter((name) => !callable.has(name)).map((name) => `the authenticated allowlist still names sticky.${name}, which browsers cannot call`),
  ], "authenticated RPC execute grants match the Sticky allowlist exactly");
}

async function main() {
  console.log("Sticky schema check");

  const fileNames = (await readdir(migrationsDir))
    .filter((fileName) => fileName.endsWith(".sql"))
    .sort();

  if (fileNames.includes(requiredHardeningMigration)) {
    pass(`${requiredHardeningMigration} is present`);
  } else {
    fail(`${requiredHardeningMigration} is missing`);
  }

  const migrations = await Promise.all(
    fileNames.map(async (fileName) => ({
      fileName,
      contents: await readFile(path.join(migrationsDir, fileName), "utf8"),
    })),
  );
  const statements = migrations.flatMap((migration) => splitStatements(migration.contents));

  const outlines = statements.map(outline);

  checkObjectScope(outlines);
  checkRls(outlines);
  checkFunctions(statements);

  console.log("");
  console.log(`Summary: ${passes.length} passed, ${failures.length} failed`);

  if (failures.length) {
    process.exitCode = 1;
  }
}

await main();
