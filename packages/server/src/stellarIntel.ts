import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import type {
  LookupStatus,
  ScenarioDefinition,
  ScenarioProviderFixture,
  StellarIntelSnapshot,
} from "@evidencebudget/shared";

const NATIVE_FETCH = globalThis.fetch;

export type StellarIntelSnapshotWithStatus = StellarIntelSnapshot & {
  lookupStatus: LookupStatus;
};

const HORIZON_TESTNET_URL = "https://horizon-testnet.stellar.org";
const HORIZON_MAINNET_URL = "https://horizon.stellar.org";
const SOROBAN_TESTNET_URL = "https://soroban-testnet.stellar.org";
const SOROBAN_MAINNET_URL = "https://mainnet.sorobanrpc.com";
const FETCH_TIMEOUT_MS = 6_000;

const STELLAR_ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
const STELLAR_CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const STELLAR_ASSET_PAIR_RE = /^([A-Za-z0-9]{1,12})[-:](G[A-Z2-7]{55})$/;
const STELLAR_TICKER_RE = /^[A-Za-z][A-Za-z0-9]{1,11}$/;

const WELL_KNOWN_ISSUERS: Record<"testnet" | "mainnet", Record<string, string>> = {
  testnet: {
    USDC: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  },
  mainnet: {
    USDC: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    EURC: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2",
    AQUA: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA",
    BENJI: "GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5",
  },
};

export interface NormalizedStellarTarget {
  address: string;
  assetCode?: string;
  addressType: "account" | "contract";
}

/**
 * Normalize user-pasted Stellar targets synchronously:
 *  - Bare 56-char account (`G...`) or Soroban contract (`C...`)
 *  - Stellar Expert asset format (`ZAR-G...` or `USDC:G...`)
 * Strips surrounding quotes/whitespace. Returns null if not an explicit address.
 */
export function normalizeStellarTarget(
  raw: string,
): NormalizedStellarTarget | null {
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (STELLAR_ACCOUNT_RE.test(cleaned)) {
    return { address: cleaned, addressType: "account" };
  }
  if (STELLAR_CONTRACT_RE.test(cleaned)) {
    return { address: cleaned, addressType: "contract" };
  }
  const pair = STELLAR_ASSET_PAIR_RE.exec(cleaned);
  if (pair) {
    return {
      address: pair[2],
      assetCode: pair[1].toUpperCase(),
      addressType: "account",
    };
  }
  return null;
}

/**
 * Resolve any Stellar target including plain asset names/tickers (e.g. `USDC`,
 * `AQUA`, `EURC`, `BENJI`, `ZAR`) via well-known issuers or live Horizon `/assets`.
 */
export async function resolveStellarTarget(
  raw: string,
  network: "testnet" | "mainnet" = "testnet",
): Promise<NormalizedStellarTarget | null> {
  const direct = normalizeStellarTarget(raw);
  if (direct) return direct;

  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!STELLAR_TICKER_RE.test(cleaned)) return null;

  const code = cleaned.toUpperCase();
  const known = WELL_KNOWN_ISSUERS[network][code];
  if (known) {
    return { address: known, assetCode: code, addressType: "account" };
  }

  // Query live Horizon /assets directory for the top issuer of this asset code
  const horizonBase =
    network === "mainnet" ? HORIZON_MAINNET_URL : HORIZON_TESTNET_URL;
  try {
    const res = await fetchWithTimeout(
      `${horizonBase}/assets?asset_code=${encodeURIComponent(code)}&limit=10`,
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      _embedded?: {
        records?: Array<{
          asset_code?: string;
          asset_issuer?: string;
          accounts?: { authorized?: number };
        }>;
      };
    };
    const records = (json._embedded?.records ?? []).filter(
      (r) =>
        r.asset_issuer &&
        STELLAR_ACCOUNT_RE.test(r.asset_issuer) &&
        r.asset_code?.toUpperCase() === code,
    );
    if (records.length === 0) return null;
    records.sort(
      (a, b) => (b.accounts?.authorized ?? 0) - (a.accounts?.authorized ?? 0),
    );
    return {
      address: records[0].asset_issuer!,
      assetCode: code,
      addressType: "account",
    };
  } catch {
    return null;
  }
}

export function detectStellarAddressType(
  address: string,
): "account" | "contract" | null {
  return normalizeStellarTarget(address)?.addressType ?? null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decode a Stellar StrKey (base32 RFC 4648) into raw bytes and verify its
 * 35-byte structure (1 version byte + 32 payload bytes + 2 CRC16 bytes).
 */
function decodeStrKeyPayload32(address: string): Buffer | null {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const ch of address) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  if (out.length < 35) return null;
  return Buffer.from(out.slice(1, 33));
}

/**
 * Encode a Soroban LedgerKey::ContractData for a contract's persistent instance
 * (LedgerKey(6) + ScAddress::Contract(1) + 32-byte contractId + ScVal::LedgerKeyContractInstance(20) + Persistent(1)).
 */
function encodeContractInstanceLedgerKeyBase64(contractId: string): string | null {
  const raw32 = decodeStrKeyPayload32(contractId);
  if (!raw32 || raw32.length !== 32) return null;

  const buf = Buffer.alloc(48);
  buf.writeInt32BE(6, 0); // LedgerEntryType::CONTRACT_DATA = 6
  buf.writeInt32BE(1, 4); // ScAddressType::SC_ADDRESS_TYPE_CONTRACT = 1
  raw32.copy(buf, 8);
  buf.writeInt32BE(20, 40); // ScValType::SCV_LEDGER_KEY_CONTRACT_INSTANCE = 20
  buf.writeInt32BE(1, 44); // ContractDataDurability::PERSISTENT = 1
  return buf.toString("base64");
}

interface HorizonAccountResponse {
  sequence?: string;
  subentry_count?: number;
  last_modified_ledger?: number;
  home_domain?: string;
  balances?: Array<{
    asset_type?: string;
    asset_code?: string;
    balance?: string;
  }>;
  signers?: Array<{ key?: string; weight?: number }>;
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_clawback_enabled?: boolean;
    auth_immutable?: boolean;
  };
}

const STELLAR_EXPERT_API_URL = "https://api.stellar.expert/explorer";
const ECOSYSTEM_TIMEOUT_MS = 3_500;

async function fetchStellarExpertDirectory(
  address: string,
  network: "testnet" | "mainnet",
): Promise<StellarIntelSnapshot["stellarExpert"] | undefined> {
  const netPath = network === "mainnet" ? "public" : "testnet";
  try {
    const res = await fetchWithTimeout(
      `${STELLAR_EXPERT_API_URL}/${netPath}/directory/${encodeURIComponent(address)}`,
      {},
      ECOSYSTEM_TIMEOUT_MS,
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as {
      name?: string;
      domain?: string;
      tags?: string[];
    };
    const tags = Array.isArray(data.tags)
      ? data.tags.map((t) => String(t).toLowerCase())
      : [];
    const malicious = tags.some((t) =>
      ["malicious", "unsafe", "scam", "fraud", "compromised"].includes(t),
    );
    return {
      ...(data.name ? { name: data.name } : {}),
      ...(data.domain ? { domain: data.domain } : {}),
      tags,
      malicious,
    };
  } catch {
    return undefined;
  }
}

const SEP1_TOML_MAX_BYTES = 128 * 1024; // 128 KB

export function isSafePublicDomain(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  if (/[\s/@?#\\[\]:]/.test(domain)) return false;
  if (domain.includes("..")) return false;
  const lower = domain.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".arpa")
  ) {
    return false;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) return false;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(lower)) {
    return false;
  }
  return true;
}

function isPrivateOrReservedIpv4Octets(
  a: number,
  b: number,
  c: number,
  d: number,
): boolean {
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return true;
  }
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6ToGroups(ip: string): number[] | null {
  if (ip.includes("%")) return null;
  let normalized = ip.toLowerCase();

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) into two 16-bit hex groups
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const ipv4Part = normalized.slice(lastColon + 1);
    const octets = ipv4Part.split(".").map((part) => Number(part));
    if (
      octets.length !== 4 ||
      octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
    ) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;

  const fullParts =
    halves.length === 2
      ? [...left, ...Array<string>(missing).fill("0"), ...right]
      : left;
  if (fullParts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim();
  const version = isIP(trimmed);
  if (version === 4) {
    const octets = trimmed.split(".").map((p) => Number(p));
    if (octets.length !== 4) return true;
    return isPrivateOrReservedIpv4Octets(
      octets[0],
      octets[1],
      octets[2],
      octets[3],
    );
  }
  if (version === 6) {
    const g = expandIpv6ToGroups(trimmed);
    if (!g) return true;

    // ::/128 (unspecified) or ::1/128 (loopback)
    const firstSevenZero =
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0 &&
      g[6] === 0;
    if (firstSevenZero && (g[7] === 0 || g[7] === 1)) return true;

    // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
    const firstFiveZero =
      g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    if (firstFiveZero && (g[5] === 0xffff || g[5] === 0)) {
      const a = (g[6] >>> 8) & 0xff;
      const b = g[6] & 0xff;
      const c = (g[7] >>> 8) & 0xff;
      const d = g[7] & 0xff;
      return isPrivateOrReservedIpv4Octets(a, b, c, d);
    }

    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
    // 100::/64 (discard-only)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001:db8::/32 (documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // 2002::/16 (6to4 embedding IPv4)
    if (g[0] === 0x2002) {
      const a = (g[1] >>> 8) & 0xff;
      const b = g[1] & 0xff;
      const c = (g[2] >>> 8) & 0xff;
      const d = g[2] & 0xff;
      if (isPrivateOrReservedIpv4Octets(a, b, c, d)) return true;
    }
    // fc00::/7 (unique local)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (site-local, deprecated)
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;

    return false;
  }
  return true;
}

interface ValidatedIpRecord {
  address: string;
  family: 4 | 6;
}

async function resolveAndValidatePublicHost(
  hostname: string,
): Promise<ValidatedIpRecord[]> {
  if (!isSafePublicDomain(hostname)) {
    throw new Error(`Unsafe or invalid public hostname: "${hostname}"`);
  }
  const records = await dnsLookup(hostname, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for "${hostname}"`);
  }
  const validated: ValidatedIpRecord[] = [];
  for (const rec of records) {
    if (!rec.address || isPrivateOrReservedIp(rec.address)) {
      throw new Error(
        `Hostname "${hostname}" resolved to non-public address "${rec.address}"`,
      );
    }
    const family = rec.family === 4 || rec.family === 6 ? rec.family : isIP(rec.address);
    if (family !== 4 && family !== 6) {
      throw new Error(
        `Hostname "${hostname}" resolved to invalid IP family for "${rec.address}"`,
      );
    }
    validated.push({ address: rec.address, family });
  }
  return validated;
}

/**
 * Validate domain syntax and resolve all A/AAAA DNS records, rejecting any
 * private, loopback, link-local, CGNAT, multicast, or unspecified address.
 */
export async function assertSafePublicHost(hostname: string): Promise<void> {
  await resolveAndValidatePublicHost(hostname);
}

/**
 * Fetch an HTTPS URL as UTF-8 text while pinning the TCP/TLS connection to a
 * single DNS-validated public IP (preventing DNS rebinding TOCTOU SSRF).
 * Rejects any HTTP 3xx redirect, enforces `maxBytes` on streamed chunks, and
 * enforces `timeoutMs` on the request lifecycle.
 */
export async function fetchPinnedHttpsText(
  url: string,
  opts: { timeoutMs: number; maxBytes: number },
): Promise<string | null> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new Error(`Pinned fetch requires https: protocol, got "${parsed.protocol}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Pinned fetch rejects URLs containing credentials");
  }

  const hostname = parsed.hostname;
  const validated = await resolveAndValidatePublicHost(hostname);
  const pinned = validated[0];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  return await new Promise<string | null>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const req = https.request(
      {
        protocol: "https:",
        hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        servername: hostname,
        headers: {
          Host: parsed.host,
          Accept: "text/plain, application/toml;q=0.9, */*;q=0.1",
          "User-Agent": "EvidenceBudget-SEP1/1.0",
        },
        signal: controller.signal,
        lookup: (
          _host: string,
          lookupOpts: unknown,
          cb: (
            err: NodeJS.ErrnoException | null,
            address: string | Array<{ address: string; family: number }>,
            family?: number,
          ) => void,
        ) => {
          const wantsAll =
            typeof lookupOpts === "object" &&
            lookupOpts !== null &&
            "all" in lookupOpts &&
            Boolean((lookupOpts as { all?: unknown }).all);
          if (wantsAll) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;

        // Explicitly reject ANY HTTP 3xx redirect (301, 302, 303, 307, 308, etc.)
        if (status >= 300 && status < 400) {
          res.resume();
          req.destroy();
          finish(() => reject(new Error(`HTTP redirect (${status}) rejected`)));
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          finish(() => resolve(null));
          return;
        }

        const contentLengthHeader = res.headers["content-length"];
        if (contentLengthHeader !== undefined) {
          const declared = Number(
            Array.isArray(contentLengthHeader)
              ? contentLengthHeader[0]
              : contentLengthHeader,
          );
          if (Number.isFinite(declared) && declared > opts.maxBytes) {
            res.destroy();
            req.destroy();
            finish(() => resolve(null));
            return;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on("data", (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > opts.maxBytes) {
            res.destroy();
            req.destroy();
            finish(() => resolve(null));
            return;
          }
          chunks.push(buf);
        });

        res.on("end", () => {
          finish(() => resolve(Buffer.concat(chunks).toString("utf8")));
        });

        res.on("error", (err) => {
          finish(() => reject(err));
        });
      },
    );

    req.setTimeout(opts.timeoutMs, () => {
      req.destroy(new Error(`Pinned HTTPS request timed out after ${opts.timeoutMs}ms`));
    });

    req.on("error", (err) => {
      finish(() => reject(err));
    });

    req.end();
  });
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlStringValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    let out = "";
    let escaped = false;
    for (let i = 1; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i];
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        // Unescaped quote before end of string -> invalid single string value
        return null;
      } else {
        out += ch;
      }
    }
    return escaped ? null : out;
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("'")) return null;
    return inner;
  }
  return null;
}

function extractQuotedStringsFromArray(arrayContent: string): string[] {
  const values: string[] = [];
  let i = 0;
  const len = arrayContent.length;
  while (i < len) {
    const ch = arrayContent[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let val = "";
      let escaped = false;
      i += 1;
      let closed = false;
      while (i < len) {
        const c = arrayContent[i];
        if (quote === '"' && escaped) {
          val += c;
          escaped = false;
        } else if (quote === '"' && c === "\\") {
          escaped = true;
        } else if (c === quote) {
          closed = true;
          i += 1;
          break;
        } else {
          val += c;
        }
        i += 1;
      }
      if (closed) {
        values.push(val);
      }
    } else {
      i += 1;
    }
  }
  return values;
}

function findUnquotedClosingBracket(text: string): number {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "]") {
      return i;
    }
  }
  return -1;
}

/**
 * Structurally parse a SEP-1 stellar.toml document:
 *  - Strips `#` comments outside quoted strings
 *  - Parses top-level `ACCOUNTS = [...]` entries (single-line or multi-line)
 *  - Parses `[[CURRENCIES]]` blocks (`issuer = "..."`, `code = "..."`)
 *  - Extracts `ORG_NAME` from top-level or `[DOCUMENTATION]`
 * Only marks `verified = true` if `address` is an exact entry in `ACCOUNTS`
 * or an exact `issuer` in a `[[CURRENCIES]]` block.
 */
export function parseSep1Toml(
  text: string,
  address: string,
): { verified: boolean; orgName?: string } {
  const lines = text.split(/\r?\n/);
  let section: "ROOT" | "DOCUMENTATION" | "CURRENCIES" | "OTHER" = "ROOT";
  let orgName: string | undefined;
  const accounts: string[] = [];
  const currencies: Array<{ code?: string; issuer?: string }> = [];
  let currentCurrency: { code?: string; issuer?: string } | null = null;

  let collectingAccounts = false;
  let accountsBuffer = "";

  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (collectingAccounts) {
      const closeIdx = findUnquotedClosingBracket(line);
      if (closeIdx !== -1) {
        accountsBuffer += "\n" + line.slice(0, closeIdx);
        accounts.push(...extractQuotedStringsFromArray(accountsBuffer));
        collectingAccounts = false;
        accountsBuffer = "";
      } else {
        accountsBuffer += "\n" + line;
      }
      continue;
    }

    // Array-of-tables header: [[...]]
    const arrayTableMatch = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/.exec(line);
    if (arrayTableMatch) {
      const header = arrayTableMatch[1];
      if (header === "CURRENCIES") {
        section = "CURRENCIES";
        currentCurrency = {};
        currencies.push(currentCurrency);
      } else {
        section = "OTHER";
        currentCurrency = null;
      }
      continue;
    }

    // Standard table header: [...]
    const tableMatch = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (tableMatch) {
      const header = tableMatch[1];
      currentCurrency = null;
      if (header === "DOCUMENTATION") {
        section = "DOCUMENTATION";
      } else {
        section = "OTHER";
      }
      continue;
    }

    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const rawValue = line.slice(eqIdx + 1).trim();

    if (section === "ROOT" && key === "ACCOUNTS" && rawValue.startsWith("[")) {
      const rest = rawValue.slice(1);
      const closeIdx = findUnquotedClosingBracket(rest);
      if (closeIdx !== -1) {
        accounts.push(
          ...extractQuotedStringsFromArray(rest.slice(0, closeIdx)),
        );
      } else {
        collectingAccounts = true;
        accountsBuffer = rest;
      }
      continue;
    }

    if ((section === "ROOT" || section === "DOCUMENTATION") && key === "ORG_NAME") {
      const parsed = parseTomlStringValue(rawValue);
      if (parsed && parsed.trim()) {
        orgName = parsed.trim();
      }
      continue;
    }

    if (section === "CURRENCIES" && currentCurrency) {
      if (key === "issuer") {
        const parsed = parseTomlStringValue(rawValue);
        if (parsed) currentCurrency.issuer = parsed.trim();
      } else if (key === "code") {
        const parsed = parseTomlStringValue(rawValue);
        if (parsed) currentCurrency.code = parsed.trim();
      }
    }
  }

  const inAccounts = accounts.some((a) => a.trim() === address);
  const inCurrencies = currencies.some((c) => c.issuer === address);

  return {
    verified: inAccounts || inCurrencies,
    ...(orgName ? { orgName } : {}),
  };
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
): Promise<string | null> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
  }

  const text = await res.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return null;
  }
  return text;
}

async function fetchSep1Toml(
  homeDomain: string,
  address: string,
): Promise<{ verified: boolean; orgName?: string }> {
  const cleanDomain = homeDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const tomlUrl = `https://${cleanDomain}/.well-known/stellar.toml`;
  try {
    let text: string | null;
    if (globalThis.fetch !== NATIVE_FETCH) {
      // Test harness mocked globalThis.fetch: still enforce SSRF host validation first
      await assertSafePublicHost(cleanDomain);
      const res = await fetchWithTimeout(
        tomlUrl,
        { redirect: "error" },
        ECOSYSTEM_TIMEOUT_MS,
      );
      if (!res.ok) return { verified: false };
      text = await readResponseTextWithLimit(res, SEP1_TOML_MAX_BYTES);
    } else {
      text = await fetchPinnedHttpsText(tomlUrl, {
        timeoutMs: ECOSYSTEM_TIMEOUT_MS,
        maxBytes: SEP1_TOML_MAX_BYTES,
      });
    }
    if (text === null) return { verified: false };
    return parseSep1Toml(text, address);
  } catch {
    return { verified: false };
  }
}

async function fetchAssetAndSdexIntel(
  horizonBase: string,
  address: string,
  assetCode: string,
): Promise<{
  assetMetrics?: StellarIntelSnapshot["assetMetrics"];
  sdex?: StellarIntelSnapshot["sdex"];
}> {
  const assetType =
    assetCode.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
  const encCode = encodeURIComponent(assetCode);
  const encIssuer = encodeURIComponent(address);

  const [assetRes, obRes, lpRes] = await Promise.allSettled([
    fetchWithTimeout(
      `${horizonBase}/assets?asset_code=${encCode}&asset_issuer=${encIssuer}&limit=1`,
      {},
      ECOSYSTEM_TIMEOUT_MS,
    ),
    fetchWithTimeout(
      `${horizonBase}/order_book?selling_asset_type=${assetType}&selling_asset_code=${encCode}&selling_asset_issuer=${encIssuer}&buying_asset_type=native&limit=5`,
      {},
      ECOSYSTEM_TIMEOUT_MS,
    ),
    fetchWithTimeout(
      `${horizonBase}/liquidity_pools?reserves=${encCode}:${encIssuer}&limit=5`,
      {},
      ECOSYSTEM_TIMEOUT_MS,
    ),
  ]);

  let assetMetrics: StellarIntelSnapshot["assetMetrics"] | undefined;
  if (assetRes.status === "fulfilled" && assetRes.value.ok) {
    try {
      const json = (await assetRes.value.json()) as {
        _embedded?: {
          records?: Array<{
            accounts?: { authorized?: number };
            balances?: { authorized?: string };
          }>;
        };
      };
      const rec = json._embedded?.records?.[0];
      if (rec) {
        assetMetrics = {
          code: assetCode,
          authorizedAccounts: rec.accounts?.authorized ?? 0,
          ...(rec.balances?.authorized
            ? { circulatingSupply: rec.balances.authorized }
            : {}),
        };
      }
    } catch {
      // ignore parse errors
    }
  }

  let bidCount = 0;
  let askCount = 0;
  let topBid: string | undefined;
  let topAsk: string | undefined;
  let spreadPct: number | undefined;
  if (obRes.status === "fulfilled" && obRes.value.ok) {
    try {
      const ob = (await obRes.value.json()) as {
        bids?: Array<{ price?: string }>;
        asks?: Array<{ price?: string }>;
      };
      bidCount = Array.isArray(ob.bids) ? ob.bids.length : 0;
      askCount = Array.isArray(ob.asks) ? ob.asks.length : 0;
      topBid = ob.bids?.[0]?.price;
      topAsk = ob.asks?.[0]?.price;
      const bidNum = topBid ? Number(topBid) : NaN;
      const askNum = topAsk ? Number(topAsk) : NaN;
      if (Number.isFinite(bidNum) && Number.isFinite(askNum) && askNum > 0) {
        spreadPct = Number((((askNum - bidNum) / askNum) * 100).toFixed(2));
      }
    } catch {
      // ignore parse errors
    }
  }

  let ammPoolCount = 0;
  if (lpRes.status === "fulfilled" && lpRes.value.ok) {
    try {
      const lp = (await lpRes.value.json()) as {
        _embedded?: { records?: unknown[] };
      };
      ammPoolCount = Array.isArray(lp._embedded?.records)
        ? lp._embedded.records.length
        : 0;
    } catch {
      // ignore parse errors
    }
  }

  return {
    ...(assetMetrics ? { assetMetrics } : {}),
    sdex: {
      bidCount,
      askCount,
      ...(topBid ? { topBid } : {}),
      ...(topAsk ? { topAsk } : {}),
      ...(spreadPct !== undefined ? { spreadPct } : {}),
      ammPoolCount,
    },
  };
}

interface HorizonTransactionsResponse {
  _embedded?: {
    records?: Array<{
      id?: string;
      operation_count?: number;
      successful?: boolean;
    }>;
  };
}

async function fetchAccountIntel(
  address: string,
  network: "testnet" | "mainnet",
  fetchedAt: string,
  assetCode?: string,
): Promise<StellarIntelSnapshotWithStatus> {
  const baseUrl =
    network === "mainnet" ? HORIZON_MAINNET_URL : HORIZON_TESTNET_URL;
  const networkLabel =
    network === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet";

  const acctRes = await fetchWithTimeout(
    `${baseUrl}/accounts/${encodeURIComponent(address)}`,
  );

  if (acctRes.status === 404) {
    return {
      address,
      addressType: "account",
      network,
      ...(assetCode ? { assetCode } : {}),
      exists: false,
      lookupStatus: "NOT_FOUND",
      fetchedAt,
      riskFlags: ["Account not funded on network"],
      summary: `Account ${address.slice(0, 8)}…${address.slice(-6)} is not funded on ${networkLabel} (Horizon 404). Verify destination activation before releasing any payout.`,
    };
  }

  if (!acctRes.ok) {
    throw new Error(`Horizon returned HTTP ${acctRes.status}`);
  }

  const account = (await acctRes.json()) as HorizonAccountResponse;
  const balances = Array.isArray(account.balances) ? account.balances : [];
  const nativeBal = balances.find((b) => b.asset_type === "native")?.balance ?? "0";
  const usdcBal = balances.find((b) => b.asset_code === "USDC")?.balance;
  const homeDomain = account.home_domain?.trim() || undefined;

  const signerCount = Array.isArray(account.signers)
    ? account.signers.length
    : 1;
  const subentryCount =
    typeof account.subentry_count === "number" ? account.subentry_count : 0;
  const lastModifiedLedger =
    typeof account.last_modified_ledger === "number"
      ? account.last_modified_ledger
      : undefined;

  const flags = {
    authRequired: Boolean(account.flags?.auth_required),
    authRevocable: Boolean(account.flags?.auth_revocable),
    authClawbackEnabled: Boolean(account.flags?.auth_clawback_enabled),
    authImmutable: Boolean(account.flags?.auth_immutable),
  };

  // Run ecosystem enrichments in parallel: recent txs, StellarExpert Directory, SEP-1 stellar.toml, and SDEX/AMM liquidity
  const [txResult, expertResult, tomlResult, sdexResult] = await Promise.allSettled([
    fetchWithTimeout(
      `${baseUrl}/accounts/${encodeURIComponent(address)}/transactions?limit=10&order=desc`,
      {},
      ECOSYSTEM_TIMEOUT_MS,
    ).then(async (r) => (r.ok ? ((await r.json()) as HorizonTransactionsResponse) : null)),
    fetchStellarExpertDirectory(address, network),
    homeDomain ? fetchSep1Toml(homeDomain, address) : Promise.resolve(undefined),
    assetCode
      ? fetchAssetAndSdexIntel(baseUrl, address, assetCode)
      : Promise.resolve(undefined),
  ]);

  let recentTxCount: number | undefined;
  let recentPaymentCount: number | undefined;
  if (txResult.status === "fulfilled" && txResult.value) {
    const records = txResult.value._embedded?.records ?? [];
    recentTxCount = records.length;
    recentPaymentCount = records.reduce(
      (acc, r) =>
        acc + (typeof r.operation_count === "number" ? r.operation_count : 1),
      0,
    );
  }

  const stellarExpert =
    expertResult.status === "fulfilled" ? expertResult.value : undefined;
  const tomlInfo =
    tomlResult.status === "fulfilled" ? tomlResult.value : undefined;
  const assetMetrics =
    sdexResult.status === "fulfilled" ? sdexResult.value?.assetMetrics : undefined;
  const sdex =
    sdexResult.status === "fulfilled" ? sdexResult.value?.sdex : undefined;

  const riskFlags: string[] = [];
  if (stellarExpert?.malicious) {
    riskFlags.push("Flagged malicious/unsafe in StellarExpert Directory");
  }
  if (flags.authClawbackEnabled) {
    riskFlags.push("Clawback enabled on issuer");
  }
  if (flags.authRevocable) {
    riskFlags.push("Auth revocable enabled on issuer");
  }
  if (flags.authRequired) {
    riskFlags.push("Auth required (trustline approval gated)");
  }
  if (signerCount <= 1) {
    riskFlags.push("Single signer with no multisig");
  }
  if (recentTxCount !== undefined && recentTxCount >= 10) {
    riskFlags.push("High recent transaction burst");
  }
  const xlmNum = Number(nativeBal);
  if (Number.isFinite(xlmNum) && xlmNum < 2) {
    riskFlags.push("Low native XLM reserve balance");
  }
  if (
    assetCode &&
    sdex &&
    sdex.bidCount === 0 &&
    sdex.askCount === 0 &&
    sdex.ammPoolCount === 0
  ) {
    riskFlags.push(`No active SDEX orderbook or AMM liquidity for ${assetCode}`);
  }

  const usdcPart = usdcBal ? ` and ${Number(usdcBal).toFixed(2)} USDC` : "";
  const domainPart = homeDomain
    ? ` (domain: ${homeDomain}${tomlInfo?.verified ? ", SEP-1 stellar.toml verified" : ""})`
    : "";
  const expertPart = stellarExpert?.name
    ? ` StellarExpert Directory: ${stellarExpert.name} [${stellarExpert.tags.join(", ") || "listed"}].`
    : "";
  const txPart =
    recentTxCount !== undefined
      ? `${recentTxCount} recent transaction(s)`
      : "recent activity unavailable";
  const flagSummary =
    riskFlags.length > 0
      ? `Observed risk signals: ${riskFlags.join("; ")}.`
      : "No elevated issuer or account-level risk flags observed.";

  const summary = `Funded ${networkLabel} account${domainPart} holding ${Number(nativeBal).toFixed(2)} XLM${usdcPart} with ${signerCount} signer(s), ${subentryCount} subentries, and ${txPart}.${expertPart} ${flagSummary}`;

  return {
    address,
    addressType: "account",
    network,
    ...(assetCode ? { assetCode } : {}),
    exists: true,
    lookupStatus: "OK",
    balanceXlm: nativeBal,
    ...(usdcBal !== undefined ? { balanceUsdc: usdcBal } : {}),
    ...(account.sequence ? { sequence: account.sequence } : {}),
    subentryCount,
    signerCount,
    ...(homeDomain ? { homeDomain } : {}),
    ...(tomlInfo !== undefined ? { tomlVerified: tomlInfo.verified } : {}),
    ...(tomlInfo?.orgName ? { tomlOrgName: tomlInfo.orgName } : {}),
    ...(stellarExpert ? { stellarExpert } : {}),
    ...(assetMetrics ? { assetMetrics } : {}),
    ...(sdex ? { sdex } : {}),
    flags,
    ...(recentTxCount !== undefined ? { recentTxCount } : {}),
    ...(recentPaymentCount !== undefined ? { recentPaymentCount } : {}),
    ...(lastModifiedLedger !== undefined ? { lastModifiedLedger } : {}),
    fetchedAt,
    summary,
    riskFlags,
  };
}

async function fetchContractIntel(
  address: string,
  network: "testnet" | "mainnet",
  fetchedAt: string,
): Promise<StellarIntelSnapshotWithStatus> {
  const rpcUrl =
    network === "mainnet" ? SOROBAN_MAINNET_URL : SOROBAN_TESTNET_URL;
  const networkLabel =
    network === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet";

  const ledgerKeyB64 = encodeContractInstanceLedgerKeyBase64(address);
  let exists = false;
  let lastModifiedLedger: number | undefined;

  if (ledgerKeyB64) {
    const rpcRes = await fetchWithTimeout(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLedgerEntries",
        params: { keys: [ledgerKeyB64] },
      }),
    });
    if (!rpcRes.ok) {
      throw new Error(`Soroban RPC returned HTTP ${rpcRes.status}`);
    }
    const rpcJson = (await rpcRes.json()) as {
      result?: {
        latestLedger?: number;
        entries?: Array<{
          lastModifiedLedgerSeq?: number;
          liveUntilLedgerSeq?: number;
        }>;
      };
      error?: { message?: string };
    };
    if (rpcJson.error) {
      throw new Error(rpcJson.error.message ?? "Soroban RPC error");
    }
    const entries = rpcJson.result?.entries ?? [];
    if (entries.length > 0) {
      exists = true;
      lastModifiedLedger =
        entries[0]?.lastModifiedLedgerSeq ?? rpcJson.result?.latestLedger;
    } else {
      lastModifiedLedger = rpcJson.result?.latestLedger;
    }
  } else {
    const latestRes = await fetchWithTimeout(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestLedger",
      }),
    });
    if (!latestRes.ok) {
      throw new Error(`Soroban RPC returned HTTP ${latestRes.status}`);
    }
    const latestJson = (await latestRes.json()) as {
      result?: { sequence?: number };
    };
    lastModifiedLedger = latestJson.result?.sequence;
  }

  const riskFlags: string[] = [];
  if (!exists) {
    riskFlags.push("Contract instance not found on network");
  }

  const summary = exists
    ? `Active Soroban smart contract verified on ${networkLabel} (last modified ledger ${lastModifiedLedger ?? "unknown"}). Contract instance storage is live and reachable via Soroban RPC.`
    : `Soroban contract ${address.slice(0, 8)}…${address.slice(-6)} was not found in active ${networkLabel} ledger entries (latest ledger ${lastModifiedLedger ?? "unknown"}). Confirm deployment before executing automated transfers.`;

  return {
    address,
    addressType: "contract",
    network,
    exists,
    lookupStatus: exists ? "OK" : "NOT_FOUND",
    ...(lastModifiedLedger !== undefined ? { lastModifiedLedger } : {}),
    fetchedAt,
    summary,
    riskFlags,
  };
}

/**
 * Fetch live on-chain Stellar account (Horizon) or Soroban contract (Soroban RPC)
 * intelligence with a strict 6-second timeout. Never throws on network errors.
 */
export async function fetchStellarIntel(
  address: string,
  network: "testnet" | "mainnet" = "testnet",
  assetCodeOverride?: string,
): Promise<StellarIntelSnapshotWithStatus> {
  const normalized = await resolveStellarTarget(address, network);
  const trimmed = normalized?.address ?? address.trim();
  const assetCode = assetCodeOverride ?? normalized?.assetCode;
  const fetchedAt = new Date().toISOString();
  const addressType = normalized?.addressType ?? null;

  if (!addressType) {
    return {
      address: trimmed,
      addressType: "account",
      network,
      exists: false,
      lookupStatus: "NOT_FOUND",
      fetchedAt,
      riskFlags: ["Invalid Stellar address format"],
      summary: `Address "${trimmed.slice(0, 32)}" is not a valid 56-character Stellar account (G...), Soroban contract (C...), or asset string (CODE-G...). Live on-chain lookup was skipped.`,
    };
  }

  try {
    if (addressType === "account") {
      return await fetchAccountIntel(trimmed, network, fetchedAt, assetCode);
    }
    return await fetchContractIntel(trimmed, network, fetchedAt);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const unavailableFlag =
      addressType === "account" ? "HORIZON_UNAVAILABLE" : "RPC_UNAVAILABLE";
    return {
      address: trimmed,
      addressType,
      network,
      exists: false,
      lookupStatus: "UNAVAILABLE",
      fetchedAt,
      riskFlags: [unavailableFlag, "Live network lookup unavailable"],
      summary: `Live ${network} lookup for ${addressType} ${trimmed.slice(0, 8)}…${trimmed.slice(-6)} could not be completed (${errMsg}). Proceeding with deterministic evidence evaluation.`,
    };
  }
}

function clipText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (!clean) return "No additional detail available.";
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

/**
 * Build a clean, deterministic ScenarioDefinition strictly from a live
 * Horizon/Soroban StellarIntelSnapshot (zero fictional supplier copy).
 */
export function buildLiveStellarScenario(
  intel: StellarIntelSnapshot,
  baseBudgetStroops: string,
  baseErrorCostStroops: string,
  assetCode?: string,
): ScenarioDefinition {
  const networkLabel =
    intel.network === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet";
  const typeLabel =
    intel.addressType === "contract" ? "Soroban Contract" : "Stellar Account";
  const shortAddr = `${intel.address.slice(0, 6)}…${intel.address.slice(-4)}`;
  const resolvedCode = assetCode ?? intel.assetCode;
  const displayName = resolvedCode
    ? `${resolvedCode} Token Issuer (${shortAddr})`
    : intel.stellarExpert?.name
      ? `${intel.stellarExpert.name} (${shortAddr})`
      : `${typeLabel} ${shortAddr}`;
  const scenarioId = `live-stellar-${intel.address.slice(0, 8).toLowerCase()}`;
  const issuedAt = intel.fetchedAt || new Date().toISOString();

  const signerCount = intel.signerCount ?? (intel.exists ? 1 : 0);
  const subentryCount = intel.subentryCount ?? 0;
  const xlmNum = intel.balanceXlm !== undefined ? Number(intel.balanceXlm) : NaN;
  const usdcNum =
    intel.balanceUsdc !== undefined ? Number(intel.balanceUsdc) : NaN;
  const xlmFormatted = Number.isFinite(xlmNum)
    ? `${xlmNum.toFixed(2)} XLM`
    : "0.00 XLM";
  const usdcFormatted = Number.isFinite(usdcNum)
    ? `${usdcNum.toFixed(2)} USDC`
    : null;
  const ledgerText =
    intel.lastModifiedLedger !== undefined
      ? `ledger #${intel.lastModifiedLedger}`
      : "ledger unavailable";
  const recentTxCount = intel.recentTxCount ?? 0;
  const recentPaymentCount = intel.recentPaymentCount ?? 0;

  const lookupUnavailable =
    (intel as { lookupStatus?: LookupStatus }).lookupStatus === "UNAVAILABLE";

  // 1. FREE Registry Fixture (existence, balances, ledger sequence)
  const registryFixture: ScenarioProviderFixture = lookupUnavailable
    ? {
        providerId: "provider-registry",
        payload: {
          providerId: "provider-registry",
          evidenceType: "registry",
          supplierId: intel.address,
          supplierName: displayName,
          verified: false,
          hardRedFlag: false,
          riskSignalBps: 5_000,
          dimensionUpdates: { registration: 5_000 },
          summary: clipText(intel.summary, 495),
          findings: [
            clipText(
              `Live Stellar ${intel.network} lookup was unavailable; account/contract existence could not be confirmed.`,
              295,
            ),
          ],
          issuedAt,
        },
      }
    : !intel.exists
    ? {
        providerId: "provider-registry",
        payload: {
          providerId: "provider-registry",
          evidenceType: "registry",
          supplierId: intel.address,
          supplierName: displayName,
          verified: true,
          hardRedFlag: true,
          riskSignalBps: 9_200,
          dimensionUpdates: { registration: 0 },
          summary: clipText(intel.summary, 495),
          findings: [
            clipText(
              `Address is not funded or deployed on Stellar ${intel.network}`,
              295,
            ),
            ...(intel.lastModifiedLedger !== undefined
              ? [
                  clipText(
                    `Checked against ${networkLabel} at ${ledgerText}.`,
                    295,
                  ),
                ]
              : []),
          ],
          issuedAt,
        },
      }
    : {
        providerId: "provider-registry",
        payload: {
          providerId: "provider-registry",
          evidenceType: "registry",
          supplierId: intel.address,
          supplierName: displayName,
          verified: true,
          hardRedFlag: false,
          riskSignalBps: 2_400,
          dimensionUpdates: { registration: 0, identity: 5_000 },
          summary: clipText(intel.summary, 495),
          findings:
            intel.addressType === "contract"
              ? [
                  clipText(
                    `Active Soroban contract instance verified on ${networkLabel} (${ledgerText}).`,
                    295,
                  ),
                  clipText(`Contract ID: ${intel.address}`, 295),
                ]
              : [
                  clipText(
                    `Live ${networkLabel} balance: ${xlmFormatted}${usdcFormatted ? `, ${usdcFormatted}` : " (no USDC trustline)"}.`,
                    295,
                  ),
                  clipText(
                    `Account signers: ${signerCount}; subentries: ${subentryCount}; last modified at ${ledgerText}.`,
                    295,
                  ),
                  ...(intel.homeDomain
                    ? [
                        clipText(
                          `SEP-1 stellar.toml (${intel.homeDomain}): ${
                            intel.tomlVerified
                              ? `Verified${intel.tomlOrgName ? ` — ${intel.tomlOrgName}` : ""}`
                              : "Domain set, stellar.toml unreachable or issuer not listed"
                          }.`,
                          295,
                        ),
                      ]
                    : []),
                ],
          issuedAt,
        },
      };

  // 2. Identity Fixture (0.05) — signer & ownership structure
  let identityRiskBps: number;
  let identitySummary: string;
  let identityFindings: string[];

  if (intel.stellarExpert?.malicious) {
    identityRiskBps = 9_200;
    identitySummary = `StellarExpert Directory flags ${shortAddr} as MALICIOUS/UNSAFE (${intel.stellarExpert.tags.join(", ")}) on ${networkLabel}.`;
    identityFindings = [
      clipText(
        `StellarExpert Directory warning: ${intel.stellarExpert.name ?? shortAddr} tagged [${intel.stellarExpert.tags.join(", ")}].`,
        295,
      ),
      clipText(
        `Signers: ${signerCount}; subentries: ${subentryCount}.`,
        295,
      ),
    ];
  } else if (intel.addressType === "contract") {
    identityRiskBps = intel.exists ? 1_800 : 7_500;
    identitySummary = intel.exists
      ? `Soroban smart contract ${shortAddr} instance verified on ${networkLabel} (${ledgerText}); execution governed by on-chain contract logic.`
      : `Soroban contract ${shortAddr} has no active instance on ${networkLabel}; ownership and code hash cannot be verified.`;
    identityFindings = [
      clipText(
        `Address type: Soroban smart contract (${intel.exists ? "active instance" : "not deployed"}) on ${networkLabel}.`,
        295,
      ),
      clipText(`Last modified ledger: ${ledgerText}.`, 295),
    ];
  } else if (!intel.exists) {
    identityRiskBps = 8_000;
    identitySummary = `Unfunded Stellar account ${shortAddr} has 0 on-chain signers and 0 subentries on ${networkLabel}.`;
    identityFindings = [
      clipText(
        `Signers: 0; subentries: 0 (account not activated on ${networkLabel}).`,
        295,
      ),
    ];
  } else if (signerCount >= 2) {
    identityRiskBps = 1_200;
    identitySummary = `Multisig Stellar account ${shortAddr} verified with ${signerCount} signers and ${subentryCount} subentries on ${networkLabel}.`;
    identityFindings = [
      clipText(
        `Multisig custody structure detected: ${signerCount} registered signers.`,
        295,
      ),
      clipText(
        `Subentry count: ${subentryCount}${intel.sequence ? `; sequence: ${intel.sequence}` : ""}.`,
        295,
      ),
    ];
  } else {
    identityRiskBps = 2_800;
    identitySummary = `Single-signer Stellar account ${shortAddr} (${signerCount} signer, ${subentryCount} subentries) with no multisig threshold on ${networkLabel}.`;
    identityFindings = [
      clipText(
        `Single-key control: ${signerCount} signer registered (no multisig protection).`,
        295,
      ),
      clipText(
        `Subentry count: ${subentryCount}${intel.sequence ? `; sequence: ${intel.sequence}` : ""}.`,
        295,
      ),
    ];
  }

  // Append StellarExpert Directory & Horizon asset holder verification if available
  if (intel.stellarExpert && !intel.stellarExpert.malicious) {
    const tagList = intel.stellarExpert.tags.join(", ") || "listed";
    identityFindings.push(
      clipText(
        `StellarExpert Directory verified: ${intel.stellarExpert.name ?? shortAddr}${intel.stellarExpert.domain ? ` (${intel.stellarExpert.domain})` : ""} — tags: [${tagList}].`,
        295,
      ),
    );
    identityRiskBps = Math.max(800, identityRiskBps - 600);
  }
  if (intel.assetMetrics) {
    identityFindings.push(
      clipText(
        `Horizon Asset Registry (${intel.assetMetrics.code}): ${intel.assetMetrics.authorizedAccounts.toLocaleString("en-US")} authorized trustline holder(s).`,
        295,
      ),
    );
  }

  const identityFixture: ScenarioProviderFixture = {
    providerId: "provider-identity",
    payload: {
      providerId: "provider-identity",
      evidenceType: "identity",
      supplierId: intel.address,
      supplierName: displayName,
      verified: true,
      hardRedFlag: Boolean(intel.stellarExpert?.malicious),
      riskSignalBps: identityRiskBps,
      dimensionUpdates: { identity: 0 },
      summary: clipText(identitySummary, 495),
      findings: identityFindings,
      issuedAt,
    },
  };

  // 3. Compliance Fixture (0.15) — issuer control flags & activity audit
  let complianceHardRedFlag = false;
  let complianceRiskBps: number;
  let complianceSummary: string;
  let complianceFindings: string[];

  if (intel.stellarExpert?.malicious) {
    complianceHardRedFlag = true;
    complianceRiskBps = 9_500;
    complianceSummary = `StellarExpert Directory flags ${shortAddr} as malicious/unsafe [${intel.stellarExpert.tags.join(", ")}] on ${networkLabel}; block transfers immediately.`;
    complianceFindings = [
      clipText(
        `Hard red flag: StellarExpert Directory lists ${intel.address} with tags [${intel.stellarExpert.tags.join(", ")}].`,
        295,
      ),
      clipText(
        `Issuer flags: auth_clawback_enabled=${Boolean(intel.flags?.authClawbackEnabled)}, auth_revocable=${Boolean(intel.flags?.authRevocable)}.`,
        295,
      ),
    ];
  } else if (intel.flags?.authClawbackEnabled) {
    complianceHardRedFlag = true;
    complianceRiskBps = 8_200;
    complianceSummary = `Issuer control flag auth_clawback_enabled is ACTIVE on ${shortAddr}; unilateral asset clawback authority detected on ${networkLabel}.`;
    complianceFindings = [
      clipText(
        `Hard red flag: auth_clawback_enabled=true on ${intel.address}.`,
        295,
      ),
      clipText(
        `Other issuer flags: auth_revocable=${Boolean(intel.flags.authRevocable)}, auth_required=${Boolean(intel.flags.authRequired)}, auth_immutable=${Boolean(intel.flags.authImmutable)}.`,
        295,
      ),
      clipText(
        `Observed activity: ${recentTxCount} recent transaction(s) on ${networkLabel}.`,
        295,
      ),
    ];
  } else if (intel.flags?.authRevocable) {
    complianceRiskBps = 3_800;
    complianceSummary = `Issuer flag auth_revocable is enabled on ${shortAddr} (freeze/revoke authority active, no clawback) across ${recentTxCount} recent tx(s).`;
    complianceFindings = [
      clipText(
        `auth_revocable=true on issuer: freeze/revoke authority is active, auth_clawback_enabled=false.`,
        295,
      ),
      clipText(
        `Additional flags: auth_required=${Boolean(intel.flags.authRequired)}, auth_immutable=${Boolean(intel.flags.authImmutable)}.`,
        295,
      ),
      clipText(
        `Observed activity: ${recentTxCount} recent transaction(s) on ${networkLabel}.`,
        295,
      ),
    ];
  } else {
    complianceRiskBps = 1_400;
    complianceSummary =
      intel.addressType === "contract"
        ? `No issuer clawback or freeze flags on Soroban contract ${shortAddr}; normal ledger posture on ${networkLabel}.`
        : `Clean issuer control flags on ${shortAddr} (no clawback, no revoke) with normal tx cadence (${recentTxCount} recent tx(s)).`;
    complianceFindings =
      intel.addressType === "contract"
        ? [
            clipText(
              `Soroban contract ${shortAddr} has no classic issuer clawback/revocable flags.`,
              295,
            ),
            clipText(`Network: ${networkLabel} (${ledgerText}).`, 295),
          ]
        : [
            clipText(
              `Clean issuer flags: auth_clawback_enabled=false, auth_revocable=false, auth_required=${Boolean(intel.flags?.authRequired)}.`,
              295,
            ),
            clipText(
              `Normal transaction cadence: ${recentTxCount} recent transaction(s) recorded on ${networkLabel}.`,
              295,
            ),
          ];
  }

  const complianceFixture: ScenarioProviderFixture = {
    providerId: "provider-compliance",
    payload: {
      providerId: "provider-compliance",
      evidenceType: "compliance",
      supplierId: intel.address,
      supplierName: displayName,
      verified: true,
      hardRedFlag: complianceHardRedFlag,
      riskSignalBps: complianceRiskBps,
      dimensionUpdates: { sanctions_compliance: 0 },
      summary: clipText(complianceSummary, 495),
      findings: complianceFindings,
      issuedAt,
    },
  };

  // 4. Financial Fixture (0.40) — deep balance & historical activity audit
  let financialRiskBps: number;
  let financialSummary: string;
  let financialFindings: string[];

  if (!intel.exists) {
    financialRiskBps = 8_500;
    financialSummary = `No on-chain liquidity or transaction history for ${shortAddr} on ${networkLabel} (unfunded/undeployed).`;
    financialFindings = [
      clipText(`Native XLM balance: 0.00 XLM; USDC balance: none.`, 295),
      clipText(`Recent operations/payments observed: 0.`, 295),
    ];
  } else if (intel.addressType === "contract") {
    financialRiskBps = 2_200;
    financialSummary = `Soroban contract ${shortAddr} persistent instance is live on ${networkLabel} (${ledgerText}); native XLM balance is managed by contract storage.`;
    financialFindings = [
      clipText(
        `Contract instance storage active on ${networkLabel} at ${ledgerText}.`,
        295,
      ),
      clipText(
        `Direct Horizon balance audit applies to classic G... accounts; contract state verified via Soroban RPC.`,
        295,
      ),
    ];
  } else {
    const hasUsdc = Number.isFinite(usdcNum) && usdcNum > 0;
    const lowXlm = Number.isFinite(xlmNum) && xlmNum < 2;
    const sdex = intel.sdex;
    const noSdexLiquidity =
      Boolean(resolvedCode) &&
      Boolean(sdex) &&
      sdex!.bidCount === 0 &&
      sdex!.askCount === 0 &&
      sdex!.ammPoolCount === 0;
    if (noSdexLiquidity || (lowXlm && !hasUsdc)) {
      financialRiskBps = noSdexLiquidity ? 5_200 : 4_500;
    } else if (
      (sdex && (sdex.ammPoolCount > 0 || (sdex.bidCount > 0 && sdex.askCount > 0))) ||
      hasUsdc ||
      (Number.isFinite(xlmNum) && xlmNum >= 100)
    ) {
      financialRiskBps = 1_200;
    } else {
      financialRiskBps = 2_200;
    }

    const sdexSummaryPart =
      sdex && resolvedCode
        ? sdex.bidCount > 0 || sdex.askCount > 0 || sdex.ammPoolCount > 0
          ? ` SDEX & AMM liquidity for ${resolvedCode}: ${sdex.bidCount} bid / ${sdex.askCount} ask levels vs XLM${sdex.spreadPct !== undefined ? ` (${sdex.spreadPct}% spread)` : ""}, ${sdex.ammPoolCount} native AMM pool(s).`
          : ` Warning: 0 active SDEX orderbook levels and 0 native AMM pools found for ${resolvedCode}.`
        : "";

    financialSummary = `Live ${networkLabel} liquidity audit for ${shortAddr}: ${xlmFormatted}${usdcFormatted ? ` and ${usdcFormatted}` : " (no USDC balance)"} with ${recentPaymentCount} recent operation(s) across ${recentTxCount} transaction(s).${sdexSummaryPart}`;
    financialFindings = [
      clipText(
        `Verified balances: ${xlmFormatted}${usdcFormatted ? `; ${usdcFormatted}` : "; USDC trustline not established"}.`,
        295,
      ),
      clipText(
        `Historical activity: ${recentPaymentCount} recent operation(s) across ${recentTxCount} recent transaction(s).`,
        295,
      ),
      ...(sdex && resolvedCode
        ? [
            clipText(
              `SDEX Orderbook (${resolvedCode}/XLM): ${sdex.bidCount} bid(s), ${sdex.askCount} ask(s)${sdex.spreadPct !== undefined ? ` · top spread ${sdex.spreadPct}%` : ""}.`,
              295,
            ),
            clipText(
              `Stellar Native AMM Pools: ${sdex.ammPoolCount} active liquidity pool(s) holding ${resolvedCode}.`,
              295,
            ),
          ]
        : []),
      ...(lowXlm
        ? [
            clipText(
              `Low native XLM reserve warning: balance (${xlmFormatted}) is below 2.00 XLM.`,
              295,
            ),
          ]
        : []),
    ];
  }

  const financialFixture: ScenarioProviderFixture = {
    providerId: "provider-financial",
    payload: {
      providerId: "provider-financial",
      evidenceType: "financial",
      supplierId: intel.address,
      supplierName: displayName,
      verified: true,
      hardRedFlag: false,
      riskSignalBps: financialRiskBps,
      dimensionUpdates: { financial_health: 0 },
      summary: clipText(financialSummary, 495),
      findings: financialFindings,
      issuedAt,
    },
  };

  const groundTruthOutcome =
    !intel.exists ||
    Boolean(intel.flags?.authClawbackEnabled) ||
    Boolean(intel.stellarExpert?.malicious)
      ? "REJECT"
      : "APPROVE";

  return {
    id: scenarioId,
    title: displayName,
    category: !intel.exists ? "free_sufficient" : "paid_necessary",
    description: `Live ${networkLabel} risk evaluation for ${typeLabel.toLowerCase()} ${intel.address}.`,
    objective: `Evaluate ${networkLabel} ${intel.addressType} ${intel.address} before releasing funds.`,
    supplierId: intel.address,
    supplierName: displayName,
    budgetStroops: baseBudgetStroops,
    decisionErrorCostStroops: baseErrorCostStroops,
    groundTruthOutcome,
    groundTruthRationale: !intel.exists
      ? `${typeLabel} is not funded or deployed on ${networkLabel}.`
      : intel.flags?.authClawbackEnabled
        ? `Issuer has auth_clawback_enabled active on ${networkLabel}.`
        : `${typeLabel} is active on ${networkLabel} with no hard red flags.`,
    fixtures: {
      "provider-registry": registryFixture,
      "provider-identity": identityFixture,
      "provider-compliance": complianceFixture,
      "provider-financial": financialFixture,
    },
  };
}
