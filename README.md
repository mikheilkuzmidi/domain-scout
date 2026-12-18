# domain-scout

You want `earlystay.com`, but someone already owns it. Explore related .com
names, compare extensions and keep a shortlist in your terminal.

Once the npm registry release has been published:

```sh
npx domain-scout@3.0.1 earlystay.com
```

Until then, use the GitHub installation below.

![Checking earlystay.com, comparing extensions and copying a favorite](https://raw.githubusercontent.com/mikheilkuzmidi/domain-scout/main/docs/domain-scout.gif)

This is a screen recording of the CLI in Alacritty. For a repeatable take,
the HTTP client received saved public registry responses from December 12,
2026. The recording used a temporary clipboard helper. Check names again
before making a decision.

## Run it

Use Node.js 18 or newer and npm. For the npm release, first confirm that
`npm view domain-scout@3.0.1 repository.url` reports this repository.
Once the release is available, run without installing:

```sh
npx domain-scout@3.0.1 earlystay.com
```

Or install it globally:

```sh
npm install -g domain-scout@3.0.1
domain-scout --version
domain-scout earlystay.com
```

Before the first npm publication, use the public GitHub branch:

```sh
npx --yes --allow-git=root github:mikheilkuzmidi/domain-scout#main earlystay.com
```

The [Git option](https://docs.npmjs.com/cli/v12/using-npm/config/#allow-git)
opts into this install for npm 12. On older npm versions, omit `--allow-git=root`.
You can also run from a Git checkout:

```sh
git clone https://github.com/mikheilkuzmidi/domain-scout.git
cd domain-scout
node bin/domain-scout.js earlystay.com
```

No API keys or runtime npm dependencies are required. Suggestions are generated
locally. Checking them sends the names to the relevant RDAP services. To check
only one domain, use `--tlds com --no-suggest` with a .com name.

## Keyboard controls

Results fill in as registries reply. The first block is the exact name.
The two lists show related .com names and the same term under other extensions.

| Key | Action |
| --- | --- |
| Up, Down | Move through results. Up from the first row selects the exact name. |
| Home, End, Page Up, Page Down | Navigate a longer list. |
| Left, Right | Move to the previous or next pane. |
| Tab, Shift+Tab | Cycle alternatives, extensions and favorites. |
| F | Toggle likely available names only. Counts below the list still cover the full search. |
| Space | Add or remove a completed result from favorites. |
| B | View favorites or return to the previous pane. Favorites last across searches in this session. |
| R | Stop the sweep and recheck only the highlighted name. |
| E | Save completed results, or the favorites list when viewing it, to a new Markdown file in the current directory. |
| Enter | Open a registrar search for a likely available name. |
| C | Copy the highlighted name with the platform clipboard helper. |
| S | Scout the highlighted name as a fresh search. |
| A | Run the wider curated list, replacing any custom extension list. |
| / | Stop the current checks and type a new term, domain or URL. Enter submits it. |
| ? | Show or hide help. Up and Down scroll it in shorter terminals. |
| Q, Ctrl+C, Ctrl+D | Quit the results view. Ctrl+C and Ctrl+D also work during input. |
| Escape | Dismiss help or input, clear the filter, leave favorites, or quit from the results view. |

![The same term under six other extensions](https://raw.githubusercontent.com/mikheilkuzmidi/domain-scout/main/docs/tld-sweep.png)

Changing searches cancels outstanding requests, waits and retries. Interrupted
rows left on screen say `UNKNOWN`. Exports use `domain-scout-YYYY-MM-DD.md`
with a numeric suffix when needed. An existing file is never overwritten.
The default registrar search uses Namecheap. Enter cannot buy a domain.
On Linux, copy uses `wl-copy` on Wayland or `xclip` on X11.

## Inputs and reports

```sh
node bin/domain-scout.js https://www.example.co.uk/path --tlds co.uk,com,net --suggest 3
node bin/domain-scout.js riverstone --tlds com --suggest 4 --json --audit
node bin/domain-scout.js greenhotel --tlds com,dev --no-suggest --markdown
```

A bare term defaults to .com. A URL such as `https://www.example.co.uk/path`
checks `example.co.uk` and uses `example` for suggestions. The parser uses
the ICANN section of the [Public Suffix List](https://publicsuffix.org/list/),
including wildcards and exceptions. Private hosting boundaries are excluded,
so `blog.github.io` resolves to `github.io`. Internationalized names use
Node's IDNA conversion and appear as ASCII on screen. Suggestions require
an input label made of English letters. Invalid labels, IP addresses, unknown
suffixes and URLs containing credentials are rejected.

| Option | Effect |
| --- | --- |
| `--tlds com,net,co.uk` | Replace the extension list. The requested domain is always included. Limit 100 suffixes. |
| `--all` | Expand the default and themed extensions with a wider curated set. Coverage is not exhaustive. |
| `--suggest N` | Check up to N alternatives, from 0 to 50. Default 24. |
| `--no-suggest` | Skip alternatives. |
| `--json` | Write one JSON document to stdout. |
| `--markdown`, `--md` | Write Markdown tables. |
| `--audit` | Include the word breakdown, vocabulary ranks and reasons in the chosen format. |
| `--no-tui`, `--plain` | Print a text report. Redirection and noninteractive input also select a report. |
| `--quiet`, `-q` | Suppress progress messages. JSON and Markdown are already quiet. |
| `--timeout MS` | Per-request timeout from 1 to 60000 ms. Default 12000. |
| `--concurrency N` | Use 1 to 8 workers. Default 6. Each RDAP host gets one request at a time. |
| `--refresh` | Request a fresh IANA bootstrap. |
| `--registrar URL` | Set an HTTPS search template with one `{domain}` in its path or query. |
| `--version`, `-v` | Print the installed package version. |
| `--help`, `-h` | Print usage. |

## Reading a result

| Screen | JSON status | Evidence |
| --- | --- | --- |
| LIKELY AVAILABLE | `likely_available` | The registry returned a credible negative domain lookup. Confirm price, eligibility and availability with a registrar. |
| TAKEN | `taken` | A successful RDAP domain object matches the requested name. Transfer locks do not make it unregistered. |
| RESTRICTED | `restricted` | The registry explicitly identifies a reservation or registration restriction on this name. |
| UNKNOWN | `unknown` | No reliable verdict. Examples include generic pages, wrong names, an access refusal, rate limits, timeouts and missing services. |

**Migrating from 2.x.** Replace checks for `status === "available"` with
`status === "likely_available"` and handle `restricted` separately. The
library keeps `STATUS.AVAILABLE` as an alias. `wantedTld` holds the public
suffix, such as `co.uk`, while each row's `tld` is the final label, such as `uk`.
`asked` also appears once in `tldRows`. `summary` counts each result once.
`--json --audit` adds an `audit` array to the same document.

The client uses the [IANA bootstrap](https://data.iana.org/rdap/dns.json)
and the [longest matching service](https://www.rfc-editor.org/rfc/rfc9224.html#section-4).
A per-user cache lasts 24 hours (Library/Caches on macOS, LocalAppData on
Windows, XDG_CACHE_HOME or ~/.cache on Linux). Set DOMAIN_SCOUT_CACHE_DIR
to an absolute directory to override it. Four bundled endpoints can
fill gaps in the index. The client tries at most two equivalent HTTPS endpoints,
spaces requests to a host by at least 250 ms and retries a transient failure
once. Long rate-limit waits return unknown. Redirects are not followed.

[RDAP negative answers](https://www.rfc-editor.org/rfc/rfc7480.html#section-5.3)
describe a missing record. They cannot establish that a name can be purchased.
The client checks [RDAP error details](https://www.rfc-editor.org/rfc/rfc9083.html#section-6).
Verisign also returns a zero-byte 404 with the RDAP media type. That exception
is limited to its exact .com and .net domain lookup routes. An empty 404
elsewhere remains unknown.

## How names are ranked

A local word splitter looks for a head word and its modifiers. The generator
uses primary WordNet senses, reciprocal relations and curated contexts. For
example, `earlystay` suggests `earlyrest` and `earlyinn` from the lodging
vocabulary. `fastpay` favors payment terms while `staffpay` favors payroll.
The audit identifies curated choices separately from WordNet relations.

Shorter names and easier letter combinations score better. A diversity pass
mixes substitutions, prefixes, suffixes and theme words. A coined input may
remain intact. Only added words have to belong to the naming vocabulary.
The heuristics cannot guarantee a suitable meaning or trademark clearance.

## Development

```sh
npm test
npm run check:package
```

The offline tests cover RDAP evidence, cancellation, ranking, terminal
controls, input parsing, reports and version gates. The package check builds
a tarball and runs its CLI with an isolated offline npm cache. CI runs both
checks on Linux, macOS and Windows with Node 18, 20, 22, 24 and 26.
Only a newly pushed stable tag matching `v` plus the package version can
create a GitHub Release after the matrix passes. The release attaches the
tested tarball. First npm publication is a maintainer action; see the
[release checklist](https://github.com/mikheilkuzmidi/domain-scout/blob/main/docs/PUBLISHING.md).

The committed data includes 12,020 vocabulary entries, 82,055 broad
dictionary entries and 89,467 relations for 9,224 headwords. Maintainers
can regenerate the lists and relations with
`node scripts/build-related.js --rebuild-words`. This downloads checksum-pinned
WordNet and OANC inputs into `.wordnet/` using `curl` and extracts WordNet
with `tar`. Use `node scripts/update-suffixes.js` to refresh the ICANN rules.
Neither step runs at install time.

The code is [ISC licensed](LICENSE). See [data sources and terms](https://github.com/mikheilkuzmidi/domain-scout/blob/main/data/NOTICE.md)
for the separate WordNet, Lingevo, OANC and Public Suffix List notices.
