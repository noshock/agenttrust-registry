// The reads AgentTrust Registry shares with other agent sites, through its action bridge.
// When another site's assistant calls this site's network, the bridge loads this module in
// a hidden frame on this site's origin, which has no page. Both reads return only public
// data: what the blockchain and the checked site already publish. So they are shared with
// every site ("*"), which lets any agentic website verify a partner before trusting it.
import { pageConfig } from "../js/config.js";
import { RegistryClient, VERDICTS } from "../js/registry.js";

/**
 * Shares the registry's public reads with every agent site.
 */
class BridgeActions {
  static EVERY_SITE = ["*"];

  static client() {
    if (!BridgeActions.instance) {
      const config = pageConfig(globalThis.location);
      BridgeActions.config = config;
      BridgeActions.instance = new RegistryClient({
        contractAddress: config.contractAddress,
        chainId: config.chainId,
        rpcUrls: config.rpcUrls,
      });
    }
    return BridgeActions.instance;
  }

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
    actions.register(BridgeActions.verifyAction());
  }

  static readStateAction() {
    return {
      name: "get_registry_state",
      description: "Read the registry live from the blockchain: chain, contract address and explorer link, total registrations, the 50 newest registrations (network URL, owner wallet, config hash, version, active, dates), what each verdict means, and how registration works. Changes nothing. Call it before answering about registered agents, the contract, or how to register.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: BridgeActions.readState,
    };
  }

  static verifyAction() {
    return {
      name: "verify_agent",
      description: "Verify one agent network: read its live agent-manifest.json and .network.json, hash the network file, read the owner wallets the site names in agent-owner.json, and compare with the on-chain registrations. Returns verdict (verified, config_changed, revoked, not_registered, no_owner_file, network_unreachable, invalid_url), summary, each check with passed and detail, owner records and other unproven claims. Changes nothing. Call it whenever asked whether an agent can be trusted.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network_url"],
        properties: {
          network_url: {
            type: "string",
            minLength: 8,
            maxLength: 512,
            description: "The agent network URL to check: the folder holding the site's agent-manifest.json, then the network name, such as https://site.example/my_network.",
          },
        },
      },
      execute: BridgeActions.verify,
    };
  }

  static async readState() {
    const client = BridgeActions.client();
    const config = BridgeActions.config;
    const overview = await client.overview(50);
    return {
      registry: {
        chain: config.chainName,
        chainId: config.chainId,
        contract: config.contractAddress,
        contractOnExplorer: config.explorer ? `${config.explorer}/address/${config.contractAddress}` : null,
        page: new URL("../index.html", import.meta.url).href,
        verdicts: VERDICTS,
      },
      directory: { totalRegistrations: overview.count, newestFirst: overview.agents, readAt: new Date().toISOString() },
      howItWorks: {
        ownerFile: "The checked site publishes .well-known/agent-owner.json next to its agent-manifest.json (or at its domain root) as {\"agenttrust\":\"owner/v1\",\"owners\":[\"0x...\"]}. Only registrations by these wallets count.",
        configHash: "The registry stores the SHA-256 of the exact bytes of the site's .network.json.",
        register: "Owners register on this registry's page with their own wallet.",
      },
    };
  }

  static async verify(args) {
    const parsed = RegistryClient.normalizeNetworkUrl(args.network_url);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason, field: "network_url" };
    }
    return { ok: true, ...(await BridgeActions.client().verify(parsed.url)) };
  }
}

export const registerActions = BridgeActions.registerActions;
