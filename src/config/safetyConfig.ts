import "dotenv/config";
import { integer } from "./sshConfig";

export function safetyConfig(env = process.env) {
  const safety = env.MCP_SAFETY_MODE ?? "standard";
  const mode = env.MCP_DATA_MODE ?? "cached";
  if (!["standard", "production"].includes(safety)) throw new Error("Invalid MCP_SAFETY_MODE");
  if (!["live", "cached"].includes(mode)) throw new Error("Invalid MCP_DATA_MODE");
  const production = safety === "production";
  return { production, live: production || mode === "live" };
}

export function databaseLimits() {
  const { production } = safetyConfig();
  const connections = integer("MCP_CONNECTION_LIMIT", 10);
  const rows = integer("MCP_MAX_ROWS", 0, 0);
  return {
    connections: production ? Math.min(3, connections) : connections,
    rows: production ? Math.min(500, rows || 500) : rows,
  };
}
