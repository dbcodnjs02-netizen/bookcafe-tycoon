// Project 1 무작위 출제와 Bestseller 에이전트 출제를 같은 가상 플레이어·같은 시드로 비교한다.
// 실행: node sim/compare.cjs  → 표를 출력하고 sim/results.md, docs/images/sim-curve.svg를 만든다.
const fs = require('node:fs');
const path = require('node:path');
const { runOnce, randomPolicy, LEARNER, loadGameData } = require('./simulate.cjs');
const agent = require('./game-data.cjs').loadAgent();

const data = loadGameData();
const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);
const STEPS = 120;

const CONDITIONS = [
  { key: 'p1', label: 'Project 1 (무작위, 틀리면 정답 안 알려 줌)', policy: randomPolicy, reveal: false },
  { key: 'p1r', label: '무작위 + 비교 카드(정답 보여 줌)', policy: randomPolicy, reveal: true },
  { key: 'ag', label: '에이전트 + 비교 카드', policy: agent.policy, reveal: true },
  { key: 'ag0', label: '에이전트만 (비교 카드 없음)', policy: agent.policy, reveal: false },
];

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

function runCondition(c, params = LEARNER) {
  return SEEDS.map((seed) => runOnce({ policy: c.policy, seed, steps: STEPS, reveal: c.reveal, data, params }));
}

const results = {};
for (const c of CONDITIONS) results[c.key] = runCondition(c);

const lines = [];
lines.push(`# 시뮬레이션 결과`, '', `가상 플레이어 ${SEEDS.length}명(시드 1~${SEEDS.length}), 책 추천 문제 ${STEPS}개. 모든 조건이 같은 시드를 쓴다.`, '');
lines.push('| 조건 | 기억한 책(49권 중) | 만난 책 | 정답률 | 단골 수 |', '|---|---|---|---|---|');
for (const c of CONDITIONS) {
  const rs = results[c.key];
  const k = rs.map((x) => x.known);
  lines.push(`| ${c.label} | ${mean(k).toFixed(1)} ± ${sd(k).toFixed(1)} | ${mean(rs.map((x) => x.seen)).toFixed(1)} | ${(mean(rs.map((x) => x.accuracy)) * 100).toFixed(0)}% | ${mean(rs.map((x) => x.regulars)).toFixed(1)} |`);
}
// 같은 시드끼리 짝지어 비교: 에이전트+카드가 무작위+카드보다 많이 기억한 시드 수
const wins = SEEDS.filter((_, i) => results.ag[i].known > results.p1r[i].known).length;
lines.push('', `같은 시드 짝 비교: 에이전트+카드가 무작위+카드보다 더 많이 기억한 경우 ${wins}/${SEEDS.length}`);

// 민감도: 가상 플레이어 규칙을 바꿔도 순서가 유지되는지
lines.push('', '## 민감도 (가상 플레이어 규칙을 바꿨을 때, 기억한 책 평균)', '', '| 바꾼 규칙 | Project 1 | 무작위+카드 | 에이전트+카드 |', '|---|---|---|---|');
const variants = [
  ['기본값', {}],
  ['새로 기억할 확률 0.3', { encode: 0.3 }],
  ['새로 기억할 확률 0.7', { encode: 0.7 }],
  ['처음 기억 안정도 4문제', { firstStab: 4 }],
  ['처음 기억 안정도 16문제', { firstStab: 16 }],
  ['같은 장르 찍기 가중치 1', { sameGenreWeight: 1 }],
];
for (const [label, change] of variants) {
  const params = { ...LEARNER, ...change };
  const row = ['p1', 'p1r', 'ag'].map((key) => mean(runCondition(CONDITIONS.find((c) => c.key === key), params).map((x) => x.known)).toFixed(1));
  lines.push(`| ${label} | ${row.join(' | ')} |`);
}
const md = lines.join('\n') + '\n';
fs.writeFileSync(path.join(__dirname, 'results.md'), md);
console.log(md);

// 기억한 책 수 변화 그래프 (SVG, 외부 라이브러리 없음)
const W = 640, H = 340, L = 56, R = 220, T = 36, B = 44;
const maxY = Math.ceil(Math.max(...CONDITIONS.slice(0, 3).flatMap((c) => results[c.key][0].curve.map((_, j) => mean(results[c.key].map((x) => x.curve[j].known))))) / 5) * 5;
const xs = (t) => L + ((W - L - R) * t) / STEPS;
const ys = (v) => T + (H - T - B) * (1 - v / maxY);
const colors = { p1: '#9a8f84', p1r: '#c9a66b', ag: '#b5543c' };
let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="Malgun Gothic, sans-serif" font-size="12">`;
svg += `<rect width="${W}" height="${H}" fill="#fffdf9"/>`;
svg += `<text x="${L}" y="20" font-size="14" font-weight="700" fill="#2b2621">가상 플레이어가 기억하는 책 수 (30명 평균)</text>`;
for (let v = 0; v <= maxY; v += 5) svg += `<line x1="${L}" x2="${W - R}" y1="${ys(v)}" y2="${ys(v)}" stroke="#ece6dc"/><text x="${L - 8}" y="${ys(v) + 4}" text-anchor="end" fill="#6b625a">${v}</text>`;
for (let t = 0; t <= STEPS; t += 20) svg += `<text x="${xs(t)}" y="${H - B + 18}" text-anchor="middle" fill="#6b625a">${t}</text>`;
svg += `<text x="${(L + W - R) / 2}" y="${H - 8}" text-anchor="middle" fill="#6b625a">책 추천 문제 수</text>`;
for (const key of ['p1', 'p1r', 'ag']) {
  const pts = results[key][0].curve.map((p, j) => [p.t, mean(results[key].map((x) => x.curve[j].known))]);
  svg += `<polyline fill="none" stroke="${colors[key]}" stroke-width="${key === 'ag' ? 3 : 2}" points="${xs(0)},${ys(0)} ${pts.map(([t, v]) => `${xs(t).toFixed(1)},${ys(v).toFixed(1)}`).join(' ')}"/>`;
  const [lt, lv] = pts[pts.length - 1];
  svg += `<text x="${xs(lt) + 8}" y="${ys(lv) + 4}" fill="${colors[key]}" font-weight="700">${CONDITIONS.find((c) => c.key === key).label.replace(/ \(.*\)/, '')} ${lv.toFixed(1)}권</text>`;
}
svg += '</svg>\n';
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'images', 'sim-curve.svg'), svg);
