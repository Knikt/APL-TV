# APL TV's public TV guides

The guides a screen used to download and read itself when its playlist lacks programmes for some channels
(iptv-epg.org, then epg.pw, country by country: the United States' is 60 MB compressed). Read here every 6 hours
and kept on APL TV's data server ([../data](../data)); a screen asks it for its channels only, by name, and gets
exactly what its helper used to give after reading the whole file. On the Galaxy S7: 12 countries, 96 s of reading,
for 1,421 channels; through the server, a fraction of a second.

- [compile.mjs](compile.mjs): reads the guides (`node compile.mjs fr gb` writes them to `out/`; every country without
  a list), checks every record, and with `--upload <server>` sends them.
- [guides.yml](guides.yml): the GitHub Actions workflow, in the **private** repository `Knikt/apl-tv-guides`
  (`compile.mjs` at its root, the workflow in `.github/workflows/`). Free: about 3 minutes every 6 hours, far
  under the 2,000 minutes a month of a free account.

No password nor key anywhere: the workflow asks GitHub for a signed token of its run (OpenID Connect), and the
server checks GitHub's signature, the repository (`Knikt/apl-tv-guides`) and the branch (`main`).

On the server (D1 database `apl-tv-guides`, bound as `GUIDES` to the Worker `apl-tv-data`): about 250 MB for 41
countries (the free plan allows 500 MB a database). The United States (88 MB) lets its old guide go before sending
the new one, so the two never fill it together.

Changing `compile.mjs` here: copy it to the private repository too.
