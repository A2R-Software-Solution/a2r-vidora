# YouTube Download Reliability Plan

Status: **Phase 0 done in code (2026-12-01), not yet deployed**; Phases 1–4 planned · Created: 2026-12-01

Goal: stop YouTube cookie sessions from dying quickly, stop users seeing
`YOUTUBE_BLOCKED`, and lower how often we ask YouTube for the same media.

---

## 1. How downloads work today

Every YouTube fetch goes through **yt-dlp** (Python API or CLI), running on
Cloud Run.

| Piece | Where | Role |
|---|---|---|
| Cookies | Secret Manager, `youtube_cookie_secret_ids` (several accounts) | Logged-in session so YouTube does not ask "Sign in, not a bot" |
| PO token | `pot_provider_url` (bgutil server) | Proof-of-Origin token for YouTube |
| Deno | `js_runtimes` | Solves YouTube's player JS (signature / n-challenge) |
| FFmpeg | system | mp3 extraction, video+audio merge, section cuts |
| Proxy | **none** | All requests leave from Cloud Run's datacenter IPs |

### Cookie lifecycle
Code: `functions/app/pipeline/youtube_downloader.py` (`_cookie_session`,
`with_cookie_failover`) and `functions/app/integration/secret_manager_client.py`.

1. `get_youtube_cookie()` picks the first account not cooling down. The content
   is cached in instance memory for `cookie_cache_ttl_seconds` (30 min).
2. The cookie is written to a temp `cookies.txt` that yt-dlp uses.
3. If the call succeeds and yt-dlp rewrote the file (YouTube rotated the
   session), the new version is saved back to Secret Manager.
4. On a bot challenge (`YouTubeBotChallengeError`) the account cools down for
   10 minutes and the call is retried with the next account.
5. If all accounts fail, the user gets `YOUTUBE_BLOCKED`.
6. The temp cookie file is always deleted.

### Where YouTube is called

| Feature | File | What is downloaded | Failover | Reuse |
|---|---|---|---|---|
| Video analysis | `pipeline/youtube_downloader.py` | best audio → mp3 | yes | yes, a finished analysis of the same video is reused (`services/video_service.py`, `analysis_reused`) |
| Media Downloader | `pipeline/media_downloader.py` | probe, then chosen quality (mp4/mp3) | yes | **no** |
| Shorts render | `pipeline/short_renderer.py` (CLI) | only `[start, end]`, ≤720p | yes | **no** |
| Song Merger Pro source | `pipeline/audio_source.py` | full best audio, stored in GCS | yes | yes, the stored original is used for the merge |
| Song Merger simple merge | `pipeline/audio_merger.py` (CLI) | only `[start, end]` of each track | **no** | no |

### Weak points
1. **Cookie cache race.** When YouTube rotates a session, only the instance that
   ran the call updates its cache. Other instances keep using the old cookie for
   up to 30 minutes. YouTube treats reuse of a rotated cookie as suspicious and
   can kill the whole session. This is the most likely reason cookies die fast.
2. **No failover in Song Merger simple merge.** `audio_merger.py` calls
   `get_youtube_cookie()` directly, so a refused account is neither cooled down
   nor replaced by the next one.
3. **Datacenter IP + logged-in cookies.** Google Cloud IP ranges are already
   suspicious to YouTube, and Cloud Run's egress IP changes, so one cookie is
   seen from many IPs.
4. **All load on a few accounts.** As traffic grows, every account ends up in
   cooldown at the same time.

---

## 2. What public downloader sites do (for reference)

From reading the public JS of savefrom.net and vidssave.com:

- **savefrom.net:** the browser POSTs the link to `worker.savefrom.net/savefrom.php`
  (`sf_token`, `sf_ts`); a captcha (`/api/captcha`) protects their worker from
  bots; conversions run as tasks on `du.sf-converter.com` with status polling
  and cancel. The site pushes a browser extension / APK that extracts in the
  user's own browser, from the user's own IP.
- **vidssave.com:** a Next.js front end with an obfuscated, request-signing SDK
  (`parseLink → createDownload → watchProgress(task_id) → cancelDownload`), so
  extraction is server-side in a task queue. It also pushes an app/extension.

How their servers talk to YouTube is not visible from the JS. Common industry
practice (**assumption, not verified**): residential/mobile proxy pools,
mostly logged-out requests with PO tokens, accounts only as a fallback, caching
popular files, and moving work to the user's device.

---

## 3. Plan

### Phase 0: Free fixes (do first, no cost)

- [x] **0.1 Fix the cookie cache race.** Done with (a): `COOKIE_CACHE_TTL_SECONDS=60`; production must set it too. Make every instance use the latest
  cookie version after a rotation. Options:
  - (a) cut the cookie cache TTL to about 1 minute (simple; a few more Secret
    Manager reads), **recommended to start**;
  - (b) one account used by one instance at a time (lease/lock in the DB).
- [x] **0.2 Add `with_cookie_failover` to Song Merger simple merge**
  (`pipeline/audio_merger.py`, `merge_audio`). The cooldown and next-account
  retry then behave as in the other features.
- [x] **0.3 Cookie export runbook.** `docs/YOUTUBE_COOKIES.md`; the steps also show on the admin tab. Log in inside a private/incognito window,
  export cookies, close the window, and never open that session in a browser
  again. Write it up in `docs/` and link it from the admin panel.
- [x] **0.4 Account health monitoring.** Table `youtube_account_health`, `GET /admin/youtube-accounts`, admin tab **YouTube accounts**. Log success/failure per account and the
  last refusal time, and show it in the admin panel, so a dying account is seen
  before users hit `YOUTUBE_BLOCKED`.
- [x] **0.5 Clean up old Secret Manager versions.** Done with (b) + (c): after each saved rotation the server destroys enabled versions beyond the newest `COOKIE_VERSIONS_KEPT` (default 5), at most 20 per save; only a change in cookie values is saved; `scripts/prune_cookie_versions.py` clears a backlog. Disabled versions are left alone. `update_youtube_cookie`
  adds a new secret version every time YouTube rotates a session, and old
  versions are never disabled or destroyed. Each enabled version is billed
  every month, and a busy account can pile up thousands. Options:
  - (a) after adding a new version, destroy the version that was just read
    (use the version name from `access_secret_version`'s response). Ignore
    "already destroyed" errors, which happen when two instances rotate at once;
  - (b) a scheduled job that keeps the newest few versions of each cookie
    secret and destroys the rest (keep a few so a bad rotation can be rolled
    back by hand), **recommended**;
  - (c) only save a rotation when the cookie values changed, not just the file
    header or line order, so fewer versions are made in the first place.
    Combines with (a) or (b).

  The service account then needs permission to destroy versions
  (`secretmanager.versions.destroy`). Check the current version count first
  (`gcloud secrets versions list <secret>`) to see how big the problem is.

Done when: cookie accounts last noticeably longer (measure with 0.4), a bot
challenge in Song Merger simple merge moves to the next account, and each
cookie secret keeps only a few enabled versions.

### Phase 1: Residential proxy

Detailed plan: `PHASE_1_RESIDENTIAL_PROXY.md` (same folder).
Setup and runbook: `../YOUTUBE_PROXY.md`. Code is on branch `feat/youtube-residential-proxy`; it needs real proxies and the PO-token check before rollout.

- [ ] **1.1 Config.** Add a mapping of cookie account → sticky proxy URL, kept
  in Secret Manager (proxy URLs contain credentials), plus one rotating proxy
  URL for logged-out requests.
- [ ] **1.2 One helper for every yt-dlp call.** Pass `proxy` in all five places:
  analysis, media download, shorts, Song Merger source, Song Merger section
  (both the Python API options and the CLI `--proxy` argument).
- [ ] **1.3 PO token and IP.** Check whether the bgutil PO-token server must see
  the same IP as yt-dlp. If so, route it through the same proxy. Test before
  rollout.
- [ ] **1.4 Bandwidth cost.** Residential proxies bill per GB. Estimate cost per
  feature (1080p Media Downloader video is the most expensive). Consider
  limiting proxy use or quality for very large downloads.

Done when: all YouTube traffic leaves through the proxy, each cookie account
always uses its own IP, and the bot-challenge rate drops.

### Phase 2: Fallback order

- [ ] **2.1 New order:** logged out + PO token + rotating proxy → cookie account
  with its sticky proxy → next cookie account.
- [ ] **2.2 Choose the next step from the error:** a bot challenge moves to a
  cookie account; age-restricted or members-only content goes straight to a
  cookie account.

Only worth doing after Phase 1: from a datacenter IP, logged-out requests fail
almost every time.

Done when: most public videos download without touching any cookie account.

### Phase 3: Cache layer

- [ ] **3.1 Media Downloader.** Store the file in GCS under
  `video_id + quality`, with a lifetime set by a GCS lifecycle rule (for example
  24 h). A repeat request is served from GCS.
- [ ] **3.2 Shorts.** Several shorts are often made from one video. Cache the
  720p source per video (or per section) so YouTube is asked once.
- [ ] **3.3 Leave Song Merger and analysis as they are.** Both already reuse
  stored results.
- [ ] **3.4 Policy check.** Confirm storage cost and that keeping downloaded
  files for a short time fits the privacy policy.

Done when: a repeat download of the same video and quality makes no YouTube
request.

### Phase 4: Optional, later

- [ ] **4.1 Browser extension path** (as savefrom does): extract in the user's
  browser from the user's IP. Large effort; consider only if traffic outgrows
  the proxy budget.

---

## 4. Decisions needed

1. **Proxy provider and monthly budget.** Cheaper: IPRoyal, Webshare. More
   reliable and more expensive: Bright Data, Oxylabs.
2. **Phase 0.1 approach:** (a) short TTL or (b) per-account lease.
3. **Cache lifetime** for Phase 3, and whether storing downloaded files in GCS
   is acceptable (cost, privacy policy).

## 5. Not recommended

- **Using other downloader sites' APIs** (for example by deobfuscating
  vidssave's SDK). The requests are signed, they will break it, and it means
  riding on their backend.
- **Cloud NAT static egress IP as the main fix.** The IP stays the same, but all
  traffic lands on one datacenter IP; if it is flagged, everything stops at once.
