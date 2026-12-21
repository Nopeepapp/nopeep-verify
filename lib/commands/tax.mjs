// tax: read the creator tax and the creator fee recipient of $NOPEEP straight from the Pons launch factory.
import { getAddress } from 'ethers';
import { sameAddress, EXPLORER } from '../rpc.mjs';

// Pons V2 launch factory on Robinhood Chain (the contract that created the token and stores its fee settings).
export const PONS_FACTORY = '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e';

const FACTORY_ABI = [
  'function getLaunchedToken(address token) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))',
  'function pendingCreatorFeeRecipient(address token) view returns (address newRecipient, uint256 effectiveAt, uint256 expiresAt)',
  'function maxCreatorTaxBps() view returns (uint256)',
];

export async function run({ site, chain, report, options }) {
  const config = await site.json('/api/config');
  const proof = await site.json('/api/proof');
  const token = options.token || config.ca || config.nopeepToken;
  if (!token) throw new Error('the site does not list a token address yet (pass --token 0x...)');
  const factoryAddress = options.factory || PONS_FACTORY;
  const listedFeeWallet = proof.wallets?.fee?.address || null;

  report.title(`Creator tax of ${getAddress(token)} (Pons factory ${factoryAddress})`);
  await chain.ensureChain();
  const factory = chain.contract(factoryAddress, FACTORY_ABI);
  const [info] = await factory.read('getLaunchedToken', [token]);
  const pending = await factory.read('pendingCreatorFeeRecipient', [token]);
  const cap = (await factory.read('maxCreatorTaxBps'))[0];

  report.line(`deployer              ${info.deployer}`);
  report.line(`curve                 ${info.curve}`);
  report.line(`creator tax on-chain  ${Number(info.creatorTaxBps)} bps (${Number(info.creatorTaxBps) / 100}%), factory cap ${cap} bps`);
  report.line(`fee recipient         ${info.creatorFeeRecipient}`);
  report.blank();
  report.fact('creatorTaxBps', Number(info.creatorTaxBps));
  report.fact('creatorFeeRecipient', info.creatorFeeRecipient);

  report.check(info.exists && sameAddress(info.token, token), 'the factory knows this token as one of its launches');
  report.check(Number(info.creatorTaxBps) === Number(config.taxBps), `on-chain creator tax = taxBps in /api/config (${config.taxBps} bps)`);
  if (listedFeeWallet) {
    report.check(sameAddress(info.creatorFeeRecipient, listedFeeWallet), `on-chain fee recipient = fee wallet listed in /api/proof`, `${EXPLORER}/address/${info.creatorFeeRecipient}`);
  } else {
    report.skip('fee recipient', '/api/proof does not list a fee wallet');
  }

  const proposed = pending.newRecipient;
  if (proposed && !/^0x0{40}$/i.test(proposed)) {
    const at = new Date(Number(pending.effectiveAt) * 1000).toISOString();
    report.fail('no fee recipient change is pending', `a change to ${proposed} is proposed, effective ${at}`);
  } else {
    report.ok('no fee recipient change is pending (the factory enforces a timelock on changes)');
  }
  report.note('Where the fee wallet sends the money after a claim is checked by `split`.');
}
