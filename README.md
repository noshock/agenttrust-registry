# AgentTrust Registry

**Know which AI agent you are talking to.** An on-chain identity registry for
[open agentic websites](https://github.com/cognizant-ai-labs/agentic-web), built for the
[Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/).

Agentic websites call each other's agents by URL. Today a site trusts a partner only
because its origin is on a hard-coded list: nothing proves who runs the agent, or that its
instructions are the ones the owner meant to publish. AgentTrust Registry adds that proof:

1. **Prove the domain.** A site publishes `.well-known/agent-owner.json` next to its
   `agent-manifest.json`, naming its owner wallet(s).
2. **Commit the config.** That wallet registers the network URL and the SHA-256 hash of the
   exact bytes of its `.network.json` in the `AgentRegistry` contract.
3. **Verify anywhere.** Anyone, or any agent, fetches the live files, hashes them and
   compares with the on-chain record.

Registrations are keyed by `(owner, URL)`, so a squatter who registers someone else's URL
first gets a separate record that verifiers ignore: only wallets the site itself names count.

## Verdicts

| Verdict | Meaning |
| --- | --- |
| `verified` | Named owner registered it, it is active, and the live config matches the hash |
| `config_changed` | Registered and active, but the live `.network.json` changed since |
| `revoked` | The owner revoked the registration |
| `not_registered` | The site names an owner, but that wallet has no registration |
| `no_owner_file` | No valid `agent-owner.json`, so no registration can be trusted |
| `network_unreachable` | The manifest or network file cannot be read (or lacks CORS) |
| `invalid_url` | Not an agent network URL |

## This site is an open agentic website

- Network: `agenttrust_registry`, front agent `agenttrust_assistant`, one free OpenRouter model
  by default (`google/gemma-4-31b-it:free`). Visitors bring their own key.
- Network URL (once hosted): `https://noshock.github.io/agenttrust-registry/agenttrust_registry`
- Website actions:

| Action | Effect | What it does |
| --- | --- | --- |
| `get_registry_state` | read | Live registry: contract, count, 50 newest registrations, wallet, form, how it works |
| `verify_agent` | read | Full verification report for one network URL. Changes nothing |
| `show_verification` | write | Same check, shown in the page's Verify panel |
| `fill_registration_form` | write | Reads and hashes a live network file and fills the form and owner file |

- **Shared with every site** through the action bridge (`bridge/bridge-actions.js`):
  `get_registry_state` and `verify_agent`. Both return only public data, so any agentic
  website can add this network's URL to its agent's `tools` and ask it to verify a partner.
- The assistant **cannot sign transactions**. Register, Update hash, Revoke and Reactivate
  happen only on the page, in the visitor's own wallet, which asks them to confirm.

## Contract

`AgentRegistry` on Ethereum Sepolia:
[`0x8521e6F7BAdD6Be011105BeF787EfBcc8dDf72aF`](https://eth-sepolia.blockscout.com/address/0x8521e6F7BAdD6Be011105BeF787EfBcc8dDf72aF)
(source verified on Blockscout and Sourcify). Solidity source, Hardhat tests (11) and deploy
script are in the contract project.

## Run it locally

```shell
# 1. A local chain with the contract (in the contract project)
npx hardhat node
npx hardhat run scripts/deploy.js --network localhost

# 2. Serve this folder (any static server that sends Access-Control-Allow-Origin: *)
npx serve -C .   # or: node <agentic-web>/skills/agentify-website/scripts/serve_site.mjs . --port 8080

# 3. Open it pointed at the local chain (works on localhost only)
http://localhost:8080/?rpc=http://127.0.0.1:8545&registry=<deployed address>&chain=31337
```

Without those parameters the page reads Sepolia through public RPC endpoints (`js/config.js`).

## Tests

```shell
npx hardhat node                    # in the contract project, on 127.0.0.1:8545
node --test "tests/*.test.mjs"      # in this folder
node <agentic-web>/skills/agentify-website/scripts/build_network.mjs agenttrust_registry.hocon --manifest agent-manifest.json --check
```

The 15 tests deploy their own contract to the local chain and serve two small agent sites.
They cover every verdict (including a squatter), URL and owner-file rules, the four actions
through the real runtime with a scripted model, the shared bridge reads, and that no
assistant tool can send a transaction.

## Host on GitHub Pages

1. Create a public repo named `agenttrust-registry` and push this folder's contents to `main`.
2. Repo **Settings → Pages → Build and deployment → Deploy from a branch → `main` / root**.
3. Wait for `https://noshock.github.io/agenttrust-registry/` to load.
   `.nojekyll` keeps the `.well-known/` folder published. GitHub Pages already sends
   `Access-Control-Allow-Origin: *`, which the public agent files need.
4. Register the site's own agent: open the page, **Connect wallet** (the wallet named in
   `.well-known/agent-owner.json`), enter
   `https://noshock.github.io/agenttrust-registry/agenttrust_registry`, press
   **Read and hash**, then **Register**.
5. Verify it on the same page. After any change to the `.hocon`, rebuild, push, then
   **Read and hash** and **Update hash**.

GitHub Pages cannot set custom headers, so `runtime/sandbox-worker.js` is served without
the Content-Security-Policy the skill recommends. Hosts with a `_headers` file (Netlify)
can add it.

## Limits

- Testnet demo on Ethereum Sepolia; registrations are public and permanent history.
- Ownership is proven by control of the site's files, like `.well-known` files elsewhere on
  the web. Whoever controls the site's hosting can change the owner file.
- A checked site must serve `agent-manifest.json`, its `.network.json` and
  `agent-owner.json` with `Access-Control-Allow-Origin: *`, or browsers cannot read them.
- The verification scans up to 2,000 registrations for other claims on a URL.
- `write` actions run without a dialog (the runtime's documented gap); here they only fill
  page panels and never touch the chain.
- The LLM provider must allow browser calls (OpenRouter does). The network file,
  including instructions, is public by design.

## Credits

- Browser runtime: `runtime/` from the agentify-website skill in
  [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web)
  (see `runtime/LICENSE.txt`), copied unchanged.
- [ethers.js](https://github.com/ethers-io/ethers.js) v6.17.0, MIT (`vendor/ethers-LICENSE.md`).
- Built with AI assistance.
