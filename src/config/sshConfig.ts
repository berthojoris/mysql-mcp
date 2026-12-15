import { readFileSync } from "node:fs";
import { utils } from "ssh2";
import "dotenv/config";

export function integer(name: string, fallback: number, min = 1, max = 2147483647) {
  const raw = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max)
    throw new Error("Invalid " + name);
  return Number(raw);
}

function flag(name: string, fallback: boolean) {
  const raw = process.env[name]?.toLowerCase() ?? String(fallback);
  if (raw !== "true" && raw !== "false") throw new Error("Invalid " + name);
  return raw === "true";
}

export function sshConfig() {
  if (!flag("SSH_ENABLED", false)) return;
  const { SSH_HOST: host, SSH_USER: username, SSH_HOST_KEY_SHA256: fingerprint,
    SSH_PRIVATE_KEY_PATH: path, SSH_PRIVATE_KEY_PASSPHRASE: passphrase } = process.env;
  if (!host?.trim() || !username?.trim() || !fingerprint || !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(fingerprint))
    throw new Error("SSH_HOST, SSH_USER and a verified SSH_HOST_KEY_SHA256 are required");
  const agent = path ? undefined : process.env.SSH_AGENT || process.env.SSH_AUTH_SOCK;
  let privateKey: Buffer | undefined;
  if (path) {
    try {
      privateKey = readFileSync(path);
      const parsed = utils.parseKey(privateKey, passphrase);
      if (parsed instanceof Error || Array.isArray(parsed) || !parsed.isPrivateKey()) throw new Error();
    } catch { throw new Error("SSH_INVALID_PRIVATE_KEY"); }
  } else if (!agent) throw new Error("Missing SSH_PRIVATE_KEY_PATH or SSH_AGENT");
  return {
    fingerprint: fingerprint.replace(/=$/, ""),
    localPort: integer("SSH_LOCAL_PORT", 0, 0, 65535),
    attempts: flag("SSH_AUTO_RECONNECT", true) ? integer("SSH_RECONNECT_MAX_ATTEMPTS", 5, 1, 20) : 0,
    options: {
      host, username, privateKey, passphrase, agent,
      port: integer("SSH_PORT", 22, 1, 65535),
      readyTimeout: integer("SSH_CONNECT_TIMEOUT_MS", 15000),
      keepaliveInterval: integer("SSH_KEEPALIVE_INTERVAL_MS", 15000),
      keepaliveCountMax: integer("SSH_KEEPALIVE_COUNT_MAX", 3),
    },
  };
}
