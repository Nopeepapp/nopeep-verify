#!/usr/bin/env node
// nopeep-verify: check what the NOPEEP gateway publishes against OpenRouter and Robinhood Chain.
// Read-only: no keys, no wallet, no transactions.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteClient } from './lib/net.mjs';
import { openChain } from './lib/rpc.mjs';
import { startReport } from './lib/report.mjs';

const COMMANDS = {
  prices: ['prices', 'model rates vs OpenRouter list prices'],
  hour: ['hour <unix-hour|latest>', 'rebuild one Hood Credit Merkle root and compare it with NopeepLedger'],
  split: ['split [YYYY-MM]', 'fee claims of a month vs the 20 / 10 / 70 split, transfers checked on-chain'],
  tax: ['tax', 'creator tax and fee recipient read from the Pons factory'],
  burns: ['burns', 'buyback & burn transactions confirmed on-chain'],
  receipt: ['receipt <generation-id>', 'billed cost of one answer vs the cost OpenRouter recorded'],
  web: ['web [--limit N]', 'build manifest hash, and served front-end files vs their listed hashes'],
};

const FLAGS_WITH_VALUE = new Set(['site', 'rpc', 'limit', 'ledger', 'wallet', 'token', 'factory']);

function parse(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const [key, inline] = arg.slice(2).split('=', 2);
    if (FLAGS_WITH_VALUE.has(key)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${key} needs a value`);
      options[key] = value;
    } else options[key] = true;
  }
  return { command: positional[0], args: positional.slice(1), options };
}

function usage() {
  const width = Math.max(...Object.values(COMMANDS).map(([u]) => u.length));
  const lines = Object.values(COMMANDS).map(([u, d]) => `  ${u.padEnd(width)}  ${d}`);
  return [
    'usage: node verify.mjs <command> [args] [--site https://nopeep.app] [--rpc <url>] [--json]',
    '',
    ...lines,
    '',
    'other options: --ledger 0x...  --wallet 0x... (hour)  --token 0x...  --factory 0x... (tax)  --offline (split)',
    'exit code: 0 = everything checked matches, 1 = a mismatch, 2 = bad input or network error, 3 = nothing could be checked',
  ].join('\n');
}

async function main() {
  let parsed;
  try {
    parsed = parse(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const { command, args, options } = parsed;
  if (!command || options.help || command === 'help') {
    console.log(usage());
    return options.help || command === 'help' ? 0 : 2;
  }
  if (!COMMANDS[command]) {
    console.error(`unknown command "${command}"\n\n${usage()}`);
    return 2;
  }

  const site = siteClient(options.site || 'https://nopeep.app');
  const chain = openChain(options.rpc);
  const report = startReport(command, { json: !!options.json });
  const root = dirname(fileURLToPath(import.meta.url));
  try {
    const mod = await import(`./lib/commands/${command}.mjs`);
    await mod.run({ site, chain, report, args, options, root });
  } catch (err) {
    if (options.json) console.log(JSON.stringify({ command, error: err.message }, null, 2));
    else console.error(`\nerror: ${err.message}`);
    return 2;
  }
  return report.finish();
}

process.exitCode = await main();
