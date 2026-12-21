// Hood Credit Merkle tree, rebuilt from the published rules:
//   leaf  = keccak256(abi.encode(address wallet, uint64 hour, uint128 creditMicro))   (three 32-byte words)
//   node  = keccak256(smaller ++ larger)                                               (sorted pair)
//   leaves are ordered by their hash value before the tree is built;
//   a node left without a partner at the end of a level moves up unchanged;
//   one leaf: root = that leaf; no leaves: root = 32 zero bytes.
// NopeepLedger.verify() folds a proof with the same sorted-pair rule, so a proof built here
// is accepted on-chain exactly when it reaches the posted root.
import { AbiCoder, ZeroHash, concat, getAddress, keccak256 } from 'ethers';

const abi = AbiCoder.defaultAbiCoder();

export function creditLeaf(wallet, hour, creditMicro) {
  const encoded = abi.encode(['address', 'uint64', 'uint128'], [getAddress(wallet), BigInt(hour), BigInt(creditMicro)]);
  return keccak256(encoded).toLowerCase();
}

// Lowercase hex strings of equal length compare in the same order as the numbers they encode.
export function joinPair(x, y) {
  const a = x.toLowerCase();
  const b = y.toLowerCase();
  return (a < b ? keccak256(concat([a, b])) : keccak256(concat([b, a]))).toLowerCase();
}

function climb(level) {
  const above = [];
  for (let i = 0; i < level.length; i += 2) above.push(i + 1 < level.length ? joinPair(level[i], level[i + 1]) : level[i]);
  return above;
}

export function rootFromLeaves(leafHashes) {
  if (!leafHashes.length) return ZeroHash;
  let level = leafHashes.map((h) => h.toLowerCase()).sort();
  while (level.length > 1) level = climb(level);
  return level[0];
}

// Rebuild the root of one hour from its entries [{ wallet, creditMicro }].
export function hourRoot(hour, entries) {
  return rootFromLeaves(entries.map((e) => creditLeaf(e.wallet, hour, e.creditMicro)));
}

// Sibling path for one leaf, using the same layout as rootFromLeaves.
export function pathFor(leafHashes, target) {
  let level = leafHashes.map((h) => h.toLowerCase()).sort();
  let pos = level.indexOf(target.toLowerCase());
  if (pos < 0) throw new Error('leaf is not in this tree');
  const path = [];
  while (level.length > 1) {
    const partner = pos % 2 === 0 ? pos + 1 : pos - 1;
    if (partner < level.length) path.push(level[partner]);
    level = climb(level);
    pos = Math.floor(pos / 2);
  }
  return path;
}

// Fold a proof onto a leaf; equal to the root means the proof is valid.
export function foldProof(leaf, proof) {
  return (proof || []).reduce((acc, sibling) => joinPair(acc, sibling), leaf.toLowerCase());
}
