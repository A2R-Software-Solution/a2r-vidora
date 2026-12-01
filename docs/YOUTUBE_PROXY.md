# YouTube residential proxies: setup and runbook

Status: code finished on branch `feat/youtube-residential-proxy`; **needs real
proxies before it does anything**. Plan: `plan/PHASE_1_RESIDENTIAL_PROXY.md`.

With proxies on, every request to YouTube for a cookie account leaves through
**that account's own** static IP, instead of a Cloud Run IP. Everything is off
until the secret below exists and the switch is turned on.

## 1. The proxy secret (placeholders: replace every UPPERCASE word)

Create one Secret Manager secret, for example `youtube-proxies`, whose value is
JSON. The keys under `accounts` are **the names of the cookie secrets** from
`YOUTUBE_COOKIE_SECRET_IDS`:

```json
{
  "accounts": {
    "YOUR-COOKIE-SECRET-1": "http://USERNAME:PASSWORD@PROXY_HOST:PORT",
    "YOUR-COOKIE-SECRET-2": "http://USERNAME:PASSWORD@PROXY_HOST:PORT"
  }
}
```

- Use the scheme your provider gives: `http`, `https`, `socks5` or `socks5h`.
- If the user name or password contains `@`, `:`, `/`, `#` or `%`, URL-encode it
  (`@` becomes `%40`).
- An account that is not listed reaches YouTube directly, exactly as before.
  That is how the rollout starts: only the primary account gets a proxy.
- One proxy IP per cookie account. Do not share one IP between accounts.
- The URLs hold passwords. Never put them in the repository, chat or tickets.

## 2. Settings

| Setting | Where | Meaning |
|---|---|---|
| `YOUTUBE_PROXY_SECRET_ID` | Cloud Run env | Name of the secret above. Empty = no proxies |
| `YOUTUBE_PROXY_ENABLED` | env, then admin **Settings → YouTube proxy** | 1 = use the proxies, 0 = off. The admin value reaches every server within 30 s: this is the **kill switch** |
| `YOUTUBE_PROXY_DIRECT_FALLBACK` | env, then admin Settings | 0 (recommended) = when an account's proxy fails, that account is **never** used from the server's own IP. 1 = try it once without the proxy |

The server's service account needs `roles/secretmanager.secretAccessor` on the
proxy secret, as it has on the cookie secrets.

## 3. Switching on

1. Deploy the branch and run `alembic upgrade head` (adds proxy columns to the
   account health table).
2. Create the proxy secret (section 1) with **one** account listed. Set
   `YOUTUBE_PROXY_SECRET_ID` on Cloud Run.
3. Test it, still switched off:
   ```
   cd functions
   venv/Scripts/python.exe -m scripts.check_youtube_proxies
   ```
   It prints each proxy's host, its exit IP, and a metadata probe of a public
   video. No password is printed. The exit IP must be the provider's IP in the
   country you bought.
4. **Check the PO token** (open item 1.5, below) on staging.
5. In admin **Settings → YouTube proxy**, set "Use the proxies" to 1.
6. Watch admin **YouTube accounts** for 2–3 days: *Proxy errors*, *Refused*,
   *Data*. If refusals drop, add the other accounts to the secret.
7. Anything wrong: set "Use the proxies" to 0. Within 30 s all servers go back
   to the old behaviour.

## 4. What happens when something fails

| Event | Result |
|---|---|
| YouTube refuses the account ("not a bot") | Account set aside 10 min, next account tried (as before) |
| The account's proxy fails (down, wrong password, timeout) | Account set aside **2 min**, next account tried. Counted as *Proxy errors*; users see the same "YouTube blocked, try later" if every account fails |
| The proxy secret cannot be read | The call fails (users see "try later") unless direct fallback is on |
| Proxy URL in an error or log line | Shown as `scheme://***@host`; the password is removed before logging |

The admin tab **YouTube accounts** shows, per account: proxy host, successes,
refusals, proxy errors, rotations, *Data* (roughly what its downloads saved to
disk, close to what a per-GB proxy bills), and the last time of each.

## 5. Not verified yet

- **PO token and the proxy (task 1.5).** The PO-token server (bgutil) may check
  that the token is used from the IP that asked for it. Whether the plugin
  passes yt-dlp's proxy on to the server could not be tested without a real
  proxy and the staging PO-token service. Test: with one proxy on, download a
  public video and watch for token errors. If they appear, route the PO-token
  server's own traffic through the same proxy.
- **Command-line downloads and the proxy.** Shorts and Song Merger sections use
  yt-dlp's command line with `--download-sections`, which hands the media
  download to FFmpeg. yt-dlp passes its proxy on to FFmpeg, but check on the
  first real run that the section download shows up on the provider's traffic
  meter and not as direct traffic.
