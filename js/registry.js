// AgentTrust Registry: reads the on-chain registry and checks agent networks against it.
// This module has no page code, so the page, the assistant's actions and the action
// bridge (which has no page) all use it, and Node tests can run it against a local chain.
import { ethers } from "../vendor/ethers.min.js";

export const REGISTRY_ABI = [
  "function register(string networkUrl, bytes32 networkHash, string metadataUri)",
  "function updateHash(string networkUrl, bytes32 newHash)",
  "function updateMetadata(string networkUrl, string metadataUri)",
  "function revoke(string networkUrl)",
  "function reactivate(string networkUrl, bytes32 newHash)",
  "function getAgent(address owner, string networkUrl) view returns (tuple(string networkUrl, bytes32 networkHash, string metadataUri, uint64 registeredAt, uint64 updatedAt, uint32 version, bool active))",
  "function verify(address owner, string networkUrl, bytes32 liveHash) view returns (bool registered, bool active, bool hashMatches)",
  "function agentCount() view returns (uint256)",
  "function agentsPage(uint256 offset, uint256 limit) view returns (address[] owners, tuple(string networkUrl, bytes32 networkHash, string metadataUri, uint64 registeredAt, uint64 updatedAt, uint32 version, bool active)[] records)",
  "error EmptyUrl()",
  "error UrlTooLong()",
  "error EmptyHash()",
  "error AlreadyRegistered()",
  "error NotRegistered()",
  "error NotActive()",
  "error AlreadyActive()",
];

/** Plain-language reasons for the contract's custom errors. */
export const CONTRACT_ERRORS = Object.freeze({
  EmptyUrl: "The network URL is empty.",
  UrlTooLong: "The network URL is longer than 512 characters.",
  EmptyHash: "The configuration hash is empty.",
  AlreadyRegistered: "This wallet already registered that network URL. Use \"Update hash\" instead.",
  NotRegistered: "This wallet has not registered that network URL.",
  NotActive: "That registration is revoked. Reactivate it first.",
  AlreadyActive: "That registration is already active.",
});

/** What each verdict means, for people and for the assistant. */
export const VERDICTS = Object.freeze({
  verified: "Verified: the site names an owner wallet, that wallet registered this network on-chain, the registration is active, and the live configuration matches the registered hash.",
  config_changed: "Configuration changed: the owner registered this network, but the live network file no longer matches the registered hash. The agent's instructions or tools may have been changed since registration.",
  revoked: "Revoked: the owner registered this network but has revoked the registration.",
  not_registered: "Not registered: the site names an owner wallet, but that wallet has no registration for this network URL.",
  no_owner_file: "Ownership not proven: the site does not publish a valid agent-owner.json, so no on-chain registration can be trusted for it.",
  network_unreachable: "Network unreachable: the agent network's manifest or network file could not be read.",
  invalid_url: "Invalid URL: this is not an agent network URL.",
});

const PAGE_SIZE = 100;
const MAX_SCAN = 2000;
const MAX_OWNERS = 5;
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Reads the AgentTrust Registry contract and verifies agent networks against it.
 */
export class RegistryClient {
  /**
   * :param options: contractAddress, chainId, and either rpcUrls or a ready provider.
   *   fetchImpl replaces fetch (tests); timeoutMs bounds each network request.
   */
  constructor(options) {
    this.contractAddress = options.contractAddress;
    this.chainId = options.chainId;
    this.rpcUrls = options.rpcUrls || [];
    this.fixedProvider = options.provider || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs || 12000;
    this.providerPromise = null;
  }

  /**
   * Return a provider for the first RPC endpoint that answers with the right chain.
   *
   * :return: A promise of an ethers provider.
   * :raises Error: When no endpoint answers.
   */
  provider() {
    if (this.fixedProvider) {
      return Promise.resolve(this.fixedProvider);
    }
    if (!this.providerPromise) {
      this.providerPromise = this.connect().catch((error) => {
        this.providerPromise = null;
        throw error;
      });
    }
    return this.providerPromise;
  }

  /**
   * Try each RPC endpoint in turn.
   *
   * :return: A promise of the first working provider.
   */
  async connect() {
    const failures = [];
    for (const url of this.rpcUrls) {
      const network = ethers.Network.from(this.chainId);
      const provider = new ethers.JsonRpcProvider(url, network, { staticNetwork: network });
      try {
        const chainHex = await withTimeout(provider.send("eth_chainId", []), this.timeoutMs, url);
        if (Number(chainHex) !== Number(this.chainId)) {
          failures.push(`${url}: wrong chain ${Number(chainHex)}`);
          provider.destroy();
          continue;
        }
        return provider;
      } catch (error) {
        failures.push(`${url}: ${shortError(error)}`);
        provider.destroy();
      }
    }
    throw new Error(`No blockchain endpoint answered (${failures.join("; ")}).`);
  }

  /**
   * :return: A promise of a read-only contract.
   */
  async contract() {
    return new ethers.Contract(this.contractAddress, REGISTRY_ABI, await this.provider());
  }

  /**
   * Read how many registrations exist and the newest ones.
   *
   * :param limit: How many of the newest registrations to return (1 to 100).
   * :return: A promise of {count, agents}, newest first.
   */
  async overview(limit = 50) {
    const contract = await this.contract();
    const count = Number(await contract.agentCount());
    const take = Math.max(1, Math.min(limit, PAGE_SIZE));
    const offset = Math.max(0, count - take);
    const agents = count === 0 ? [] : RegistryClient.records(await contract.agentsPage(offset, take));
    return { count, agents: agents.reverse() };
  }

  /**
   * Every registration of one network URL, by any wallet.
   *
   * :param networkUrl: The normalized network URL.
   * :return: A promise of the matching registrations, oldest first.
   */
  async claimsFor(networkUrl) {
    const contract = await this.contract();
    const count = Math.min(Number(await contract.agentCount()), MAX_SCAN);
    const claims = [];
    for (let offset = 0; offset < count; offset += PAGE_SIZE) {
      const page = RegistryClient.records(await contract.agentsPage(offset, PAGE_SIZE));
      claims.push(...page.filter((record) => record.networkUrl === networkUrl));
    }
    return claims;
  }

  /**
   * Turn the contract's (owners, records) page into plain JSON.
   *
   * :param page: The result of agentsPage.
   * :return: A list of registrations.
   */
  static records(page) {
    const [owners, records] = page;
    return owners.map((owner, index) => RegistryClient.record(owner, records[index]));
  }

  /**
   * :param owner: The owner address.
   * :param record: One Agent struct from the contract.
   * :return: The registration as plain JSON.
   */
  static record(owner, record) {
    return {
      owner: ethers.getAddress(owner),
      networkUrl: record.networkUrl,
      networkHash: record.networkHash,
      metadataUri: record.metadataUri,
      registeredAt: isoTime(record.registeredAt),
      updatedAt: isoTime(record.updatedAt),
      version: Number(record.version),
      active: record.active,
    };
  }

  /**
   * Check that text is an agent network URL and put it in its one canonical form, the
   * form registrations use: no trailing slash, query or fragment.
   *
   * :param input: The text the visitor or agent gave.
   * :return: {ok: true, url, base, name} or {ok: false, reason}.
   */
  static normalizeNetworkUrl(input) {
    const text = String(input || "").trim();
    if (!text) {
      return { ok: false, reason: "Give the agent network URL, such as https://site.example/my_network." };
    }
    let url;
    try {
      url = new URL(text);
    } catch {
      return { ok: false, reason: "That is not a web address. A network URL looks like https://site.example/my_network." };
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      return { ok: false, reason: "A network URL must start with https:// (http:// only works for localhost tests)." };
    }
    if (url.username || url.password) {
      return { ok: false, reason: "A network URL must not contain a user name or password." };
    }
    const path = url.pathname.replace(/\/+$/, "");
    const name = path.split("/").pop();
    if (!name || !/^[A-Za-z0-9_-]+$/.test(name) || name.includes(".")) {
      return { ok: false, reason: "The URL must end with the network name, such as /little_oven_pizza, not a file or a folder." };
    }
    const canonical = `${url.origin}${path}`;
    if (canonical.length > 512) {
      return { ok: false, reason: "The network URL is longer than 512 characters." };
    }
    const base = `${url.origin}${path.slice(0, path.length - name.length)}`;
    return { ok: true, url: canonical, base, name };
  }

  /**
   * Fetch a site's manifest and network file, and hash the network file's exact bytes.
   *
   * :param networkUrl: A network URL (normalized or not).
   * :return: A promise of {ok: true, url, manifestUrl, networkFileUrl, networkHash,
   *   frontMan, description, bytes} or {ok: false, reason}.
   */
  async fetchNetwork(networkUrl) {
    const parsed = RegistryClient.normalizeNetworkUrl(networkUrl);
    if (!parsed.ok) {
      return parsed;
    }
    const manifestUrl = new URL("agent-manifest.json", parsed.base).href;
    let manifest;
    try {
      manifest = JSON.parse(await this.fetchText(manifestUrl));
    } catch (error) {
      return { ok: false, reason: `Could not read ${manifestUrl}: ${shortError(error)}. The site must publish it with Access-Control-Allow-Origin: *.` };
    }
    const network = Array.isArray(manifest.networks)
      ? manifest.networks.find((entry) => entry && entry.name === parsed.name)
      : undefined;
    if (!network || typeof network.hocon !== "string") {
      return { ok: false, reason: `${manifestUrl} lists no network named "${parsed.name}".` };
    }
    const networkFileUrl = new URL(network.hocon, manifestUrl).href;
    if (new URL(networkFileUrl).origin !== new URL(manifestUrl).origin) {
      return { ok: false, reason: "The manifest points to a network file on another site." };
    }
    let bytes;
    try {
      bytes = await this.fetchBytes(networkFileUrl);
    } catch (error) {
      return { ok: false, reason: `Could not read ${networkFileUrl}: ${shortError(error)}.` };
    }
    return {
      ok: true,
      url: parsed.url,
      manifestUrl,
      networkFileUrl,
      networkHash: await sha256Hex(bytes),
      frontMan: String(network.front_man || ""),
      description: String(network.description || ""),
      bytes: bytes.length,
    };
  }

  /**
   * Read the wallets a site says may speak for its agents: first next to its manifest,
   * then at the root of its origin.
   *
   * :param networkUrl: A normalized network URL.
   * :return: A promise of {ok: true, ownerFileUrl, owners} or {ok: false, reason, tried}.
   */
  async fetchOwners(networkUrl) {
    const parsed = RegistryClient.normalizeNetworkUrl(networkUrl);
    if (!parsed.ok) {
      return parsed;
    }
    const candidates = [...new Set([
      new URL(".well-known/agent-owner.json", parsed.base).href,
      new URL("/.well-known/agent-owner.json", parsed.base).href,
    ])];
    const problems = [];
    for (const ownerFileUrl of candidates) {
      let data;
      try {
        data = JSON.parse(await this.fetchText(ownerFileUrl));
      } catch (error) {
        problems.push(`${ownerFileUrl}: ${shortError(error)}`);
        continue;
      }
      const owners = RegistryClient.ownersFrom(data);
      if (owners.length) {
        return { ok: true, ownerFileUrl, owners };
      }
      problems.push(`${ownerFileUrl}: no valid wallet address in "owners"`);
    }
    return { ok: false, reason: `No valid agent-owner.json found (${problems.join("; ")}).`, tried: candidates };
  }

  /**
   * :param data: The parsed owner file.
   * :return: Up to five checksummed addresses.
   */
  static ownersFrom(data) {
    const list = Array.isArray(data?.owners) ? data.owners : (data?.owner ? [data.owner] : []);
    const owners = [];
    for (const value of list) {
      if (typeof value === "string" && ethers.isAddress(value)) {
        const address = ethers.getAddress(value);
        if (!owners.includes(address)) {
          owners.push(address);
        }
      }
      if (owners.length === MAX_OWNERS) {
        break;
      }
    }
    return owners;
  }

  /**
   * Verify an agent network: fetch its live configuration and owner file, and compare
   * them with the on-chain registrations.
   *
   * :param input: The network URL.
   * :return: A promise of a plain JSON report with a verdict.
   */
  async verify(input) {
    const checkedAt = new Date().toISOString();
    const parsed = RegistryClient.normalizeNetworkUrl(input);
    if (!parsed.ok) {
      return { verdict: "invalid_url", summary: VERDICTS.invalid_url, reason: parsed.reason, networkUrl: String(input || ""), checkedAt };
    }
    const report = {
      verdict: "",
      summary: "",
      networkUrl: parsed.url,
      checkedAt,
      registry: { chainId: this.chainId, contract: this.contractAddress },
      live: null,
      ownerFile: null,
      ownerRecords: [],
      otherClaims: [],
      checks: [],
    };
    const [live, owners, claims] = await Promise.all([
      this.fetchNetwork(parsed.url),
      this.fetchOwners(parsed.url),
      this.claimsFor(parsed.url),
    ]);
    report.live = live.ok
      ? { manifestUrl: live.manifestUrl, networkFileUrl: live.networkFileUrl, networkHash: live.networkHash, frontMan: live.frontMan, description: live.description, bytes: live.bytes }
      : { error: live.reason };
    report.checks.push(check("Live configuration read", live.ok, live.ok ? `SHA-256 ${live.networkHash}` : live.reason));
    report.ownerFile = owners.ok ? { url: owners.ownerFileUrl, owners: owners.owners } : { error: owners.reason };
    report.checks.push(check("Site names its owner wallet", owners.ok, owners.ok ? `${owners.ownerFileUrl} lists ${owners.owners.join(", ")}` : owners.reason));

    const ownerSet = new Set(owners.ok ? owners.owners : []);
    report.ownerRecords = claims.filter((claim) => ownerSet.has(claim.owner)).map((claim) => ({
      ...claim,
      hashMatchesLive: live.ok ? claim.networkHash === live.networkHash : null,
    }));
    report.otherClaims = claims.filter((claim) => !ownerSet.has(claim.owner)).map((claim) => ({
      owner: claim.owner,
      registeredAt: claim.registeredAt,
      active: claim.active,
      note: "Registered by a wallet the site does not name. Not trusted.",
    }));

    const best = report.ownerRecords.find((r) => r.active && r.hashMatchesLive)
      || report.ownerRecords.find((r) => r.active)
      || report.ownerRecords[0];
    report.checks.push(check("Owner wallet registered this network on-chain", Boolean(best), best ? `Version ${best.version}, registered ${best.registeredAt} by ${best.owner}` : "No registration by a named owner wallet"));
    if (best) {
      report.checks.push(check("Registration is active", best.active, best.active ? "Active" : "Revoked by its owner"));
      report.checks.push(check("Live configuration matches the registered hash", Boolean(best.hashMatchesLive), live.ok ? `On-chain ${best.networkHash}` : "Live configuration could not be read"));
    }

    if (!live.ok) {
      report.verdict = "network_unreachable";
    } else if (!owners.ok) {
      report.verdict = "no_owner_file";
    } else if (!best) {
      report.verdict = "not_registered";
    } else if (!best.active) {
      report.verdict = "revoked";
    } else if (!best.hashMatchesLive) {
      report.verdict = "config_changed";
    } else {
      report.verdict = "verified";
    }
    report.summary = VERDICTS[report.verdict];
    return report;
  }

  /**
   * :param url: An address to read.
   * :return: A promise of its text.
   */
  async fetchText(url) {
    return new TextDecoder().decode(await this.fetchBytes(url));
  }

  /**
   * Read a public file, with a time limit and a size limit.
   *
   * :param url: An address to read.
   * :return: A promise of its exact bytes.
   * :raises Error: On a network error, a non-2xx answer, a timeout or a file over 1 MB.
   */
  async fetchBytes(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { cache: "no-store", credentials: "omit", redirect: "follow", signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_FILE_BYTES) {
        throw new Error("file is larger than 1 MB");
      }
      return bytes;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error("timed out");
      }
      if (error instanceof TypeError) {
        throw new Error("network error or blocked by CORS");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Hash bytes with SHA-256, as the registry expects.
 *
 * :param bytes: A Uint8Array.
 * :return: A promise of a 0x-prefixed 32-byte hex string.
 */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Turn a contract or wallet error into one plain sentence.
 *
 * :param error: The error thrown by ethers or the wallet.
 * :return: A reason a visitor can act on.
 */
export function explainTxError(error) {
  const name = error?.revert?.name || error?.info?.error?.data?.errorName;
  if (name && CONTRACT_ERRORS[name]) {
    return CONTRACT_ERRORS[name];
  }
  if (error?.code === "ACTION_REJECTED" || error?.info?.error?.code === 4001) {
    return "You declined the transaction in your wallet. Nothing changed.";
  }
  if (error?.code === "INSUFFICIENT_FUNDS") {
    return "Your wallet does not have enough Sepolia ETH for the gas fee.";
  }
  return `The transaction failed: ${shortError(error)}`;
}

function check(name, passed, detail) {
  return { name, passed: Boolean(passed), detail };
}

function isoTime(seconds) {
  const value = Number(seconds);
  return value ? new Date(value * 1000).toISOString() : null;
}

function shortError(error) {
  const text = error?.shortMessage || error?.message || String(error);
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
