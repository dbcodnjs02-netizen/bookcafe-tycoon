const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const game = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\bboot\(\);\s*$/, '');
const key = 'bookcafe-tycoon-save-v1';
const agentCode = fs.readFileSync(path.join(__dirname, 'agent.js'), 'utf8');

function gameTab(storage = new Map()) {
  const element = { getContext: () => null, addEventListener() {} };
  const messages = [];
  const localStorage = {
    getItem: (name) => storage.get(name) ?? null,
    setItem: (name, value) => storage.set(name, String(value)),
  };
  const context = vm.createContext({
    document: { querySelector: () => element, addEventListener() {} },
    window: { addEventListener() {} },
    localStorage,
    console: { warn() {} },
    setInterval() {},
    setTimeout() {},
    messages,
  });
  const run = (code) => vm.runInContext(code, context);
  run(agentCode);
  run(game);
  run(`
    h = (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity) });
    toast = (message) => messages.push(message);
    openModal = ({ body }) => { globalThis.panel = body; };
    openPanel = (_title, draw) => { globalThis.panel = draw(() => {}); };
    renderStaticCafe = () => {};
    portraitEl = () => ({ style: {} }); // 테스트 환경에는 캔버스가 없다
    globalThis.findNode = function findNode(node, predicate) {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) return node;
      for (const child of node.children || []) {
        const match = findNode(child, predicate);
        if (match) return match;
      }
    };
  `);
  return { run, localStorage, messages };
}

test('1: a malformed staff field does not prevent world initialization', () => {
  const raw = JSON.stringify({ v: 1, onboarded: true, nickname: '책점장', level: 30, coins: 713, staff: null });
  const storage = new Map([[key, raw]]);
  const { run } = gameTab(storage);
  run('loadState(); rebuildWorld(); spawnStaff(); saveState();');
  assert.equal(run('S.nickname'), '책점장');
  assert.equal(run('S.level'), 30);
  assert.equal(run('S.coins'), 713);
  assert.ok([...storage].some(([name, value]) => name !== key && value === raw));
});

test('1: startup preserves the original unreadable save under another key', () => {
  const raw = '{"v":1,"coins":';
  const storage = new Map([[key, raw]]);
  const { run } = gameTab(storage);
  run('loadState(); ensureWeek();');
  assert.ok([...storage].some(([name, value]) => name !== key && value === raw));
});

test('7: manual save reports a failed storage write', () => {
  const { run, localStorage, messages } = gameTab();
  localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  run(`openSettings(); findNode(panel, (node) => node.children?.includes('지금 저장')).props.onclick();`);
  assert.ok(messages.some((message) => /실패|못|부족/.test(message)));
  assert.ok(!messages.some((message) => message.includes('저장했어요')));
});

test('7: a stale tab cannot overwrite the newest save', () => {
  const storage = new Map([[key, JSON.stringify({ v: 1, onboarded: true, coins: 100 })]]);
  const first = gameTab(storage);
  const stale = gameTab(storage);
  first.run('loadState();');
  stale.run('loadState();');
  first.run('S.coins = 200; saveState();');
  stale.run('S.coins = 120; saveState();');
  assert.equal(JSON.parse(storage.get(key)).coins, 200);
});

test('7: writing a guestbook entry bounds the stored list', () => {
  const { run } = gameTab();
  run(`
    S.onboarded = true;
    S.guestbook.c1 = Array.from({length: 100}, (_, i) => ({
      from: '책점장', text: '이전 방명록 ' + i, date: dayKey(),
    }));
    visitCafe(CAFE_POOL[0]);
    findNode(panel, (node) => node.tag === 'textarea').value = '새 방명록';
    findNode(panel, (node) => node.children?.includes('남기기')).props.onclick();
  `);
  assert.equal(run('S.guestbook.c1[0].text'), '새 방명록');
  assert.ok(run('S.guestbook.c1.length < 101'));
});

test('11: a legacy courtship record without books keeps its hits and opens the quiz', () => {
  const storage = new Map([[key, JSON.stringify({ v: 1, onboarded: true, level: 5, courtship: { 1: { hits: 2 } } })]]);
  const { run } = gameTab(storage);
  run('loadState(); globalThis.customer = { regularId: 1 }; openTalk(customer);');
  assert.equal(run('S.courtship[1].hits'), 2);
  assert.ok(run('Array.isArray(S.courtship[1].books)'));
  assert.equal(run('customer.options.length'), 4);
});
