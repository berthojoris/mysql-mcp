import { createPublicKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import type { ConnectionOptions } from "mysql2";

export function mysqlAuth(host: string, tunnel: boolean, env = process.env): ConnectionOptions {
  const keyPath = env.MYSQL_SERVER_PUBLIC_KEY_PATH;
  const caPath = env.MYSQL_SSL_CA_PATH;
  const retrieval = (env.MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL ?? "false").trim().toLowerCase();
  if (!["true", "false"].includes(retrieval))
    throw new Error("MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL must be true or false");
  if ([!!keyPath, !!caPath, retrieval === "true"].filter(Boolean).length > 1)
    throw new Error("Choose one MySQL authentication setting: CA, pinned RSA key or SSH key retrieval");

  if (caPath) {
    if (!host || isIP(host) || host.startsWith("["))
      throw new Error("MYSQL_SSL_CA_PATH requires the certificate DNS hostname in the database URL");
    try {
      const ca = readFileSync(caPath, "utf8");
      if (ca.includes("PRIVATE KEY")) throw new Error();
      new X509Certificate(ca);
      return { ssl: { ca, rejectUnauthorized: true, verifyIdentity: true } };
    } catch { throw new Error("MYSQL_SSL_CA_PATH must reference a readable CA certificate PEM"); }
  }
  if (keyPath) {
    try {
      const pem = readFileSync(keyPath, "utf8");
      if (!/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(pem.trim()) || pem.includes("PRIVATE KEY"))
        throw new Error();
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== "rsa") throw new Error();
      return { serverPublicKey: key.export({ format: "pem", type: "spki" }) };
    } catch { throw new Error("MYSQL_SERVER_PUBLIC_KEY_PATH must reference a readable MySQL RSA public key PEM"); }
  }
  if (retrieval === "true" && (!tunnel || !["127.0.0.1", "::1", "localhost"].includes(host)))
    throw new Error("MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL requires verified SSH to a loopback MySQL target");
  return { allowPublicKeyRetrieval: retrieval === "true" };
}

export function mysqlAuthHint(code?: string): string | undefined {
  if (code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED")
    return "Set MYSQL_SERVER_PUBLIC_KEY_PATH or MYSQL_SSL_CA_PATH. For verified SSH to loopback MySQL, explicitly set MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL=true.";
  if (code && /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code))
    return "Verify the database hostname, certificate validity and MYSQL_SSL_CA_PATH.";
}
