# AgentRegistry contract

The Solidity contract behind [AgentTrust Registry](../README.md).

- **Deployed:** Ethereum Sepolia, [`0x8521e6F7BAdD6Be011105BeF787EfBcc8dDf72aF`](https://eth-sepolia.blockscout.com/address/0x8521e6F7BAdD6Be011105BeF787EfBcc8dDf72aF), source verified on Blockscout and Sourcify. Details in [`deployments/sepolia.json`](deployments/sepolia.json).
- **Compiler:** Solidity 0.8.24, optimizer on (200 runs), EVM `paris`.

## What it stores

Records are keyed by `(owner, keccak256(networkUrl))`: the network URL, the SHA-256 hash of the
site's published `.network.json`, an optional info link, timestamps, a version and an active flag.
Keying by owner means a squatter who registers someone else's URL gets a separate record, which
verifiers ignore unless the site's own `agent-owner.json` names that wallet.

| Function | What it does |
| --- | --- |
| `register(url, hash, metadataUri)` | Register a network under the caller |
| `updateHash(url, newHash)` | Commit a new configuration hash, version + 1 |
| `updateMetadata(url, metadataUri)` | Change the info link |
| `revoke(url)` / `reactivate(url, newHash)` | Turn trust off and on again |
| `verify(owner, url, liveHash)` | `(registered, active, hashMatches)` in one call |
| `getAgent(owner, url)` | The full record |
| `agentCount()` / `agentsPage(offset, limit)` | Enumerate every registration |

## Run it

```shell
npm install
npm test                 # 11 Hardhat tests
npm run compile
cp .env.example .env     # fill SEPOLIA_RPC_URL and a TEST-ONLY wallet key, never commit .env
npm run deploy:sepolia
```

The deployed instance was deployed from Remix with MetaMask, so no private key ever touched a file.
`hardhat.config.js` loads the solc compiler from npm when the official download site is unreachable;
set `USE_NPM_SOLC=false` to use Hardhat's normal download.
