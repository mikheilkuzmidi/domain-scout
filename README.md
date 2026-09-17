# domain-scout

Answers one question properly: **"I want earlystay.com, now what?"**

Three things, in the order you actually ask them:

1. Is the exact domain free right now, checked live against the registry, in
   green or in yellow so the answer reads at a glance.
2. Alternatives built only from real English words. No gibberish, no dropped
   vowels, no letter swaps.
3. The same term across a sensible list of TLDs, free, taken and unknown
   together.

![The interactive view, answering live against the registries](docs/domain-scout.gif)

## Run it

No dependencies and no keys, so the clone is the whole install.

```
git clone https://github.com/mikheilkuzmidi/domain-scout.git
cd domain-scout
node bin/domain-scout.js earlystay.com
```

`npm link` puts it on PATH as `domain-scout`. Node 18 or newer is the only
requirement, and nothing is fetched at install time: the word lists and the
relatedness map are committed. The only network traffic is the RDAP queries
themselves.

On a terminal, that command opens the interactive view. Answers stream in as
the registries reply, arrow keys move, and enter takes you to a registrar.

## What it looks like

```
domain-scout / earlystay.com                         29/29 TLDs   24/24 names

  earlystay.com        TAKEN  registered 2018-07-07, via Infomaniak Network SA
  answered by https://rdap.verisign.com/com/v1/domain/earlystay.com

  [ Alternatives 24 ]    All TLDs 29
  ---------------------------------------------------------------------------
> earlystop.com         TAKEN  registered 2006-12-26, via Porkbun LLC
  earlystayhotels.com   FREE   early + stay + hotels
  earlyrest.com         FREE   rest means much the same as stay (noun)
  earlystayrooms.com    FREE   early + stay + rooms
  getearlystay.com      FREE   the standard call to action prefix
  ---------------------------------------------------------------------------
  up/down move   left/right pane   enter register   c copy   s scout   q quit
```

| Key | Does |
| --- | --- |
| up, down, page up, page down, home, end | move |
| left, right, tab | switch between the alternatives and the TLD sweep |
| enter | open a registrar search for the highlighted name |
| `c` | copy it |
| `s` | scout the highlighted name as a fresh term |
| `a` | add the wide TLD sweep |
| `q`, escape, ctrl-c | quit |

Enter refuses to open anything for a name that is taken, and says so, rather
than sending you to a registrar that will only tell you the same thing.

The second pane is the same term everywhere else, which is the part the block
above cannot show:

![The TLD sweep, with free, taken and unknown side by side](docs/tld-sweep.png)

The interactive view is skipped, and the printed report used instead, whenever
stdout is not a terminal or any of `--json`, `--markdown`, `--audit` or
`--no-tui` is given. Piping and redirecting are therefore unchanged, and
`NO_COLOR` is honoured. Nothing outside ASCII is ever drawn.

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

## Where the alternatives come from

By data, not by taste. Three vendored files back every decision:

| File | Size | Role |
| --- | --- | --- |
| `data/words-english.txt` | 208,072 words | the broad yes or no gate |
| `data/words-common.txt` | 9,858 words, frequency ordered | generation and ranking |
| `data/related.json` | 5,657 words, 53,109 relations | which words have anything to do with each other |

The first two answer "is this a real word". Neither answers the question that
"suggest me a better name" actually needs, which is whether one word has
anything to do with another. That is what `related.json` is for: it is derived
from Princeton WordNet by `scripts/build-related.js`, committed, and never
fetched at install time or at runtime.

Five sources, in the order they are preferred:

1. The curated theme list for the head noun, in `data/affixes.json`. Twenty
   four head nouns, hand written, and better than anything derived: it knows a
   `stay` wants `hotels`, `rooms`, `suites`, `booking`.
2. **Swap the head noun for a word that means the same thing.** `earlystay`
   becomes `earlyrest`. This is the pattern that makes a suggestion read as a
   choice rather than a bolted on suffix.
3. Swap it for a narrower word, because a narrower word is more concrete and
   concrete words make better names: `hotel` yields `inn`, `resort`, `spa`,
   `lodge`, `hostel`.
4. The curated prefixes and suffixes: `get`, `try`, `join`, `hq`, `hub`.
5. A related word appended, the generalised form of a theme word.

Sources 1 and 4 are the seventy curated tokens this tool has always used. They
are kept because they are good; what they are not is sufficient, covering
twenty four head nouns out of nearly ten thousand.

Two rules keep the derived sources honest.

* **Nouns and adjectives only.** A domain is a noun phrase, so a verb sense of
  the head noun never becomes a name. That one rule is the difference between
  `moneysafety` and `moneydefend`, and between `polyread` and `polyglass`.
* **Instances are never followed.** WordNet links a proper noun to its class,
  so following those offered `robertson` as a relative of `guard`.

And the gates that predate all of it still apply to every candidate:

* Every part of every name must appear in the **common** list.
  `assertVocabulary()` re-checks `data/affixes.json` at load time and
  `assertRelated()` does the same for `data/related.json`, so neither can
  quietly grow an invented syllable.
* Every finished name is read back with `segment()`, a dynamic program that
  splits letters into the reading a human would pick: few parts, long parts,
  familiar parts. A name that cannot be read as real words is dropped.
* A pronounceability check rejects long consonant runs and triple letters.
* Nothing drops a vowel, swaps a letter or coins a word, so there is no
  gibberish to filter out afterwards.

Run `--audit` to see the proof for every suggestion, token by token, with the
frequency rank of each word and, for a swapped name, which relation it came
from.

`data/related.json` is regenerated with:

```
node scripts/build-related.js
```

It fetches WordNet 3.1 into a gitignored `.wordnet/` if it is not already
there, and writes a sorted file, so running it twice produces a byte identical
result and a re-run shows up as an empty diff. WordNet's licence travels with
the data in `data/LICENSE-wordnet.txt`.

## Layout

```
bin/domain-scout.js       the CLI
src/rdap.js               bootstrap, endpoint resolution, verdicts
src/words.js              the real word gate, the segmenter, the relations
src/suggest.js            alternative generation and the anti gibberish gate
src/tlds.js               which TLDs to sweep, including theme TLDs
src/report.js             text, Markdown and JSON views
src/tui.js                the interactive view
src/theme.js              the palette, and the only module that writes a style
src/keys.js               terminal bytes to key names
scripts/build-related.js  WordNet to data/related.json, run once
data/words-english.txt    broad English dictionary
data/words-common.txt     everyday English, frequency ordered
data/related.json         which words relate to which, from WordNet
data/affixes.json         curated prefixes, suffixes and theme words
data/rdap-overrides.json  hand verified RDAP endpoints IANA does not publish
test/                     offline tests, no network needed
```

The tool has no dependencies. Node 18 or newer, and nothing else.

## Tests

```
npm test
```

Fifty tests, all offline. Alongside the segmenter regression where `best`
used to read as `be` plus `st`, the router 404 trap, and the rule that a TLD
with no RDAP service is unknown rather than available, they cover the layout:
that no rendered line is wider than the terminal at 58, 72, 100 or 120 columns,
that a name never collides with its status, that the hints line always names
the key that quits, and that no module other than `theme.js` writes a style.
