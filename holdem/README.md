# Private Hold'em

A private No Limit Texas Hold'em table for you and your friends: one table, up to 9 seats, play money.

## Run it

```
npm install
ROOM_PASSWORD=yourpassword ADMIN_PASSWORD=yoursecret npm start
```

Then open http://localhost:3000. (On Windows PowerShell: `$env:ROOM_PASSWORD="..."; $env:ADMIN_PASSWORD="..."; npm start`)

- Everyone joins with a nickname and the **room password**.
- The host also opens "I'm the host" and enters the **admin password** to get the Admin tab.
- Chip counts are saved to `data/state.json`, so a restart doesn't wipe stacks.

## Admin powers
Set anyone's chips, small/big blind (default 50/100), action timer (default 45s), buy-in/rebuy amount, pause/resume, kick.

## How the shuffle works
- Deck order comes from a Fisher-Yates shuffle driven by a cryptographically secure generator (HMAC-SHA256 keyed by a 32-byte seed from the operating system's secure RNG). This is the standard approach used by large online poker sites.
- Provably fair: before each hand the server publishes the SHA-256 hash of its secret seed. Each seated player's browser then sends its own random seed. The shuffle uses both. After the hand the server reveals its seed, and the "Verify this shuffle" button in the hand history re-computes the deck in your own browser.

## Shortcuts
F = fold, C = check/call, R = raise.
