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

### The phone as a remote, Watch on TV (2.3)

A phone sends keys, text and "play this" to the account's TVs through a WebSocket: one Durable Object per account
(class `Remote` in worker.js) holds its screens' sockets, hibernating (a socket open costs nothing while nobody speaks).
What the screens say is sealed with a key made from the account's data key: this server cannot read it. Durable
Objects with SQLite are on the free plan; a Durable Object needs a migration, so this is done with wrangler (the
dashboard cannot add one). In the worker's `wrangler.jsonc`, next to the D1 binding:

```jsonc
"durable_objects": { "bindings": [ { "name": "REMOTE", "class_name": "Remote" } ] },
"migrations": [ { "tag": "remote-v1", "new_sqlite_classes": ["Remote"] } ]
```

then `npx wrangler deploy` with this worker.js. `GET /v1/remote` (signed in) then answers `{"ok": true}`. Without the
binding it answers 404 `no_remote`, and the apps hide the phone's Remote and Watch on TV.

### Friends (2.3)

Each profile of an account gets a friend code of 6 letters and numbers, made the first time it opens Settings ›
Friends. A friend types it (or types it on the phone, at this Worker's `/friend` page: the TV's QR code holds a ticket
of 15 minutes that says for which profile), the other one accepts, and they see each other: the profile's name and
colour, whether it is on APL TV now, and the title it is watching only if it turned on Show What I Watch to Friends
(off at first). Never an address. An invitation to watch together points to a Watch Together party and lasts 15
minutes; reactions and short messages during a party go through the party (`/v1/party/<code>/say`), and the phone's
`/party` page sends them too. A screen asks for news every minute or two while it has friends, every few minutes
otherwise, and not at all for a profile that never opened Friends.

The tables (`friend_cards`, `friend_links`, `invites`, `friend_tickets`, `party_says`) are made at the first request
after the new worker.js is deployed, like the others: nothing to type. Limits: 20 codes tried an hour per account, 60
invitations an hour, 200 friends a profile, 5 reactions in 10 seconds per screen and 15 per party.

## Try it on a PC

`node local.mjs --test` runs every step a device takes, with the real cryptography, against a database in memory.
`node local.mjs` runs a test server on port 8789; development builds of APL TV can use it:
`localStorage.setItem("apltv.accountServer", "http://<this PC>:8789")`.
It also plays the Durable Object and its WebSockets (2.3), so two pages signed in to one account there can try the
phone's Remote and Watch on TV.
