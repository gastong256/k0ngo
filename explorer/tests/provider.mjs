import koios from './fixtures/koios.json' with {type:'json'};
import blocks from './fixtures/blocks.json' with {type:'json'};
import block_txs from './fixtures/block_txs.json' with {type:'json'};
import tip from './fixtures/tip.json' with {type:'json'};
export const captured = {tx_info:koios,blocks,block_txs,tip};
export function provider(mutate=()=>{}) {
  const data = structuredClone(captured);
  mutate(data);
  return async url => Response.json(data[new URL(url).pathname.split('/').at(-1)]);
}
