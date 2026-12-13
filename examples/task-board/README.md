# SIC task ledger

[Open the live preview](https://tobeunkn0wn.github.io/sic-escrow/) · [Inspect task 2](https://tobeunkn0wn.github.io/sic-escrow/#task-2)

A static, read-only view of [SICEscrow on Base](https://basescan.org/address/0x6a156bb17046cb941b79ac7691b242163f98a472#readContract). The browser talks directly to a public RPC. It needs no wallet, API key, indexing service, package install or analytics.

## Run

From this directory run `python -m http.server 8080 --bind 127.0.0.1` and open [localhost](http://127.0.0.1:8080/). Use HTTP so the browser can load the JavaScript modules.

- Expand a row for the full addresses, spec hash, exact posting time, fee and BaseScan transaction. A task link such as `#task-2` opens the record if it is loaded.
- Refresh takes a new snapshot. It starts with the latest 24 IDs. **Load older tasks** reuses the block, 24 more at a time. Totals cover loaded rows before filtering. Relative dates use the block timestamp, even when a failed refresh leaves the old snapshot visible.
- **Save JSON** exports every loaded row with Unix timestamps, decimal strings in millionths of USDC, and the block number and hash. A missing posting amount is null.
- **RPC settings** lets you supply two public HTTPS endpoints. The defaults are PublicNode and dRPC. URLs are kept in memory. Each provider can see the read requests and the visitor's IP address. Use public URLs without secrets. There is no automatic polling.

## How amounts are read

The board checks chain ID 8453, reads `VERSION()` and `nextTaskId()`, then batches `getTask(id)` calls at the same block. It expects SICEscrow-0.3.0. Responses are matched by JSON-RPC ID. A failed primary read retries the snapshot on the fallback. The fallback must independently pass the chain and version checks.

Closing a task **clears its amount**. For example, at Base block [69,821,438](https://basescan.org/block/69821438) [task 2](https://basescan.org/tx/0x8ea6660e0d08eda190e46a6ab3902e4b093d874dcafaf5caca50af816a106bb5) had 5 USDC posted, 0 held and 4.975 due to the worker after the 50 bps fee.

The board estimates the posting block from the task timestamp and a measured 5,000-block interval. It groups nearby estimates into log windows of at most 96 blocks. It accepts only a single matching `TaskPosted` event from the escrow contract with matching ID, poster, deadline, spec hash and fee. Changes in block cadence or restricted logs can prevent a match. In that case a live balance still supplies the posted amount. A cleared balance with no matching event shows **Unavailable** and the explorer link leads to the contract reader. The board never scans the entire chain.

Accepted worker net is calculated from the original amount and the task's fee snapshot using integer arithmetic with the same rounding as the contract. Resolved disputes can split payment and are excluded. Open tasks past their deadline retain their on-chain status and are excluded from the open count.

## Check

With Node.js 22.12 or newer, run `node --test test.mjs` for the offline suite. For optional live checks, run `LIVE=1 node --test test.mjs` on Unix or `$env:LIVE='1'; node --test test.mjs` in PowerShell. The live checks query each provider independently. They verify the first four postings while those IDs fit on page one.

For a browser check, load all four original IDs. Tasks 1 through 4 were Accepted with posted amounts of 1, 5, 5 and 5 USDC on 13 December 2026. Check that **Accepted** includes them, **Open** excludes them, and each transaction opens on BaseScan. Set the primary to `https://example.invalid` and keep the default fallback to check recovery. Select **Defaults** and **Apply & refresh** to restore both.

## Deploy

Publish this directory as the root of a static site. For GitHub Pages, push a branch containing the directory contents at its root. In **Settings → Pages → Deploy from a branch**, select that branch and `/ (root)`. The files use relative paths and require no build. To publish just the app, copy `index.html`, `ledger.css`, `mark.svg`, `chain.js`, `board.js` and `LICENSE` together.

MIT licensed. See [LICENSE](LICENSE).
