/* =========================================================
 * Bestseller 에이전트 — 책 추천 문제를 내는 출제자
 *
 * 플레이어는 지금처럼 손님 이야기를 듣고 직접 책을 고른다.
 * 에이전트는 플레이어가 무엇을 알고 무엇을 헷갈리는지 기록해 두고,
 * 단골 후보가 올 때마다 아래를 정한다.
 *   1) 어느 후보를 보낼지 (그 후보의 장르에 복습할 책이 있는지)
 *   2) 그 후보가 어떤 책 이야기를 꺼낼지 (복습 · 새 책 · 확인)
 *   3) 줄거리와 느낀 점 중 어떤 단서로 말할지
 *   4) 보기 4권에 어떤 오답을 넣을지 (헷갈렸던 책 · 최근 정답률에 맞춘 난이도)
 * 결정마다 이유를 log에 남긴다.
 *
 * 브라우저에서는 window.BookAgent, Node에서는 require('./agent.js')로 쓴다.
 * 게임 상태(S)에 직접 손대지 않는 순수 함수들이고, 상태는 인자로 받는다.
 * ========================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BookAgent = api;
})(globalThis, function () {
  'use strict';

  const VERSION = 1;
  /** 기억 단계별 다음 복습까지의 문제 수 (라이트너 상자) */
  const INTERVAL = [2, 5, 12, 25, 50];
  /** 이 단계 이상이면 '확실히 아는 책' */
  const MASTERED_BOX = 3;
  /** 복습·확인 문제가 이만큼 이어지면 새 책을 하나 끼워 넣는다 (아는 책 수를 넓히려고) */
  const NEW_EVERY = 3;
  const LOG_MAX = 60;
  const RECENT_MAX = 10;

  function createState() {
    return { v: VERSION, t: 0, books: {}, recent: [], log: [], sinceNew: 0 };
  }

  /** 저장된 값이 깨졌거나 예전 형태여도 쓸 수 있게 고친다 */
  function normalize(st) {
    if (!st || typeof st !== 'object' || Array.isArray(st)) return createState();
    const out = createState();
    out.t = Number.isFinite(st.t) ? st.t : 0;
    out.books = st.books && typeof st.books === 'object' && !Array.isArray(st.books) ? st.books : {};
    out.recent = Array.isArray(st.recent) ? st.recent.slice(-RECENT_MAX) : [];
    out.log = Array.isArray(st.log) ? st.log.slice(0, LOG_MAX) : [];
    out.sinceNew = Number.isFinite(st.sinceNew) ? st.sinceNew : 0;
    for (const [title, b] of Object.entries(out.books)) {
      if (!b || typeof b !== 'object') { delete out.books[title]; continue; }
      b.seen ||= 0; b.ok ||= 0; b.wrong ||= 0; b.box ||= 0;
      b.last ||= 0; b.due ||= 0;
      if (!Array.isArray(b.okClues)) b.okClues = [];
      if (!b.confused || typeof b.confused !== 'object') b.confused = {};
    }
    return out;
  }

  const rec = (st, title) => st.books[title];
  const nameOf = (title) => `「${title}」`;
  const topConfused = (b) => Object.entries(b.confused || {}).sort((x, y) => y[1] - x[1]).map(([t]) => t);

  /** 이 책을 지금 낼 이유가 얼마나 큰가 → { score, kind, why } */
  function priority(st, title, t) {
    const b = rec(st, title);
    if (!b) {
      if (st.sinceNew >= NEW_EVERY) return { score: 250, kind: 'new', why: `복습이 ${st.sinceNew}번 이어져 새 책 소개` };
      return { score: 50, kind: 'new', why: '아직 한 번도 안 나온 새 책' };
    }
    if (b.due <= t) {
      const late = t - b.due;
      if (b.box === 0) {
        const mix = topConfused(b)[0];
        return {
          score: 100 + late + 20, kind: 'review',
          why: `복습 차례: 문제 ${t - b.last}개 전에 틀림${mix ? ` (헷갈린 책: ${nameOf(mix)})` : ''}`,
        };
      }
      return { score: 100 + late - b.box * 5, kind: 'check', why: `확인 차례: 맞힌 지 문제 ${t - b.last}개 지남 (기억 ${b.box}단계)` };
    }
    return { score: 10 - Math.min(9, b.due - t) + (b.box >= MASTERED_BOX ? -5 : 0), kind: 'wait', why: `복습까지 문제 ${b.due - t}개 남음 (기억 ${b.box}단계)` };
  }

  /** 이 후보가 꺼낼 수 있는 책: 같은 장르에서 아직 이 후보에게 맞히지 않은 책 */
  function booksFor(reg, ct, data) {
    const pool = data.BOOKS_BY_GENRE[reg.pref];
    const done = (ct && Array.isArray(ct.books)) ? ct.books : [];
    const left = pool.filter((t) => !done.includes(t));
    return left.length ? left : pool;
  }

  function bestBook(st, reg, ct, data, t, r) {
    let best = null;
    for (const title of booksFor(reg, ct, data)) {
      const p = priority(st, title, t);
      const score = p.score + r() * 0.5; // 같은 점수면 무작위
      if (!best || score > best.score) best = { title, ...p, score };
    }
    return best;
  }

  function pushLog(st, entry) {
    st.log.unshift(entry);
    if (st.log.length > LOG_MAX) st.log.length = LOG_MAX;
  }

  /** 1) 어느 단골 후보를 보낼지 */
  function chooseCandidate({ unmet, courtship, agentState: st, data, t }, r = Math.random) {
    const now = t ?? st.t + 1;
    let best = null;
    for (const reg of unmet) {
      const b = bestBook(st, reg, courtship[reg.id], data, now, r);
      // 같은 책을 낼 수 있으면 단골에 가까운 후보를 먼저 (단골 등록이 늦어지지 않게)
      const hits = (courtship[reg.id] && courtship[reg.id].hits) || 0;
      const score = b.score + hits * 0.4;
      if (!best || score > best.score) best = { reg, b, score };
    }
    if (!best) return null;
    pushLog(st, {
      t: now, type: 'candidate', who: best.reg.name,
      text: `${best.reg.name}님(${best.reg.pref})을 보냄 — ${nameOf(best.b.title)} ${best.b.why}`,
    });
    return best.reg;
  }

  function recentAccuracy(st) {
    if (st.recent.length < 3) return null;
    return st.recent.filter(Boolean).length / st.recent.length;
  }

  /** 2)~4) 문제 만들기 → { want, clue, options, kind, why } */
  function makeQuestion({ reg, ct, agentState: st, data, t }, r = Math.random) {
    const now = t ?? st.t + 1;
    const pick = bestBook(st, reg, ct, data, now, r);
    const want = pick.title;
    const b = rec(st, want);
    const reasons = [pick.why];

    // 3) 단서
    let clue = 'plot';
    if (!b) reasons.push('처음이라 줄거리로');
    else if (b.okClues.includes('plot') && !b.okClues.includes('feel')) { clue = 'feel'; reasons.push('줄거리로는 맞혔으니 느낀 점으로 확인'); }
    else if (b.okClues.includes('feel') && !b.okClues.includes('plot')) { clue = 'plot'; reasons.push('느낀 점으로는 맞혔으니 줄거리로 확인'); }
    else if (b.lastClue) { clue = b.lastClue === 'plot' ? 'feel' : 'plot'; reasons.push('지난번과 다른 단서로'); }

    // 4) 오답 보기
    const sameGenre = data.BOOKS_BY_GENRE[reg.pref].filter((x) => x !== want);
    const wrongs = [];
    const add = (x) => { if (x && x !== want && !wrongs.includes(x) && wrongs.length < 3) wrongs.push(x); };
    // 헷갈렸던 책 (이 책을 다른 책으로 착각했거나, 다른 책 자리에 이 책을 골랐던 경우)
    const mixed = new Set(b ? topConfused(b) : []);
    for (const [title, other] of Object.entries(st.books)) if (other.confused && other.confused[want]) mixed.add(title);
    const mixedList = [...mixed].slice(0, 2);
    mixedList.forEach(add);
    if (mixedList.length) reasons.push(`보기에 헷갈렸던 책 ${mixedList.map(nameOf).join('·')} 넣음`);
    // 최근 정답률로 같은 장르 오답 수를 정한다 (목표 60~80%)
    const acc = recentAccuracy(st);
    let nSame = 1;
    if (acc !== null && acc >= 0.8) nSame = 2;
    else if (acc !== null && acc < 0.6) nSame = 0;
    const sameIn = wrongs.filter((x) => data.BOOK_GENRE[x] === reg.pref).length;
    for (const x of shuffleWith(sameGenre, r)) { if (wrongs.filter((y) => data.BOOK_GENRE[y] === reg.pref).length >= Math.max(nSame, sameIn)) break; add(x); }
    if (acc !== null) reasons.push(`최근 정답률 ${Math.round(acc * 100)}% → 같은 장르 오답 ${nSame}권`);
    // 나머지는 다른 장르에서, 이미 만난 책을 먼저 (헷갈리기 쉬운 비교)
    const others = data.BOOKS.filter((x) => x.genre !== reg.pref).map((x) => x.title);
    const seenOthers = shuffleWith(others.filter((x) => st.books[x]), r);
    const freshOthers = shuffleWith(others.filter((x) => !st.books[x]), r);
    for (const x of [...seenOthers, ...freshOthers]) add(x);

    const options = shuffleWith([want, ...wrongs], r);
    const why = reasons.join(' · ');
    st.sinceNew = pick.kind === 'new' ? 0 : st.sinceNew + 1;
    pushLog(st, { t: now, type: 'question', who: reg.name, want, clue, kind: pick.kind, text: `${reg.name}님 → ${nameOf(want)} (${clue === 'plot' ? '줄거리' : '느낀 점'}) · ${why}` });
    return { want, clue, options, kind: pick.kind, why };
  }

  /** 플레이어의 답을 기록한다 */
  function observe({ agentState: st, q, picked, ok, t, who }) {
    const now = t ?? st.t + 1;
    st.t = Math.max(st.t, now);
    const b = (st.books[q.want] ||= { seen: 0, ok: 0, wrong: 0, box: 0, last: now, due: now, okClues: [], confused: {} });
    b.seen += 1;
    b.last = now;
    b.lastClue = q.clue;
    if (ok) {
      b.ok += 1;
      if (!b.okClues.includes(q.clue)) b.okClues.push(q.clue);
      b.due = now + INTERVAL[Math.min(b.box, INTERVAL.length - 1)];
      b.box = Math.min(b.box + 1, INTERVAL.length - 1);
    } else {
      b.wrong += 1;
      b.box = 0;
      b.due = now + INTERVAL[0];
      b.confused[picked] = (b.confused[picked] || 0) + 1;
    }
    st.recent.push(Boolean(ok));
    if (st.recent.length > RECENT_MAX) st.recent.shift();
    pushLog(st, {
      t: now, type: 'result', ok: Boolean(ok), who: who || '',
      text: ok
        ? `${nameOf(q.want)} 맞힘 → 기억 ${b.box}단계, 문제 ${b.due - now}개 뒤 다시 확인`
        : `${nameOf(q.want)} 대신 ${nameOf(picked)} 고름 → 문제 ${b.due - now}개 뒤 다시 냄`,
    });
  }

  /** 오답 노트: 아직 기억이 약한 틀린 책과 헷갈린 짝 */
  function reviewList(st) {
    return Object.entries(st.books)
      .filter(([, b]) => b.wrong > 0 && b.box < 2)
      .sort((x, y) => y[1].last - x[1].last)
      .map(([title, b]) => ({ title, mixedWith: topConfused(b)[0] || null, wrong: b.wrong, due: b.due }));
  }

  /** 요약: 만난 책 · 확실히 아는 책 · 복습할 책 */
  function summary(st, totalBooks) {
    const all = Object.values(st.books);
    return {
      met: all.length,
      mastered: all.filter((b) => b.box >= MASTERED_BOX).length,
      toReview: all.filter((b) => b.box === 0 && b.wrong > 0).length,
      total: totalBooks,
      accuracy: recentAccuracy(st),
    };
  }

  function shuffleWith(arr, r) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /** 시뮬레이터용 출제 방식 */
  const policy = {
    name: 'Bestseller 에이전트',
    init: () => createState(),
    chooseCandidate: (ctx, r) => chooseCandidate(ctx, r),
    makeQuestion: (ctx, r) => makeQuestion(ctx, r),
    observe: ({ agentState, reg, q, picked, ok, t }) => observe({ agentState, q, picked, ok, t, who: reg.name }),
  };

  return { VERSION, INTERVAL, MASTERED_BOX, NEW_EVERY, createState, normalize, priority, chooseCandidate, makeQuestion, observe, reviewList, summary, policy };
});
