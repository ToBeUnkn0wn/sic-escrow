// Run "node --test test.mjs" offline. Set LIVE=1 to check both public providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTRACT, RPC, acceptedNet, decodeTask, endpoint, loadBoard, usdc } from './chain.js';

const word = n => BigInt(n).toString(16).padStart(64, '0');
const encode = (...args) => '0x' + args.map(word).join('');
const topic = '0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96';
const tx = encode(111);
const release = encode(32, 15) + Buffer.from('SICEscrow-0.3.0').toString('hex').padEnd(64, '0');
const record = (state = 5, balance = 0, worker = 22) =>
  encode(11, worker, balance, 2500, 1900, 1990, 50, state, 33, 44, 0);

test('six decimal units, exact arithmetic and fee rounded down', () => {
  assert.equal(usdc(0n), '0.00');
  assert.equal(usdc(1n), '0.000001');
  assert.equal(usdc(9007199254740993n), '9007199254.740993');
  assert.equal(usdc(null), 'Unavailable');
  const t = { ...decodeTask(1, record()), amount: 1000199n };
  assert.equal(acceptedNet(t), 995199n);
  assert.equal(acceptedNet({ ...t, status: 'Resolved' }), null);
});
test('open task preserves the escrowed amount and has no worker', () => {
  const t = decodeTask(1, record(1, 15000000, 0));
  assert.equal(t.status, 'Open');
  assert.equal(t.worker, null);
  assert.equal(t.amount, 15000000n);
  assert.equal(acceptedNet(t), null);
});
test('rejects malformed data, unknown statuses and credentialed URLs', () => {
  for (const data of ['0x', record(0), record(9), record().slice(0, -1)])
    assert.throws(() => decodeTask(1, data));
  for (const url of ['http://test.invalid', 'https://user@test.invalid', 'https://test.invalid/?key=x'])
    assert.throws(() => endpoint(url));
});

// Simulate a latest block at t=2000 and five blocks per second. The provider
// deliberately returns each batch in reverse order.
function fixture(t, options = {}) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const batch = JSON.parse(init.body);
    requests.push({ url, batch });
    if (options.limited || (url.includes('publicnode') && options.failPrimary))
      return new Response('', { status: 429 });
    function value({ method, params }) {
      if (method === 'eth_chainId') return options.chain || '0x2105';
      if (method === 'eth_getBlockByNumber') {
        const head = params[0] === 'latest' || params[0] === '0x2710';
        return { number: head ? '0x2710' : '0x1388', timestamp: head ? '0x7d0' : '0x3e8',
          hash: encode(head ? 6 : 5) };
      }
      if (method === 'eth_call') {
        const data = params[0].data;
        if (data === '0xfdc3d8d7') return encode((options.total ?? 1) + 1);
        if (data === '0xffa1ad74') return release;
        if (data === '0x1d65e77e' + word(1)) return record();
        return record(1, 7000000, 0);
      }
      if (method === 'eth_getLogs') return Array.from({ length: options.total ?? 1 }, (_, i) => ({
        address: CONTRACT, topics: [topic, encode(i + 1), encode(11)],
        blockNumber: '0x251c', transactionHash: tx,
        data: encode(i ? 7000000 : 5000000, 2500, options.mismatch ? 88 : 33, 50)
      }));
      throw new Error('Unexpected read');
    }
    return Response.json(batch.map(q => ({ id: q.id, jsonrpc: '2.0', result: value(q) })).reverse());
  });
  return requests;
}
test('reorders replies and joins a cleared task to a matching TaskPosted log', async t => {
  const calls = fixture(t, { total: 2 });
  const data = await loadBoard();
  assert.equal(data.tasks[0].status, 'Open');
  const task = data.tasks[1];
  assert.equal(task.id, 1);
  assert.equal(task.locked, 0n);
  assert.equal(task.amount, 5000000n);
  assert.equal(task.tx, tx);
  assert.equal(acceptedNet(task), 4975000n);
  const reads = calls.flatMap(c => c.batch).filter(q => q.method === 'eth_call');
  assert.equal(reads.length, 4);
  assert.ok(reads.every(q => q.params[1] === '0x2710' && q.params[0].to === CONTRACT));
});
test('a mismatched spec never becomes a zero-dollar payment', async t => {
  fixture(t, { mismatch: true });
  const data = await loadBoard();
  assert.ok(data.warning);
  assert.equal(data.tasks[0].amount, null);
  assert.equal(data.tasks[0].tx, null);
  assert.equal(acceptedNet(data.tasks[0]), null);
});
test('falls back after 429, limits batches and pins older tasks to the original block', async t => {
  const calls = fixture(t, { failPrimary: true, total: 26 });
  const first = await loadBoard();
  assert.equal(first.provider, 'base.drpc.org');
  assert.equal(first.tasks.length, 24);
  const more = await loadBoard(...RPC, first);
  assert.equal(more.tasks.length, 26);
  assert.equal(more.tasks.at(-1).id, 1);
  assert.ok(calls.every(c => c.batch.length <= 3));
  assert.deepEqual(more.head, first.head);
  assert.equal(first.tasks.length, 24);
});
test('does not read from the wrong network', async t => {
  const calls = fixture(t, { chain: '0x1' });
  await assert.rejects(loadBoard(), /Base mainnet/);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.batch.every(q => q.method !== 'eth_call')));
});
test('rate limit on both RPCs stops after one try each', async t => {
  const calls = fixture(t, { limited: true });
  await assert.rejects(loadBoard(), /Rate limited/);
  assert.equal(calls.length, 2);
});
test('empty contract has no task reads or logs', async t => {
  const calls = fixture(t, { total: 0 });
  assert.deepEqual((await loadBoard()).tasks, []);
  assert.equal(calls.length, 2);
});
if (process.env.LIVE === '1') for (const url of RPC) {
  test('Base mainnet · ' + url, async () => {
    let data = await loadBoard(url, url);
    assert.ok(data.total >= 4);
    assert.equal(data.version, 'SICEscrow-0.3.0');
    if (data.total > 24) return; // Keep the public smoke test to a single page.
    for (let id = 1; id <= 4; id++) {
      const task = data.tasks.find(t => t.id === id);
      assert.equal(task.status, 'Accepted');
      assert.equal(task.locked, 0n);
      assert.equal(task.amount, id === 1 ? 1000000n : 5000000n);
      assert.match(task.tx, /^0x[0-9a-f]{64}$/i);
    }
  });
}
