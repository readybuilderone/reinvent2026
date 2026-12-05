"""Download English captions for every video in transcripts/videos.json that has none yet.

Run from the repo root on a machine YouTube does not block (a home network works):
    python3 -m pip install -U yt-dlp
    python3 scripts/fetch_captions.py
Writes transcripts/raw/<video>.json (caption events plus video metadata). Safe to rerun.
"""
import json
import pathlib
import sys
import urllib.request

import yt_dlp

ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = ROOT / "transcripts" / "raw"


def pick_track(info):
    # Uploaded captions are human-edited and punctuated; auto captions are the fallback.
    for kind, tracks in (("manual", info.get("subtitles") or {}), ("auto", info.get("automatic_captions") or {})):
        for lang in ("en", "en-US", "en-GB"):
            for t in tracks.get(lang, []):
                if t.get("ext") == "json3":
                    return kind, lang, t["url"]
    return None


def fetch(video):
    with yt_dlp.YoutubeDL({"quiet": True, "skip_download": True}) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video}", download=False)
    track = pick_track(info)
    if not track:
        raise RuntimeError("no English caption track")
    kind, lang, url = track
    with urllib.request.urlopen(url, timeout=60) as r:
        events = json.load(r)["events"]
    return {
        "video": video,
        "title": info.get("title"),
        "channel": info.get("channel"),
        "duration": info.get("duration"),
        "uploadDate": info.get("upload_date"),
        "captionKind": kind,
        "captionLang": lang,
        "events": events,
    }


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    failed = 0
    for entry in json.loads((ROOT / "transcripts" / "videos.json").read_text()):
        out = RAW / f"{entry['video']}.json"
        if out.exists():
            print(f"skip   {entry['session']} {entry['video']} (already fetched)")
            continue
        try:
            data = fetch(entry["video"])
        except Exception as e:  # report and continue so one bad video does not block the rest
            failed += 1
            print(f"FAILED {entry['session']} {entry['video']}: {e}")
            continue
        out.write_text(json.dumps(data, ensure_ascii=False))
        print(f"saved  {entry['session']} {entry['video']} {data['captionKind']} captions, {len(data['events'])} events")
    sys.exit(1 if failed else 0)


main()
