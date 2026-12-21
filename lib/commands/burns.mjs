// burns: confirm every buyback and burn the site lists against Robinhood Chain.
import { Interface, ZeroAddress, getAddress } from 'ethers';
import { fmtEth, fmtTokens, short } from '../report.mjs';
import { sameAddress, txLink } from '../rpc.mjs';

const TOKEN_ABI = [
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'function totalSupply() view returns (uint256)',
  'function decimals() view returns (uint8)',
];
const tokenEvents = new Interface(TOKEN_ABI);
const TRANSFER_TOPIC = tokenEvents.getEvent('Transfer').topicHash;
const big = (x) => BigInt(x ?? 0);

export async function run({ site, chain, report }) {
  const data = await site.json('/api/burns');
  if (!data.token) throw new Error('the site does not list a token address yet');
  const token = getAddress(data.token);
  const buyer = data.wallet?.address ? getAddress(data.wallet.address) : null;
  const done = (data.list || []).filter((b) => b.status === 'done');

  report.title(`Buyback & burn of ${token}: ${done.length} completed runs listed`);
  report.line(`buyback wallet ${buyer || '(not listed)'}   method ${data.method || '(not stated)'}`);
  report.blank();
  if (!done.length) {
    report.skip('burns', 'the site lists no completed buyback yet');
    return;
  }
  if ((data.totals?.count ?? 0) > done.length) {
    report.skip('older runs', `the site lists the latest ${done.length} of ${data.totals.count} runs; older ones are not checked`);
  }

  // Listed totals against the listed rows.
  report.check(
    total(done, 'tokensBurnedRaw') === big(data.totals.tokensBurnedRaw) && total(done, 'ethSpentWei') === big(data.totals.ethSpentWei),
    'listed totals = sum of the listed runs',
    `${fmtTokens(data.totals.tokensBurnedRaw)} tokens for ${fmtEth(data.totals.ethSpentWei)}`,
  );

  await chain.ensureChain();
  const erc20 = chain.contract(token, TOKEN_ABI);
  const problems = [];
  const supplyProblems = [];
  let confirmedBurns = 0;
  let confirmedBuys = 0;
  let supplyChecked = 0;
  let supplyUnavailable = null;
  let burnedOnChain = 0n;

  for (const entry of done) {
    // 1. the burn transaction: a Transfer of exactly the listed amount from the buyback wallet to the zero address
    const rc = entry.burnTx ? await chain.receipt(entry.burnTx) : null;
    if (!rc || rc.status !== '0x1') {
      problems.push(`run ${entry.id}: burn tx ${entry.burnTx ? txLink(entry.burnTx) : '(missing)'} ${rc ? 'reverted' : 'not found'}`);
      continue;
    }
    const burned = rc.logs
      .filter((l) => sameAddress(l.address, token) && l.topics[0] === TRANSFER_TOPIC)
      .map((l) => tokenEvents.parseLog(l))
      .filter((e) => e.args.to === ZeroAddress && (!buyer || sameAddress(e.args.from, buyer)))
      .reduce((s, e) => s + e.args.value, 0n);
    if (burned !== big(entry.tokensBurnedRaw)) {
      problems.push(`run ${entry.id}: ${txLink(entry.burnTx)} burned ${burned}, listed ${entry.tokensBurnedRaw}`);
      continue;
    }
    confirmedBurns++;
    burnedOnChain += burned;

    // 2. total supply right before and right after the burn block (needs a node that keeps old state)
    if (!supplyUnavailable) {
      const at = Number(BigInt(rc.blockNumber));
      try {
        const before = (await erc20.read('totalSupply', [], at - 1))[0];
        const after = (await erc20.read('totalSupply', [], at))[0];
        if (before - after >= burned) supplyChecked++;
        else supplyProblems.push(`run ${entry.id}: supply went from ${before} to ${after} at block ${at}`);
      } catch (err) {
        supplyUnavailable = err.message;
      }
    }

    // 3. the buy transaction: sent by the buyback wallet and successful
    if (entry.buyTx) {
      const [buyRc, buyTx] = [await chain.receipt(entry.buyTx), await chain.tx(entry.buyTx)];
      if (!buyRc || buyRc.status !== '0x1') problems.push(`run ${entry.id}: buy tx ${txLink(entry.buyTx)} failed or not found`);
      else if (buyer && !sameAddress(buyTx.from, buyer)) problems.push(`run ${entry.id}: buy tx ${short(entry.buyTx)} sent by ${buyTx.from}`);
      else if (big(buyTx.value) !== big(entry.ethSpentWei)) problems.push(`run ${entry.id}: buy tx ${short(entry.buyTx)} carried ${fmtEth(buyTx.value)}, listed ${fmtEth(entry.ethSpentWei)}`);
      else confirmedBuys++;
    }
  }

  report.check(
    problems.length === 0,
    `${confirmedBurns} of ${done.length} burns confirmed on-chain (Transfer of the listed amount to the zero address); ${confirmedBuys} buys sent by the buyback wallet with the listed ETH`,
    problems.slice(0, 10).join('\n') || null,
  );
  report.fact('tokensBurnedOnChain', burnedOnChain.toString());

  if (supplyUnavailable) {
    report.skip('total supply before/after each burn', `the RPC node refused a historical read (${supplyUnavailable}); try --rpc <archive node>`);
  } else {
    report.check(supplyProblems.length === 0, `total supply dropped by at least the burned amount in ${supplyChecked} burn blocks`, supplyProblems.join('\n') || null);
  }
  const supplyNow = (await erc20.read('totalSupply'))[0];
  const decimals = Number((await erc20.read('decimals'))[0]);
  report.note(`total supply now ${fmtTokens(supplyNow, decimals)} tokens; burned in the listed runs ${fmtTokens(burnedOnChain, decimals)}`);
}

function total(rows, field) {
  return rows.reduce((s, r) => s + big(r[field]), 0n);
}
