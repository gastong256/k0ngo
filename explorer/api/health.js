import { readEndpoint } from '../lib/http.js';
export const GET = readEndpoint('/api/health',()=>({
  ok:true,service:'k0ngo-explorer',readOnly:true,schemaVersion:1
}));
