// 게임 index.html 안의 데이터(책·단골·대사)를 그대로 읽어 온다.
// 시뮬레이터가 게임과 다른 데이터를 쓰지 않게 하려는 것.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadGameData() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\bboot\(\);\s*$/, '');
  const element = { getContext: () => null, addEventListener() {} };
  const context = vm.createContext({
    document: { querySelector: () => element, addEventListener() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    console: { warn() {} },
    setInterval() {}, setTimeout() {},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'agent.js'), 'utf8'), context);
  vm.runInContext(code, context);
  return vm.runInContext('({ GENRES, BOOKS, BOOKS_BY_GENRE, BOOK_GENRE, BOOK_TALK, REGULARS, COURT_NEED })', context);
}

/** agent.js를 불러온다 (브라우저용 파일이라 vm으로 실행) */
function loadAgent() {
  const code = fs.readFileSync(path.join(__dirname, '..', 'agent.js'), 'utf8');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(code, sandbox);
  return sandbox.module.exports;
}

module.exports = { loadGameData, loadAgent };
