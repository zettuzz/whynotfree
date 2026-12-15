"""Fetch/download a template's reference video and extract frames for writing guidance.

The reference video is PRIVATE material on your machine: templates/ref/ and templates/private/
are in .gitignore, never pushed to the repo. Only use videos you shot/made yourself or have the right to use.

Source list: templates/private/refs.json (default) — an array of entries
    {"id": "106", "file": "D:/quay/mau-106.mp4"}          # local file
    {"id": "107", "url": "https://..."}                    # link (downloaded with yt-dlp)
(the old templates/private/manifest.source.json with {"id", "youtube"} is still read).

Per template it writes: templates/ref/<id>/video.mp4, frames/f_01..16.jpg (2 frames/second),
sheet.jpg (4x4 grid, read left→right, top→bottom), audio.m4a, info.json.
Safe to re-run: templates that already have sheet.jpg are skipped.
Usage:
    python tools/fetch_refs.py [id ...]
    python tools/fetch_refs.py --file <video.mp4> <id>     # 1 local video, no refs.json needed
"""
import json, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REF = ROOT / "templates" / "ref"
PRIVATE = ROOT / "templates" / "private"
SOURCES = [PRIVATE / "refs.json", PRIVATE / "manifest.source.json"]


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")


def load_items():
    items, seen = [], set()
    for f in SOURCES:
        if not f.exists():
            continue
        for it in json.loads(f.read_text(encoding="utf-8")):
            if it["id"] in seen:
                continue
            seen.add(it["id"])
            items.append(it)
    return items


def extract(d, vid):
    p = run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=width,height,r_frame_rate,codec_type",
             "-of", "json", str(vid)])
    (d / "info.json").write_text(p.stdout, encoding="utf-8")
    run(["ffmpeg", "-y", "-v", "error", "-i", str(vid), "-vf", "fps=2,scale=540:-2", "-frames:v", "16",
         "-q:v", "3", str(d / "frames" / "f_%02d.jpg")])
    run(["ffmpeg", "-y", "-v", "error", "-i", str(vid), "-vf", "fps=2,scale=360:-2,tile=4x4", "-frames:v", "1",
         "-q:v", "3", str(d / "sheet.jpg")])
    run(["ffmpeg", "-y", "-v", "error", "-i", str(vid), "-vn", "-c:a", "copy", str(d / "audio.m4a")])
    return (d / "sheet.jpg").exists()


def main():
    args = sys.argv[1:]
    if args[:1] == ["--file"]:
        if len(args) != 3:
            sys.exit("Usage: python tools/fetch_refs.py --file <video.mp4> <id>")
        src, rid = Path(args[1]), args[2].zfill(3)
        d = REF / rid
        (d / "frames").mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, d / "video.mp4")
        print("ok" if extract(d, d / "video.mp4") else "FAIL", rid)
        return
    items = load_items()
    if not items:
        sys.exit("No source list yet: create templates/private/refs.json or use --file <video> <id>")
    only = set(a.zfill(3) for a in args)
    ok, fail = 0, []
    for it in items:
        if only and it["id"] not in only:
            continue
        d = REF / it["id"]
        if (d / "sheet.jpg").exists():
            ok += 1
            continue
        (d / "frames").mkdir(parents=True, exist_ok=True)
        vid = d / "video.mp4"
        if not vid.exists():
            if it.get("file"):
                shutil.copyfile(it["file"], vid)
            elif it.get("url"):
                r = run(["yt-dlp", "-q", "--no-playlist", "-f", "bv*[height<=1280][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
                         "--merge-output-format", "mp4", "-o", str(vid), it["url"]])
                if not vid.exists():
                    fail.append((it["id"], "download: " + r.stderr.strip()[-200:]))
                    continue
            else:
                fail.append((it["id"], "missing file/url"))
                continue
        if extract(d, vid):
            ok += 1
            print("ok", it["id"], flush=True)
        else:
            fail.append((it["id"], "ffmpeg"))
    print(f"DONE ok={ok} fail={len(fail)}")
    for f in fail:
        print("FAIL", *f)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
