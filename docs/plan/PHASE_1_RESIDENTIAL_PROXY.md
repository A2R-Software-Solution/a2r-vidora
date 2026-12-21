# Phase 1: Residential proxy for YouTube downloads

Status: **code done on branch `feat/youtube-residential-proxy` (2026-12-01); waiting for real proxies, the PO-token check and rollout** · Created: 2026-12-01 ·
Part of `YOUTUBE_DOWNLOAD_RELIABILITY.md` (Phase 0 is done in code)

Goal: every request to YouTube leaves through a residential IP, and each cookie
account always uses **the same** IP, so YouTube sees one steady "home user" per
account instead of a logged-in session hopping between Google Cloud IPs.

---

## 1. Facts that shape the design

- **Media URLs are tied to an IP.** The `googlevideo.com` URLs yt-dlp gets carry
  the IP that asked for them, and fail from another IP. So the proxy is needed
  for the whole download, not only for the page/API calls, and **all media bytes
  go through the proxy**. Bandwidth is the main cost.
- **Five places call yt-dlp**, two ways:

  | Feature | File | How |
  |---|---|---|
  | Analysis (audio) | `pipeline/youtube_downloader.py` | Python API |
  | Media Downloader (probe + file) | `pipeline/media_downloader.py` | Python API |
  | Song Merger Pro source | `pipeline/audio_source.py` | Python API |
  | Shorts render (section) | `pipeline/short_renderer.py` | CLI |
  | Song Merger simple (sections) | `pipeline/audio_merger.py` | CLI |

  Each one builds its own options today. A proxy added in four places and
  forgotten in the fifth would leak that account's session onto a Cloud Run IP.
- **All five already go through `with_cookie_failover`** (since Phase 0), which
  picks the account. That is where the account's proxy should be chosen too.
- **PO token server (bgutil).** Tokens may be checked against the IP that uses
  them. Whether the bgutil plugin passes yt-dlp's proxy on to the server, and
  whether that matters, must be tested (task 1.5), not assumed.

## 2. Proxy type: recommendation

| Type | IP | Billing | Use here |
|---|---|---|---|
| **Static residential / ISP** | One fixed IP per proxy, for months | Per IP per month, often generous or unmetered bandwidth | **One per cookie account.** Best match: fixed IP, and media bandwidth does not run up a per-GB bill |
| Rotating residential | New IP per request or per sticky session (minutes to hours) | Per GB | Logged-out requests in Phase 2; not for cookie accounts (the IP changes under the session) |
| Datacenter proxy | Fixed | Cheap | Not worth it: YouTube treats it like Cloud Run |

Recommendation: **buy one static residential (ISP) IP per cookie account** now.
Add a rotating residential pool only when Phase 2 starts. Pick IPs in the
country the accounts were created in, where possible. Compare current prices
and bandwidth terms from 2–3 providers before buying; they change often.

## 3. Design

### 3.1 Configuration
- New secret (for example `youtube-proxies`) holding JSON, read through
  `secret_manager_client` like the cookies (same short cache):
  ```json
  {
    "accounts": {
      "<cookie secret id>": "http://user:pass@host:port"
    },
    "rotating": null
  }
  ```
  `rotating` stays empty until Phase 2.
- New setting `YOUTUBE_PROXY_SECRET_ID` (empty = feature off, as today).
- New **admin runtime setting** `youtube_proxy_enabled` (0/1) in the Settings tab
  (`services/runtime_settings.py`): turns proxies off within 30 s with no
  deploy, if a provider breaks.
- New setting `youtube_proxy_direct_fallback` (0/1, default **0**): when an
  account's proxy is down, may the account be used directly from Cloud Run?
  Default off, because that is exactly the IP mix-up this phase removes.

### 3.2 One session object for every yt-dlp call
Replace "failover hands the body a cookie file path" with "failover hands the
body a `YouTubeSession`":

```python
@dataclass(frozen=True)
class YouTubeSession:
    account: str            # cookie secret id
    cookiefile: str
    proxy: str | None

    def ydl_options(self) -> dict:   # cookiefile, proxy, PO token, js runtime, timeouts, retries
    def cli_args(self) -> list[str]: # the same as yt-dlp command-line arguments
```

- `with_cookie_failover(output_dir, body)` → `body(session)`.
- The five callers stop building cookie/PO-token/runtime/timeout options
  themselves and take them from the session. Only their own options
  (format, sections, output) stay local.
- A test checks that every yt-dlp call site uses the session (for example by
  asserting no caller passes `cookiefile`/`--cookies` directly).

### 3.3 Errors and failover
Today only a bot challenge moves to the next account. Add a second kind:

| Error | Example | Action |
|---|---|---|
| Bot challenge (as today) | "Sign in to confirm you're not a bot" | Cool the account down, try the next one |
| **Proxy failure** (new) | connection refused/reset, proxy 407, tunnel failed, timeout to the proxy | Cool the account down (shorter, e.g. 2 min), try the next one; direct only if `youtube_proxy_direct_fallback` is on |
| Video error | private, removed, too long | Fail the job; not the account's fault |

- New exception `YouTubeProxyError(DownloadError)`, recognised from yt-dlp's
  message and from the CLI's stderr (`short_renderer._run` already inspects
  stderr for bot challenges).
- Job error code for users: keep `YOUTUBE_BLOCKED` (same message: try again
  later); the admin panel shows the real cause.

### 3.4 Account health (extends Phase 0.4)
- Migration: add `proxy_error_count` and `last_proxy_error_at` to
  `youtube_account_health`.
- Admin tab **YouTube accounts**: new columns *Proxy* (host only, never the
  username/password) and *Proxy errors*.

### 3.5 Keeping credentials out of logs
- Proxy URLs contain a password. yt-dlp can print the proxy in verbose/debug
  output and in some error messages. Add a redaction step in `_YtDlpLogger`
  and in `short_renderer._log_stderr` that replaces `//user:pass@` with
  `//***@` before logging.
- A test feeds a message containing a proxy URL through both and checks the
  password never appears.

### 3.6 PO token
- Test with the proxy on: does `bgutil` get tokens, and do downloads with them
  pass? Try with and without the plugin forwarding the proxy.
- If tokens must come from the same IP, route the bgutil server's own
  outbound traffic through the same proxy (or pass the proxy per request, if
  the plugin supports it). Record the outcome in this file.

### 3.7 Cost tracking
- Log bytes downloaded per call (`feature`, `account`, `bytes`) from yt-dlp's
  result / the file size. Add a 7-day total per feature to the admin tab, to
  compare with the provider's bill and set limits before they are needed.

---

## 4. Tasks

- [ ] **1.1 Buy and set up proxies.** (open: needs the owner; see `docs/YOUTUBE_PROXY.md`) One static residential IP per cookie
  account. Store the JSON secret. Verify each proxy's exit IP and country by
  hand (`curl -x <proxy> https://ifconfig.me`).
- [x] **1.2 Config and kill switch.** `YOUTUBE_PROXY_SECRET_ID`, the
  `youtube_proxy_enabled` and `youtube_proxy_direct_fallback` runtime settings,
  and loading/caching the proxy secret.
- [x] **1.3 `YouTubeSession` refactor.** Move all five callers to
  `session.ydl_options()` / `session.cli_args()`. With proxies off, behaviour
  must be exactly as today (existing tests must pass unchanged in meaning).
- [x] **1.4 Proxy errors.** A proxy error is a subclass of the YouTube-refusal error, so every existing handler still shows users `YOUTUBE_BLOCKED`. `YouTubeProxyError`, detection in API and CLI paths,
  failover and cooldown rules from 3.3.
- [ ] **1.5 PO token check** (3.6), done on staging before rollout. (open: needs a real proxy and the staging PO-token service)
- [x] **1.6 Log redaction** (3.5), with tests.
- [x] **1.7 Health and admin panel.** Migration, recording proxy errors, new
  columns (3.4).
- [x] **1.8 Byte counting** (3.7). Done more simply than planned: one running total per account (*Data* column), measured as what the call saved to disk, not a 7-day total per feature.
- [x] **1.9 Smoke script** `scripts/check_youtube_proxies.py`: for each account,
  show the proxy's exit IP and run a metadata probe of a known public video
  through it. Report only; prints no secrets.
- [ ] **1.10 Rollout** (section 5). (open: after 1.1 and 1.5)

## 5. Rollout

1. Deploy with `youtube_proxy_enabled = 0`. Nothing changes; confirm with the
   existing tests and a manual analysis.
2. Run the smoke script against production secrets.
3. Turn on with **only the primary account** given a proxy (others keep none,
   so they behave as today). Watch the YouTube accounts tab for 2–3 days:
   refusals, proxy errors, rotations, bytes.
4. If refusals drop, give every account its proxy.
5. Any problem: set `youtube_proxy_enabled = 0` in Settings; servers go back
   to direct within 30 s.

## 6. Done when

- Every yt-dlp call uses its account's proxy (checked by a test, and by the
  smoke script showing the residential exit IPs).
- Refusals per 100 downloads, from the admin tab, are clearly lower than in the
  week before, and cookie accounts need replacing far less often.
- No proxy password in any log line.
- The 7-day byte totals are known and fit the budget.

## 6a. Choosing a provider (researched 2026-12-01)

Search results were mostly vendor-written comparison blogs, and no independent
audit of any provider was found. Prices below are **not verified**; open each
pricing page before deciding. Read the provider's own terms, not a review.

### What to buy
**Static ISP proxies** (a fixed IP leased from a real ISP), one per cookie
account. Not peer-sourced "residential" pools: those come from people's phones
and PCs, and the industry has a record of devices enrolled without clear consent
(Google's January 2026 action against IPIDEA). A static ISP IP has no such
question.

### Providers to look at

| Provider | Product page / policy | What was found |
|---|---|---|
| Rayobyte | https://rayobyte.com/products/isp-proxies/ | Its own page: static ISP IPs in 6 countries, unlimited bandwidth (fair use), $5/IP per month for 5–99 IPs; the $0.95 rate needs scale and a commitment. Price for fewer than 5 IPs not seen: ask sales |
| Bright Data | https://docs.brightdata.com/products/residential/network-access and https://brightdata.com/trustcenter/kyc-faq-residential-proxy-network | Docs say ISP proxies need **no KYC** (KYC is for its Residential network). Prices seen only on blogs (about $1.30–3.50/IP) |
| Oxylabs | https://oxylabs.io/legal/rpp-acceptable-use-policy and https://oxylabs.io/kyc-and-safety | AUP bars scraping that goes against a site's terms or robots.txt. ISP prices differ between blogs; one says custom/enterprise |
| IPRoyal | https://iproyal.com/acceptable-use-policy/ and https://iproyal.com/terms-of-service/ | Its own page: ISP proxies are refundable in the first 24 hours if they do not work. One user review reported "clean" ISP IPs showing as fraudulent within a week: check IP reputation yourself |
| Geonode | https://geonode.com/products/isp-proxies and https://geonode.com/trust | Lists static residential IPs, unlimited GB; says it suspends abusing accounts |
| Decodo, Webshare | their own sites (not verified here) | Little verifiable sourcing or policy detail was found. Fine to compare, but read their AUP first |

Small resellers (cheap "$1/IP" shops) were also in the results. Not
recommended for the first purchase: no track record, and IP quality varies.

### What to do, in order
1. **Shortlist two or three** providers from the table; open each one's
   Terms of Service and Acceptable Use Policy and look for: scraping/automation,
   video platforms, refund period, and whether IPs are dedicated (yours alone).
2. **Ask before you buy.** Email or use the live chat/ticket form of the
   provider's sales or support. Be honest about the use; do not describe it as
   something else. A mismatch found later can mean a suspended account and lost
   money. Draft:

   > Subject: Static ISP proxies for fetching YouTube media, policy question
   >
   > Hello, we run [product name and site], a web service that analyses
   > YouTube videos and, for signed-in users, lets them download the video or
   > audio of public videos they choose. Our servers request this media with
   > yt-dlp. We would like [N] dedicated static ISP IPs, each used by one
   > server-side YouTube account, at low request volume.
   > 1. Does your acceptable-use policy allow accessing YouTube this way?
   > 2. Are the IPs dedicated to us, and do they stay the same for the whole
   >    term?
   > 3. Is bandwidth really unlimited, and what is the fair-use limit?
   > 4. What is the refund or trial policy?
   > 5. Is any identity or company verification needed, and what?
   > Please answer in writing. Thank you.

   Keep the written answers. If a provider says no, or avoids the question,
   pick another.
3. **Create the account** with a real name and email. Some providers ask for
   ID or company details (KYC); give true information. Bright Data's ISP
   products do not need KYC according to its docs, but its AUP still applies.
4. **Buy the smallest trial:** one IP for one month (or a refundable first
   period). Pay by a method you can dispute if the service is not as described.
5. **Check the IP before using it:**
   - exit IP and country: `curl -x <proxy> https://ifconfig.me`;
   - that the ASN is a consumer ISP, and that the IP does not already show up
     on public IP-reputation/abuse checkers;
   - a metadata-only yt-dlp probe of a public video through it (task 1.9's
     smoke script does this).
6. **Only then** buy the rest (one per cookie account) and store them in the
   Secret Manager JSON (section 3.1). Never put proxy URLs in the repository,
   chat or tickets: they contain the password.
7. **Write down** provider, plan, price, renewal date and refund deadline in
   this file, so nothing renews by surprise.

### Still true whichever provider you pick
- A proxy does not change YouTube's terms of service; downloading media is a
  risk independent of the proxy and of the provider's policy.
- A residential or ISP IP does not guarantee that YouTube will not ask "sign
  in to confirm you're not a bot": cookies, yt-dlp version and request pattern
  still count. That is why the rollout in section 5 starts with one account.

## 7. Decisions needed before starting

1. **Provider and monthly budget** for one static residential IP per account
   (how many accounts: currently the entries in `YOUTUBE_COOKIE_SECRET_IDS`).
2. **Direct fallback** when a proxy is down: keep the recommended "off"
   (users see `YOUTUBE_BLOCKED` until another account works), or allow direct?
3. **Large Media Downloader files** if the plan is metered per GB: cap the
   quality (for example 720p) or the length when proxies are on?
