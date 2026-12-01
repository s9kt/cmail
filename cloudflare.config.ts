import fs from "node:fs";
import path from "node:path";
import { bindings, defineConfig, exports, triggers } from "cf/config";

function loadDotEnv(filePath: string): void {
	if (!fs.existsSync(filePath)) return;
	const raw = fs.readFileSync(filePath, "utf8");
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		const key = trimmed.slice(0, eq).trim();
		let val = trimmed.slice(eq + 1).trim();
		if (
			(val.startsWith('"') && val.endsWith('"')) ||
			(val.startsWith("'") && val.endsWith("'"))
		) {
			val = val.slice(1, -1);
		}
		if (!(key in process.env)) {
			process.env[key] = val;
		}
	}
}

loadDotEnv(path.resolve(process.cwd(), ".env"));

const domain = process.env.CMAIL_DOMAIN || "example.com";
const hostname = process.env.CMAIL_HOSTNAME || `mail.${domain}`;
const d1Name = process.env.CMAIL_D1_DATABASE_NAME || "cmail-db";
const d1Id = process.env.CMAIL_D1_DATABASE_ID || "00000000-0000-0000-0000-000000000000";
const kvId = process.env.CMAIL_OAUTH_KV_ID || "00000000000000000000000000000000";
const r2Enabled = process.env.CMAIL_R2_ENABLED === "true";
const r2Bucket = process.env.CMAIL_R2_BUCKET_NAME || "cmail-blobs";
const queuesEnabled = process.env.CMAIL_QUEUES_ENABLED !== "false";
const queueName = process.env.CMAIL_QUEUE_NAME || "cmail-jobs";

const workerTriggers = [
	...(queuesEnabled
		? [
				triggers.queue({
					maxBatchSize: 5,
					maxRetries: 3,
					name: queueName,
				}),
			]
		: []),
	triggers.email({
		addresses: [`*@${domain}`],
	}),
];

export default defineConfig({
	worker: {
		name: "cmail",
		compatibilityDate: "2026-08-22",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/worker/index.ts",
		observability: {
			enabled: true,
		},
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: [
				"/api/*",
				"/mcp",
				"/mcp/*",
				"/authorize",
				"/token",
				"/oauth/*",
				"/.well-known/*",
				"/ws",
			],
		},
		domains: [hostname],
		triggers: workerTriggers,
		env: {
			PRIMARY_DOMAIN: bindings.text(domain),
			PUBLIC_URL: bindings.text(`https://${hostname}`),
			CF_ACCESS_TEAM_DOMAIN: bindings.text(process.env.CMAIL_CF_ACCESS_TEAM_DOMAIN || ""),
			CF_ACCESS_AUD: bindings.text(process.env.CMAIL_CF_ACCESS_AUD || ""),
			AI_GATEWAY_ID: bindings.text(process.env.CMAIL_AI_GATEWAY_ID || ""),
			DEV_AUTH_BYPASS: bindings.text(process.env.CMAIL_DEV_AUTH_BYPASS || "false"),
			DB: bindings.d1({
				name: d1Name,
				id: d1Id,
			}),
			OAUTH_KV: bindings.kv({
				id: kvId,
			}),
			...(r2Enabled ? { MAIL_BUCKET: bindings.r2({ bucket: r2Bucket }) } : {}),
			...(queuesEnabled ? { JOBS_QUEUE: bindings.queue({ name: queueName }) } : {}),
			EMAIL: bindings.sendEmail({}),
			MAILBOX_DO: bindings.durableObject({
				worker: "cmail",
				exportName: "MailboxDO",
			}),
			AI: bindings.ai({}),
			AGENT_RATE_LIMITER: bindings.rateLimit({
				namespace: "1001",
				simple: {
					limit: 120,
					period: 60,
				},
			}),
			ASSETS: bindings.assets(),
		},
		exports: {
			MailboxDO: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
