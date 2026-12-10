/**
 * Secrets: one store, two backends, and one resolver.
 *
 * The real one on the laptop is the OS keyring, reached through `secret-tool`
 * (the libsecret CLI), which is the same Secret Service the OAuth flow writes
 * to. The fallback is an encrypted file for a machine with no Secret Service
 * running, which is also what the tests use.
 *
 * Two rules the API is shaped around: a value can be written and read by the
 * model layer, and the only thing that can be *listed* is a name and whether it
 * is set. Nothing here returns a value to a caller that is about to render it.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export type SecretKind = "libsecret" | "file";

export interface SecretStore {
  readonly kind: SecretKind;
  /** Where it lives, for `eva status`. Never a value. */
  where(): string;
  /** Names only. */
  list(): string[];
  has(name: string): boolean;
  /** The single read path, used by the model layer and the redactor. */
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
}

export class SecretError extends Error {}

function assertName(name: string): void {
  if (!SECRET_NAME.test(name)) {
    throw new SecretError(
      `"${name}" is not a secret name. Use letters, digits and underscores, starting with a letter or underscore.`,
    );
  }
}

/**
 * The OS keyring, through `secret-tool`. Values go in on stdin so they never
 * appear in a process listing, and come back on stdout.
 */
export class LibsecretStore implements SecretStore {
  readonly kind = "libsecret" as const;

  static available(): boolean {
    try {
      execFileSync("secret-tool", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }

  where(): string {
    return "the OS keyring (libsecret, via secret-tool)";
  }

  list(): string[] {
    try {
      const out = execFileSync("secret-tool", ["search", "--all", "service", "eva"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const names = out
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("attribute.name = "))
        .map((line) => line.slice("attribute.name = ".length));
      return [...new Set(names)].sort();
    } catch {
      return [];
    }
  }

  has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  get(name: string): string | undefined {
    assertName(name);
    try {
      const out = execFileSync("secret-tool", ["lookup", "service", "eva", "name", name], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const value = out.replace(/\n$/, "");
      return value.length > 0 ? value : undefined;
    } catch {
      return undefined;
    }
  }

  set(name: string, value: string): void {
    assertName(name);
    if (!value) throw new SecretError("Refusing to store an empty secret.");
    execFileSync("secret-tool", ["store", "--label", `eva: ${name}`, "service", "eva", "name", name], {
      input: value,
      stdio: ["pipe", "ignore", "pipe"],
    });
  }

  delete(name: string): void {
    assertName(name);
    try {
      execFileSync("secret-tool", ["clear", "service", "eva", "name", name], { stdio: "ignore" });
    } catch {
      // Clearing something that is not there is not an error.
    }
  }
}

/**
 * An encrypted file, for machines with no Secret Service. AES-256-GCM with a key
 * derived from a 32-byte key file next to it.
 *
 * Be honest about what this is: the key sits beside the data, so it protects
 * against a copied secrets file, an accidental commit and a backup that escapes,
 * not against someone who already has the account. The keyring is the real
 * answer; this is the floor.
 */
export class FileSecretStore implements SecretStore {
  readonly kind = "file" as const;
  private readonly dir: string;

  constructor(dir = join(homedir(), ".eva")) {
    this.dir = dir;
  }

  where(): string {
    return join(this.dir, "secrets.enc");
  }

  private get keyPath(): string {
    return join(this.dir, "secret.key");
  }

  private get dataPath(): string {
    return join(this.dir, "secrets.enc");
  }

  private key(): Buffer {
    if (!existsSync(this.keyPath)) {
      mkdirSync(dirname(this.keyPath), { recursive: true });
      writeFileSync(this.keyPath, randomBytes(32), { mode: 0o600 });
      chmodSync(this.keyPath, 0o600);
    }
    return readFileSync(this.keyPath);
  }

  private read(): Record<string, string> {
    if (!existsSync(this.dataPath)) return {};
    const raw = JSON.parse(readFileSync(this.dataPath, "utf8")) as {
      v: number;
      iv: string;
      tag: string;
      data: string;
    };
    const derived = scryptSync(this.key(), "eva-secrets-v1", 32);
    const decipher = createDecipheriv("aes-256-gcm", derived, Buffer.from(raw.iv, "base64"));
    decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(raw.data, "base64")), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as Record<string, string>;
  }

  private write(values: Record<string, string>): void {
    mkdirSync(this.dir, { recursive: true });
    const derived = scryptSync(this.key(), "eva-secrets-v1", 32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", derived, iv);
    const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(values), "utf8")), cipher.final()]);
    const payload = JSON.stringify({
      v: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    });
    writeFileSync(this.dataPath, payload, { mode: 0o600 });
    chmodSync(this.dataPath, 0o600);
  }

  list(): string[] {
    return Object.keys(this.read()).sort();
  }

  has(name: string): boolean {
    assertName(name);
    return this.read()[name] !== undefined;
  }

  get(name: string): string | undefined {
    assertName(name);
    return this.read()[name];
  }

  set(name: string, value: string): void {
    assertName(name);
    if (!value) throw new SecretError("Refusing to store an empty secret.");
    const values = this.read();
    values[name] = value;
    this.write(values);
  }

  delete(name: string): void {
    assertName(name);
    const values = this.read();
    delete values[name];
    this.write(values);
  }
}

export type OpenOptions = { dir?: string; prefer?: SecretKind };

export function openSecretStore(options: OpenOptions = {}): SecretStore {
  const prefer = options.prefer ?? "libsecret";
  if (prefer === "libsecret" && LibsecretStore.available()) return new LibsecretStore();
  return new FileSecretStore(options.dir);
}

/**
 * Resolve a key reference. `env:NAME` reads the environment and falls back to
 * the store, so a key pasted into the dashboard works with a config that says
 * `env:OPENAI_API_KEY`. `keyring:NAME` reads the store only. A literal value is
 * refused, because a key in a config file is a key in a repo.
 */
export function resolveKeyRef(
  ref: string | undefined,
  label: string,
  store?: SecretStore,
): string | undefined {
  if (ref === undefined) return undefined;
  if (ref.startsWith("env:")) {
    const name = ref.slice(4);
    const fromEnv = process.env[name];
    if (fromEnv) return fromEnv;
    const fromStore = store?.get(name);
    if (fromStore) return fromStore;
    throw new SecretError(
      `${label} needs ${name}. Set it with \`eva secret set ${name}\`, or put it in .env, or point the role at the stub provider.`,
    );
  }
  if (ref.startsWith("keyring:")) {
    const name = ref.slice(8);
    const value = store?.get(name);
    if (!value) {
      throw new SecretError(
        `${label} needs ${name} in the keyring. Set it with \`eva secret set ${name}\` or in the dashboard.`,
      );
    }
    return value;
  }
  throw new SecretError(
    `${label} must be a reference (env:NAME or keyring:NAME), never the key itself.`,
  );
}
