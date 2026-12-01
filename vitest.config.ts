import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";

export default defineConfig(async () => {
  const migrationsPath = path.join(__dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          r2Buckets: ["MAIL_BUCKET"],
          queueProducers: { JOBS_QUEUE: "cmail-jobs" },
          bindings: {
            TEST_MIGRATIONS: migrations,
            DEV_AUTH_BYPASS: "true",
            PRIMARY_DOMAIN: "example.com",
            PUBLIC_URL: "http://localhost",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
