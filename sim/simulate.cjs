// 가상 플레이어 시뮬레이터
//
// 같은 가상 플레이어에게 서로 다른 "출제 방식(policy)"으로 책 추천 문제를 내고,
// 정해진 문제 수가 끝났을 때 플레이어가 책을 몇 권이나 기억하는지 비교한다.
//
// 이 파일의 가상 플레이어 규칙은 에이전트를 만들기 전에 먼저 정해 커밋했다.
// (에이전트에 유리하게 규칙을 바꾸지 않았다는 근거를 git 기록으로 남기려는 것)

const { loadGameData } = require('./game-data.cjs');

/** 시드가 같으면 같은 난수열 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (arr, r) => arr[Math.floor(r() * arr.length) % arr.length];
function shuffle(arr, r) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ─────────────────────────────────────────────
 * 가상 플레이어 (학습자 모델)
 * - 책마다 "기억했는지"와 "기억 안정도(stab, 문제 수 단위)"를 가진다.
 * - 지금 떠올릴 확률 = 기억했으면 exp(-(지난 문제 수) / stab), 아니면 0.
 * - 떠올리면 97% 확률로 정답. 못 떠올리면 보기 중에서 찍는다.
 *   찍을 때는 손님이 말한 장르와 같은 색 책을 3배 더 잘 고른다.
 * - 문제가 끝난 뒤 정답을 알게 되면(맞혔거나, 틀린 뒤 정답을 보여 줬거나) 배운다.
 *   · 떠올려서 맞힘: 안정도가 늘어난다 (오래 안 봤다가 떠올릴수록 더 많이 늘어남)
 *   · 찍어서 맞힘 / 틀리고 정답을 봄: 50% 확률로 새로 기억 (안정도 8문제)
 *   · 틀렸는데 정답을 못 봄: 배우지 못한다 (Project 1은 틀리면 정답을 알려 주지 않음)
 * ───────────────────────────────────────────── */
const LEARNER = {
  recallCorrect: 0.97,
  sameGenreWeight: 3,
  encode: 0.5,
  firstStab: 8,
  growth: 2,
};

function makeLearner(r, params = LEARNER) {
  const mem = {}; // title → { learned, stab, last }
  const recallP = (title, t) => {
    const m = mem[title];
    if (!m || !m.learned) return 0;
    return Math.exp(-(t - m.last) / m.stab);
  };
  return {
    mem,
    recallP,
    /** 문제에 답한다 → { picked, recalled } */
    answer(q, t) {
      const p = recallP(q.want, t);
      const options = q.options;
      if (r() < p && r() < params.recallCorrect) return { picked: q.want, recalled: true, p };
      const weights = options.map((title) => (q.genreOf[title] === q.genre ? params.sameGenreWeight : 1));
      let x = r() * weights.reduce((a, b) => a + b, 0);
      for (let i = 0; i < options.length; i++) {
        x -= weights[i];
        if (x <= 0) return { picked: options[i], recalled: false, p };
      }
      return { picked: options[options.length - 1], recalled: false, p };
    },
    /** 문제가 끝난 뒤 배운다 */
    learn(q, res, t, revealed) {
      const m = (mem[q.want] ||= { learned: false, stab: 0, last: t });
      const correct = res.picked === q.want;
      if (correct && res.recalled) {
        m.stab *= 1 + params.growth * (1 - res.p);
      } else if (correct || revealed) {
        if (!m.learned && r() < params.encode) { m.learned = true; m.stab = params.firstStab; }
      }
      m.last = t;
    },
  };
}

/* ─────────────────────────────────────────────
 * 출제 방식 1: Project 1 그대로 (무작위)
 * index.html의 단골 후보 등장 코드와 openTalk() 문제 만들기를 옮긴 것.
 * ───────────────────────────────────────────── */
const randomPolicy = {
  name: 'Project 1 (무작위)',
  chooseCandidate({ unmet, courtship }, r) {
    const wooing = unmet.filter((reg) => courtship[reg.id] && courtship[reg.id].hits > 0);
    return wooing.length && r() < 0.6 ? pick(wooing, r) : pick(unmet, r);
  },
  makeQuestion({ reg, ct, data }, r) {
    const pool = data.BOOKS_BY_GENRE[reg.pref];
    const left = pool.filter((t) => !ct.books.includes(t));
    const want = !ct.books.includes(reg.answer) ? reg.answer : pick(left.length ? left : pool, r);
    const clue = ct.hits % 2 === 0 ? 'plot' : 'feel';
    const same = shuffle(pool.filter((t) => t !== want), r).slice(0, 1);
    const others = shuffle(data.BOOKS.filter((b) => b.genre !== reg.pref), r).slice(0, 2).map((b) => b.title);
    return { want, clue, options: shuffle([want, ...same, ...others], r) };
  },
};

/* ─────────────────────────────────────────────
 * 한 번 돌리기
 * steps: 책 추천 문제 수 (단골 후보와 대화한 횟수)
 * reveal: 틀렸을 때 정답을 보여 주는지
 * ───────────────────────────────────────────── */
function runOnce({ policy, seed, steps = 120, reveal = false, data = loadGameData(), params = LEARNER }) {
  const r = rng(seed);
  const learner = makeLearner(rng(seed * 7919 + 1), params);
  const courtship = {}; // id → { hits, books }
  const regulars = new Set();
  const agentState = policy.init ? policy.init(data) : null;
  let correct = 0;
  const curve = [];
  const genreOf = data.BOOK_GENRE;
  for (let t = 1; t <= steps; t++) {
    const unmet = data.REGULARS.filter((reg) => !regulars.has(reg.id));
    if (!unmet.length) break;
    const reg = policy.chooseCandidate({ unmet, courtship, agentState, data, t }, r);
    const ct = (courtship[reg.id] ||= { hits: 0, books: [] });
    const q = policy.makeQuestion({ reg, ct, agentState, data, t }, r);
    const question = { ...q, genre: reg.pref, genreOf };
    const res = learner.answer(question, t);
    const ok = res.picked === q.want;
    if (ok) {
      correct++;
      ct.hits++;
      if (!ct.books.includes(q.want)) ct.books.push(q.want);
      if (ct.hits >= data.COURT_NEED) regulars.add(reg.id);
    }
    if (policy.observe) policy.observe({ agentState, reg, q, picked: res.picked, ok, t });
    learner.learn(question, res, t, reveal);
    if (t % 10 === 0) curve.push({ t, known: knownCount(learner, data, t) });
  }
  return {
    known: knownCount(learner, data, steps),
    seen: Object.keys(learner.mem).length,
    accuracy: correct / steps,
    regulars: regulars.size,
    curve,
  };
}

/** 지금 시험을 보면 떠올릴 책 수의 기댓값 (49권 기준) */
function knownCount(learner, data, t) {
  return data.BOOKS.reduce((sum, b) => sum + learner.recallP(b.title, t), 0);
}

module.exports = { rng, pick, shuffle, LEARNER, makeLearner, randomPolicy, runOnce, knownCount, loadGameData };

if (require.main === module) {
  const data = loadGameData();
  const seeds = Array.from({ length: 30 }, (_, i) => i + 1);
  for (const reveal of [false, true]) {
    const rs = seeds.map((seed) => runOnce({ policy: randomPolicy, seed, reveal, data }));
    const avg = (k) => (rs.reduce((s, x) => s + x[k], 0) / rs.length).toFixed(2);
    console.log(`${randomPolicy.name}${reveal ? ' + 정답 보여 주기' : ''}: 기억한 책 ${avg('known')}권 / 만난 책 ${avg('seen')}권 / 정답률 ${avg('accuracy')} / 단골 ${avg('regulars')}명`);
  }
}
