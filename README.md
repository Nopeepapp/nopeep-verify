# nopeep-verify

Independent checks for [NOPEEP](https://nopeep.app), the private AI gateway, and its token $NOPEEP on Robinhood Chain (chain id 4663).

NOPEEP publishes its prices, its hourly Hood Credit allocations, its fee claims, its buybacks and a hash of every file it serves. This tool downloads that data and checks it against sources NOPEEP does not control: OpenRouter's public price list, the Pons launch factory, and Robinhood Chain itself.

It is read-only. It needs no API key and no wallet, and it never sends a transaction.

## Install

Requires Node.js 20 or newer.

```sh
git clone https://github.com/nopeepapp/nopeep-verify
cd nopeep-verify
npm install
node verify.mjs --help
```

```
usage: node verify.mjs <command> [args] [--site https://nopeep.app] [--rpc <url>] [--json]

  prices                      model rates vs OpenRouter list prices
  hour <unix-hour|latest>     rebuild one Hood Credit Merkle root and compare it with NopeepLedger
  split [YYYY-MM]             fee claims of a month vs the 20 / 10 / 70 split, transfers checked on-chain
  tax                         creator tax and fee recipient read from the Pons factory
  burns                       buyback & burn transactions confirmed on-chain
  receipt <generation-id>     billed cost of one answer vs the cost OpenRouter recorded
  web [--limit N]             build manifest hash, and served front-end files vs their listed hashes
```

Common options:

- `--site <url>` the NOPEEP instance to check (default `https://nopeep.app`)
- `--rpc <url>` your own Robinhood Chain RPC. By default the tool uses `https://rpc.mainnet.chain.robinhood.com`, then `https://robinhood-rpc.publicnode.com`. Reads at old blocks fall back to public archive nodes.
- `--json` one machine-readable JSON document instead of text

Exit codes: `0` everything checked matches, `1` a mismatch, `2` bad input or network error, `3` nothing could be checked.

Every line of output is one of `[ok]`, `[FAIL]`, or `[skip]`. `[skip]` means the data needed for that check is not available. The reason is printed with it, and a skip never counts as a pass.

The tool is gentle with the site: requests go one at a time with a pause between them.

## Commands

<a id="prices"></a>
### prices

```sh
node verify.mjs prices
```

Fetches `/api/models` and `/api/images/models` from NOPEEP and OpenRouter's public `/api/v1/models` and `/api/v1/endpoints/zdr`.

- Chat models: the input and output rates (USD per 1M tokens) equal OpenRouter's list price. Confidential routes are pinned to one provider, so they are compared with that provider's own line on the ZDR list.
- Every model is on OpenRouter's public Zero Data Retention list.
- Image models: the image output, input and output rates equal the highest rate among OpenRouter's ZDR endpoints for that model (NOPEEP quotes the highest one).
- NOPEEP refreshes its copy of OpenRouter's list every 10 minutes. If OpenRouter changes a price, the two can differ for up to 10 minutes; run the check again. Billing always uses the `usage.cost` OpenRouter returns for each answer, not the listed rate.
- Per-request or per-image-input fees: OpenRouter lists these for some models. NOPEEP's list does not publish them, so they are reported as `[skip]`. They are part of OpenRouter's `usage.cost`, which is what NOPEEP bills.

Real output, 21 Dec 2026:

```
Model prices: https://nopeep.app vs OpenRouter
----------------------------------------------
[FAIL] 257 of 258 chat model rates equal OpenRouter (input and output, USD per 1M tokens)
         qwen/qwen3.5-9b: NOPEEP $0.075 / $0.11, OpenRouter $0.085 / $0.125 per 1M tokens
       3 Confidential routes were compared with their provider's own line on the ZDR list.
[ok]   258 of 258 models are on OpenRouter's public Zero Data Retention list
[skip] 16 model(s) carry a per-request or per-image fee on OpenRouter that NOPEEP's list does not publish
         google/gemini-helium: $0.0000015 per input image
         ...
         These are included in OpenRouter's usage.cost, which is what each receipt bills.
[ok]   10 of 10 image model rates equal OpenRouter (image output, input, output per 1M tokens; highest ZDR endpoint)

2 passed, 1 failed, 1 could not be checked  ->  MISMATCH
```

A listed rate only shows the advertised price. Each answer is billed at OpenRouter's `usage.cost` for that call (see [receipt](#receipt)), so a stale listed rate does not change what you pay.

<a id="hour"></a>
### hour

```sh
node verify.mjs hour latest
node verify.mjs hour 499397 [--wallet 0x...]
```

Holders get 20% of creator fees back as Hood Credit, split every hour. For one hour this command:

1. Downloads the exact bytes of the hour file (`/api/ledger/<hour>/raw`) and the hour summary (`/api/ledger`).
2. Recomputes each wallet's average balance (`floor(sum of 4 readings / 4)`), the eligible total, and each credit (`floor(pool x average / eligible total)`). It also checks that fees + carry-in = pool = paid + carry-out.
3. Rebuilds the Merkle root from the entries. Each leaf is `keccak256(abi.encode(address wallet, uint64 hour, uint128 creditMicro))`, leaves are sorted by hash, pairs are hashed in sorted order, and an odd node moves up unchanged. It then folds every published proof.
4. Reads `hourOf(hour)` from the NopeepLedger contract and compares the root, pool and entry count. It checks that the `Posted` event's `uriHash` equals `keccak256` of the file bytes.
5. Calls `NopeepLedger.verify()` on-chain for one wallet, or for the wallet given with `--wallet`.

`unix-hour` is `floor(unix seconds / 3600)`. `latest` means the most recent hour with credits that was posted on-chain.

Real output:

```
Hood Credit hour 499397 (2026-12-21T05:00 UTC)
----------------------------------------------
pool $2.615262   paid $2.615240   wallets 44   file keccak256 0x743b0732...e1bfd8

[ok]   each wallet average = floor(sum of its 4 balance readings / 4)
[ok]   eligible total = sum of eligible averages
         346597981331405966070322867
[ok]   every eligible wallet averages at least 100000 tokens
[ok]   no excluded address received credit (16 excluded)
[ok]   every credit = floor(pool x average / eligible total)
[ok]   wallets listed with zero credit really round down to zero
[ok]   fees + carry-in = pool = paid out + carry-out
[ok]   Merkle root rebuilt from the entries = root in the file
         0x49064a38afabbb8309b3d6383a3bb350ecef771d1a43dcba99cd3ad6f7d351c3
[ok]   every published proof folds to that root (44 proofs)
[ok]   keccak256(file bytes) = uriHash listed by the site
[ok]   root posted on-chain = rebuilt root
         chain 0x49064a38afabbb8309b3d6383a3bb350ecef771d1a43dcba99cd3ad6f7d351c3
[ok]   on-chain pool and entry count match the file
         chain pool 2615262, entries 44
[ok]   Posted event uriHash = keccak256(file bytes)
         https://robinhoodchain.blockscout.com/tx/0x5816cc821b79b019e48d5b1df7846cb1e0f3c1b9802d80e4e69de3218540a790
[ok]   NopeepLedger.verify() accepts 0x115a9A6D5F48C6A29c23bf8e691F1a87E798AA83 for $0.011799

14 passed, 0 failed, 0 could not be checked  ->  MATCH
```

Not checked here: the four balance readings in the file are not re-read from the chain at their snapshot blocks. Doing that needs an archive node and one call per wallet per reading.

<a id="split"></a>
### split

```sh
node verify.mjs split 2026-12
node verify.mjs split 2026-12 --offline   # skip the on-chain part
```

Creator fees are claimed about once an hour and split into three shares: holders 20% (Hood Credit), buyback & burn 10%, development 70%. Using `/api/report/<month>`, `/api/fees` and `/api/config`, this command checks that:

- every claim used the configured shares, the development and buyback shares are `floor(sent x bps / 10000)`, and holders received the rest (so rounding dust goes to holders);
- holders + buyback + development + gas kept = amount claimed;
- each claim lists transfers that carry exactly its three shares, to the published treasury, buyback and development wallets;
- the month totals add up, and they equal the all-time totals in `/api/fees` when only one month is on record.

On-chain, it reads every listed transaction. Each share transfer must have succeeded and must have the listed recipient and exact value. Each claim transaction must have emitted the Pons FeeEscrow `Claimed` event that pays the listed amount to the fee wallet.

Real output:

```
Fee split 2026-12: 27 claims
----------------------------
configured: holders 20% / buyback & burn 10% / development 70%

[ok]   configured shares add up to 100%
[ok]   /api/fees reports the same shares as /api/config
[ok]   every claim used the configured shares
[ok]   every claim: development = floor(sent x bps), buyback & burn = floor(sent x bps), holders = the rest
[ok]   every claim: holders + buyback + development + gas kept = amount claimed (gas kept >= 0)
[ok]   every claim lists transfers that carry exactly its three shares
[ok]   every transfer goes to the published wallet for its share
[ok]   month totals = sum of the listed claims
       sent 0.328769921220164533 ETH: holders 20.0000%, buyback & burn 10.0000%, development 70.0000%
[ok]   all-time totals in /api/fees = this month (the only month on record)

reading 135 transactions from Robinhood Chain (https://rpc.mainnet.chain.robinhood.com) ...
[ok]   on-chain: 107 share transfers have the listed recipient and amount; 1 other listed transactions succeeded
[ok]   on-chain: 27 of 27 claim transactions paid the fee wallet (0x086649aE0bd4d978a9E8A44f758aF506d0db4F2D) exactly the listed amount (FeeEscrow Claimed event)

11 passed, 0 failed, 0 could not be checked  ->  MATCH
```

Not checked: whether a claim the server never recorded exists on-chain. To look for one, compare the fee wallet's history on the explorer with the list.

<a id="tax"></a>
### tax

```sh
node verify.mjs tax
```

Reads `getLaunchedToken($NOPEEP)` and `pendingCreatorFeeRecipient($NOPEEP)` straight from the Pons V2 launch factory (`0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e`, override with `--factory`). It checks that the on-chain creator tax equals `taxBps` in `/api/config` and that the on-chain fee recipient equals the fee wallet in `/api/proof`. It also reports whether a recipient change is waiting in the factory's timelock.

Real output:

```
Creator tax of 0xde2E935b974EB7669A895FC4ef3088ACa8CF5FA6 (Pons factory 0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e)
------------------------------------------------------------------------------
deployer              0x0c01DE27A920174bf5DA18D1280a879fd8fca0D2
curve                 0x551CFa1453c98a59af5a52CDFEa288558742b17D
creator tax on-chain  200 bps (2%), factory cap 1000 bps
fee recipient         0x086649aE0bd4d978a9E8A44f758aF506d0db4F2D

[ok]   the factory knows this token as one of its launches
[ok]   on-chain creator tax = taxBps in /api/config (200 bps)
[ok]   on-chain fee recipient = fee wallet listed in /api/proof
         https://robinhoodchain.blockscout.com/address/0x086649aE0bd4d978a9E8A44f758aF506d0db4F2D
[ok]   no fee recipient change is pending (the factory enforces a timelock on changes)

4 passed, 0 failed, 0 could not be checked  ->  MATCH
```

<a id="burns"></a>
### burns

```sh
node verify.mjs burns
```

For every completed buyback listed in `/api/burns`, this command checks that:

- the burn transaction succeeded and emitted a `Transfer` of exactly the listed amount from the buyback wallet to the zero address (`burn()`, not a send to a dead address);
- the token's `totalSupply()` dropped by at least that amount between the block before and the burn block (a historical read; archive nodes are used for it);
- the buy transaction succeeded, was sent by the buyback wallet, and carried the listed ETH;
- the listed totals equal the sum of the listed runs.

Real output:

```
Buyback & burn of 0xde2E935b974EB7669A895FC4ef3088ACa8CF5FA6: 11 completed runs listed
------------------------------------------------------------------------------
buyback wallet 0xA209e7957164FF2Aac0704A7911340d65BD84922   method burn()

[ok]   listed totals = sum of the listed runs
         6,383,751.5978 tokens for 0.031444270432413922 ETH
[ok]   11 of 11 burns confirmed on-chain (Transfer of the listed amount to the zero address); 11 buys sent by the buyback wallet with the listed ETH
[ok]   total supply dropped by at least the burned amount in 11 burn blocks
       total supply now 977,913,715.7520 tokens; burned in the listed runs 6,383,751.5978

3 passed, 0 failed, 0 could not be checked  ->  MATCH
```

The site lists the latest 50 runs. If there are more, the older ones are reported as not checked. Total supply can also fall for reasons that have nothing to do with NOPEEP, such as other holders burning, so this command only checks the drop in the burn blocks.

<a id="receipt"></a>
### receipt

```sh
node verify.mjs receipt gen-...
```

Every answer NOPEEP returns carries an OpenRouter generation id. It is also in your account's usage export. This command fetches `/api/receipt/<id>` and shows the tokens and amount NOPEEP billed next to the tokens, provider and cost in OpenRouter's own record for that generation. It then checks that the two amounts are equal to the micro-dollar.

What you can cross-check yourself:

- the billed amount equals the line for that id in your usage export and your balance history;
- the token counts are close to what your client counted;
- tokens x the rates from [prices](#prices) land near the cost (providers may discount cached tokens).

Limit: the OpenRouter record is fetched by NOPEEP's server, with NOPEEP's OpenRouter key, and passed on. OpenRouter does not let other accounts read it, so this tool cannot fetch it independently. Receipts exist only for real answers, so no public sample id is available. With an id that does not exist the output is:

```
Receipt gen-1797800000-AbCdEfGhIjKl
-----------------------------------
[skip] receipt
         no NOPEEP answer has this generation id

0 passed, 0 failed, 1 could not be checked  ->  NOT VERIFIED
```

<a id="web"></a>
### web

```sh
node verify.mjs web              # every listed front-end file
node verify.mjs web --limit 40   # the first 40 only
```

At start-up the server hashes its own files (`server/`, `web/`, `package.json`, `package-lock.json`) and publishes the list at `/api/build`. This command:

1. Recomputes `treeHash` as sha256 of the `"<sha256>  <path>\n"` lines in byte order of path. This is the same as `shasum -a 256` over the files in `LC_ALL=C sort` order, piped into `shasum -a 256` again.
2. Downloads every listed `web/` file from the live site, one at a time with a short pause, and compares its sha256 with the listed one. `web/index.html` is served at `/`, `web/<page>.html` at `/<page>`, and other files at their own path. Files over 5 MB are skipped.

HTML pages are served with one documented change: the `og:image` link is made absolute. The command reverses only that change before comparing, and it tells you how many pages needed it.

Real output (full run):

```
Front-end files served by https://nopeep.app
--------------------------------------------
build manifest: 340 files, treeHash b2a46dda0db2339be09a38f48cf7aa7c1bc2f01960617dcf1d40f91444b94451, no commit reported

[ok]   manifest is in byte order of path, with no duplicates
[ok]   treeHash = sha256 of the "sha256  path" lines
         b2a46dda0db2339be09a38f48cf7aa7c1bc2f01960617dcf1d40f91444b94451
[ok]   fileCount (340) = number of listed files
       Same as: shasum -a 256 over the files, in `LC_ALL=C sort` order, piped into shasum -a 256 again.

downloading 297 of 297 web/ files, one at a time ...
[ok]   297 of 297 downloaded files have exactly the listed sha256
       1 HTML page(s) among them match after the og:image link, which the server makes absolute, is put back to "/img/og.png".

       The manifest is produced by the server about itself. This command proves that the front-end code your
       browser downloads is the code in that manifest; it cannot see the server-side files it lists.

4 passed, 0 failed, 0 could not be checked  ->  MATCH
```

Limit: the manifest is self-reported by the server. `web` proves that the front-end files you actually download are the ones in the manifest. It cannot see the server-side files the manifest lists, and no outside tool can show what code a server is running.

## Honest limits

- Server-side privacy (that prompts are not logged, that requests go only to zero-retention providers) cannot be proven by these tools. `prices` confirms that every listed model is on OpenRouter's public ZDR list. That is a statement about the routes, not about what the server does with your request.
- Confidential models run inside a hardware enclave at NEAR AI. Their attestation is checked with NEAR AI's own tools; each Confidential model in `/api/models` links its attestation report.
- The `/api/build` manifest is self-reported. `web` checks only the front-end files you download.
- `hour` reads NopeepLedger on-chain and checks a proof through the contract's own `verify()`. The contract source is not part of this repo; its deployed bytecode is public on the explorer.
- Off-chain inputs, such as the ETH/USD price used to value a claim, are taken as published.
- Results describe the moment you run the commands. Run them again whenever you like.

## Layout

```
verify.mjs              command line entry
lib/net.mjs             HTTP with timeouts and spacing between requests
lib/rpc.mjs             JSON-RPC client with endpoint fallback
lib/merkle.mjs          Hood Credit leaf and tree rules
lib/report.mjs          output and exit codes
lib/commands/*.mjs      one file per command
```

## License

MIT, see [LICENSE](LICENSE).
