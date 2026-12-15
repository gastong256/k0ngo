import { ALLOWLIST } from './pilot.js';

const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const reply = (data,status=200,extra={}) => Response.json(data,{status,headers:{...headers,...extra}});

// At most seven keys per warm instance. Share only in-flight reads. Neither
// successes nor errors carry over to a later refresh.
export function readEndpoint(path,query,{limit=12,period=30000}={}) {
  const pending = new Map();
  let since=0, count=0;
  return async function GET(request) {
    if (request.method !== 'GET') return reply({error:'GET only.'},405,{Allow:'GET'});
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if ((origin !== null && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site')
      return reply({error:'Cross-origin request refused.'},403);
    const hash = path === '/api/tx' ? url.searchParams.get('hash') : null;
    if (url.pathname !== path || url.search.length > 70 ||
        (path === '/api/tx' ? !ALLOWLIST.has(hash) || url.search !== '?hash='+hash : !!url.search))
      return reply({error:'Unsupported pilot query.'},400);
    if (!pending.has(hash)) {
      const now=Date.now();
      if (now-since >= period) {since=now; count=0;}
      if (path !== '/api/health' && ++count > limit) {
        return reply({error:'Verification unavailable. Retry shortly.'},429,
          {'Retry-After':String(Math.ceil((since+period-now)/1000))});
      }
      pending.set(hash,Promise.resolve().then(()=>query(hash)).finally(()=>pending.delete(hash)));
    }
    try {return reply(await pending.get(hash));}
    catch {return reply({error:'Preprod verification unavailable.',providerAvailable:false},503);}
  };
}
