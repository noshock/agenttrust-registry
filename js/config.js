// Where the AgentTrust Registry contract lives. Change these if you redeploy it.
export const CONFIG = Object.freeze({
  chainId: 11155111,
  chainHex: "0xaa36a7",
  chainName: "Ethereum Sepolia",
  contractAddress: "0x8521e6F7BAdD6Be011105BeF787EfBcc8dDf72aF",
  // Public Sepolia endpoints that allow browser calls (CORS). The first that answers is used.
  // No API key is published: reads go through these public endpoints, and writes go
  // through the visitor's own wallet.
  rpcUrls: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.drpc.org",
    "https://1rpc.io/sepolia",
  ],
  explorer: "https://eth-sepolia.blockscout.com",
  sourceCode: "https://github.com/noshock/agenttrust-registry",
  // Where a site publishes the wallet addresses allowed to speak for its agents.
  ownerFileName: ".well-known/agent-owner.json",
});

/**
 * Settings for this page load. On the visitor's own computer only (localhost), the page
 * accepts ?rpc=<url>&registry=<address> so a developer can point it at a local test chain.
 *
 * :param location: The page's location, or undefined outside a browser.
 * :return: The settings to use.
 */
export function pageConfig(location) {
  if (!location) {
    return CONFIG;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const params = new URLSearchParams(location.search);
  if (!local || !params.get("rpc") || !params.get("registry")) {
    return CONFIG;
  }
  return Object.freeze({
    ...CONFIG,
    chainId: Number(params.get("chain") || 31337),
    chainHex: `0x${Number(params.get("chain") || 31337).toString(16)}`,
    chainName: "Local test chain",
    contractAddress: params.get("registry"),
    rpcUrls: [params.get("rpc")],
    explorer: "",
  });
}
