"""WhynotFree "long clip cutting": scan a long clip once (edit/long-scan.mjs calls this via lumedit.py).

    lumedit.py scan-words  <audio.pcm> --out-dir <longs/id/words> --lang auto|vi|en [--block 300]
    lumedit.py scan-visual <preview.mp4> --out <longs/id/visual.json> [--fps 5]

scan-words: raw 16 kHz mono s16le audio (np.memmap, never fully loaded into RAM), split into ~5-minute blocks, block edges shifted
to the lowest-energy point within ±10 s. Each block is transcribed with the package's words._hear (whisper large-v3 when
FX_WHISPER is set), offset added, written to part-NNN.json. Blocks that already have a valid file are skipped (resumable after interruption).
Language: --lang auto → listen to 3 samples of 30 s (1/6, 1/2, 5/6 of the length) with detect_language, take the majority; only vi/en are accepted.

scan-visual: read the preview at 5 frames/s (ffmpeg pipe), MediaPipe FaceDetector takes up to 4 faces/frame, difference between
consecutive frames (64×36 grayscale image) to find cuts, sample 1 frame/s to find black bars (content box).
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path

import numpy as np

RATE = 16000
PART_VERSION = 1


def _emit(kind: str, obj: dict) -> None:
    print(f"@{kind} " + json.dumps(obj, ensure_ascii=False), flush=True)


def progress(step: str, **kw) -> None:
    _emit("progress", {"step": step, **kw})


def _pcm(path: Path) -> np.memmap:
    n = os.path.getsize(path) // 2
    if n < RATE:
        raise ValueError("audio too short (under 1 second)")
    return np.memmap(path, dtype=np.int16, mode="r", shape=(n,))


def _floats(mm: np.memmap, a: int, b: int) -> np.ndarray:
    return np.asarray(mm[max(0, a):max(0, b)], dtype=np.float32) / 32768.0


def block_edges(mm: np.memmap, block: float = 300.0, search: float = 10.0) -> list[float]:
    """Block edges (seconds): nominally every `block` seconds, shifted to the quietest 100 ms window within ±search seconds."""
    total = len(mm) / RATE
    edges = [0.0]
    t = block
    win = int(0.1 * RATE)
    while t < total - block * 0.3:  # don't let the last block be too short
        a = max(edges[-1] + block * 0.5, t - search)
        b = min(total, t + search)
        x = _floats(mm, int(a * RATE), int(b * RATE))
        k = len(x) // win
        if k < 1:
            cut = t
        else:
            e = (x[: k * win].reshape(k, win) ** 2).mean(axis=1)
            cut = a + (int(np.argmin(e)) + 0.5) * 0.1
        edges.append(round(cut, 2))
        t = cut + block
    edges.append(round(total, 3))
    return edges


def detect_lang(engine, mm: np.memmap) -> tuple[str, float, dict]:
    total = len(mm) / RATE
    votes: dict[str, int] = {}
    probs: dict[str, float] = {}
    for share in (1 / 6, 1 / 2, 5 / 6):
        mid = total * share
        a = max(0.0, mid - 15)
        x = _floats(mm, int(a * RATE), int(min(total, a + 30) * RATE))
        if len(x) < RATE * 3:
            continue
        lang, prob, allp = engine.detect_language(audio=x)
        votes[lang] = votes.get(lang, 0) + 1
        for code, p in allp or []:
            probs[code] = probs.get(code, 0.0) + float(p)
    if not votes:
        raise ValueError("not enough audio to detect the language")
    best = max(votes, key=lambda k: (votes[k], probs.get(k, 0.0)))
    n = sum(votes.values())
    return best, round(probs.get(best, 0.0) / n, 3), votes


def cmd_scan_words(pcm: Path, out_dir: Path, lang: str, block: float) -> dict:
    from fx.core import words as wordsmod

    out_dir.mkdir(parents=True, exist_ok=True)
    mm = _pcm(pcm)
    total = len(mm) / RATE
    t0 = time.time()
    progress("load", note=f"model {os.environ.get('FX_WHISPER') or 'small.en'}")
    engine = wordsmod._engine("small.en")
    t_load = time.time() - t0
    lang_prob = None
    if lang == "auto":
        progress("lang", note="listening to 3 samples of 30 s")
        lang, lang_prob, votes = detect_lang(engine, mm)
        progress("lang", lang=lang, prob=lang_prob, votes=votes)
        if lang not in ("vi", "en"):
            raise ValueError(f"clip speaks '{lang}': only Vietnamese (vi) and English (en) are supported; choose the language manually if detection is wrong")
    wordsmod.LANG = lang  # prompt, hallucinated sentences, filler words per language (words.py reads this variable at runtime)
    model = wordsmod.model_key("small.en")
    bf = out_dir / "blocks.json"
    edges = None
    if bf.exists():
        try:
            d = json.loads(bf.read_text(encoding="utf-8"))
            if abs(float(d.get("total", -1)) - total) < 0.01 and float(d.get("block", 0)) == block:
                edges = [float(x) for x in d["edges"]]
        except (ValueError, KeyError, TypeError):
            edges = None
    if edges is None:
        edges = block_edges(mm, block)
        bf.write_text(json.dumps({"total": round(total, 3), "block": block, "edges": edges}), encoding="utf-8")
    nb = len(edges) - 1
    done = 0
    heard_s = 0.0
    n_words = 0
    for k in range(nb):
        a, b = edges[k], edges[k + 1]
        part = out_dir / f"part-{k:03d}.json"
        if part.exists():
            try:
                d = json.loads(part.read_text(encoding="utf-8"))
                if (d.get("version") == PART_VERSION and d.get("lang") == lang and d.get("model") == model
                        and abs(d.get("start", -1) - a) < 0.01 and abs(d.get("end", -1) - b) < 0.01):
                    done += 1
                    n_words += len(d.get("words") or [])
                    progress("words", done=done, total=nb, sec=round(b, 1), skipped=True)
                    continue
            except (ValueError, KeyError, TypeError):
                pass
        t = time.time()
        x = _floats(mm, int(round(a * RATE)), int(round(b * RATE)))
        ws, _text = wordsmod._hear(engine, x)
        rows = []
        for w in ws:
            s, e = round(a + float(w.start), 3), round(a + float(w.end), 3)
            if e <= a - 0.05 or s >= b + 0.05:
                continue
            rows.append({"w": w.text, "s": s, "e": max(e, s), "p": round(float(w.prob), 3)})
        dt = time.time() - t
        heard_s += dt
        n_words += len(rows)
        tmp = part.with_suffix(".json.part")
        tmp.write_text(json.dumps({"version": PART_VERSION, "block": k, "start": a, "end": b, "lang": lang, "model": model,
                                   "device": wordsmod.DEVICE, "seconds": round(dt, 2), "words": rows},
                                  ensure_ascii=False), encoding="utf-8")
        tmp.replace(part)
        done += 1
        progress("words", done=done, total=nb, sec=round(b, 1), took=round(dt, 1))
    return {"lang": lang, "langProb": lang_prob, "model": model, "blocks": nb, "words": n_words, "duration": round(total, 3),
            "device": wordsmod.DEVICE, "seconds": {"load": round(t_load, 1), "words": round(heard_s, 1), "total": round(time.time() - t0, 1)}}


def _probe(path: Path) -> tuple[int, int, float]:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration",
                          "-of", "json", str(path)], capture_output=True, text=True)
    if out.returncode != 0:
        raise ValueError(f"ffprobe could not read {path}")
    j = json.loads(out.stdout)
    s = j["streams"][0]
    return int(s["width"]), int(s["height"]), float(j["format"]["duration"])


def _cuts(diffs: list[float], fps: float) -> list[float]:
    """Scene cuts: frame changes completely versus the previous frame, many times the usual change level around it (±1 s), and ≥ 12/255."""
    d = np.array(diffs, np.float32)
    out: list[float] = []
    r = max(2, int(round(fps)))
    for i in range(1, len(d)):
        if d[i] < 12:
            continue
        around = np.concatenate([d[max(1, i - r):i], d[i + 1:i + 1 + r]])
        base = float(np.median(around)) if len(around) else 0.0
        if d[i] >= max(12.0, 3.0 * base):
            t = round(i / fps, 2)
            if not out or t - out[-1] > 0.5:
                out.append(t)
    return out


def cmd_scan_visual(preview: Path, out: Path, fps: float = 5.0) -> dict:
    import cv2

    from fx.core.face import quiet_native
    from fx.core.models import vision_path

    with quiet_native():
        import mediapipe as mp
        from mediapipe.tasks import python as mp_tasks
        from mediapipe.tasks.python import vision

    t0 = time.time()
    w, h, dur = _probe(preview)
    dw = min(480, w)
    dw -= dw % 2
    dh = int(round(h * dw / w / 2)) * 2
    sx, sy = w / dw, h / dh
    total = max(1, int(dur * fps))
    proc = subprocess.Popen(["ffmpeg", "-v", "error", "-nostdin", "-i", str(preview), "-vf", f"fps={fps},scale={dw}:{dh}",
                             "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    size = dw * dh * 3
    faces = []
    diffs: list[float] = []
    prev = None
    rowmax = np.zeros(dh, np.uint8)
    colmax = np.zeros(dw, np.uint8)
    seen = 0
    last_pct = -1
    with quiet_native():
        options = vision.FaceDetectorOptions(base_options=mp_tasks.BaseOptions(model_asset_path=str(vision_path("face"))),
                                             running_mode=vision.RunningMode.VIDEO, min_detection_confidence=0.5)
        detector = vision.FaceDetector.create_from_options(options)
    try:
        i = 0
        while True:
            buf = proc.stdout.read(size)
            if not buf or len(buf) < size:
                break
            frame = np.frombuffer(buf, np.uint8).reshape(dh, dw, 3)
            t = i / fps
            res = detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(frame)), int(round(t * 1000)))
            boxes = []
            for d in res.detections:
                b = d.bounding_box
                boxes.append([int(round(b.origin_x * sx)), int(round(b.origin_y * sy)), int(round(b.width * sx)), int(round(b.height * sy)),
                              round(float(d.categories[0].score) if d.categories else 0.0, 2)])
            if boxes:
                boxes.sort(key=lambda x: -x[2] * x[3])
                faces.append([round(t, 2), boxes[:4]])
            gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
            small = cv2.resize(gray, (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)
            diffs.append(0.0 if prev is None else float(np.abs(small - prev).mean()))
            prev = small
            if i % max(1, int(fps)) == 0:
                np.maximum(rowmax, gray.max(axis=1), out=rowmax)
                np.maximum(colmax, gray.max(axis=0), out=colmax)
                seen += 1
            i += 1
            pct = min(99, int(100 * i / total))
            if pct != last_pct and pct % 2 == 0:
                last_pct = pct
                progress("visual", pct=pct)
    finally:
        detector.close()
        proc.stdout.close()
        proc.wait()
    frames = i
    rows = np.where(rowmax > 40)[0]
    cols = np.where(colmax > 40)[0]
    box = [0, 0, w, h]
    if seen and len(rows) and len(cols):
        box = [int(cols[0] * sx), int(rows[0] * sy), int((cols[-1] + 1 - cols[0]) * sx), int((rows[-1] + 1 - rows[0]) * sy)]
    data = {"version": 1, "fps": fps, "frames": frames, "frame": [w, h], "duration": round(dur, 3), "contentBox": box,
            "faces": faces, "shots": _cuts(diffs, fps),
            "sourceCaptions": {"value": None, "score": None, "by": None, "band": None},
            "seconds": round(time.time() - t0, 1)}
    tmp = out.with_suffix(".json.part")
    tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out)
    return {"out": str(out), "frames": frames, "faceFrames": len(faces), "shots": len(data["shots"]), "seconds": data["seconds"]}
