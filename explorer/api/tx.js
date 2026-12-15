import { EXPLORER_BASE } from '../lib/pilot.js';
import { fetchTransactions } from '../lib/koios.js';
import { readEndpoint } from '../lib/http.js';
export const GET = readEndpoint('/api/tx',async hash=>{
  const tx = (await fetchTransactions([hash])).get(hash);
  return {schemaVersion:1,readOnly:true,source:'Koios Preprod',
    observed:tx?.status === 'transaction_inclusion_confirmed',tx:tx??null,receiptUrl:EXPLORER_BASE+hash};
});
