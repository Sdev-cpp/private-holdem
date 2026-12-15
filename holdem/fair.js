// Provably fair shuffle.
//
// 1. Before a hand, the server picks a secret 32-byte seed from the OS
//    cryptographically secure RNG and publishes only its SHA-256 hash (the "commit").
// 2. Every seated player's browser sends its own random seed AFTER seeing that commit.
// 3. The deck is shuffled with Fisher-Yates, driven by HMAC-SHA256(serverSeed, playerSeeds).
// 4. After the hand the server reveals its seed. Anyone can check the hash matches the
//    commit and re-run the shuffle to get the exact same deck.
// The server can't steer the deck (its seed was locked before player seeds arrived) and
// players can't either (they never knew the server seed).
const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

function freshDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}

function newServerSeed() {
  const seed = crypto.randomBytes(32).toString('hex');
  const commit = crypto.createHash('sha256').update(seed).digest('hex');
  return { seed, commit };
}

// Deterministic stream of uint32 values from HMAC-SHA256 in counter mode.
function makeRng(serverSeedHex, clientSeedStr, handNo) {
  const key = Buffer.from(serverSeedHex, 'hex');
  let counter = 0;
  let buf = Buffer.alloc(0);
  let pos = 0;
  function nextU32() {
    if (pos + 4 > buf.length) {
      buf = crypto.createHmac('sha256', key).update(`${clientSeedStr}:${handNo}:${counter++}`).digest();
      pos = 0;
    }
    const v = buf.readUInt32BE(pos);
    pos += 4;
    return v;
  }
  // Unbiased integer in [0, n) using rejection sampling.
  return function randInt(n) {
    const limit = Math.floor(0x100000000 / n) * n;
    let x;
    do { x = nextU32(); } while (x >= limit);
    return x % n;
  };
}

function shuffle(serverSeedHex, clientSeedStr, handNo) {
  const deck = freshDeck();
  const randInt = makeRng(serverSeedHex, clientSeedStr, handNo);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

module.exports = { freshDeck, newServerSeed, shuffle };
