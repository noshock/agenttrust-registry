// Registers AgentTrust Registry's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// Each action wraps a method on App.page, the page object script.js exports, so the
// assistant and the page's own buttons share one set of rules. Transactions (register,
// update, revoke) are not actions: only the visitor's wallet can sign them, on the page.
import { App } from "./script.js";

const NETWORK_URL = {
  type: "string",
  minLength: 8,
  maxLength: 512,
  description: "The agent network URL the visitor gave: the folder holding the site's agent-manifest.json, then the network name, such as https://site.example/my_network.",
};

/**
 * Describes the registry page's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.verifyAction());
    actions.register(SiteActions.showVerificationAction());
    actions.register(SiteActions.prepareRegistrationAction());
  }

  static readStateAction() {
    return {
      name: "get_registry_state",
      description: "Read the registry live from the blockchain: chain, contract address and explorer link, total registrations, the 50 newest registrations (network URL, owner wallet, config hash, version, active, dates), the visitor's connected wallet, the registration form on the page, the last verification shown on the page, what each verdict means, and how registration works. Call it before answering about registered agents, the contract, or how to register, and again in each turn that needs it.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static verifyAction() {
    return {
      name: "verify_agent",
      description: "Verify one agent network: read its live agent-manifest.json and .network.json, hash the network file, read the owner wallets the site names in agent-owner.json, and compare with the on-chain registrations. Returns verdict (verified, config_changed, revoked, not_registered, no_owner_file, network_unreachable, invalid_url), summary, each check with passed and detail, owner records and other unproven claims. Changes nothing on the page. Call it whenever the visitor or a calling agent asks whether an agent can be trusted.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network_url"],
        properties: { network_url: NETWORK_URL },
      },
      execute: (args) => App.page.checkAgent(args.network_url),
    };
  }

  static showVerificationAction() {
    return {
      name: "show_verification",
      description: "Call it only when the visitor asks to see a verification on the page. Verifies the network as website_verify_agent does and shows the result in the page's Verify panel, replacing the one shown there. Returns the same report.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network_url"],
        properties: { network_url: NETWORK_URL },
      },
      execute: (args) => App.page.showVerification(args.network_url),
    };
  }

  static prepareRegistrationAction() {
    return {
      name: "fill_registration_form",
      description: "Call it only when the visitor asks to register or update their agent. Reads the site's live network file, hashes it, and fills the page's registration form, including the agent-owner.json text the site must publish. Sends nothing to the blockchain: the visitor then connects their wallet and presses Register or Update hash on the page. Returns the filled form, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network_url"],
        properties: {
          network_url: NETWORK_URL,
          info_link: {
            type: "string",
            maxLength: 300,
            description: "Optional https:// or ipfs:// link with more about the agent, only if the visitor gave one.",
          },
        },
      },
      execute: (args) => App.page.prepareRegistration(args.network_url, args.info_link || ""),
    };
  }
}

export const registerActions = SiteActions.registerActions;
