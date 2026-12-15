import { mysqlAuthHint } from "../config/mysqlAuth";
import { createHash } from "node:crypto";
import { createServer, Socket } from "node:net";
import { Client } from "ssh2";
import { sshConfig } from "../config/sshConfig";
import { dbConfig } from "../config/config";

const loopback = "127.0.0.1";
type Options = NonNullable<ReturnType<typeof sshConfig>>;

export class SshTunnel {
  private client?: Client;
  private sockets = new Set<Socket>();
  private listener = createServer(socket => this.forward(socket));
  private pending?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private failures = 0;
  private closed = false;
  private terminal = false;
  private connected = false;
  private connections = 0;
  private handshakeLatencyMs?: number;
  errorCode?: string;

  constructor(private config: Options, private onReady: (port: number) => Promise<void>,
    private onLost: () => void) {}

  diagnostics() {
    return {
      enabled: true, status: this.connected ? "connected" : this.pending ? "connecting" :
        this.retry ? "reconnecting" : "disconnected",
      hostKeyVerified: this.connected, authentication: this.config.options.agent ? "agent" : "publickey",
      localPort: this.listener.address() && this.port(), handshakeLatencyMs: this.handshakeLatencyMs,
      reconnectCount: Math.max(0, this.connections - 1), errorCode: this.errorCode,
    };
  }

  private port() {
    const address = this.listener.address();
    if (!address || typeof address === "string") throw new Error("SSH_LISTENER_CLOSED");
    return address.port;
  }

  private forward(socket: Socket) {
    const client = this.client;
    if (!client || !this.connected) return socket.destroy();
    this.sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => this.sockets.delete(socket));
    try {
      client.forwardOut(loopback, socket.remotePort || 0, dbConfig.host, dbConfig.port, (err, channel) => {
        if (err) {
          if (client === this.client) this.errorCode = (err as any).reason === 1 ?
            "SSH_FORWARDING_DENIED" : "SSH_FORWARD_FAILED";
          return socket.destroy();
        }
        channel.on("error", () => socket.destroy());
        if (socket.destroyed || client !== this.client) return channel.destroy();
        this.errorCode = undefined;
        channel.once("close", () => socket.destroy());
        socket.once("close", () => channel.destroy());
        socket.pipe(channel).pipe(socket);
      });
    } catch {
      socket.destroy();
      client.destroy();
    }
  }

  ensure(): Promise<void> {
    if (this.pending) return this.pending;
    if (this.connected) return Promise.resolve();
    if (this.closed || this.terminal || this.retry)
      return Promise.reject(new Error(this.errorCode || "SSH_TUNNEL_DISCONNECTED"));
    this.pending = this.connect().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async connect() {
    if (!this.listener.listening) {
      await new Promise<void>((resolve, reject) => {
        this.listener.once("error", reject);
        this.listener.listen(this.config.localPort, loopback, () => {
          this.listener.off("error", reject);
          resolve();
        });
      });
    }
    if (this.closed) {
      this.listener.close();
      throw new Error("SSH_LISTENER_CLOSED");
    }
    return new Promise<void>((resolve, reject) => {
      const client = this.client = new Client();
      const start = Date.now();
      let mismatch = false;
      const fail = (code: string, permanent = false) => {
        if (this.client !== client) return;
        this.client = undefined;
        this.connected = false;
        this.errorCode = code;
        this.terminal = permanent || !this.config.attempts;
        this.reset();
        client.destroy();
        reject(Object.assign(new Error(code), { code }));
        if (this.closed || this.terminal) return;
        if (this.failures >= this.config.attempts) {
          this.failures = 0;
          return;
        }
        const delay = Math.min(30000, 1000 * 2 ** this.failures++) + Math.random() * 250;
        this.retry = setTimeout(() => {
          this.retry = undefined;
          void this.ensure().catch(() => undefined);
        }, delay);
      };
      client.on("error", (err: any) => {
        if (mismatch) fail("SSH_HOST_KEY_MISMATCH", true);
        else if (err.level === "client-authentication") fail("SSH_AUTH_FAILED", true);
        else fail(err.level === "client-timeout" ? "SSH_CONNECTION_TIMEOUT" :
          this.connected ? "SSH_TUNNEL_DISCONNECTED" : "SSH_HOST_UNREACHABLE");
      });
      client.once("close", () => fail(mismatch ? "SSH_HOST_KEY_MISMATCH" : "SSH_TUNNEL_DISCONNECTED", mismatch));
      client.once("ready", async () => {
        if (this.client !== client) return;
        this.connected = true;
        this.errorCode = undefined;
        this.handshakeLatencyMs = Date.now() - start;
        try {
          await this.onReady(this.port());
          if (this.client !== client) return;
          this.connections++;
          this.failures = 0;
          resolve();
        } catch (err: any) {
          const code = this.errorCode || err.code || "MYSQL_CONNECTION_FAILED";
          fail(code, !!mysqlAuthHint(code) || ["SSH_FORWARDING_DENIED", "ER_ACCESS_DENIED_ERROR", "MYSQL_UNSAFE_GRANTS"].includes(code));
        }
      });
      try {
        client.connect({ ...this.config.options, hostVerifier: (key: Buffer) => {
          mismatch = "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=$/, "") !== this.config.fingerprint;
          return !mismatch;
        } });
      } catch { fail("SSH_CONFIGURATION_ERROR", true); }
    });
  }

  private reset() {
    for (const socket of this.sockets) socket.destroy();
    this.onLost();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.client?.end();
    this.connected = false;
    this.reset();
    if (this.listener.listening) this.listener.close();
  }
}
