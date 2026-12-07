"""Destroys old Secret Manager versions of the YouTube cookie secrets.

The server keeps each secret trimmed on every save, a few versions at a time.
This clears a backlog in one go. Without --apply it only reports counts.

Run from functions, with the same environment as the server
(GCP_PROJECT_ID, YOUTUBE_COOKIE_SECRET_IDS) and credentials that may list and
destroy secret versions:

    venv/Scripts/python.exe -m scripts.prune_cookie_versions
    venv/Scripts/python.exe -m scripts.prune_cookie_versions --apply

Destroying a version cannot be undone. Cookie values are never printed.
"""
import argparse

from app.core.config import settings
from app.integration import secret_manager_client as secrets


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="destroy the old versions (default: report only)")
    parser.add_argument("--keep", type=int, default=settings.cookie_versions_kept,
                        help="newest enabled versions to keep per secret (at least 2; default %(default)s)")
    args = parser.parse_args()
    if args.keep < 2:
        parser.error("--keep must be at least 2, so a bad rotation can still be rolled back")
    if not settings.youtube_cookie_secret_ids:
        parser.error("YOUTUBE_COOKIE_SECRET_IDS is empty")

    for secret_id in settings.youtube_cookie_secret_ids:
        old = secrets.old_versions(secret_id, args.keep)
        if not args.apply:
            print(f"{secret_id}: {len(old)} enabled versions older than the newest {args.keep} would be destroyed")
            continue
        destroyed = secrets.destroy_versions(old)
        print(f"{secret_id}: destroyed {destroyed} of {len(old)} old versions, kept the newest {args.keep}")
    if not args.apply:
        print("Nothing was changed. Run again with --apply to destroy them.")


if __name__ == "__main__":
    main()
