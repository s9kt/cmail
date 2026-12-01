import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_ROOT = process.cwd();
const ENV_FILE_PATH = path.join(REPO_ROOT, ".env");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "migrations");

const D1_NAME = "cmail-db";
const R2_NAME = "cmail-blobs";
const KV_TITLE = "cmail-oauth-kv";
const QUEUE_NAME = "cmail-jobs";

const ACCESS_BYPASS_PATHS = [
  "/mcp",
  "/mcp/*",
  "/.well-known/*",
  "/token",
  "/oauth/register",
  "/api/v1/health",
] as const;

interface CliOptions {
  domain?: string;
  hostname?: string;
  email?: string;
  aiGateway?: string;
  dryRun: boolean;
  yes: boolean;
  help: boolean;
}

interface ResolvedConfig {
  domain: string;
  hostname: string;
  email: string;
  aiGateway?: string;
  dryRun: boolean;
  yes: boolean;
}

interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface WranglerConfig {
  [key: string]: unknown;
  d1_databases?: Array<{
    binding: string;
    database_name: string;
    database_id: string;
    migrations_dir?: string;
  }>;
  r2_buckets?: Array<{
    binding: string;
    bucket_name: string;
  }>;
  kv_namespaces?: Array<{
    binding: string;
    id: string;
  }>;
  queues?: {
    producers?: Array<{ binding: string; queue: string }>;
    consumers?: Array<{ queue: string; max_batch_size?: number; max_retries?: number }>;
  };
  routes?: Array<{
    pattern: string;
    custom_domain?: boolean;
  }>;
  addresses?: string[];
  vars?: Record<string, string>;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { dryRun: false, yes: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--yes" || arg === "-y") opts.yes = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--domain" && argv[i + 1]) opts.domain = argv[++i];
    else if (arg.startsWith("--domain=")) opts.domain = arg.slice("--domain=".length);
    else if (arg === "--hostname" && argv[i + 1]) opts.hostname = argv[++i];
    else if (arg.startsWith("--hostname=")) opts.hostname = arg.slice("--hostname=".length);
    else if (arg === "--email" && argv[i + 1]) opts.email = argv[++i];
    else if (arg.startsWith("--email=")) opts.email = arg.slice("--email=".length);
    else if (arg === "--ai-gateway" && argv[i + 1]) opts.aiGateway = argv[++i];
    else if (arg.startsWith("--ai-gateway=")) opts.aiGateway = arg.slice("--ai-gateway=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function printUsage(): void {
  console.log(`cmail zero-dashboard Cloudflare setup (powered by cf CLI)

Usage:
  pnpm run setup -- [options]

Options:
  --domain <domain>       Apex Cloudflare zone domain (e.g. pranav.lol)
  --hostname <host>       Custom Worker hostname (default: mail.<domain>)
  --email <address>       Owner email for Cloudflare Access & default mailbox
  --ai-gateway <name>     Optional Cloudflare AI Gateway ID to create & bind
  --dry-run               Print exact cf commands without mutating anything
  --yes, -y               Skip interactive confirmation prompts
  --help, -h              Show this help message
`);
}

function quoteArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:@=,*+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function formatCommand(bin: string, args: string[]): string {
  return [bin, ...args.map(quoteArg)].join(" ");
}

async function runCf(
  cfArgs: string[],
  options: { dryRun: boolean; allowFailure?: boolean; quiet?: boolean },
): Promise<CommandResult> {
  const args = ["exec", "cf", ...cfArgs];
  const rendered = formatCommand("pnpm", args);
  if (options.dryRun) {
    console.log(`  [dry-run] ${rendered}`);
    return { stdout: "", stderr: "", exitCode: 0 };
  }
  if (!options.quiet) {
    console.log(`  $ ${rendered}`);
  }
  try {
    const { stdout, stderr } = await execFileAsync("pnpm", args, {
      cwd: REPO_ROOT,
      env: process.env,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const execErr = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    const stdout = execErr.stdout ?? "";
    const stderr = execErr.stderr ?? execErr.message ?? "";
    const exitCode = typeof execErr.code === "number" ? execErr.code : 1;
    if (options.allowFailure) {
      return { stdout, stderr, exitCode };
    }
    throw new Error(`Command failed (${exitCode}): ${rendered}\n${stderr || stdout}`.trim());
  }
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Strip `result_info: {...}\n` header printed by `cf` list commands
  const cleaned = trimmed.replace(/^result_info:\s*\{[^\n]*\}\s*\n/m, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf("{");
    const startArr = cleaned.indexOf("[");
    const start =
      startObj === -1
        ? startArr
        : startArr === -1
          ? startObj
          : Math.min(startObj, startArr);
    if (start === -1) return null;
    try {
      return JSON.parse(cleaned.slice(start));
    } catch {
      return null;
    }
  }
}

function unwrapResult(parsed: unknown): unknown {
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if ("result" in obj) return obj.result;
  }
  return parsed;
}

function stripJsoncComments(raw: string): string {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function isAlreadyExistsError(output: string): boolean {
  return /already exists|duplicate|in use|409|10004|10014|7406/i.test(output);
}

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

async function resolveInteractiveConfig(opts: CliOptions): Promise<ResolvedConfig> {
  if (opts.domain && opts.email) {
    const domain = opts.domain.trim().toLowerCase();
    return {
      domain,
      hostname: (opts.hostname ?? `mail.${domain}`).trim().toLowerCase(),
      email: opts.email.trim().toLowerCase(),
      aiGateway: opts.aiGateway?.trim() || undefined,
      dryRun: opts.dryRun,
      yes: opts.yes,
    };
  }

  if (opts.yes || !process.stdin.isTTY) {
    throw new Error(
      "Missing required flags in non-interactive mode. Provide --domain <domain> and --email <owner@domain>.",
    );
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let suggestedDomain = opts.domain ?? "";
    if (!suggestedDomain && !opts.dryRun) {
      const zonesRes = await runCf(["zones", "list"], { dryRun: false, allowFailure: true, quiet: true });
      const zones = unwrapResult(tryParseJson(zonesRes.stdout));
      if (Array.isArray(zones) && zones.length > 0) {
        const names = zones
          .map((z) => (z && typeof z === "object" && "name" in z ? String((z as { name: unknown }).name) : ""))
          .filter(Boolean);
        if (names.length > 0) {
          console.log(`Discovered Cloudflare zones: ${names.join(", ")}`);
          suggestedDomain = names[0];
        }
      }
    }

    const domainAnswer =
      opts.domain ??
      (await rl.question(`Apex Cloudflare domain${suggestedDomain ? ` [${suggestedDomain}]` : ""}: `));
    const domain = (domainAnswer.trim() || suggestedDomain).toLowerCase();
    if (!domain) throw new Error("A Cloudflare domain is required.");

    const defaultHostname = opts.hostname ?? `mail.${domain}`;
    const hostname = ((opts.hostname ?? (await rl.question(`Custom hostname [${defaultHostname}]: `))).trim() || defaultHostname).toLowerCase();

    const defaultEmail = opts.email ?? `me@${domain}`;
    const email = ((opts.email ?? (await rl.question(`Owner email [${defaultEmail}]: `))).trim() || defaultEmail).toLowerCase();

    const aiGatewayAnswer =
      opts.aiGateway !== undefined
        ? opts.aiGateway
        : await rl.question("Optional AI Gateway ID (leave blank to skip): ");
    const aiGateway = aiGatewayAnswer.trim() || undefined;

    if (!opts.yes && !opts.dryRun) {
      const confirm = await rl.question(`\nProceed with provisioning cmail for ${hostname} (${email})? [y/N] `);
      if (!/^y(es)?$/i.test(confirm.trim())) {
        console.log("Aborted.");
        process.exit(0);
      }
    }

    return { domain, hostname, email, aiGateway, dryRun: opts.dryRun, yes: opts.yes };
  } finally {
    rl.close();
  }
}

async function writeEnvFile(
  updates: {
    d1DatabaseId?: string;
    kvNamespaceId?: string;
    r2Enabled: boolean;
    queuesEnabled: boolean;
    domain: string;
    hostname: string;
    email: string;
    accessTeamDomain?: string;
    accessAud?: string;
    aiGatewayId?: string;
  },
  dryRun: boolean,
): Promise<void> {
  const lines = [
    "# Local cmail deployment configuration (gitignored; see example.env)",
    `CMAIL_DOMAIN=${updates.domain}`,
    `CMAIL_HOSTNAME=${updates.hostname}`,
    `CMAIL_OWNER_EMAIL=${updates.email}`,
    "",
    `CMAIL_D1_DATABASE_NAME=${D1_NAME}`,
    `CMAIL_D1_DATABASE_ID=${updates.d1DatabaseId ?? "<d1-database-id>"}`,
    `CMAIL_OAUTH_KV_ID=${updates.kvNamespaceId ?? "<oauth-kv-id>"}`,
    "",
    `CMAIL_R2_ENABLED=${updates.r2Enabled ? "true" : "false"}`,
    `CMAIL_R2_BUCKET_NAME=${R2_NAME}`,
    `CMAIL_QUEUES_ENABLED=${updates.queuesEnabled ? "true" : "false"}`,
    `CMAIL_QUEUE_NAME=${QUEUE_NAME}`,
    "",
    `CMAIL_CF_ACCESS_TEAM_DOMAIN=${updates.accessTeamDomain ?? ""}`,
    `CMAIL_CF_ACCESS_AUD=${updates.accessAud ?? ""}`,
    `CMAIL_AI_GATEWAY_ID=${updates.aiGatewayId ?? ""}`,
    "CMAIL_DEV_AUTH_BYPASS=false",
    "",
  ];

  if (dryRun) {
    console.log("  [dry-run] Would write .env:");
    for (const line of lines) {
      if (line) console.log(`    ${line}`);
    }
    return;
  }

  await fs.writeFile(ENV_FILE_PATH, lines.join("\n"), "utf8");
  console.log("  Updated .env");
}

async function step1VerifyAuthAndZone(cfg: ResolvedConfig): Promise<{ zoneId: string }> {
  console.log("\n[1/7] Verifying Cloudflare CLI auth and discovering zone...");
  const authRes = await runCf(["auth", "whoami", "--json"], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });

  if (!cfg.dryRun && authRes.exitCode !== 0) {
    throw new Error(
      "Cloudflare CLI is not authenticated.\nRun `pnpm exec cf auth login` or export `CLOUDFLARE_API_TOKEN` and re-run `pnpm run setup`.",
    );
  }

  const zoneRes = await runCf(["zones", "list", "--name", cfg.domain], {
    dryRun: cfg.dryRun,
    allowFailure: false,
  });

  if (cfg.dryRun) {
    return { zoneId: "<zone-id>" };
  }

  const zones = unwrapResult(tryParseJson(zoneRes.stdout));
  const match = Array.isArray(zones)
    ? zones.find(
        (z) =>
          z &&
          typeof z === "object" &&
          "name" in z &&
          String((z as { name: unknown }).name).toLowerCase() === cfg.domain,
      )
    : null;
  const zoneId =
    match && typeof match === "object" && "id" in match ? String((match as { id: unknown }).id) : "";
  if (!zoneId) {
    throw new Error(`Zone "${cfg.domain}" was not found in your Cloudflare account.`);
  }
  console.log(`  Verified active zone: ${cfg.domain} (${zoneId})`);
  return { zoneId };
}

async function step2ProvisionStorage(cfg: ResolvedConfig): Promise<{
  d1DatabaseId: string;
  kvNamespaceId: string;
  r2Enabled: boolean;
  queuesEnabled: boolean;
  queueId: string | null;
}> {
  console.log("\n[2/7] Provisioning D1, KV, R2, and Queue via cf CLI...");

  // D1
  let d1DatabaseId = "<d1-database-id>";
  const d1ListRes = await runCf(["d1", "list"], { dryRun: cfg.dryRun, allowFailure: true });
  let existingD1: string | null = null;
  if (!cfg.dryRun && d1ListRes.exitCode === 0) {
    const list = unwrapResult(tryParseJson(d1ListRes.stdout));
    if (Array.isArray(list)) {
      const found = list.find(
        (db) => db && typeof db === "object" && (db as { name?: unknown }).name === D1_NAME,
      );
      if (found && typeof found === "object" && "uuid" in found) {
        existingD1 = String((found as { uuid: unknown }).uuid);
      }
    }
  }
  if (existingD1) {
    d1DatabaseId = existingD1;
    console.log(`  Reusing existing D1 database ${D1_NAME} (${d1DatabaseId})`);
  } else {
    const d1Create = await runCf(["d1", "create", "--name", D1_NAME], { dryRun: cfg.dryRun });
    if (!cfg.dryRun) {
      const parsed = unwrapResult(tryParseJson(d1Create.stdout)) as { uuid?: string } | null;
      if (!parsed?.uuid) throw new Error(`Could not parse D1 UUID from: ${d1Create.stdout}`);
      d1DatabaseId = parsed.uuid;
    }
  }

  // KV
  let kvNamespaceId = "<oauth-kv-id>";
  const kvListRes = await runCf(["kv", "namespaces", "list"], { dryRun: cfg.dryRun, allowFailure: true });
  let existingKv: string | null = null;
  if (!cfg.dryRun && kvListRes.exitCode === 0) {
    const list = unwrapResult(tryParseJson(kvListRes.stdout));
    if (Array.isArray(list)) {
      const found = list.find(
        (ns) =>
          ns &&
          typeof ns === "object" &&
          typeof (ns as { title?: unknown }).title === "string" &&
          ((ns as { title: string }).title === KV_TITLE ||
            (ns as { title: string }).title.endsWith("OAUTH_KV")),
      );
      if (found && typeof found === "object" && "id" in found) {
        existingKv = String((found as { id: unknown }).id);
      }
    }
  }
  if (existingKv) {
    kvNamespaceId = existingKv;
    console.log(`  Reusing existing KV namespace ${KV_TITLE} (${kvNamespaceId})`);
  } else {
    const kvCreate = await runCf(["kv", "namespaces", "create", "--title", KV_TITLE], {
      dryRun: cfg.dryRun,
    });
    if (!cfg.dryRun) {
      const parsed = unwrapResult(tryParseJson(kvCreate.stdout)) as { id?: string } | null;
      if (!parsed?.id) throw new Error(`Could not parse KV ID from: ${kvCreate.stdout}`);
      kvNamespaceId = parsed.id;
    }
  }

  // R2 (optional on Free accounts if not yet activated in Dashboard)
  let r2Enabled = true;
  const r2Create = await runCf(["r2", "buckets", "create", "--name", R2_NAME], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });
  if (!cfg.dryRun && r2Create.exitCode !== 0) {
    const errText = `${r2Create.stdout}\n${r2Create.stderr}`;
    if (isAlreadyExistsError(errText)) {
      console.log(`  Reusing existing R2 bucket ${R2_NAME}`);
    } else if (/10042|enable R2/i.test(errText)) {
      r2Enabled = false;
      console.log("  Note: R2 is not enabled on this account yet; continuing without R2 (D1-only mode).");
    } else {
      throw new Error(`Failed to create R2 bucket ${R2_NAME}: ${errText}`);
    }
  }

  // Queue (optional on Workers Free plan)
  let queuesEnabled = true;
  let queueId: string | null = cfg.dryRun ? "<cmail-jobs-queue-id>" : null;
  const qCreate = await runCf(["queues", "create", "--queue-name", QUEUE_NAME], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });
  if (!cfg.dryRun) {
    const errText = `${qCreate.stdout}\n${qCreate.stderr}`;
    if (qCreate.exitCode === 0) {
      const parsed = unwrapResult(tryParseJson(qCreate.stdout)) as { queue_id?: string } | null;
      queueId = parsed?.queue_id ?? null;
    } else if (isAlreadyExistsError(errText)) {
      console.log(`  Reusing existing Queue ${QUEUE_NAME}`);
    } else if (/paid|entitlement|not enabled|403|10023|upgrade/i.test(errText)) {
      queuesEnabled = false;
      console.log(
        "  Note: Queues requires Workers Paid; continuing with inline ctx.waitUntil() AI enrichment.",
      );
    } else {
      queuesEnabled = false;
      console.log(`  Note: Skipping Queue ${QUEUE_NAME} (${errText.trim().split("\n")[0]}).`);
    }
  }

  if (!cfg.dryRun && queuesEnabled && !queueId) {
    const qList = await runCf(["queues", "list"], { dryRun: false, allowFailure: true, quiet: true });
    const queues = unwrapResult(tryParseJson(qList.stdout));
    if (Array.isArray(queues)) {
      const match = queues.find(
        (q) => q && typeof q === "object" && (q as { queue_name?: unknown }).queue_name === QUEUE_NAME,
      );
      if (match && typeof match === "object" && "queue_id" in match) {
        queueId = String((match as { queue_id: unknown }).queue_id);
      }
    }
  }

  return { d1DatabaseId, kvNamespaceId, r2Enabled, queuesEnabled, queueId };
}

async function step4ConfigureEmail(
  cfg: ResolvedConfig,
  zoneId: string,
  queueId: string | null,
): Promise<void> {
  console.log("\n[4/7] Enabling Email Routing & Email Sending on zone...");

  await runCf(["email-routing", "enable", "-z", zoneId], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });

  await runCf(["email-sending", "subdomains", "create", "-z", zoneId, "--name", cfg.domain], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });

  if (queueId) {
    const subscriptionBody = JSON.stringify({
      name: "cmail-email-delivery-events",
      enabled: true,
      source: { type: "email.sending" },
      destination: { type: "queues.queue", queue_id: queueId },
      events: ["email.delivered", "email.bounced", "email.complained"],
    });
    await runCf(["queues", "subscriptions", "create", "--body", subscriptionBody], {
      dryRun: cfg.dryRun,
      allowFailure: true,
    });
  }
}

async function step5ConfigureAccess(cfg: ResolvedConfig): Promise<{
  teamDomain: string;
  aud: string;
}> {
  console.log("\n[5/7] Configuring Cloudflare Access app and bypass policies...");

  if (cfg.dryRun) {
    await runCf(["zero-trust", "organization", "get"], { dryRun: true });
    return { teamDomain: "<team-domain>.cloudflareaccess.com", aud: "<access-app-aud>" };
  }

  const orgRes = await runCf(["zero-trust", "organization", "get"], {
    dryRun: false,
    allowFailure: true,
  });
  if (orgRes.exitCode !== 0) {
    const errText = `${orgRes.stdout}\n${orgRes.stderr}`;
    if (/not_enabled|9999|Enable Access/i.test(errText)) {
      console.log(
        "  Note: Cloudflare Access (Zero Trust) is not enabled on this account yet.",
      );
      console.log(
        "  Enable it once at https://one.dash.cloudflare.com/ then re-run `pnpm run setup` to lock down human login.",
      );
      return { teamDomain: "", aud: "" };
    }
    throw new Error(`Failed to query Zero Trust org: ${errText}`);
  }

  const org = unwrapResult(tryParseJson(orgRes.stdout)) as { auth_domain?: string } | null;
  const teamDomain = org?.auth_domain ?? "";
  let aud = "";

  const listRes = await runCf(["zero-trust", "access", "applications", "list"], {
    dryRun: false,
    allowFailure: true,
    quiet: true,
  });
  const apps = unwrapResult(tryParseJson(listRes.stdout));
  const existingByDomain = new Map<string, string>();
  if (Array.isArray(apps)) {
    for (const app of apps) {
      if (app && typeof app === "object") {
        const rec = app as { domain?: unknown; aud?: unknown };
        if (typeof rec.domain === "string") {
          existingByDomain.set(rec.domain, typeof rec.aud === "string" ? rec.aud : "");
        }
      }
    }
  }

  if (existingByDomain.has(cfg.hostname)) {
    aud = existingByDomain.get(cfg.hostname) ?? "";
    console.log(`  Reusing existing Access app for ${cfg.hostname}`);
  } else {
    const mainAppBody = JSON.stringify({
      name: "cmail",
      domain: cfg.hostname,
      type: "self_hosted",
      session_duration: "24h",
      policies: [
        {
          name: "Allow owner",
          decision: "allow",
          include: [{ email: { email: cfg.email } }],
        },
      ],
    });
    const res = await runCf(["zero-trust", "access", "applications", "create", "--body", mainAppBody], {
      dryRun: false,
      allowFailure: false,
    });
    const created = unwrapResult(tryParseJson(res.stdout)) as { aud?: string } | null;
    aud = created?.aud ?? "";
  }

  for (const bypassPath of ACCESS_BYPASS_PATHS) {
    const bypassDomain = `${cfg.hostname}${bypassPath}`;
    if (existingByDomain.has(bypassDomain)) continue;
    const bypassBody = JSON.stringify({
      name: `cmail bypass ${bypassPath}`,
      domain: bypassDomain,
      type: "self_hosted",
      policies: [{ name: `Bypass ${bypassPath}`, decision: "bypass", include: [{ everyone: {} }] }],
    });
    await runCf(["zero-trust", "access", "applications", "create", "--body", bypassBody], {
      dryRun: false,
      allowFailure: true,
    });
  }

  return { teamDomain, aud };
}

async function step6ConfigureAiGateway(cfg: ResolvedConfig): Promise<string | undefined> {
  if (!cfg.aiGateway) {
    console.log("\n[6/7] Skipping AI Gateway (pass --ai-gateway <name> to enable).");
    return undefined;
  }
  console.log(`\n[6/7] Configuring AI Gateway "${cfg.aiGateway}"...`);
  const gwRes = await runCf(
    ["ai-gateway", "gateways", "create", "--id", cfg.aiGateway, "--collect-logs"],
    { dryRun: cfg.dryRun, allowFailure: true },
  );
  if (!cfg.dryRun && gwRes.exitCode !== 0 && !isAlreadyExistsError(`${gwRes.stdout}\n${gwRes.stderr}`)) {
    console.warn(`  Warning: could not create AI Gateway: ${gwRes.stderr || gwRes.stdout}`);
    return undefined;
  }
  return cfg.aiGateway;
}

async function step7MigrateAndSeedD1(
  cfg: ResolvedConfig,
  d1DatabaseId: string,
): Promise<void> {
  console.log("\n[7/7] Applying remote D1 migrations and seeding default mailbox...");

  const files = (await fs.readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    const res = await runCf(["d1", "query", d1DatabaseId, "--sql", sql], {
      dryRun: cfg.dryRun,
      allowFailure: true,
    });
    if (!cfg.dryRun && res.exitCode !== 0) {
      const errText = `${res.stdout}\n${res.stderr}`;
      if (/already exists/i.test(errText)) {
        console.log(`  Migration ${file} already applied.`);
      } else {
        throw new Error(`Migration ${file} failed: ${errText}`);
      }
    }
  }

  const mailboxId = cfg.dryRun ? "mbx_default" : `mbx_${crypto.randomUUID()}`;
  const displayName = cfg.email.split("@")[0] ?? "Owner";
  const seedSql = `INSERT OR IGNORE INTO mailboxes (id, address, display_name, is_default) VALUES ('${escapeSqlLiteral(mailboxId)}', '${escapeSqlLiteral(cfg.email)}', '${escapeSqlLiteral(displayName)}', 1);`;

  await runCf(["d1", "query", d1DatabaseId, "--sql", seedSql], {
    dryRun: cfg.dryRun,
  });
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  const cfg = await resolveInteractiveConfig(opts);
  console.log("cmail Cloudflare setup");
  console.log(`  Domain:     ${cfg.domain}`);
  console.log(`  Hostname:   ${cfg.hostname}`);
  console.log(`  Email:      ${cfg.email}`);
  console.log(`  AI Gateway: ${cfg.aiGateway ?? "(none)"}`);
  console.log(`  Mode:       ${cfg.dryRun ? "DRY RUN (no changes will be made)" : "LIVE"}`);

  const { zoneId } = await step1VerifyAuthAndZone(cfg);
  const { d1DatabaseId, kvNamespaceId, r2Enabled, queuesEnabled, queueId } =
    await step2ProvisionStorage(cfg);

  console.log("\n[3/7] Writing .env with resource IDs, custom domain, and Email Routing...");
  await writeEnvFile(
    {
      d1DatabaseId,
      kvNamespaceId,
      r2Enabled,
      queuesEnabled,
      domain: cfg.domain,
      hostname: cfg.hostname,
      email: cfg.email,
    },
    cfg.dryRun,
  );

  await step4ConfigureEmail(cfg, zoneId, queueId);
  const { teamDomain, aud } = await step5ConfigureAccess(cfg);
  const aiGatewayId = await step6ConfigureAiGateway(cfg);

  console.log("\n[5-6/7] Updating .env with Access and AI Gateway settings...");
  await writeEnvFile(
    {
      d1DatabaseId,
      kvNamespaceId,
      r2Enabled,
      queuesEnabled,
      domain: cfg.domain,
      hostname: cfg.hostname,
      email: cfg.email,
      accessTeamDomain: teamDomain,
      accessAud: aud,
      aiGatewayId,
    },
    cfg.dryRun,
  );

  await step7MigrateAndSeedD1(cfg, d1DatabaseId);

  console.log(
    cfg.dryRun
      ? "\nDry run complete. No local files or remote Cloudflare resources were modified."
      : `\nSetup complete! Next step:\n  pnpm run deploy\n\nThen open https://${cfg.hostname}`,
  );
}

main().catch((err: unknown) => {
  console.error(`\nSetup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
