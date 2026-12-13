// AgentTrust Registry page. One page object, App.page, holds the page state. The page's
// own buttons and the assistant's actions (site-actions.js) call the same methods.
import { ethers } from "./vendor/ethers.min.js";
import { pageConfig } from "./js/config.js";
import { RegistryClient, REGISTRY_ABI, VERDICTS, explainTxError } from "./js/registry.js";

const $ = (id) => document.getElementById(id);

/**
 * The registry page: directory, verification, and registration with the visitor's wallet.
 */
export class RegistryPage {
  /**
   * :param config: The registry settings from js/config.js.
   * :param client: A RegistryClient.
   */
  constructor(config, client) {
    this.config = config;
    this.client = client;
    this.directory = { count: null, agents: [], loadedAt: null, error: null };
    this.lastVerification = null;
    this.form = { networkUrl: "", networkHash: "", metadataUri: "", ownerFile: "", preparedFor: "" };
    this.wallet = { address: "", chainId: null };
    this.busy = false;
  }

  // ------------------------------------------------------------------ reads

  /**
   * Read the registry, the visitor's wallet and the page's panels, as plain JSON.
   * Refreshes the directory from the chain first.
   *
   * :return: A promise of the page state.
   */
  async getState() {
    await this.refreshDirectory();
    return {
      registry: this.registryFacts(),
      directory: {
        totalRegistrations: this.directory.count,
        newestFirst: this.directory.agents.map((agent) => ({ ...agent })),
        readAt: this.directory.loadedAt,
        error: this.directory.error,
      },
      wallet: {
        connected: Boolean(this.wallet.address),
        address: this.wallet.address || null,
        onRegistryChain: this.wallet.chainId === this.config.chainId,
      },
      registrationForm: { ...this.form },
      lastVerificationOnPage: this.lastVerification ? { ...this.lastVerification } : null,
      howItWorks: RegistryPage.howItWorks(this.config),
    };
  }

  /**
   * The registry's public facts, with links.
   *
   * :return: Plain JSON facts.
   */
  registryFacts() {
    const explorer = this.config.explorer;
    return {
      chain: this.config.chainName,
      chainId: this.config.chainId,
      contract: this.config.contractAddress,
      contractOnExplorer: explorer ? `${explorer}/address/${this.config.contractAddress}` : null,
      sourceCode: this.config.sourceCode,
      verdicts: VERDICTS,
    };
  }

  /**
   * The rules a site follows to be verified, as the page explains them.
   *
   * :param config: The registry settings.
   * :return: Plain JSON steps.
   */
  static howItWorks(config) {
    return {
      networkUrl: "An agent network URL is the folder that holds the site's agent-manifest.json, then the network name, such as https://site.example/my_network.",
      ownerFile: `The site publishes ${config.ownerFileName} next to its agent-manifest.json (or at the root of its domain), with Access-Control-Allow-Origin: *, as {"agenttrust":"owner/v1","owners":["0x..."]}. Only registrations by these wallets are trusted, so nobody can claim someone else's site.`,
      configHash: "The registry stores the SHA-256 hash of the exact bytes of the site's published .network.json. After changing the agents, the owner commits the new hash with Update hash.",
      register: "Register on this page with a browser wallet such as MetaMask on Ethereum Sepolia. The wallet asks you to confirm and pay a small gas fee in test ETH. The assistant cannot sign transactions.",
      forAgentSites: "Other agent websites can call this site's network to verify a partner before they trust it.",
    };
  }

  /**
   * Verify one agent network. Changes nothing on the page.
   *
   * :param networkUrl: The network URL to check.
   * :return: A promise of the verification report, or {ok: false, reason}.
   */
  async checkAgent(networkUrl) {
    const parsed = RegistryClient.normalizeNetworkUrl(networkUrl);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason, field: "networkUrl" };
    }
    try {
      return { ok: true, ...(await this.client.verify(parsed.url)) };
    } catch (error) {
      return { ok: false, reason: `The registry could not be read: ${error.message}` };
    }
  }

  // ----------------------------------------------------------------- writes

  /**
   * Verify a network and show the result in the Verify panel.
   *
   * :param networkUrl: The network URL to check.
   * :return: A promise of the report, or {ok: false, reason}.
   */
  async showVerification(networkUrl) {
    const result = await this.checkAgent(networkUrl);
    if (result.ok) {
      this.lastVerification = result;
      $("verify-url").value = result.networkUrl;
    }
    this.renderVerification(result);
    return result;
  }

  /**
   * Fill the registration form: read the site's live network file, hash it, and write the
   * owner file the site must publish. Nothing is sent to the chain.
   *
   * :param networkUrl: The network URL to register.
   * :param metadataUri: An optional link with more about the agent.
   * :return: A promise of the filled form, or {ok: false, reason, field}.
   */
  async prepareRegistration(networkUrl, metadataUri = "") {
    const link = String(metadataUri || "").trim();
    if (link.length > 300) {
      return { ok: false, reason: "The info link is longer than 300 characters.", field: "metadataUri" };
    }
    if (link && !/^(https:\/\/|ipfs:\/\/)/.test(link)) {
      return { ok: false, reason: "The info link must start with https:// or ipfs://.", field: "metadataUri" };
    }
    const live = await this.client.fetchNetwork(networkUrl);
    if (!live.ok) {
      return { ok: false, reason: live.reason, field: "networkUrl" };
    }
    this.form = {
      networkUrl: live.url,
      networkHash: live.networkHash,
      metadataUri: link,
      ownerFile: RegistryPage.ownerFileText(this.wallet.address),
      ownerFileUrl: new URL(this.config.ownerFileName, RegistryClient.normalizeNetworkUrl(live.url).base).href,
      preparedFor: live.url,
    };
    this.renderForm();
    this.setMessage("register-message", "Form filled. Publish the owner file on the site, then register with your wallet.", "info");
    return { ok: true, registrationForm: { ...this.form } };
  }

  /**
   * :param address: The connected wallet, or "".
   * :return: The owner file's JSON text.
   */
  static ownerFileText(address) {
    return `${JSON.stringify({ agenttrust: "owner/v1", owners: [address || "0xYOUR_WALLET_ADDRESS"] }, null, 2)}\n`;
  }

  // ----------------------------------------------------- wallet (page only)

  /**
   * Connect the visitor's browser wallet and switch it to the registry's chain.
   *
   * :return: A promise of {ok, address} or {ok: false, reason}.
   */
  async connectWallet() {
    if (!globalThis.window?.ethereum) {
      return { ok: false, reason: "No browser wallet found. Install MetaMask, then reload this page." };
    }
    try {
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      await this.switchChain();
      this.wallet.address = ethers.getAddress(accounts[0]);
      this.wallet.chainId = Number(await window.ethereum.request({ method: "eth_chainId" }));
      this.form.ownerFile = RegistryPage.ownerFileText(this.wallet.address);
      this.renderWallet();
      this.renderForm();
      this.renderDirectory();
      return { ok: true, address: this.wallet.address };
    } catch (error) {
      return { ok: false, reason: explainTxError(error) };
    }
  }

  async switchChain() {
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: this.config.chainHex }] });
    } catch (error) {
      if (error?.code === 4902) {
        throw new Error(`Add ${this.config.chainName} to your wallet first.`);
      }
      throw error;
    }
  }

  /**
   * Send one registry transaction from the visitor's wallet. The wallet shows it and asks
   * the visitor to confirm, so this is never offered to the assistant.
   *
   * :param method: register, updateHash, revoke or reactivate.
   * :param args: The contract arguments.
   * :return: A promise of {ok, txHash} or {ok: false, reason}.
   */
  async sendTx(method, args) {
    if (!this.wallet.address) {
      const connected = await this.connectWallet();
      if (!connected.ok) {
        return connected;
      }
    }
    if (this.busy) {
      return { ok: false, reason: "Another transaction is still waiting. Finish it in your wallet first." };
    }
    this.busy = true;
    try {
      await this.switchChain();
      const signer = await new ethers.BrowserProvider(window.ethereum).getSigner();
      const contract = new ethers.Contract(this.config.contractAddress, REGISTRY_ABI, signer);
      await contract[method].staticCall(...args);
      const tx = await contract[method](...args);
      this.setMessage("register-message", `Transaction sent (${tx.hash.slice(0, 10)}…). Waiting for it to be mined…`, "info");
      await tx.wait();
      await this.refreshDirectory();
      this.renderDirectory();
      // The public endpoint the page reads from can lag the wallet's by a block or two,
      // so read the directory again a little later.
      for (const delay of [4000, 12000]) {
        setTimeout(async () => {
          await this.refreshDirectory();
          this.renderDirectory();
        }, delay);
      }
      return { ok: true, txHash: tx.hash };
    } catch (error) {
      return { ok: false, reason: explainTxError(error) };
    } finally {
      this.busy = false;
    }
  }

  async registerFromForm() {
    const check = this.checkForm();
    if (!check.ok) {
      return check;
    }
    return this.sendTx("register", [this.form.networkUrl, this.form.networkHash, this.form.metadataUri]);
  }

  async updateHashFromForm() {
    const check = this.checkForm();
    if (!check.ok) {
      return check;
    }
    return this.sendTx("updateHash", [this.form.networkUrl, this.form.networkHash]);
  }

  /**
   * The form must be filled from the network URL now in the box.
   *
   * :return: {ok: true} or {ok: false, reason, field}.
   */
  checkForm() {
    const typed = RegistryClient.normalizeNetworkUrl($("reg-url").value);
    if (!this.form.networkHash || !typed.ok || typed.url !== this.form.preparedFor) {
      return { ok: false, reason: "Press \"Read and hash\" for this network URL first.", field: "networkUrl" };
    }
    return { ok: true };
  }

  // -------------------------------------------------------------- rendering

  async refreshDirectory() {
    try {
      const overview = await this.client.overview(50);
      this.directory = { ...overview, loadedAt: new Date().toISOString(), error: null };
    } catch (error) {
      this.directory = { ...this.directory, error: error.message };
    }
    return this.directory;
  }

  renderDirectory() {
    const body = $("directory-body");
    body.replaceChildren();
    $("directory-count").textContent = this.directory.error
      ? `Could not read the registry: ${this.directory.error}`
      : `${this.directory.count ?? "…"} registration${this.directory.count === 1 ? "" : "s"} on ${this.config.chainName}.`;
    if (!this.directory.agents.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.textContent = this.directory.error ? "—" : "No agents registered yet. Be the first below.";
      row.append(cell);
      body.append(row);
      return;
    }
    for (const agent of this.directory.agents) {
      const row = document.createElement("tr");
      const urlCell = document.createElement("td");
      urlCell.textContent = agent.networkUrl;
      urlCell.className = "url";
      const ownerCell = document.createElement("td");
      ownerCell.textContent = shortAddress(agent.owner);
      ownerCell.title = agent.owner;
      const statusCell = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `badge ${agent.active ? "ok" : "bad"}`;
      badge.textContent = agent.active ? `Active · v${agent.version}` : "Revoked";
      statusCell.append(badge);
      const dateCell = document.createElement("td");
      dateCell.textContent = (agent.updatedAt || "").slice(0, 10);
      const actionCell = document.createElement("td");
      const verifyButton = document.createElement("button");
      verifyButton.type = "button";
      verifyButton.className = "small";
      verifyButton.textContent = "Verify";
      verifyButton.addEventListener("click", () => {
        $("verify").scrollIntoView({ behavior: "smooth" });
        this.runVerifyButton(agent.networkUrl);
      });
      actionCell.append(verifyButton);
      if (this.wallet.address && agent.owner === this.wallet.address) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "small secondary";
        toggle.textContent = agent.active ? "Revoke" : "Reactivate";
        toggle.addEventListener("click", () => this.runToggle(agent));
        actionCell.append(toggle);
      }
      row.append(urlCell, ownerCell, statusCell, dateCell, actionCell);
      body.append(row);
    }
  }

  renderVerification(result) {
    const panel = $("verify-result");
    panel.replaceChildren();
    panel.hidden = false;
    if (!result.ok) {
      panel.className = "result bad";
      const p = document.createElement("p");
      p.textContent = result.reason;
      panel.append(p);
      return;
    }
    panel.className = `result ${result.verdict === "verified" ? "ok" : "bad"}`;
    const title = document.createElement("h3");
    title.textContent = result.verdict === "verified" ? "✓ Verified" : `✗ ${labelFor(result.verdict)}`;
    const summary = document.createElement("p");
    summary.textContent = result.summary;
    const list = document.createElement("ul");
    list.className = "checks";
    for (const item of result.checks || []) {
      const li = document.createElement("li");
      li.className = item.passed ? "pass" : "fail";
      const name = document.createElement("strong");
      name.textContent = `${item.passed ? "✓" : "✗"} ${item.name}`;
      const detail = document.createElement("span");
      detail.textContent = item.detail;
      li.append(name, detail);
      list.append(li);
    }
    panel.append(title, summary, list);
    if (result.otherClaims?.length) {
      const warn = document.createElement("p");
      warn.className = "warn";
      warn.textContent = `⚠ ${result.otherClaims.length} other wallet(s) also registered this URL without being named by the site. They are ignored.`;
      panel.append(warn);
    }
    const time = document.createElement("p");
    time.className = "muted";
    time.textContent = `Checked ${result.checkedAt}`;
    panel.append(time);
  }

  renderForm() {
    $("reg-url").value = this.form.networkUrl || $("reg-url").value;
    $("reg-hash").value = this.form.networkHash;
    $("reg-meta").value = this.form.metadataUri || $("reg-meta").value;
    $("owner-file").textContent = this.form.ownerFile || RegistryPage.ownerFileText(this.wallet.address);
    $("owner-file-url").textContent = this.form.ownerFileUrl || "next to the site's agent-manifest.json";
  }

  renderWallet() {
    $("wallet-status").textContent = this.wallet.address
      ? `Connected: ${this.wallet.address} on ${this.wallet.chainId === this.config.chainId ? this.config.chainName : `chain ${this.wallet.chainId}`}`
      : "Not connected.";
    $("connect-wallet").textContent = this.wallet.address ? "Reconnect wallet" : "Connect wallet";
  }

  setMessage(id, text, kind) {
    const element = $(id);
    element.textContent = text;
    element.className = `message ${kind || ""}`;
  }

  // ------------------------------------------------------------- handlers

  async runVerifyButton(url) {
    const button = $("verify-button");
    button.disabled = true;
    $("verify-status").textContent = "Checking the site and the blockchain…";
    await this.showVerification(url);
    $("verify-status").textContent = "";
    button.disabled = false;
  }

  async runToggle(agent) {
    let result;
    if (agent.active) {
      result = await this.sendTx("revoke", [agent.networkUrl]);
    } else {
      const live = await this.client.fetchNetwork(agent.networkUrl);
      if (!live.ok) {
        this.setMessage("register-message", `Cannot reactivate: ${live.reason}`, "bad");
        return;
      }
      result = await this.sendTx("reactivate", [agent.networkUrl, live.networkHash]);
    }
    this.setMessage("register-message", result.ok ? `Done. Transaction ${result.txHash}` : result.reason, result.ok ? "ok" : "bad");
  }

  bind() {
    $("verify-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.runVerifyButton($("verify-url").value);
    });
    $("refresh-directory").addEventListener("click", async () => {
      $("directory-count").textContent = "Reading the registry…";
      await this.refreshDirectory();
      this.renderDirectory();
    });
    $("connect-wallet").addEventListener("click", async () => {
      const result = await this.connectWallet();
      if (!result.ok) {
        this.setMessage("register-message", result.reason, "bad");
      }
    });
    $("prepare-button").addEventListener("click", async () => {
      this.setMessage("register-message", "Reading the site's network file…", "info");
      const result = await this.prepareRegistration($("reg-url").value, $("reg-meta").value);
      if (!result.ok) {
        this.setMessage("register-message", result.reason, "bad");
      }
    });
    $("register-button").addEventListener("click", async () => {
      const result = await this.registerFromForm();
      this.setMessage("register-message", result.ok ? `Registered. Transaction ${result.txHash}` : result.reason, result.ok ? "ok" : "bad");
    });
    $("update-button").addEventListener("click", async () => {
      const result = await this.updateHashFromForm();
      this.setMessage("register-message", result.ok ? `Hash updated. Transaction ${result.txHash}` : result.reason, result.ok ? "ok" : "bad");
    });
    $("copy-owner-file").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText($("owner-file").textContent);
        this.setMessage("register-message", "Owner file copied.", "ok");
      } catch {
        this.setMessage("register-message", "Copy failed. Select the text and copy it by hand.", "bad");
      }
    });
    if (globalThis.window?.ethereum?.on) {
      window.ethereum.on("accountsChanged", () => this.wallet.address && this.connectWallet());
      window.ethereum.on("chainChanged", (chainHex) => {
        this.wallet.chainId = Number(chainHex);
        this.renderWallet();
      });
    }
  }

  /**
   * Fill in the page's static facts and load the directory.
   */
  async start() {
    const explorer = this.config.explorer;
    const link = $("contract-link");
    link.textContent = this.config.contractAddress;
    if (explorer) {
      link.href = `${explorer}/address/${this.config.contractAddress}`;
    }
    $("chain-name").textContent = this.config.chainName;
    this.renderWallet();
    this.renderForm();
    this.bind();
    await this.refreshDirectory();
    this.renderDirectory();
  }
}

function shortAddress(address) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function labelFor(verdict) {
  return {
    config_changed: "Configuration changed",
    revoked: "Revoked",
    not_registered: "Not registered",
    no_owner_file: "Ownership not proven",
    network_unreachable: "Network unreachable",
    invalid_url: "Invalid URL",
  }[verdict] || verdict;
}

/**
 * Holds the one page object, shared by the page's buttons, site.js and site-actions.js.
 */
export class App {
  static config = pageConfig(globalThis.location);
  static page = new RegistryPage(App.config, new RegistryClient({
    contractAddress: App.config.contractAddress,
    chainId: App.config.chainId,
    rpcUrls: App.config.rpcUrls,
  }));
}

if (typeof window !== "undefined" && document.readyState !== "loading") {
  App.page.start();
} else if (typeof window !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => App.page.start());
}
