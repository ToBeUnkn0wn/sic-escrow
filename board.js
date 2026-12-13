// SPDX-License-Identifier: MIT
import { loadBoard, CONTRACT, RPC, STATUSES, acceptedNet, usdc, endpoint } from './chain.js';

const $ = id => document.getElementById(id);
const scan = 'https://basescan.org/';
let board, sources = [...RPC], busy = false;
const short = s => s ? s.slice(0, 6) + '…' + s.slice(-4) : 'Unassigned';
const utc = s => new Date(s * 1000).toISOString().slice(0, 19).replace('T', ' ');
const active = t => t.status === 'Open' && t.deadline >= board.head.time;
const num = n => n.toLocaleString('en-US');
const sum = ns => ns.reduce((a, b) => a + b, 0n);

function relative(time) {
  const diff = time - board.head.time;
  if (!diff) return 'At snapshot time';
  for (const [seconds, unit] of [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']]) {
    if (Math.abs(diff) >= seconds) return new Intl.RelativeTimeFormat('en')
      .format(Math.trunc(diff / seconds), unit);
  }
}
function el(tag, cls, content) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (content != null) e.textContent = content;
  return e;
}
function stack(top, bottom, cls, bold = false) {
  const s = el('span', 'stack ' + cls);
  s.append(el(bold ? 'b' : 'span', '', top), el('em', '', bottom));
  return s;
}
function link(route, text) {
  const a = el('a', '', text + ' ↗');
  a.href = scan + route;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function taskRow(t) {
  const row = el('details', 'task' + (active(t) ? ' live' : ''));
  row.id = 'task-' + t.id;
  const expired = t.status === 'Open' && !active(t);
  const summary = el('summary', 'columns');
  const net = acceptedNet(t);
  summary.append(el('span', 'id', '#' + t.id),
    el('span', 'tag ' + (expired ? 'expired' : t.status), expired ? 'Open · past due' : t.status),
    stack(usdc(t.amount), net != null ? usdc(net) + ' net' : usdc(t.locked) + ' held', 'amount', true),
    stack(utc(t.deadline), relative(t.deadline), 'date'),
    stack(short(t.poster), short(t.worker), 'addr'), el('span', 'hash', short(t.specHash)));
  const details = el('div', 'details');
  function field(label, value) {
    const div = el('div');
    const v = el('span', 'value');
    v.append(value);
    div.append(el('span', '', label), v);
    details.append(div);
  }
  field('Poster', link('address/' + t.poster, t.poster));
  field('Worker', t.worker ? link('address/' + t.worker, t.worker) : 'Unassigned');
  field('Spec hash', t.specHash);
  field('Posted', utc(t.posted) + ' UTC');
  field('Deadline', utc(t.deadline) + ' UTC');
  if (t.submitted) {
    field('Submitted', utc(t.submitted) + ' UTC');
    field('Result hash', t.resultHash);
  }
  field('Escrow balance', usdc(t.locked) + ' USDC');
  if (net != null) field('Worker net', usdc(net) + ' USDC after ' +
    usdc(t.amount - net) + ' USDC fee (' + t.feeBps + ' bps)');
  if (t.status === 'Resolved') field('Settlement', 'See the dispute resolution for the payout split.');
  const links = el('span', 'links');
  const anchor = el('a', '', 'Task #' + t.id + ' link');
  anchor.href = '#' + row.id;
  links.append(anchor, t.tx ? link('tx/' + t.tx, 'Posting on BaseScan') :
    link('address/' + CONTRACT + '#readContract', 'Read getTask(' + t.id + ') on BaseScan'));
  field('Record', links);
  row.append(summary, details);
  return row;
}

function render() {
  if (!board) return;
  const { tasks, total } = board;
  const status = $('status').value;
  const query = $('query').value.trim().toLowerCase();
  const filtered = tasks.filter(t => (!status || t.status === status) &&
    (!query || String(t.id) === query.replace(/^#/, '') ||
      [t.poster, t.worker, t.specHash].some(s => s?.includes(query))));
  const expanded = new Set([...document.querySelectorAll('.task[open]')].map(e => e.id));
  const rows = filtered.map(t => {
    const row = taskRow(t);
    row.open = expanded.has(row.id);
    return row;
  });
  $('results').replaceChildren(...rows);
  $('noMatch').hidden = !!rows.length;
  $('empty').textContent = total ? 'No loaded tasks match these filters.' : 'No tasks at this block.';
  $('clear').hidden = !total;
  $('shown').textContent = rows.length + ' of ' + tasks.length + ' loaded';
  $('older').hidden = total <= tasks.length;
}
function showBoard() {
  const { tasks, total, head, provider, version, issues } = board;
  $('total').textContent = num(tasks.length);
  $('coverage').textContent = 'of ' + num(total);
  $('open').textContent = num(tasks.filter(active).length);
  $('locked').textContent = usdc(sum(tasks.map(t => t.locked)));
  const nets = tasks.filter(t => t.status === 'Accepted').map(acceptedNet);
  $('paid').textContent = nets.includes(null) ? 'Unknown' : usdc(sum(nets));
  $('version').textContent = version;
  $('progress').textContent = provider + ' · As of ' + utc(head.time) + ' UTC';
  $('block').textContent = 'Block ' + num(head.number) + ' ↗';
  $('block').href = scan + 'block/' + head.number;
  $('notice').textContent = (board.warning ? 'Partial posting history. ' :
    'Loaded using the fallback. ') + issues.join(' ');
  $('notice').hidden = !issues.length;
  render();
}
function jump() {
  if (!/^#task-\d+$/.test(location.hash)) return;
  const row = $(location.hash.slice(1));
  if (row) {
    row.open = true;
    row.scrollIntoView({ block: 'nearest' });
  }
}
async function refresh(older = false) {
  if (busy) return;
  busy = true;
  $('notice').hidden = true;
  $('results').setAttribute('aria-busy', 'true');
  $('progress').textContent = older ? 'Reading older tasks…' : 'Reading the Base contract…';
  for (const node of document.querySelectorAll('button[type=submit], #refresh, #older, #export')) node.disabled = true;
  try {
    board = await loadBoard(...sources, older ? board : null);
    showBoard();
    if (!older || !location.hash || !$(location.hash.slice(1))?.open) jump();
  } catch (err) {
    $('notice').hidden = false;
    $('notice').textContent = err.message + ' Use Refresh to retry or change RPC settings.';
    $('progress').textContent = board ? 'Last successful read · ' + utc(board.head.time) + ' UTC' :
      'Could not load tasks';
  } finally {
    busy = false;
    $('results').setAttribute('aria-busy', 'false');
    for (const node of document.querySelectorAll('button[type=submit], #refresh, #older')) node.disabled = false;
    $('export').disabled = !board;
  }
}
function defaults() {
  $('rpc').elements.primary.value = RPC[0];
  $('rpc').elements.fallback.value = RPC[1];
  $('validation').textContent = '';
}
defaults();
$('rpc').onreset = e => { e.preventDefault(); defaults(); };
$('rpc').onsubmit = e => {
  e.preventDefault();
  if (busy) return;
  try {
    const fields = e.currentTarget.elements;
    sources = [endpoint(fields.primary.value), endpoint(fields.fallback.value)];
    $('validation').textContent = '';
    $('settings').open = false;
    refresh();
  } catch (err) { $('validation').textContent = err.message; }
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('settings').open = false;
});
for (const name of STATUSES.slice(1)) $('status').add(new Option(name, name));
$('status').onchange = $('query').oninput = render;
$('clear').onclick = () => { $('query').value = $('status').value = ''; render(); };
$('refresh').onclick = () => refresh();
$('older').onclick = () => refresh(true);
$('export').onclick = () => {
  const data = { chainId: 8453, contract: CONTRACT, units: 'USDC base units (6 decimals)', times: 'Unix seconds',
    ...board, tasks: board.tasks.map(t => ({ ...t, acceptedWorkerNet: acceptedNet(t) })) };
  const json = JSON.stringify(data, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2);
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = 'sic-block-' + board.head.number + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
window.addEventListener('hashchange', jump);
refresh();
