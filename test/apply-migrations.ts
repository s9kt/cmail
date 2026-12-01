import { applyD1Migrations, env } from "cloudflare:test";

// Apply all D1 migrations once per isolated worker storage setup.
const testEnv = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
