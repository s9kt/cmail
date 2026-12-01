import { Hono } from "hono";
import { BRAND } from "../../shared/brand";
import type { Env } from "../env";
import { authMiddleware, type AppVariables } from "../middleware/auth";
import { threadRoutes } from "./threads";
import { searchRoutes } from "./search";
import { sendRoutes } from "./send";
import { approvalRoutes } from "./approvals";
import { tokenRoutes } from "./tokens";
import { exportRoutes } from "./export";

export const apiRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>()
  .get("/health", (c) => c.json({ ok: true, service: BRAND.name }))
  .use("*", authMiddleware)
  .get("/me", (c) => c.json({ auth: c.get("auth"), domain: c.env.PRIMARY_DOMAIN }))
  .route("/", threadRoutes)
  .route("/", searchRoutes)
  .route("/", sendRoutes)
  .route("/", approvalRoutes)
  .route("/", tokenRoutes)
  .route("/", exportRoutes);

export type AppType = typeof apiRoutes;
