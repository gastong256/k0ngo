// Public, fixed scope from the frozen K0NGO repository and final pitch.
// Published outcomes are not independently proven by this manifest.
export const CODE_SHA = '1f715f90b07f41a8282e8cb5362ee4cbd780dd29';
export const PITCH_URL = 'https://github.com/gastong256/k0ngo/blob/main/pitch/K0NGO-business-pitch.pdf';
export const REPO_URL = 'https://github.com/gastong256/k0ngo';
export const EXPLORER_BASE = 'https://preprod.cardanoscan.io/transaction/';
export const EPOCH = 48;
export const COVERED_SLOTS = 600;
export const PREPROD_HASHES = Object.freeze({
  small: {
    funding: '67e9528c953c248852c74093d07d39bdc104a2c9a115099534d68b9ba4a8c97b',
    purchase: '7186ac195f9054576c52019e89a8eb8c8d5a77b2a392bf1c90625102a98eb4e8',
    terminal: '977773462f3302f713c7585c47cbab6ec31ba8b45743ed694e2595ec66a2b432'
  },
  large: {
    funding: '1872c0737513ac87cffad8e6bf0c5684d30d63890b1e0b75fcbfe6a265ecc0d4',
    purchase: '62f187a58b172988cf0bdf83405a7dd7ce040b8a026dce29a5542026d2c3daec',
    terminal: 'ba288d109c63ef8654c6b58399b412ac0df536f11ae8420323324ed6d57ce276'
  }
});
export const POLICIES = Object.freeze([
  {
    id: 'small',label:'Small pool', k:0,
    policyId:'e992cbbea99adbc2a1ef7ccecfb9bba44435eabc61c61ab26a2271cf',
    poolId:'78988be952c297f286af68dc6addb576a62f26ec3506f14545445e14',
    outcome:'Claim paid', destination:'Beneficiary',
    expectedBlock:5528131, expectedTime:'2026-12-14T11:48:00Z',
    transactions:PREPROD_HASHES.small
  },
  {
    id:'large',label:'Large pool',k:126,
    policyId:'0762eebb72c5c66d13593db1b0d82bc2c2fdb4edb66197ce1d9f5491',
    poolId:'33ad85e655b3e9987ea610871c5ec3d73235c05c44db838da200f4de',
    outcome:'Reserve returned',destination:'Capital provider',
    expectedBlock:5528812,expectedTime:'2026-12-14T15:57:00Z',
    transactions:PREPROD_HASHES.large
  }
]);
export const ALLOWLIST = new Set(POLICIES.flatMap(p=>Object.values(p.transactions)));
export const TRUST = 'Controlled Conway epoch 48 (600 slots, f=0.20); one Ed25519 attestor 1/1; financial transactions are test ADA on Cardano Preprod. Native Praos replay requires the offline verifier.';
