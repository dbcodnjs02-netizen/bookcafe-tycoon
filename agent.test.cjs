// Bestseller 에이전트 테스트 — 실행: node --test agent.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { loadGameData, loadAgent } = require('./sim/game-data.cjs');
const { runOnce, randomPolicy, rng } = require('./sim/simulate.cjs');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const game = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\bboot\(\);\s*$/, '');
const agentCode = fs.readFileSync(path.join(__dirname, 'agent.js'), 'utf8');
const key = 'bookcafe-tycoon-save-v1';
const data = loadGameData();
const agent = loadAgent();

/** 게임 한 탭 (save.test.cjs와 같은 방식) */
function gameTab(storage = new Map()) {
  const element = { getContext: () => null, addEventListener() {} };
  const context = vm.createContext({
    document: { querySelector: () => element, addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    console: { warn() {} },
    setInterval() {}, setTimeout() {},
  });
  const run = (code) => vm.runInContext(code, context);
  run(agentCode);
  run(game);
  run(`
    h = (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity) });
    toast = () => {};
    openPanel = (_title, draw) => { globalThis.redrawPanel = () => { globalThis.panel = draw(globalThis.redrawPanel); }; globalThis.redrawPanel(); };
    renderStaticCafe = () => {};
    portraitEl = () => ({ style: {} });
    burst = () => {}; addPopup = () => {}; say = () => {};
    globalThis.findNode = function findNode(node, predicate) {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) return node;
      for (const child of node.children || []) { const m = findNode(child, predicate); if (m) return m; }
    };
    globalThis.textOf = function textOf(node) {
      if (node == null || node === false) return '';
      if (typeof node !== 'object') return String(node);
      return (node.children || []).map(textOf).join(' ');
    };
  `);
  return { run, storage };
}

test('v1 세이브를 불러오면 진행도는 그대로 두고 에이전트 기록을 새로 만든다', () => {
  const storage = new Map([[key, JSON.stringify({ v: 1, onboarded: true, nickname: '책점장', level: 12, coins: 900, regulars: { 3: { date: '2026-11-01', visits: 2 } } })]]);
  const { run } = gameTab(storage);
  run('loadState();');
  assert.equal(run('S.level'), 12);
  assert.equal(run('S.coins'), 900);
  assert.equal(run('Object.keys(S.regulars).length'), 1);
  assert.equal(run('S.v'), 2);
  assert.equal(run('S.agent.t'), 0);
  assert.ok(run('Array.isArray(S.agent.log)'));
});

test('깨진 에이전트 기록이 있어도 시작할 수 있다', () => {
  const storage = new Map([[key, JSON.stringify({ v: 2, onboarded: true, level: 6, agent: { t: 'x', books: [1, 2], log: 'oops' } })]]);
  const { run } = gameTab(storage);
  run('loadState();');
  assert.equal(run('S.level'), 6);
  assert.equal(run('S.agent.t'), 0);
  assert.equal(run('Object.keys(S.agent.books).length'), 0);
});

test('대화 화면: 에이전트가 낸 문제에 이유가 붙고, 틀리면 비교 카드가 나온다', () => {
  const { run } = gameTab();
  run(`S.onboarded = true; S.level = 6; globalThis.c = { regularId: 18, x: 0, y: 0, patience: 10, patienceMax: 10 }; openTalk(c);`);
  const want = run('c.want');
  const options = run('c.options');
  assert.equal(options.length, 4);
  assert.equal(new Set(options).size, 4);
  assert.ok(options.includes(want));
  assert.equal(run('BOOK_GENRE[c.want]'), '추리'); // 18번 송지호 손님은 추리를 좋아한다
  assert.ok(run('c.why').length > 0);
  assert.match(run('textOf(panel)'), /Bestseller 메모/);
  // 틀린 답 고르기
  const wrong = options.find((t) => t !== want);
  run(`findNode(panel, (n) => n.tag === 'button' && n.children.includes(${JSON.stringify(wrong)})).props.onclick();`);
  const text = run('textOf(panel)');
  assert.match(text, /오답 노트/);
  assert.ok(text.includes(want) && text.includes(wrong));
  assert.equal(run(`S.agent.books[${JSON.stringify(want)}].confused[${JSON.stringify(wrong)}]`), 1);
  // 결정 기록은 저장된다
  assert.ok(JSON.parse(run('JSON.stringify(S.agent.log)')).some((e) => e.type === 'result' && e.ok === false));
  openCollectionCheck(run);
});

function openCollectionCheck(run) {
  run(`openCollection('agent');`);
  assert.match(run('textOf(panel)'), /❌/); // 틀린 결과는 ❌로 보인다
}

test('도감의 Bestseller 노트 탭이 열린다', () => {
  const { run } = gameTab();
  run(`S.onboarded = true; S.level = 6; globalThis.c = { regularId: 1, x: 0, y: 0, patience: 10, patienceMax: 10 }; openTalk(c);`);
  run(`openCollection('agent');`);
  const text = run('textOf(panel)');
  assert.match(text, /만난 책/);
  assert.match(text, /에이전트 결정 기록/);
});

test('AC1: 문제 300개 동안 모든 결정에 이유가 남는다', () => {
  const st = agent.createState();
  const r = rng(3);
  const courtship = {};
  let decisions = 0;
  for (let t = 1; t <= 300; t++) {
    const unmet = data.REGULARS.filter((reg) => !(courtship[reg.id] && courtship[reg.id].hits >= 3));
    if (!unmet.length) break; // 50명이 모두 단골이 되면 더 낼 문제가 없다
    const reg = agent.chooseCandidate({ unmet, courtship, agentState: st, data, t }, r);
    const ct = (courtship[reg.id] ||= { hits: 0, books: [] });
    const q = agent.makeQuestion({ reg, ct, agentState: st, data, t }, r);
    decisions += 2;
    assert.ok(st.log[0].text.length > 10 && st.log[1].text.length > 10);
    assert.ok(q.why.length > 0);
    assert.ok(unmet.includes(reg));
    assert.equal(data.BOOK_GENRE[q.want], reg.pref);
    const ok = r() < 0.6;
    agent.observe({ agentState: st, q, picked: ok ? q.want : q.options.find((x) => x !== q.want), ok, t, who: reg.name });
    if (ok) { ct.hits++; ct.books.push(q.want); }
  }
  assert.ok(decisions >= 200);
});

test('틀린 책은 곧 다시 나오고, 헷갈린 책이 보기에 들어간다', () => {
  const st = agent.createState();
  const r = rng(5);
  const reg = data.REGULARS.find((x) => x.pref === '추리');
  const ct = { hits: 0, books: [] };
  const q = agent.makeQuestion({ reg, ct, agentState: st, data, t: 1 }, r);
  const wrong = q.options.find((x) => x !== q.want);
  agent.observe({ agentState: st, q, picked: wrong, ok: false, t: 1 });
  // 같은 장르 손님에게 다른 새 책 하나를 낸 뒤, 복습 차례가 되면 틀린 책이 다시 나온다
  const q2 = agent.makeQuestion({ reg, ct, agentState: st, data, t: 2 }, r);
  agent.observe({ agentState: st, q: q2, picked: q2.want, ok: true, t: 2 });
  ct.hits++; ct.books.push(q2.want);
  const q3 = agent.makeQuestion({ reg, ct, agentState: st, data, t: 3 }, r);
  assert.equal(q3.want, q.want);
  assert.ok(q3.options.includes(wrong));
  assert.match(q3.why, /복습 차례/);
  assert.ok(q3.why.includes(wrong));
  assert.notEqual(q3.clue, q.clue); // 지난번과 다른 단서
});

test('시뮬레이션: 에이전트가 무작위 출제보다 평균적으로 책을 더 많이 기억하게 한다', () => {
  const seeds = Array.from({ length: 30 }, (_, i) => i + 1);
  const mean = (p) => seeds.reduce((s, seed) => s + runOnce({ policy: p, seed, reveal: true, data }).known, 0) / seeds.length;
  const base = mean(randomPolicy);
  const ours = mean(agent.policy);
  assert.ok(ours > base, `에이전트 ${ours.toFixed(2)} vs 무작위 ${base.toFixed(2)}`);
});

test('Project 1 코드로 만든 세이브를 새 버전으로 불러와도 진행도가 하나도 바뀌지 않는다', () => {
  // test-fixtures/p1-save.json: Project 1 코드(커밋 295afbd)로 만든 Lv.57 세이브
  // test-fixtures/p1-loaded.json: 같은 세이브를 Project 1 코드의 loadState()로 불러온 결과
  const raw = fs.readFileSync(path.join(__dirname, 'test-fixtures', 'p1-save.json'), 'utf8').trim();
  const expected = JSON.parse(fs.readFileSync(path.join(__dirname, 'test-fixtures', 'p1-loaded.json'), 'utf8'));
  const storage = new Map([[key, raw]]);
  const { run } = gameTab(storage);
  run('loadState();');
  const now = JSON.parse(run('JSON.stringify(S)'));
  assert.equal(now.v, 2);
  assert.equal(now.agent.t, 0);
  delete now.v; delete now.agent; delete expected.v;
  assert.deepEqual(now, expected); // v와 새로 생긴 agent를 빼면 Project 1과 완전히 같다
  // 저장했다가 다시 불러와도 같다
  run('saveState(); loadState();');
  const again = JSON.parse(run('JSON.stringify(S)'));
  delete again.v; delete again.agent;
  assert.deepEqual(again, expected);
  // 책 목록이 없는 예전 단골 후보(9번)와도 대화할 수 있다
  run(`globalThis.c9 = { regularId: 9, x: 0, y: 0, patience: 10, patienceMax: 10 }; openTalk(c9);`);
  assert.equal(run('c9.options.length'), 4);
  assert.equal(run('S.courtship[9].hits'), 1);
});
