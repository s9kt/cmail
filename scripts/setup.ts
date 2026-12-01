import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_ROOT = process.cwd();
const WRANGLER_CONFIG_PATH = path.join(REPO_ROOT, "wrangler.jsonc");

const D1_NAME = "cmail-db";
const R2_NAME = "cmail-blobs";
const KV_NAME = "OAUTH_KV";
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
  kv_namespaces?: Array<{
    binding: string;
    id: string;
  }>;
  routes?: Array<{
    pattern: string;
    custom_domain?: boolean;
  }>;
  addresses?: string[];
  vars?: Record<string, string>;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    dryRun: false,
    yes: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--yes" || arg === "-y") {
      opts.yes = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--domain" && argv[i + 1]) {
      opts.domain = argv[++i];
    } else if (arg.startsWith("--domain=")) {
      opts.domain = arg.slice("--domain=".length);
    } else if (arg === "--hostname" && argv[i + 1]) {
      opts.hostname = argv[++i];
    } else if (arg.startsWith("--hostname=")) {
      opts.hostname = arg.slice("--hostname=".length);
    } else if (arg === "--email" && argv[i + 1]) {
      opts.email = argv[++i];
    } else if (arg.startsWith("--email=")) {
      opts.email = arg.slice("--email=".length);
    } else if (arg === "--ai-gateway" && argv[i + 1]) {
      opts.aiGateway = argv[++i];
    } else if (arg.startsWith("--ai-gateway=")) {
      opts.aiGateway = arg.slice("--ai-gateway=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function printUsage(): void {
  console.log(`cmail zero-dashboard Cloudflare setup

Usage:
  pnpm run setup -- [options]

Options:
  --domain <domain>       Apex Cloudflare zone domain (e.g. example.com)
  --hostname <host>       Custom Worker hostname (default: mail.<domain>)
  --email <address>       Owner email for Cloudflare Access & default mailbox
  --ai-gateway <name>     Optional Cloudflare AI Gateway ID to create & bind
  --dry-run               Print exact cf & wrangler commands without mutating anything
  --yes, -y               Skip interactive confirmation prompts
  --help, -h              Show this help message
`);
}

function quoteArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:@=,*+-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function formatCommand(bin: string, args: string[]): string {
  return [bin, ...args.map(quoteArg)].join(" ");
}

async function runCommand(
  bin: string,
  args: string[],
  options: { dryRun: boolean; allowFailure?: boolean },
): Promise<CommandResult> {
  const rendered = formatCommand(bin, args);
  if (options.dryRun) {
    console.log(`  [dry-run] ${rendered}`);
    return { stdout: "", stderr: "", exitCode: 0 };
  }

  console.log(`  $ ${rendered}`);
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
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
    throw new Error(
      `Command failed (${exitCode}): ${rendered}\n${stderr || stdout}`.trim(),
    );
  }
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const startObj = trimmed.indexOf("{");
    const startArr = trimmed.indexOf("[");
    const start =
      startObj === -1
        ? startArr
        : startArr === -1
          ? startObj
          : Math.min(startObj, startArr);
    if (start === -1) return null;
    try {
      return JSON.parse(trimmed.slice(start));
    } catch {
      return null;
    }
  }
}

function unwrapCfResult(parsed: unknown): unknown {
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
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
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
  return /already exists|duplicate|in use|409|10004|10014/i.test(output);
}

function extractUuid(text: string): string | null {
  const match = text.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
  return match ? match[0] : null;
}

function extractHex32(text: string): string | null {
  const match = text.match(/\b[0-9a-f]{32}\b/i);
  return match ? match[0] : null;
}

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

async function resolveInteractiveConfig(opts: CliOptions): Promise<ResolvedConfig> {
  const needsPrompt = !opts.domain || !opts.email;
  if (!needsPrompt) {
    const domain = opts.domain!.trim().toLowerCase();
    const hostname = (opts.hostname ?? `mail.${domain}`).trim().toLowerCase();
    const email = opts.email!.trim().toLowerCase();
    return {
      domain,
      hostname,
      email,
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

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    let suggestedDomain = opts.domain ?? "";
    if (!suggestedDomain && !opts.dryRun) {
      const zonesRes = await runCommand("pnpm", ["exec", "cf", "zones", "list"], {
        dryRun: false,
        allowFailure: true,
      });
      const unwrapped = unwrapCfResult(tryParseJson(zonesRes.stdout));
      if (Array.isArray(unwrapped) && unwrapped.length > 0) {
        const names = unwrapped
          .map((z) =>
            z && typeof z === "object" && "name" in z
              ? String((z as { name: unknown }).name)
              : "",
          )
          .filter(Boolean);
        if (names.length > 0) {
          console.log(`Discovered Cloudflare zones: ${names.join(", ")}`);
          suggestedDomain = names[0];
        }
      }
    }

    const domainAnswer =
      opts.domain ??
      (await rl.question(
        `Apex Cloudflare domain${suggestedDomain ? ` [${suggestedDomain}]` : ""}: `,
      ));
    const domain = (domainAnswer.trim() || suggestedDomain).toLowerCase();
    if (!domain) {
      throw new Error("A Cloudflare domain is required.");
    }

    const defaultHostname = opts.hostname ?? `mail.${domain}`;
    const hostnameAnswer = opts.hostname
      ? defaultHostname
      : await rl.question(`Custom hostname [${defaultHostname}]: `);
    const hostname = (hostnameAnswer.trim() || defaultHostname).toLowerCase();

    const defaultEmail = opts.email ?? `me@${domain}`;
    const emailAnswer = opts.email
      ? defaultEmail
      : await rl.question(`Owner email [${defaultEmail}]: `);
    const email = (emailAnswer.trim() || defaultEmail).toLowerCase();

    const aiGatewayAnswer =
      opts.aiGateway !== undefined
        ? opts.aiGateway
        : await rl.question("Optional AI Gateway ID (leave blank to skip): ");
    const aiGateway = aiGatewayAnswer.trim() || undefined;

    if (!opts.yes && !opts.dryRun) {
      const confirm = await rl.question(
        `\nProceed with provisioning cmail for ${hostname} (${email})? [y/N] `,
      );
      if (!/^y(es)?$/i.test(confirm.trim())) {
        console.log("Aborted.");
        process.exit(0);
      }
    }

    return {
      domain,
      hostname,
      email,
      aiGateway,
      dryRun: opts.dryRun,
      yes: opts.yes,
    };
  } finally {
    rl.close();
  }
}

async function patchWranglerConfig(
  updates: {
    d1DatabaseId?: string;
    kvNamespaceId?: string;
    domain: string;
    hostname: string;
    accessTeamDomain?: string;
    accessAud?: string;
    aiGatewayId?: string;
  },
  dryRun: boolean,
): Promise<void> {
  const raw = await fs.readFile(WRANGLER_CONFIG_PATH, "utf8");
  const config = JSON.parse(stripJsoncComments(raw)) as WranglerConfig;

  if (updates.d1DatabaseId && Array.isArray(config.d1_databases) && config.d1_databases[0]) {
    config.d1_databases[0].database_id = updates.d1DatabaseId;
  }
  if (updates.kvNamespaceId && Array.isArray(config.kv_namespaces) && config.kv_namespaces[0]) {
    config.kv_namespaces[0].id = updates.kvNamespaceId;
  }

  config.routes = [
    {
      pattern: updates.hostname,
      custom_domain: true,
    },
  ];
  config.addresses = [`*@${updates.domain}`];

  config.vars = {
    ...(config.vars ?? {}),
    PRIMARY_DOMAIN: updates.domain,
    PUBLIC_URL: `https://${updates.hostname}`,
    DEV_AUTH_BYPASS: "false",
    ...(updates.accessTeamDomain !== undefined
      ? { CF_ACCESS_TEAM_DOMAIN: updates.accessTeamDomain }
      : {}),
    ...(updates.accessAud !== undefined ? { CF_ACCESS_AUD: updates.accessAud } : {}),
    ...(updates.aiGatewayId !== undefined ? { AI_GATEWAY_ID: updates.aiGatewayId } : {}),
  };

  if (dryRun) {
    console.log("  [dry-run] Would patch wrangler.jsonc with:");
    console.log(
      JSON.stringify(
        {
          d1_database_id: updates.d1DatabaseId ?? "<captured-d1-id>",
          oauth_kv_id: updates.kvNamespaceId ?? "<captured-kv-id>",
          routes: config.routes,
          addresses: config.addresses,
          vars: config.vars,
        },
        null,
        2,
      )
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n"),
    );
    return;
  }

  await fs.writeFile(WRANGLER_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  console.log("  Updated wrangler.jsonc");
}

async function step1VerifyAuthAndZone(cfg: ResolvedConfig): Promise<void> {
  console.log("\n[1/7] Verifying Cloudflare CLI auth and discovering zone...");
  const authRes = await runCommand("pnpm", ["exec", "cf", "auth", "whoami", "--json"], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });

  if (!cfg.dryRun && authRes.exitCode !== 0) {
    throw new Error(
      [
        "Cloudflare CLI is not authenticated.",
        "Run `pnpm exec cf auth login` or export `CLOUDFLARE_API_TOKEN` and re-run `pnpm run setup`.",
      ].join("\n"),
    );
  }

  const zoneRes = await runCommand(
    "pnpm",
    ["exec", "cf", "zones", "list", "--name", cfg.domain],
    {
      dryRun: cfg.dryRun,
      allowFailure: false,
    },
  );

  if (!cfg.dryRun) {
    const zones = unwrapCfResult(tryParseJson(zoneRes.stdout));
    const found =
      Array.isArray(zones) &&
      zones.some(
        (z) =>
          z &&
          typeof z === "object" &&
          "name" in z &&
          String((z as { name: unknown }).name).toLowerCase() === cfg.domain,
      );
    if (!found) {
      throw new Error(
        `Zone "${cfg.domain}" was not found in your Cloudflare account. Add the zone first or verify --domain.`,
      );
    }
    console.log(`  Verified active zone: ${cfg.domain}`);
  }
}

async function step2ProvisionStorage(cfg: ResolvedConfig): Promise<{
  d1DatabaseId: string;
  kvNamespaceId: string;
  queueId: string;
}> {
  console.log("\n[2/7] Provisioning D1, R2, KV, and Queue via wrangler...");

  // D1
  let d1DatabaseId = "<d1-database-id>";
  const d1Create = await runCommand("pnpm", ["exec", "wrangler", "d1", "create", D1_NAME], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });
  if (!cfg.dryRun) {
    const createdId = extractUuid(`${d1Create.stdout}\n${d1Create.stderr}`);
    if (d1Create.exitCode === 0 && createdId) {
      d1DatabaseId = createdId;
    } else if (isAlreadyExistsError(`${d1Create.stdout}\n${d1Create.stderr}`)) {
      const listRes = await runCommand("pnpm", ["exec", "wrangler", "d1", "list", "--json"], {
        dryRun: false,
      });
      const list = tryParseJson(listRes.stdout);
      const match = Array.isArray(list)
        ? list.find(
            (db) =>
              db &&
              typeof db === "object" &&
              (db as { name?: unknown }).name === D1_NAME,
          )
        : null;
      const existingId =
        match && typeof match === "object" && "uuid" in match
          ? String((match as { uuid: unknown }).uuid)
          : null;
      if (!existingId) {
        throw new Error(`D1 database "${D1_NAME}" exists but its UUID could not be resolved.`);
      }
      d1DatabaseId = existingId;
      console.log(`  Reusing existing D1 database ${D1_NAME} (${d1DatabaseId})`);
    } else {
      throw new Error(
        `Failed to create D1 database ${D1_NAME}: ${d1Create.stderr || d1Create.stdout}`,
      );
    }
  }

  // R2
  const r2Create = await runCommand(
    "pnpm",
    ["exec", "wrangler", "r2", "bucket", "create", R2_NAME],
    {
      dryRun: cfg.dryRun,
      allowFailure: true,
    },
  );
  if (!cfg.dryRun && r2Create.exitCode !== 0) {
    if (isAlreadyExistsError(`${r2Create.stdout}\n${r2Create.stderr}`)) {
      console.log(`  Reusing existing R2 bucket ${R2_NAME}`);
    } else {
      throw new Error(
        `Failed to create R2 bucket ${R2_NAME}: ${r2Create.stderr || r2Create.stdout}`,
      );
    }
  }

  // KV
  let kvNamespaceId = "<oauth-kv-id>";
  const kvCreate = await runCommand(
    "pnpm",
    ["exec", "wrangler", "kv", "namespace", "create", KV_NAME],
    {
      dryRun: cfg.dryRun,
      allowFailure: true,
    },
  );
  if (!cfg.dryRun) {
    const createdKvId = extractHex32(`${kvCreate.stdout}\n${kvCreate.stderr}`);
    if (kvCreate.exitCode === 0 && createdKvId) {
      kvNamespaceId = createdKvId;
    } else if (isAlreadyExistsError(`${kvCreate.stdout}\n${kvCreate.stderr}`)) {
      const kvListRes = await runCommand(
        "pnpm",
        ["exec", "wrangler", "kv", "namespace", "list"],
        { dryRun: false },
      );
      const list = tryParseJson(kvListRes.stdout);
      const match = Array.isArray(list)
        ? list.find(
            (ns) =>
              ns &&
              typeof ns === "object" &&
              typeof (ns as { title?: unknown }).title === "string" &&
              String((ns as { title: string }).title).endsWith(KV_NAME),
          )
        : null;
      const existingKvId =
        match && typeof match === "object" && "id" in match
          ? String((match as { id: unknown }).id)
          : null;
      if (!existingKvId) {
        throw new Error(`KV namespace "${KV_NAME}" exists but its ID could not be resolved.`);
      }
      kvNamespaceId = existingKvId;
      console.log(`  Reusing existing KV namespace ${KV_NAME} (${kvNamespaceId})`);
    } else {
      throw new Error(
        `Failed to create KV namespace ${KV_NAME}: ${kvCreate.stderr || kvCreate.stdout}`,
      );
    }
  }

  // Queue
  let queueId = "<cmail-jobs-queue-id>";
  const queueCreate = await runCommand(
    "pnpm",
    ["exec", "wrangler", "queues", "create", QUEUE_NAME],
    {
      dryRun: cfg.dryRun,
      allowFailure: true,
    },
  );
  if (!cfg.dryRun && queueCreate.exitCode !== 0) {
    if (isAlreadyExistsError(`${queueCreate.stdout}\n${queueCreate.stderr}`)) {
      console.log(`  Reusing existing Queue ${QUEUE_NAME}`);
    } else {
      throw new Error(
        `Failed to create Queue ${QUEUE_NAME}: ${queueCreate.stderr || queueCreate.stdout}`,
      );
    }
  }

  const queueListRes = await runCommand("pnpm", ["exec", "cf", "queues", "list"], {
    dryRun: cfg.dryRun,
    allowFailure: true,
  });
  if (!cfg.dryRun && queueListRes.exitCode === 0) {
    const queues = unwrapCfResult(tryParseJson(queueListRes.stdout));
    if (Array.isArray(queues)) {
      const match = queues.find(
        (q) =>
          q &&
          typeof q === "object" &&
          (q as { queue_name?: unknown }).queue_name === QUEUE_NAME,
      );
      if (match && typeof match === "object" && "queue_id" in match) {
        queueId = String((match as { queue_id: unknown }).queue_id);
      }
    }
  }

  return { d1DatabaseId, kvNamespaceId, queueId };
}

async function step4ConfigureEmail(
  cfg: ResolvedConfig,
  queueId: string,
): Promise<void> {
  console.log("\n[4/7] Enabling Email Routing, Email Sending, and delivery event queue...");

  await runCommand(
    "pnpm",
    ["exec", "wrangler", "email", "routing", "enable", cfg.domain],
    { dryRun: cfg.dryRun, allowFailure: true },
  );

  await runCommand(
    "pnpm",
    ["exec", "wrangler", "email", "sending", "enable", cfg.domain],
    { dryRun: cfg.dryRun, allowFailure: true },
  );

  const dnsRes = await runCommand(
    "pnpm",
    ["exec", "wrangler", "email", "sending", "dns", "get", cfg.domain],
    { dryRun: cfg.dryRun, allowFailure: true },
  );
  if (!cfg.dryRun && dnsRes.stdout.trim()) {
    console.log(dnsRes.stdout.trim());
  }

  const subscriptionBody = JSON.stringify({
    name: "cmail-email-delivery-events",
    enabled: true,
    source: {
      type: "email.sending",
    },
    destination: {
      type: "queues.queue",
      queue_id: queueId,
    },
    events: ["email.delivered", "email.bounced", "email.complained"],
  });

  const subRes = await runCommand(
    "pnpm",
    ["exec", "cf", "queues", "subscriptions", "create", "--body", subscriptionBody],
    { dryRun: cfg.dryRun, allowFailure: true },
  );
  if (!cfg.dryRun && subRes.exitCode !== 0) {
    if (isAlreadyExistsError(`${subRes.stdout}\n${subRes.stderr}`)) {
      console.log("  Reusing existing Email Sending queue subscription.");
    } else {
      console.warn(
        `  Warning: could not wire Email Sending events to ${QUEUE_NAME}: ${subRes.stderr || subRes.stdout}`,
      );
    }
  }
}

async function step5ConfigureAccess(cfg: ResolvedConfig): Promise<{
  teamDomain: string;
  aud: string;
}> {
  console.log("\n[5/7] Configuring Cloudflare Access app and bypass policies...");

  let teamDomain = "<team-domain>.cloudflareaccess.com";
  let aud = "<access-app-aud>";

  const orgRes = await runCommand(
    "pnpm",
    ["exec", "cf", "zero-trust", "organization", "get"],
    { dryRun: cfg.dryRun, allowFailure: true },
  );
  if (!cfg.dryRun && orgRes.exitCode === 0) {
    const org = unwrapCfResult(tryParseJson(orgRes.stdout));
    if (org && typeof org === "object" && "auth_domain" in org) {
      teamDomain = String((org as { auth_domain: unknown }).auth_domain);
    }
  }

  const existingAppsByDomain = new Map<string, { id: string; aud: string }>();
  if (!cfg.dryRun) {
    const listRes = await runCommand(
      "pnpm",
      ["exec", "cf", "zero-trust", "access", "applications", "list"],
      { dryRun: false, allowFailure: true },
    );
    const apps = unwrapCfResult(tryParseJson(listRes.stdout));
    if (Array.isArray(apps)) {
      for (const app of apps) {
        if (app && typeof app === "object") {
          const rec = app as { domain?: unknown; id?: unknown; aud?: unknown };
          if (typeof rec.domain === "string" && typeof rec.id === "string") {
            existingAppsByDomain.set(rec.domain, {
              id: rec.id,
              aud: typeof rec.aud === "string" ? rec.aud : "",
            });
          }
        }
      }
    }
  }

  const existingMain = existingAppsByDomain.get(cfg.hostname);
  if (existingMain && !cfg.dryRun) {
    aud = existingMain.aud;
    console.log(`  Reusing existing Access app for ${cfg.hostname} (AUD: ${aud})`);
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
    const createMainRes = await runCommand(
      "pnpm",
      ["exec", "cf", "zero-trust", "access", "applications", "create", "--body", mainAppBody],
      { dryRun: cfg.dryRun, allowFailure: false },
    );
    if (!cfg.dryRun) {
      const created = unwrapCfResult(tryParseJson(createMainRes.stdout));
      if (created && typeof created === "object" && "aud" in created) {
        aud = String((created as { aud: unknown }).aud);
      }
    }
  }

  for (const bypassPath of ACCESS_BYPASS_PATHS) {
    const bypassDomain = `${cfg.hostname}${bypassPath}`;
    if (existingAppsByDomain.has(bypassDomain) && !cfg.dryRun) {
      console.log(`  Reusing existing Access bypass app for ${bypassDomain}`);
      continue;
    }

    const bypassBody = JSON.stringify({
      name: `cmail bypass ${bypassPath}`,
      domain: bypassDomain,
      type: "self_hosted",
      policies: [
        {
          name: `Bypass ${bypassPath}`,
          decision: "bypass",
          include: [{ everyone: {} }],
        },
      ],
    });

    await runCommand(
      "pnpm",
      ["exec", "cf", "zero-trust", "access", "applications", "create", "--body", bypassBody],
      { dryRun: cfg.dryRun, allowFailure: true },
    );
  }

  return { teamDomain, aud };
}

async function step6ConfigureAiGateway(cfg: ResolvedConfig): Promise<string | undefined> {
  if (!cfg.aiGateway) {
    console.log("\n[6/7] Skipping AI Gateway (pass --ai-gateway <name> to enable).");
    return undefined;
  }

  console.log(`\n[6/7] Configuring AI Gateway "${cfg.aiGateway}"...`);
  const gwRes = await runCommand(
    "pnpm",
    [
      "exec",
      "cf",
      "ai-gateway",
      "gateways",
      "create",
      "--id",
      cfg.aiGateway,
      "--collect-logs",
    ],
    { dryRun: cfg.dryRun, allowFailure: true },
  );

  if (!cfg.dryRun && gwRes.exitCode !== 0) {
    if (isAlreadyExistsError(`${gwRes.stdout}\n${gwRes.stderr}`)) {
      console.log(`  Reusing existing AI Gateway "${cfg.aiGateway}"`);
    } else {
      throw new Error(
        `Failed to create AI Gateway "${cfg.aiGateway}": ${gwRes.stderr || gwRes.stdout}`,
      );
    }
  }

  return cfg.aiGateway;
}

async function step7MigrateAndSeedD1(cfg: ResolvedConfig): Promise<void> {
  console.log("\n[7/7] Applying remote D1 migrations and seeding default mailbox...");

  await runCommand(
    "pnpm",
    ["exec", "wrangler", "d1", "migrations", "apply", D1_NAME, "--remote"],
    { dryRun: cfg.dryRun },
  );

  const mailboxId = cfg.dryRun ? "mbx_default" : `mbx_${crypto.randomUUID()}`;
  const displayName = cfg.email.split("@")[0] ?? "Owner";
  const seedSql = `INSERT OR IGNORE INTO mailboxes (id, address, display_name, is_default) VALUES ('${escapeSqlLiteral(mailboxId)}', '${escapeSqlLiteral(cfg.email)}', '${escapeSqlLiteral(displayName)}', 1);`;

  await runCommand(
    "pnpm",
    ["exec", "wrangler", "d1", "execute", D1_NAME, "--remote", "--command", seedSql],
    { dryRun: cfg.dryRun },
  );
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

  await step1VerifyAuthAndZone(cfg);
  const { d1DatabaseId, kvNamespaceId, queueId } = await step2ProvisionStorage(cfg);

  console.log("\n[3/7] Patching wrangler.jsonc with resource IDs, custom domain, and Email Routing...");
  await patchWranglerConfig(
    {
      d1DatabaseId,
      kvNamespaceId,
      domain: cfg.domain,
      hostname: cfg.hostname,
    },
    cfg.dryRun,
  );

  await step4ConfigureEmail(cfg, queueId);
  const { teamDomain, aud } = await step5ConfigureAccess(cfg);
  const aiGatewayId = await step6ConfigureAiGateway(cfg);

  console.log("\n[5-6/7] Updating wrangler.jsonc with Access and AI Gateway settings...");
  await patchWranglerConfig(
    {
      d1DatabaseId,
      kvNamespaceId,
      domain: cfg.domain,
      hostname: cfg.hostname,
      accessTeamDomain: teamDomain,
      accessAud: aud,
      aiGatewayId,
    },
    cfg.dryRun,
  );

  await step7MigrateAndSeedD1(cfg);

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
