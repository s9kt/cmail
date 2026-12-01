import type { AuthContext } from "../../shared/types";

export async function logAudit(
  db: D1Database,
  auth: AuthContext,
  action: string,
  targetId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO agent_audit_log (id, actor_id, actor_type, action, target_id, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      auth.actorId,
      auth.kind,
      action,
      targetId,
      JSON.stringify(metadata),
    )
    .run();
}
