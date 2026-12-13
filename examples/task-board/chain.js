// SPDX-License-Identifier: MIT
// ABI and event fields match src/SICEscrow.sol, release 0.3.0.
export const CONTRACT = '0x6a156bb17046cb941b79ac7691b242163f98a472';
export const RPC = ['https://base-rpc.publicnode.com', 'https://base.drpc.org'];
export const STATUSES = ['None', 'Open', 'Assigned', 'Submitted', 'Disputed',
  'Accepted', 'Refunded', 'Resolved', 'Cancelled'];
const POSTED = '0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96';
const ZERO = '0x' + '0'.repeat(40);
const hex = n => '0x' + n.toString(16);
const call = (data, tag) => ['eth_call', [{ to: CONTRACT, data }, tag]];
const blockAt = tag => ['eth_getBlockByNumber', [tag, false]];

function check(ok, message = 'Unexpected data from the RPC.') {
  if (!ok) throw new Error(message);
}
function uint(value) {
  check(/^0x[0-9a-f]+$/i.test(value));
  const n = Number(BigInt(value));
  check(Number.isSafeInteger(n));
  return n;
}
function words(data, count) {
  check(typeof data === 'string' && data.length === count * 64 + 2 && /^0x[0-9a-f]+$/i.test(data));
  return data.slice(2).toLowerCase().match(/.{64}/g).map(s => '0x' + s);
}
function address(word) {
  check(/^0x0{24}[\da-f]{40}$/i.test(word));
  return '0x' + word.slice(-40).toLowerCase();
}
export function usdc(units) {
  if (units == null) return 'Unavailable';
  const fraction = (units % 1000000n).toString().padStart(6, '0').replace(/0{1,4}$/, '');
  return (units / 1000000n).toString() + '.' + fraction;
}
export function decodeTask(id, data) {
  const a = words(data, 11);
  const status = STATUSES[uint(a[7])];
  check(status && status !== 'None', 'Unknown task state. Check the contract version.');
  const poster = address(a[0]), worker = address(a[1]);
  const locked = BigInt(a[2]), feeBps = uint(a[6]);
  check(poster !== ZERO && feeBps <= 10000);
  return { id, status, poster, worker: worker === ZERO ? null : worker,
    locked, amount: locked || null, deadline: uint(a[3]), posted: uint(a[4]),
    submitted: uint(a[5]), feeBps, specHash: a[8], resultHash: a[9], tx: null };
}
// Only Accepted releases the entire gross to the worker minus the fee.
// A Resolved dispute can split the proceeds, so leave its net unknown.
export function acceptedNet(task) {
  if (task.status !== 'Accepted' || task.amount == null) return null;
  return task.amount - (task.amount * BigInt(task.feeBps)) / 10000n;
}
export function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a public HTTPS RPC URL.'); }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash,
    'Use a public HTTPS RPC without credentials, query or fragment.');
  return url.href;
}

async function batch(url, entries, signal) {
  const guard = new AbortController();
  const cancel = () => guard.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 12000);
  const body = entries.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }));
  let response, replies;
  try {
    response = await fetch(url, { method: 'POST', signal: guard.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (response.ok) replies = await response.json();
  } catch {
    signal?.throwIfAborted();
    throw new Error(guard.signal.aborted ? 'The RPC timed out.' : 'Could not read the RPC response.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  check(response.status !== 429, 'Rate limited. Wait a minute or change RPC.');
  check(response.ok, 'RPC returned HTTP ' + response.status + '.');
  check(Array.isArray(replies) && replies.length === entries.length, 'Incomplete RPC batch.');
  const byID = new Map(replies.map(r => [r.id, r]));
  return body.map(({ id }) => {
    const r = byID.get(id);
    check(r && r.jsonrpc === '2.0', 'A batch response was missing.');
    if (r.error) throw new Error(/limit|quota|too many/i.test(r.error.message)
      ? 'Rate limited. Wait a minute or change RPC.' : 'The provider rejected this read.');
    check(r.result != null, 'The requested data is unavailable.');
    return r.result;
  });
}

function readVersion(data) {
  const [offset, length, bytes] = words(data, 3);
  check(uint(offset) === 32 && uint(length) <= 32);
  const version = bytes.slice(2, 2 + uint(length) * 2).match(/../g)
    ?.map(byte => String.fromCharCode(parseInt(byte, 16))).join('');
  check(version === 'SICEscrow-0.3.0', 'Unrecognized escrow version.');
  return version;
}

// Historical storage is cleared on close. Group nearby posting times, then
// query only narrow ranges. The measured cadence is a hint, never proof.
export function ranges(tasks, head, anchor) {
  const span = head.time - anchor.time;
  check(span > 0 && head.number > anchor.number);
  const groups = [];
  for (const task of [...tasks].sort((a, b) => a.posted - b.posted)) {
    const estimate = head.number - Math.round((head.time - task.posted) *
      (head.number - anchor.number) / span);
    const from = Math.max(0, estimate - 16), to = Math.min(head.number, estimate + 16);
    if (from > to) continue;
    let group = groups.at(-1);
    if (!group || to - group.from >= 96) {
      group = { from, to, tasks: [] };
      groups.push(group);
    }
    group.to = to;
    group.tasks.push(task);
  }
  return groups;
}
function readLog(task, log, group) {
  if (log.removed || log.address?.toLowerCase() !== CONTRACT || log.topics?.length !== 3 ||
      log.topics[0]?.toLowerCase() !== POSTED || uint(log.topics[1]) !== task.id ||
      address(log.topics[2]) !== task.poster || !/^0x[\da-f]{64}$/i.test(log.transactionHash) ||
      uint(log.blockNumber) < group.from || uint(log.blockNumber) > group.to) return false;
  const a = words(log.data, 4);
  return BigInt(a[0]) > 0n && (task.locked === 0n || BigInt(a[0]) === task.locked) &&
    uint(a[1]) === task.deadline && a[2] === task.specHash && uint(a[3]) === task.feeBps;
}
async function receipts(request, snapshot, size) {
  const groups = ranges(snapshot.tasks.filter(t => !t.tx), snapshot.head, snapshot.anchor);
  for (let i = 0; i < groups.length; i += size) {
    const part = groups.slice(i, i + size);
    const results = await request(part.map(g => ['eth_getLogs', [{ address: CONTRACT,
      fromBlock: hex(g.from), toBlock: hex(g.to), topics: [POSTED] }]]));
    part.forEach((g, j) => {
      for (const task of g.tasks) {
        const found = results[j].filter(log => readLog(task, log, g));
        if (found.length !== 1) continue;
        task.amount = BigInt(words(found[0].data, 4)[0]);
        task.tx = found[0].transactionHash;
      }
    });
  }
}
function block(raw) {
  check(/^0x[\da-f]{64}$/i.test(raw.hash), 'Invalid block header.');
  return { number: uint(raw.number), time: uint(raw.timestamp), hash: raw.hash };
}
async function read(url, prior, signal) {
  const request = entries => batch(url, entries, signal);
  const size = new URL(url).hostname === 'base.drpc.org' ? 3 : 12;
  const [chain, header] = await request([['eth_chainId', []],
    blockAt(prior ? hex(prior.head.number) : 'latest')]);
  check(uint(chain) === 8453, 'This RPC is not on Base mainnet.');
  const head = block(header), tag = hex(head.number);
  if (prior) check(head.hash === prior.head.hash, 'Block changed. Refresh the board.');
  let snapshot;
  if (prior) {
    snapshot = { ...prior, tasks: prior.tasks.map(t => ({ ...t })) };
  } else {
    const anchorHeight = Math.max(0, head.number - 5000);
    const [next, rawVersion, old] = await request([
      call('0xfdc3d8d7', tag), call('0xffa1ad74', tag), blockAt(hex(anchorHeight))]);
    const total = uint(words(next, 1)[0]) - 1;
    check(total >= 0);
    const anchor = block(old);
    check(anchor.number === anchorHeight);
    snapshot = { head, anchor, total, version: readVersion(rawVersion), tasks: [] };
  }
  const start = snapshot.total - snapshot.tasks.length;
  const ids = Array.from({ length: Math.min(24, start) }, (_, i) => start - i);
  for (let i = 0; i < ids.length; i += size) {
    const part = ids.slice(i, i + size);
    const results = await request(part.map(id =>
      call('0x1d65e77e' + id.toString(16).padStart(64, '0'), tag)));
    results.forEach((data, j) => snapshot.tasks.push(decodeTask(part[j], data)));
  }
  snapshot.provider = new URL(url).hostname;
  snapshot.warning = '';
  try { await receipts(request, snapshot, size); }
  catch (e) { signal?.throwIfAborted(); snapshot.warning = e.message; }
  if (snapshot.tasks.some(t => !t.tx)) snapshot.warning ||= 'Some posting logs were unavailable.';
  return snapshot;
}

export async function loadBoard(primary = RPC[0], fallback = RPC[1], prior = null, signal) {
  const urls = new Set([endpoint(primary), endpoint(fallback)]);
  const issues = [];
  let partial;
  for (const url of urls) {
    try {
      const data = await read(url, prior, signal);
      if (!data.warning) return { ...data, issues };
      if (!partial || data.tasks.filter(t => t.tx).length > partial.tasks.filter(t => t.tx).length)
        partial = data;
      issues.push(data.provider + ' — ' + data.warning);
    } catch (e) {
      signal?.throwIfAborted();
      issues.push(new URL(url).hostname + ' — ' + e.message);
    }
  }
  if (partial) return { ...partial, issues };
  throw new Error(issues.join(' '));
}
