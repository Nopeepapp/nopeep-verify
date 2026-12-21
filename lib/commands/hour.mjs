// hour: rebuild one Hood Credit hour from its published file and compare it with NopeepLedger on-chain.
import { getAddress, keccak256 } from 'ethers';
import { creditLeaf, foldProof, rootFromLeaves } from '../merkle.mjs';
import { hourLabel, fmtUsdMicro, short } from '../report.mjs';
import { sameAddress, txLink } from '../rpc.mjs';

const LEDGER_ABI = [
  'function hourOf(uint64 hour) view returns (bytes32 root, uint128 poolMicro, uint32 entries, uint64 postedAt)',
  'function verify(uint64 hour, address wallet, uint128 creditMicro, bytes32[] proof) view returns (bool)',
  'event Posted(uint64 indexed hour, bytes32 root, uint128 poolMicro, uint32 entries, bytes32 uriHash)',
];

const big = (x) => BigInt(x ?? 0);

export async function run({ site, chain, report, args, options }) {
  const wanted = args[0] || 'latest';
  if (wanted !== 'latest' && !/^\d+$/.test(wanted)) throw new Error('usage: hour <unix-hour|latest>   (unix-hour = floor(unix seconds / 3600))');

  const listing = await site.json('/api/ledger?limit=48');
  let summary;
  if (wanted === 'latest') {
    summary = listing.find((h) => h.status === 'posted' && h.entries > 0);
    if (!summary) throw new Error('no posted hour with credits in the latest 48 hours');
  } else {
    summary = listing.find((h) => h.hour === Number(wanted)) || null;
  }
  const hour = summary ? summary.hour : Number(wanted);
  report.title(`Hood Credit hour ${hour} (${hourLabel(hour)})`);

  // Exact bytes of the hour file: their keccak256 is the uriHash sent with the on-chain post.
  const raw = await site.bytes(`/api/ledger/${hour}/raw`);
  if (raw.status !== 200) {
    const meta = await site.jsonWithStatus(`/api/ledger/${hour}`, { accept: [404] });
    if (meta.status === 404) throw new Error(`the site has no record of hour ${hour}`);
    report.skip('hour file', `no per-wallet file was published for this hour (status: ${meta.body?.status || summary?.status || 'unknown'})`);
    return;
  }
  const fileHash = keccak256(raw.bytes);
  const file = JSON.parse(raw.bytes.toString('utf8'));
  const config = await site.json('/api/config');
  const ledgerAddress = options.ledger || config.ledger;

  report.line(`pool ${fmtUsdMicro(file.poolMicro)}   paid ${fmtUsdMicro(file.distributedMicro)}   wallets ${file.entries.length}   file keccak256 ${short(fileHash)}`);
  report.blank();

  // --- arithmetic inside the file ---
  const everyone = [...file.entries, ...(file.zeroCredit || [])];
  const average = (readings) => readings.reduce((s, r) => s + big(r), 0n) / BigInt(readings.length);
  report.check(
    everyone.every((e) => e.readings.length === 4 && average(e.readings) === big(e.avgBalance)),
    'each wallet average = floor(sum of its 4 balance readings / 4)',
  );
  const denominator = everyone.reduce((s, e) => s + big(e.avgBalance), 0n);
  report.check(denominator === big(file.eligibleTotalAvg), 'eligible total = sum of eligible averages', `${denominator}`);
  const minimum = big(file.minTokens) * 10n ** big(file.decimals);
  report.check(everyone.every((e) => big(e.avgBalance) >= minimum), `every eligible wallet averages at least ${file.minTokens} tokens`);
  const excluded = new Set((file.excluded || []).map((x) => x.address.toLowerCase()));
  report.check(file.entries.every((e) => !excluded.has(e.wallet.toLowerCase())), `no excluded address received credit (${excluded.size} excluded)`);
  const pool = big(file.poolMicro);
  const offBy = file.entries.filter((e) => big(e.creditMicro) !== (pool * big(e.avgBalance)) / denominator);
  report.check(offBy.length === 0, 'every credit = floor(pool x average / eligible total)', offBy.map((e) => e.wallet).join(', ') || null);
  report.check(
    (file.zeroCredit || []).every((e) => (pool * big(e.avgBalance)) / denominator === 0n),
    'wallets listed with zero credit really round down to zero',
  );
  const paid = file.entries.reduce((s, e) => s + big(e.creditMicro), 0n);
  report.check(
    paid === big(file.distributedMicro) && paid + big(file.carryOutMicro) === pool && big(file.feesMicro) + big(file.carryInMicro) === pool,
    'fees + carry-in = pool = paid out + carry-out',
  );

  // --- Merkle root ---
  const leaves = file.entries.map((e) => creditLeaf(e.wallet, hour, e.creditMicro));
  const rebuilt = rootFromLeaves(leaves);
  report.check(rebuilt === String(file.root).toLowerCase(), 'Merkle root rebuilt from the entries = root in the file', rebuilt);
  const badProofs = file.entries.filter((e, i) => foldProof(leaves[i], e.proof) !== rebuilt);
  report.check(badProofs.length === 0, `every published proof folds to that root (${file.entries.length} proofs)`, badProofs.map((e) => e.wallet).join(', ') || null);
  if (summary?.uriHash) report.check(summary.uriHash.toLowerCase() === fileHash.toLowerCase(), 'keccak256(file bytes) = uriHash listed by the site');

  // --- on-chain ---
  if (!ledgerAddress) {
    report.skip('on-chain root', 'the site does not list a NopeepLedger address (pass --ledger 0x...)');
    return;
  }
  await chain.ensureChain();
  const ledger = chain.contract(ledgerAddress, LEDGER_ABI);
  const posted = await ledger.read('hourOf', [hour]);
  if (posted.postedAt === 0n) {
    report.fail(`NopeepLedger ${ledgerAddress} has no root for hour ${hour}`, `site status: ${summary?.status || 'unknown'}`);
    return;
  }
  report.fact('onChainRoot', posted.root);
  report.fact('rebuiltRoot', rebuilt);
  report.check(posted.root.toLowerCase() === rebuilt, 'root posted on-chain = rebuilt root', `chain ${posted.root}`);
  report.check(posted.poolMicro === pool && Number(posted[2]) === file.entries.length, 'on-chain pool and entry count match the file', `chain pool ${posted.poolMicro}, entries ${posted[2]}`);

  const postTx = summary?.txHash;
  if (postTx) {
    const rc = await chain.receipt(postTx);
    const events = (rc?.logs || [])
      .filter((l) => sameAddress(l.address, ledgerAddress))
      .map((l) => {
        try {
          return ledger.iface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter((e) => e?.name === 'Posted' && e.args.hour === BigInt(hour));
    report.check(events.length === 1 && events[0].args.uriHash.toLowerCase() === fileHash.toLowerCase(), 'Posted event uriHash = keccak256(file bytes)', txLink(postTx));
  } else {
    report.skip('Posted event', 'the site does not list the post transaction for this hour');
  }

  // Spot check through the contract itself: verify() must accept one published proof.
  const pick = options.wallet ? file.entries.find((e) => sameAddress(e.wallet, options.wallet)) : file.entries[0];
  if (options.wallet && !pick) report.fail(`wallet ${options.wallet} has no credit in hour ${hour}`);
  if (pick) {
    const accepted = (await ledger.read('verify', [hour, pick.wallet, pick.creditMicro, pick.proof]))[0];
    report.check(accepted === true, `NopeepLedger.verify() accepts ${getAddress(pick.wallet)} for ${fmtUsdMicro(pick.creditMicro)}`);
  }
}

