import { getOverview } from '../lib/overview.js';
import { readEndpoint } from '../lib/http.js';
export const GET = readEndpoint('/api/overview',()=>getOverview());
