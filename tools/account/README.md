# APL TV accounts

One account, every screen in sync: Continue Watching, the history, favorites, My List, likes, reminders, profiles
and settings follow the person from a Samsung or LG TV to an Android box, a phone, a Steam Deck or a computer. Stop a
movie on the TV, open APL TV on the phone: it is there, at the same minute, in a second or two. A small Cloudflare
Worker ([worker.js](worker.js)) with a D1 database.

What it holds, and only that:

- the e-mail address and a fingerprint of a key made from the password **on the device** (PBKDF2): the password never
  leaves the device, and the fingerprint is hashed again here;
- the person's data as **one blob encrypted on the device** (AES-GCM) with a key the server never sees: it cannot be
  read here, nor by anyone who reads the database;
- that key twice, encrypted with the password's key and with the recovery code's key (shown once at sign up: with
  it a forgotten password does not lose the data);
- the screens signed in (a name and when) and the plan (free; Supporter later).

**No playlist nor key unless the person asks**: by default no provider's login, no debrid, Plex or TMDB key, not even
encrypted, and each screen keeps its own playlists. With Sync Playlists and Accounts on (2.1.1, each screen's own
choice, off at first), the playlists, accounts and keys go in the same encrypted blob, never readable here; MAC
portals never. The same playlist on two screens is recognised by a mark made from its kind, address and
user name (never its password), so what was watched on the TV's playlist is found in the phone's.

No address, no IP, no history. A TV signs in without typing a password: it shows a code and a QR code, the phone
opens this Worker's `/link` page, signs in there (or creates the account there, with its recovery code), and sends
the TV its key encrypted for that TV alone (ECDH).

In the app: Settings › APL TV Account ([app/js/account.js](../../app/js/account.js) and the account pages of
[app/js/settings.js](../../app/js/settings.js)). What stays on each screen: its playlists and keys, its picture
and light modes, sound delay, screen saver, keyboard, its own guides, caches.

How screens agree: a three-way merge, entry by entry, with what both had at the last sync. A first sign in keeps
both screens' histories; a title taken out on one screen goes from the others; two things added at once are both
kept; a resume point is taken from the screen that played last. Sent as soon as a video stops, when APL TV goes away
and a few seconds after a change (during a video, every 2 minutes); received when APL TV opens or comes back, and
every 10 minutes.

## Set it up (once, a few minutes)

1. On [Cloudflare](https://dash.cloudflare.com) (free plan): **Storage & Databases › D1 › Create** a database named
   `apl-tv-account`.
2. **Workers & Pages › Create › Create Worker**, named `apl-tv-account` › Deploy. Then **Edit code**: replace
   everything with [worker.js](worker.js) › Deploy.
3. The Worker › **Settings › Bindings › Add › D1 database**: variable name `DB`, the database of step 1. Deploy.
4. Open `https://apl-tv-account.<your account>.workers.dev/`: it says `APL TV accounts: ready`. Its tables and its own
   secret are made there, at the first request: nothing to type.
5. In the app: that address in `SERVER` at the top of [app/js/account.js](../../app/js/account.js).

The free plan allows 100,000 requests a day and 5 GB of data; a screen syncs a few times an hour at most.

### Trakt (2.0)

The screens link a Trakt account with a code (Trakt's device flow) and then talk to Trakt themselves: this server only
gives them APL TV's public id on Trakt, and no Trakt token ever comes here.

1. On [Trakt](https://trakt.tv/oauth/applications) › **New Application**: a name (APL TV), the redirect URI
   `urn:ietf:wg:oauth:2.0:oob`, Save. Trakt gives a **Client ID** (public: every screen sends it) and a Client Secret
   (not needed, keep it to yourself).
2. The Worker › **Settings › Variables and Secrets › Add**: a **Text** variable `TRAKT_ID`, the Client ID. Deploy.
3. `https://apl-tv-account.<your account>.workers.dev/v1/trakt/info` answers `{"id": "..."}`.

A new Trakt app lets in its owner and up to 16 invited accounts; for everyone, ask Trakt for "Production access"
(a description, a link, a privacy page, and the sentence "APL TV uses Trakt but is not endorsed or certified by
Trakt"). Production gives a new Client ID: change `TRAKT_ID`, the screens already linked link again once.
Trying it on a PC: `TRAKT_ID=... node local.mjs` with `apltv.traktApi` and `apltv.traktAuth` set to a stand-in.

## Try it on a PC

`node local.mjs --test` runs every step a device takes, with the real cryptography, against a database in memory.
`node local.mjs` runs a test server on port 8789; development builds of APL TV can use it:
`localStorage.setItem("apltv.accountServer", "http://<this PC>:8789")`.
