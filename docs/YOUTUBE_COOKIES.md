# YouTube cookie accounts: runbook

The backend downloads from YouTube with yt-dlp, signed in as one of a few
YouTube accounts. Each account's cookies are a Secret Manager secret, listed in
order in `YOUTUBE_COOKIE_SECRET_IDS`. The first is used for every download; the
next is used only while the one before it is refused.

## Checking the accounts

Admin panel → **YouTube accounts**. For each account:

| Column | Meaning |
|---|---|
| Now | `Working`, `Refused last time`, `Not used yet`, or `Removed from config` |
| Succeeded / Refused | Downloads that worked / that YouTube refused ("Sign in to confirm you're not a bot") |
| Rotated | Times YouTube renewed the session and the new cookies were saved to Secret Manager |
| Last success / Last refusal | When each last happened |

A refused account is skipped for 10 minutes by the server that saw the refusal.
An account that stays at `Refused last time` needs new cookies.

## Replacing an account's cookies

1. Open a **private (incognito) window** and sign in to YouTube with that
   account only.
2. In the same window, open youtube.com once and export its cookies in
   **Netscape format** (for example with a "Get cookies.txt" extension that is
   allowed to run in private windows).
3. **Close the private window right away** and never open that session in a
   browser again. A browser that keeps using the session rotates the cookies,
   and the exported copy stops working.
4. In Google Cloud **Secret Manager**, add the file as a **new version** of the
   account's secret (the name shown in the admin panel). Servers pick it up
   within `COOKIE_CACHE_TTL_SECONDS` (60 s).

Never send cookie files over chat or email, and never commit them.

## Old secret versions

Every saved rotation adds a Secret Manager version, and each enabled or disabled
version is billed monthly. After each save the server destroys enabled versions
beyond the newest `COOKIE_VERSIONS_KEPT` (default 5), at most 20 at a time. The
kept ones let you roll back a bad rotation: copy an older version's value and
add it again as a new version, which then becomes `latest`. Disabled versions
are never destroyed automatically.

To clear a large backlog at once (report first, then destroy):

```
cd functions
venv/Scripts/python.exe -m scripts.prune_cookie_versions
venv/Scripts/python.exe -m scripts.prune_cookie_versions --apply
```

The server's service account needs permission to list and destroy versions
(for example the role `roles/secretmanager.secretVersionManager` on the cookie
secrets). Without it, saving still works and the cleanup is only logged as
failed.

## Why sessions die early

- **Stale copies.** When YouTube renews a session, the server that saw it saves
  the new cookies; other servers keep their cached copy for up to
  `COOKIE_CACHE_TTL_SECONDS`. If they use the old cookie, YouTube can end the
  session. Keep this setting short (60 s).
- **Export from a browser that stays open.** See step 3.
- **Datacenter IP.** Cloud Run's IPs are not home IPs, and they change. This is
  addressed by the proxy phase of `docs/plan/YOUTUBE_DOWNLOAD_RELIABILITY.md`.
