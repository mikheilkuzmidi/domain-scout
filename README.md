# domain-scout

Answers one question properly: **"I want earlystay.com, now what?"**

Three things, in one view:

1. Is the exact domain free right now, checked live against the registry.
2. The same term across a sensible list of TLDs, free, taken and unknown together.
3. `.com` alternatives built only from real English words. No gibberish, no
   dropped vowels, no letter swaps.

```
node bin/domain-scout.js earlystay.com
```

## What it looks like

```
1. THE DOMAIN YOU ASKED FOR
   earlystay.com             TAKEN  registered 2018-07-07, via Infomaniak Network SA
   answered by https://rdap.verisign.com/com/v1/domain/earlystay.com

2. EVERY TLD FOR "earlystay"   30 checked, 25 free, 3 taken, 2 unknown
   AVAILABLE (25)
      earlystay.net
      earlystay.hotels
      ...
   TAKEN (3)
      earlystay.com, earlystay.xyz, earlystay.online
   UNKNOWN (2)   RDAP would not answer, so no claim is made
      earlystay.co              the RDAP router has no service for this zone

3. REAL WORD .COM ALTERNATIVES
      getearlystay.com          get + early + stay
      earlystayhotels.com       early + stay + hotels
      earlystayhq.com           early + stay + hq
      joinearlystay.com         join + early + stay
```

## Options

```
--tlds a,b,c     check exactly these TLDs instead of the default list
--all            add the wide TLD sweep on top of the default list
--suggest N      how many .com alternatives to check, default 24
--no-suggest     skip the alternatives
--audit          print the word by word proof behind every alternative
--json           machine readable output
--markdown       Markdown tables
--concurrency N  parallel RDAP requests, default 6
--timeout MS     per request timeout, default 12000
--refresh        refetch the IANA RDAP bootstrap registry
--quiet          no progress output
```

## How availability is decided

RDAP only. It is the registry protocol that replaced WHOIS: free, keyless, and
authoritative because the answer comes from the registry that holds the zone.

1. The TLD is resolved to an RDAP base URL through the IANA bootstrap registry
   at `https://data.iana.org/rdap/dns.json`, cached for a day under `.cache/`.
   `data/rdap-overrides.json` fills in four zones IANA does not publish, and
   each override was probed by hand with a known registered name and a known
   free name before it was added.
2. `GET <base>domain/<name>`.
   * HTTP 200 with an RDAP domain object means **registered**.
   * HTTP 404 from the registry itself means **available**. This is the
     "404 means available" convention in RFC 7480 section 5.3.
3. Everything else is **unknown**: timeouts, HTTP 429 rate limits that survive
   the retries, 5xx, refusals, and zones with no reachable RDAP service.

### Unknown is a real answer

The public router at `https://rdap.org` returns its own HTTP 404 titled
"No RDAP service is available for this resource" when it cannot route a TLD.
That 404 is a routing failure, not an availability answer, and reading it as
"free" is exactly how a tool ends up inventing domains that are not for sale.
`isRouterMiss()` in `src/rdap.js` catches that case and downgrades it to
unknown.

Two popular zones have no reachable free RDAP service today and are always
reported as unknown: **`.co`** and **`.us`**. They stay on the TLD list on
purpose, because "nobody will tell us" is useful information and dropping the
row would quietly pretend the TLD does not exist.

Registries rate limit per host, and many unrelated TLDs share one host. The
client therefore keeps at most one request in flight per RDAP host with a small
gap between them, on top of the global concurrency cap.

## How "real words" is enforced

By data, not by taste. Two vendored lists back every decision:

| File | Size | Role |
| --- | --- | --- |
| `data/words-english.txt` | 208,072 words | the broad yes or no gate |
| `data/words-common.txt` | 9,858 words, frequency ordered | generation and ranking |

* Every added token, prefix or suffix or theme word, must appear in the
  **common** list. `assertVocabulary()` in `src/suggest.js` re-checks the whole
  of `data/affixes.json` at load time and throws if anything drifted out of the
  list, so the vocabulary cannot quietly grow invented syllables.
* Every finished name is read back with `segment()`, a dynamic program that
  splits letters into the reading a human would pick: few parts, long parts,
  familiar parts. A name that cannot be read as real words is dropped.
* A pronounceability check rejects long consonant runs and triple letters.
* Anything that is not the original term plus real words never gets generated,
  so there is no vowel dropping and no letter substitution to filter out.

Run `--audit` to see the proof for every suggestion, token by token, with the
frequency rank of each word.

## Layout

```
bin/domain-scout.js      the CLI
src/rdap.js              bootstrap, endpoint resolution, verdicts
src/words.js             the real word gate and the segmenter
src/suggest.js           alternative generation and the anti gibberish gate
src/tlds.js              which TLDs to sweep, including theme TLDs
src/report.js            text, Markdown and JSON views
data/words-english.txt   broad English dictionary
data/words-common.txt    everyday English, frequency ordered
data/affixes.json        curated prefixes, suffixes and theme words
data/rdap-overrides.json hand verified RDAP endpoints IANA does not publish
test/                    offline tests, no network needed
legacy/                  the earlier bulk .xyz search, scripts and result sets
```

`legacy/` is the previous generation of this repo: a bulk `.xyz` candidate
sweep, its scripts and its result sets. It is kept because the result sets are
data worth having. Those scripts need `playwright`, which is why it is listed
under `optionalDependencies`. The tool in `bin/` has no dependencies at all.

## Tests

```
npm test
```

Fifteen tests, all offline. They cover the segmenter regression where `best`
used to read as `be` plus `st`, the router 404 trap, and the rule that a TLD
with no RDAP service is unknown rather than available.
