// Minimal JSON-RPC client for Robinhood Chain. Talks to the node directly with fetch,
// moves to the next endpoint when one fails, and uses ethers only to encode and decode ABI data.
import { Interface, getAddress } from 'ethers';
import { request } from './net.mjs';

export const CHAIN_ID = 4663;
export const DEFAULT_RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'];
// Public nodes that also answer reads at old blocks (used only when a historical read is refused).
export const ARCHIVE_RPCS = ['https://robinhood.api.pocket.network', 'https://robinhood.drpc.org'];
export const EXPLORER = 'https://robinhoodchain.blockscout.com';

export class RpcError extends Error {}

export function openChain(preferred) {
  const endpoints = preferred ? [preferred] : [...DEFAULT_RPCS];
  let active = 0;
  let nextId = 1;
  let checkedChain = false;

  // One call against one specific endpoint. A JSON-RPC error from the node is an RpcError;
  // transport problems (timeouts, HTTP 429/5xx) are plain errors so the caller can try another endpoint.
  async function sendTo(url, method, params) {
    const res = await request(url, {
      method: 'POST',
      gapMs: 60,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    });
    if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
    const reply = await res.json();
    if (reply.error) throw new RpcError(`${method}: ${reply.error.message || JSON.stringify(reply.error)}`);
    return reply.result;
  }

  async function send(method, params = []) {
    let lastProblem;
    for (let tries = 0; tries < endpoints.length; tries++) {
      try {
        return await sendTo(endpoints[active], method, params);
      } catch (err) {
        // A refusal by the node itself (for example an old block on a non-archive node) is final for this call.
        if (err instanceof RpcError) throw err;
        lastProblem = err;
        active = (active + 1) % endpoints.length;
      }
    }
    throw new Error(`no RPC endpoint answered ${method} (${lastProblem?.message || 'unknown error'})`);
  }

  // Historical read: the chosen endpoint first, then the archive list (skipped when --rpc was given).
  async function sendAtBlock(method, params) {
    try {
      return await send(method, params);
    } catch (err) {
      if (!(err instanceof RpcError) || preferred) throw err;
      let last = err;
      for (const url of ARCHIVE_RPCS) {
        try {
          return await sendTo(url, method, params);
        } catch (again) {
          last = again;
        }
      }
      throw last;
    }
  }

  async function ensureChain() {
    if (checkedChain) return;
    const id = parseInt(await send('eth_chainId'), 16);
    if (id !== CHAIN_ID) throw new Error(`RPC is on chain ${id}, expected ${CHAIN_ID} (Robinhood Chain)`);
    checkedChain = true;
  }

  const tag = (block) => (block === undefined || block === 'latest' ? 'latest' : '0x' + BigInt(block).toString(16));

  return {
    get endpoint() {
      return endpoints[active];
    },
    send,
    ensureChain,
    blockNumber: async () => Number(BigInt(await send('eth_blockNumber'))),
    code: (address, block) => send('eth_getCode', [address, tag(block)]),
    tx: (hash) => send('eth_getTransactionByHash', [hash]),
    receipt: (hash) => send('eth_getTransactionReceipt', [hash]),
    // Read-only contract call: contract(address, ['function name(...) view returns (...)']).
    contract(address, fragments) {
      const iface = new Interface(fragments);
      const target = getAddress(address);
      return {
        iface,
        async read(name, args = [], block) {
          const data = iface.encodeFunctionData(name, args);
          const call = [{ to: target, data }, tag(block)];
          const out = block === undefined ? await send('eth_call', call) : await sendAtBlock('eth_call', call);
          return iface.decodeFunctionResult(name, out);
        },
      };
    },
  };
}

export const txLink = (hash) => `${EXPLORER}/tx/${hash}`;
export const sameAddress = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
