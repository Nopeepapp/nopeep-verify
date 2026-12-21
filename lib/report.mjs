// Collects check results and prints them, either as readable lines or as one JSON document (--json).
// Each result is one of: ok, FAIL, skip (could not be checked, with the reason) or a plain note.

export function startReport(command, { json = false } = {}) {
  const items = [];
  const facts = {};
  const print = (line) => {
    if (!json) console.log(line);
  };

  const add = (state, label, detail) => {
    items.push({ state, label, ...(detail ? { detail: String(detail) } : {}) });
    const tag = { ok: '[ok]  ', fail: '[FAIL]', skip: '[skip]' }[state];
    print(`${tag} ${label}${detail ? `\n         ${String(detail).split('\n').join('\n         ')}` : ''}`);
  };

  return {
    title(text) {
      print(text);
      print('-'.repeat(Math.min(78, text.length)));
    },
    note(text) {
      items.push({ state: 'note', label: text });
      print(`       ${text}`);
    },
    blank: () => print(''),
    line: (text) => print(text),
    fact(key, value) {
      facts[key] = value;
    },
    ok: (label, detail) => add('ok', label, detail),
    fail: (label, detail) => add('fail', label, detail),
    skip: (label, reason) => add('skip', label, reason),
    // Record a pass or a failure depending on `passed`.
    check(passed, label, detail) {
      add(passed ? 'ok' : 'fail', label, detail);
      return passed;
    },
    finish() {
      const count = (s) => items.filter((i) => i.state === s).length;
      const summary = { passed: count('ok'), failed: count('fail'), notVerifiable: count('skip') };
      if (json) {
        console.log(JSON.stringify({ command, ...summary, facts, results: items }, null, 2));
      } else {
        print('');
        print(
          `${summary.passed} passed, ${summary.failed} failed, ${summary.notVerifiable} could not be checked` +
            (summary.failed ? '  ->  MISMATCH' : summary.passed ? '  ->  MATCH' : '  ->  NOT VERIFIED'),
        );
      }
      if (summary.failed) return 1;
      return summary.passed ? 0 : 3; // 3: nothing could be checked
    },
  };
}

// Formatting helpers used across commands.
export const fmtUsdMicro = (micro) => `$${(Number(micro) / 1e6).toFixed(6)}`;
export function fmtEth(wei) {
  const v = BigInt(wei);
  const sign = v < 0n ? '-' : '';
  const a = v < 0n ? -v : v;
  const frac = (a % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return `${sign}${a / 10n ** 18n}${frac ? '.' + frac : ''} ETH`;
}
export function fmtTokens(raw, decimals = 18) {
  const v = BigInt(raw);
  const whole = v / 10n ** BigInt(decimals);
  const frac = (v % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').slice(0, 4);
  return `${whole.toLocaleString('en-US')}.${frac}`;
}
export const hourLabel = (hour) => `${new Date(Number(hour) * 3_600_000).toISOString().slice(0, 13)}:00 UTC`;
export const short = (hash) => (hash ? `${hash.slice(0, 10)}...${hash.slice(-6)}` : '(none)');
