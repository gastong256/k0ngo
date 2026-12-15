import {POLICIES,EXPLORER_BASE,REPO_URL,CODE_SHA} from './pilot.js';
import {checkOverview,slotsFor} from './view.js';

const $ = selector => document.querySelector(selector);
const all = selector => document.querySelectorAll(selector);
const format = n => n.toLocaleString('en-US');
const utc = ms => new Date(ms).toISOString().slice(11,19)+' UTC';
const included = p => p?.status === 'transaction_inclusion_confirmed';
let overview, selected = location.hash === '#large' ? 1 : 0;

function node(tag,cls,...children) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...children);
  return el;
}
function link(text,href,cls='',external=false) {
  const el = node('a',cls,text);
  el.href=href;
  if (external) {el.target='_blank'; el.rel='noopener noreferrer';}
  return el;
}
const file = REPO_URL+'/blob/'+CODE_SHA+'/';
$('#archive').href=REPO_URL+'/tree/'+CODE_SHA+'/evidence/fixture/preprod-48';
$('#instructions').href=file+'docs/evidence.md';

async function map() {
  try {
    const res = await fetch('/evidence/schedules.json');
    if (!res.ok) throw Error();
    const schedule = await res.json();
    const maps = POLICIES.map(p=>slotsFor(schedule,p));
    function show(id) {
      const slots = maps[id==='small'?0:1];
      for (const b of all('[data-map]')) b.setAttribute('aria-pressed',String(b.dataset.map===id));
      $('#slots').replaceChildren(...Array.from({length:600},(_,i)=>{
        const slot=28800+i, won=slots.has(slot);
        const cell=node('i',won?'lit':'');
        cell.title='Slot '+slot+(won?' · eligible':' · ineligible');
        return cell;
      }));
      $('#legend').textContent=slots.size+' / 600 eligible slots';
    }
    for (const b of all('[data-map]')) b.onclick=()=>show(b.dataset.map);
    show('large');
  } catch {
    $('#legend').textContent='Slot archive unavailable';
    for (const b of all('[data-map]')) b.disabled=true;
  }
}
function outcome(p,i) {
  const card = link('','#'+p.id,'card');
  const symbol = node('span','symbol '+p.id,...Array.from({length:i?9:4},()=>node('i')));
  symbol.setAttribute('aria-hidden','true');
  const tag = node('span','tag '+p.id,p.outcome);
  const title = node('div','row',node('h3','',symbol,p.label),tag);
  const metrics = node('div','metrics',
    node('div','',node('strong','','K='+p.k),node('span','',' / 600'),node('p','','Eligible slots')),
    node('div','',node('strong','','20'),node('span','',' test ADA'),node('p','',i?'Returned to provider':'Paid to beneficiary')));
  const state = node('span','state');
  state.id='state-'+i;
  card.append(title,metrics,node('div','row foot',state,node('span','action','View receipts ↗')));
  return card;
}
$('#cards').replaceChildren(...POLICIES.map(outcome));

function field(label,value) {
  return node('div','field',node('span','',label),node('code','',value));
}
function receipt(p,phase,hash,t) {
  const title = {funding:'Offer funded',purchase:'Policy accepted',terminal:p.outcome}[phase];
  const meta = node('div','meta');
  if(t?.observed) {
    const date = new Date(t.time*1000);
    meta.append(node('span','','Block '+format(t.blockHeight)),node('span','','Slot '+format(t.slot)),
      node('span','',date.getUTCDate()+' Dec 2026 · '+utc(date)),
      node('span','','Fee '+format(Number(t.feeLovelace))+' lovelace'));
  } else meta.append(node('span','',t?.status==='metadata_mismatch'?'Block metadata mismatch':'Verification unavailable'));
  const raw=link('Receipt JSON ↗','/api/tx?hash='+hash,'',true);
  raw.setAttribute('aria-label',title+' receipt JSON');
  meta.append(raw);
  const item=node('li','',node('div','row',node('h3','',title),
    link('Cardanoscan ↗',EXPLORER_BASE+hash,'action',true)),node('code','hash',hash),meta);
  if(t?.observed && t.outputs.payments.length) {
    const d=node('details','',node('summary','','Indexed payment outputs'));
    for(const r of t.outputs.payments) d.append(field('#'+r.index+' · '+r.kind+' · '+format(Number(r.lovelace))+' lovelace',r.address));
    item.append(d);
  }
  return item;
}

function matrix(p,live) {
  const complete=included(live);
  const status = live?.evidence?.status;
  const rows=[
    ['Published pilot outcome',p.outcome+' · 20 test ADA','Pilot pitch and original app captures'],
    ['Transaction inclusion',complete?'Transaction inclusion confirmed':
      live?.status==='metadata_mismatch'?'Block metadata mismatch':'Verification unavailable','Koios block membership for all three transactions'],
    ['Financial outputs',complete?'Indexed outputs match':'Verification unavailable','Reserve, split premium, tagged payment and token burn'],
    ['Financial settlement','Not independently verified','Script execution and decoded ledger data rely on Koios'],
    ['Ed25519 signature',p.id==='large'?'Public certificate unavailable':status==='invalid'?'Invalid certificate':
      complete && status==='certificate_signature_verified'?'Certificate signature verified':'Verification unavailable',
      p.id==='small'?'Signed zero event in the claim redeemer':'Expiry required no signed event'],
    ['Native Praos replay','Not performed','Archived schedule only. Replay requires the local verifier.'],
  ];
  $('#matrix').replaceChildren(node('h3','',p.label+' · Epoch 48'),...rows.map(([label,result,scope])=>
    node('div','check',node('strong','',label),node('span','',result),node('small','',scope))));
}

function inspector(p,live) {
  const root=$('#inspector');
  root.replaceChildren(node('div','eyebrow','Controlled Conway · '+p.label),node('h3','','Evidence inspector'),
    node('p','','The archived schedule records '+p.k+' eligible slots out of 600. The certificate format signs a zero or positive result. It does not sign the exact positive count. A single attestor (1/1) is trusted to validate the underlying proofs.'));
  const base='/evidence/'+p.id+'/';
  const downloads=node('div','downloads',link('Context JSON',base+'context.json'),
    link('Proof stream ↓',base+'proofs.slots'),link('SHA-256 list',base+'sha256.json'));
  const evidence=live?.evidence;
  if(p.id==='small' && included(live) && evidence?.status==='certificate_signature_verified') {
    const details=node('details','',node('summary','','Inspect signed event and signature'));
    const json=JSON.stringify(evidence.certificate,null,2);
    details.append(node('p','','Reconstructed from the public Preprod Claim redeemer. The Ed25519 message uses the K0NGO/EVENT/2 domain and Plutus Data CBOR.'),
      node('pre','',json),field('Signed bytes · hex',evidence.messageHex));
    const save=node('button','','Download certificate JSON ↓');
    save.onclick=()=>{
      const href=URL.createObjectURL(new Blob([json],{type:'application/json'}));
      const a=link('',href);
      a.download='k0ngo-48-small-event.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
    };
    downloads.prepend(save);
    root.append(details);
  } else {
    root.append(node('p','',p.id==='large'?'Public certificate unavailable. The reserve return used Expire without a certificate.':
      evidence?.status==='invalid'?'Invalid certificate. No signed event accepted.':'Certificate verification unavailable.'));
  }
  root.append(downloads);
}

function draw() {
  for(const [i,p] of POLICIES.entries()) {
    const live=overview?.policies[i];
    const el=$('#state-'+i);
    el.classList.toggle('ok',included(live));
    el.textContent=included(live)?'3 / 3 transactions included':
      live?.status==='metadata_mismatch'?'Block metadata mismatch':'Verification unavailable';
  }
  const p=POLICIES[selected], live=overview?.policies[selected];
  for(const a of all('#receipts nav a')) {
    if(a.hash==='#'+p.id) a.setAttribute('aria-current','true');
    else a.removeAttribute('aria-current');
  }
  const ids=node('details','',node('summary','','Policy and pool identifiers'),
    field('Policy ID',p.policyId),field('Covered pool ID',p.poolId));
  $('#trail').replaceChildren(node('div','trail-head',node('strong','',p.label+' · '+p.outcome),
    node('span','','Published block '+format(p.expectedBlock)+' · '+p.expectedTime.slice(11,16)+' UTC')),
    node('ol','timeline',...Object.entries(p.transactions).map(([phase,hash],i)=>receipt(p,phase,hash,live?.transactions[i]))),ids);
  matrix(p,live);
  inspector(p,live);
}

function navigate() {
  const i=POLICIES.findIndex(p=>'#'+p.id===location.hash);
  if(i===-1) return;
  selected=i;
  draw();
  $('#receipts').tabIndex=-1;
  $('#receipts').focus({preventScroll:true});
  $('#receipts').scrollIntoView();
}
window.addEventListener('hashchange',navigate);
window.addEventListener('pageshow',event=>{if(event.persisted) refresh();});
for(const a of all('a[href="#small"],a[href="#large"]')) a.addEventListener('click',()=>{
  if(location.hash===a.hash) navigate();
});
async function refresh() {
  const status=$('#sync-status');
  $('#refresh').disabled=true;
  overview=undefined;
  draw();
  status.textContent='Checking Koios…';
  try {
    const response=await fetch('/api/overview',{cache:'no-store',signal:AbortSignal.timeout(16000)});
    if(!response.ok) throw Error();
    overview=checkOverview(await response.json());
    draw();
    status.textContent=overview.policies.every(included)?'Koios · '+utc(overview.checkedAt):'Some checks unavailable';
  } catch {
    overview=undefined;
    draw();
    status.textContent='Preprod verification unavailable';
  } finally {$('#refresh').disabled=false;}
}
$('#refresh').onclick=refresh;
map();
refresh();
navigate();
