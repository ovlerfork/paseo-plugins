// What an agent had written to its chat when it recorded a line, read from
// Paseo's own copy of the timeline. Nothing of it is stored by Progress.
import { openPaseoDatabase } from "./agents.ts";

export interface Said {
  at: string;
  text: string;
}

// The agent's last message up to `at`. Null when Paseo keeps none: its database
// before it held timelines, or a deleted agent.
export function lastSaid(agentId: string, at: string): Said | null {
  try {
    const database = openPaseoDatabase();
    try {
      // A message still streams in under its first time, so `timestamp` is when it began.
      const message = database
        .prepare(
          `SELECT r.scope_id AS scope, r.seq_start AS seq, json_extract(r.row, '$.timestamp') AS at, json_extract(r.row, '$.item.text') AS text
           FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id
           WHERE s.agent_id = ? AND s.subagent_id IS NULL AND r.item_type = 'assistant_message' AND r.retired_by IS NULL
             AND json_extract(r.row, '$.timestamp') <= ?
           ORDER BY r.seq_start DESC LIMIT 1`,
        )
        .get(agentId, at);
      if (!message) return null;
      // Streamed text is kept apart from its row, one JSON string a piece.
      const pieces = database
        .prepare("SELECT text_json AS piece FROM timeline_text WHERE scope_id = ? AND seq_start = ? ORDER BY seq")
        .all(message.scope!, message.seq!);
      const text = (pieces.length ? pieces.map(({ piece }) => JSON.parse(piece!) as string).join("") : (message.text ?? "")).trim();
      return text ? { at: message.at!, text } : null;
    } finally {
      database.close();
    }
  } catch {
    return null;
  }
}
