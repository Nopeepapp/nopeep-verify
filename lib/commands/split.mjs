// split: re-add every creator fee claim of one month and check the three shares against the configured bps,
// then confirm each listed transfer on-chain (recipient, amount, success).
import { Interface, getAddress } from 'ethers';
import { fmtEth, hourLabel } from '../report.mjs';
import { sameAddress, txLink } from '../rpc.mjs';

const big = (x) => BigInt(x ?? 0);
const total = (rows, pick) => rows.reduce((s, r) => s + big(pick(r)), 0n);
const pct = (bps) => `${Number(bps) / 100}%`;

// Pons FeeEscrow pays creator fees out with this event; the claim transaction must emit it for the fee wallet.
const PONS_FEE_ESCROW = '0xd3AFEB2a57f70eF218Aa82451c51B2fb0416Ac9e';
const escrowEvents = new Interface(['event Claimed(address indexed recipient, uint256 amount)']);

export async function run({ site, chain, report, args, options }) {
  const month = args[0] || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('usage: split [YYYY-MM]');

  const config = await site.json('/api/config');
  const proof = await site.json('/api/proof');
  const feeWallet = proof.wallets?.fee?.address || null;
  const fees = await site.json('/api/fees');
  const monthly = await site.jsonWithStatus(`/api/report/${month}`, { accept: [404] });
  if (monthly.status === 404) throw new Error(`the site has no fee report for ${month}`);
  const rep = monthly.body;
  const claims = rep.claims || [];

  const want = { holders: Number(config.holderShareBps), buyback: Number(config.burnShareBps), development: Number(config.devShareBps) };
  report.title(`Fee split ${month}: ${claims.length} claims`);
  report.line(`configured: holders ${pct(want.holders)} / buyback & burn ${pct(want.buyback)} / development ${pct(want.development)}`);
  report.blank();

  report.check(want.holders + want.buyback + want.development === 10_000, 'configured shares add up to 100%');
  report.check(
    Number(fees.holderShareBps) === want.holders && Number(fees.buybackShareBps) === want.buyback && Number(fees.devShareBps) === want.development,
    '/api/fees reports the same shares as /api/config',
  );
  if (!claims.length) {
    report.skip('claims', `no fee claims were recorded in ${month}`);
    return;
  }

  // Field names in the report: holderWei, buybackWei, ownerWei (the development share).
  const sent = (c) => big(c.holderWei) + big(c.buybackWei) + big(c.ownerWei);
  const wrongBps = claims.filter((c) => c.shareBps.holder !== want.holders || c.shareBps.buyback !== want.buyback || c.shareBps.owner !== want.development);
  report.check(wrongBps.length === 0, `every claim used the configured shares`, wrongBps.map((c) => hourLabel(c.hour)).join(', ') || null);

  // Development and buyback are rounded down; holders receive the remainder, so rounding dust goes to holders.
  const wrongMath = claims.filter((c) => {
    const s = sent(c);
    return (
      big(c.ownerWei) !== (s * big(c.shareBps.owner)) / 10_000n ||
      big(c.buybackWei) !== (s * big(c.shareBps.buyback)) / 10_000n ||
      big(c.holderWei) !== s - big(c.ownerWei) - big(c.buybackWei)
    );
  });
  report.check(wrongMath.length === 0, 'every claim: development = floor(sent x bps), buyback & burn = floor(sent x bps), holders = the rest', wrongMath.map((c) => hourLabel(c.hour)).join(', ') || null);

  const badGas = claims.filter((c) => big(c.gasKeptWei) < 0n || sent(c) + big(c.gasKeptWei) !== big(c.claimedWei));
  report.check(badGas.length === 0, 'every claim: holders + buyback + development + gas kept = amount claimed (gas kept >= 0)', badGas.map((c) => hourLabel(c.hour)).join(', ') || null);

  const kinds = { to_treasury: 'holderWei', to_buyback: 'buybackWei', to_owner: 'ownerWei' };
  const wallets = { to_treasury: config.treasury, to_buyback: rep.buybackWallet, to_owner: config.owner };
  const listedSum = (c, kind) => c.txs.filter((t) => t.kind === kind).reduce((s, t) => s + big(t.wei), 0n);
  const badTransfers = claims.filter((c) => Object.entries(kinds).some(([kind, field]) => listedSum(c, kind) !== big(c[field])));
  report.check(badTransfers.length === 0, 'every claim lists transfers that carry exactly its three shares', badTransfers.map((c) => hourLabel(c.hour)).join(', ') || null);
  const strayRecipients = claims.flatMap((c) => c.txs).filter((t) => kinds[t.kind] && !sameAddress(t.to, wallets[t.kind]));
  report.check(strayRecipients.length === 0, 'every transfer goes to the published wallet for its share', strayRecipients.map((t) => t.txHash).join('\n') || null);

  // Totals: month sums, and all-time totals from /api/fees when this month is the only month on record.
  const sums = {
    claimed: total(claims, (c) => c.claimedWei),
    holders: total(claims, (c) => c.holderWei),
    buyback: total(claims, (c) => c.buybackWei),
    development: total(claims, (c) => c.ownerWei),
  };
  const t = rep.totals;
  report.check(
    sums.claimed === big(t.claimedWei) && sums.holders === big(t.holderWei) && sums.buyback === big(t.buybackWei) && sums.development === big(t.ownerWei),
    'month totals = sum of the listed claims',
  );
  const sentAll = sums.holders + sums.buyback + sums.development;
  if (sentAll > 0n) {
    const share = (x) => `${((Number(x) / Number(sentAll)) * 100).toFixed(4)}%`;
    report.note(`sent ${fmtEth(sentAll)}: holders ${share(sums.holders)}, buyback & burn ${share(sums.buyback)}, development ${share(sums.development)}`);
  }
  const index = await site.json('/api/report').catch(() => null);
  if (index?.months?.length === 1 && index.months[0] === month) {
    const c = fees.claimed;
    report.check(
      Number(c.count) === claims.length && big(c.wei) === sums.claimed && big(c.holdersWei) === sums.holders && big(c.buybackWei) === sums.buyback && big(c.devWei) === sums.development,
      'all-time totals in /api/fees = this month (the only month on record)',
    );
  } else {
    report.skip('all-time totals in /api/fees', 'several months are on record; run split for each month to cover them all');
  }

  // --- on-chain ---
  if (options.offline) {
    report.skip('on-chain transfers', '--offline was given');
    return;
  }
  await chain.ensureChain();
  const txList = claims.flatMap((c) => c.txs.map((tx) => ({ ...tx, hour: c.hour })));
  report.line(`\nreading ${txList.length} transactions from Robinhood Chain (${chain.endpoint}) ...`);
  const claimedOf = new Map(claims.map((c) => [c.txs.find((t) => t.kind === 'claim')?.txHash, big(c.claimedWei)]));
  const problems = [];
  const claimNotes = [];
  let transfers = 0;
  let claimsMatched = 0;
  let others = 0;
  for (const item of txList) {
    try {
      const rc = await chain.receipt(item.txHash);
      if (!rc || rc.status !== '0x1') {
        problems.push(`${item.kind} ${txLink(item.txHash)}: ${rc ? 'reverted' : 'not found'}`);
        continue;
      }
      if (kinds[item.kind]) {
        const tx = await chain.tx(item.txHash);
        if (!sameAddress(tx.to, item.to)) problems.push(`${item.kind} ${txLink(item.txHash)}: sent to ${tx.to}, listed ${item.to}`);
        else if (big(tx.value) !== big(item.wei)) problems.push(`${item.kind} ${txLink(item.txHash)}: value ${big(tx.value)}, listed ${item.wei}`);
        else transfers++;
      } else if (item.kind === 'claim') {
        // Amount paid out of the escrow to the fee wallet in this transaction.
        const paidOut = rc.logs
          .filter((l) => sameAddress(l.address, PONS_FEE_ESCROW) && l.topics[0] === escrowEvents.getEvent('Claimed').topicHash)
          .map((l) => escrowEvents.parseLog(l))
          .filter((e) => !feeWallet || sameAddress(e.args.recipient, feeWallet))
          .reduce((s, e) => s + e.args.amount, 0n);
        const listed = claimedOf.get(item.txHash);
        if (paidOut === listed) claimsMatched++;
        else claimNotes.push(`${txLink(item.txHash)}: escrow paid ${fmtEth(paidOut)}, report lists ${fmtEth(listed ?? 0n)}`);
      } else others++;
    } catch (err) {
      problems.push(`${item.kind} ${item.txHash}: ${err.message}`);
    }
  }
  report.check(
    problems.length === 0,
    `on-chain: ${transfers} share transfers have the listed recipient and amount; ${others} other listed transactions succeeded`,
    problems.slice(0, 10).join('\n') || null,
  );
  const claimCount = txList.filter((t) => t.kind === 'claim').length;
  report.check(
    claimNotes.length === 0,
    `on-chain: ${claimsMatched} of ${claimCount} claim transactions paid the fee wallet${feeWallet ? ` (${getAddress(feeWallet)})` : ''} exactly the listed amount (FeeEscrow Claimed event)`,
    claimNotes.slice(0, 10).join('\n') || null,
  );
}
