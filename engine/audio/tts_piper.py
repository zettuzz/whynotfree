"""Reads a list of sentences with Piper (VITS voices as ONNX, CPU-only - built for low-end devices).

  python engine/audio/tts_piper.py <jobs.json>
  jobs.json: [{"text": "...", "out": "path/file.wav", "voice": "tl_PH-filipino-medium"}, ...]
Voices are <lang>_<REGION>-<name>-<quality>. The voice files (voice.onnx + voice.onnx.json) live in
~/.whynotfree/piper (or WHYNOTFREE_PIPER_DIR) and are downloaded on first use from Hugging Face.
Prints one JSON line per finished sentence: {"out": ..., "ok": true} or {"out": ..., "ok": false, "error": ...}.
Install: pip install piper-tts   (ONNX runtime; no GPU needed)
"""
import json
import os
import sys
import urllib.request
import wave

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HOME = os.environ.get("WHYNOTFREE_PIPER_DIR") or os.path.join(os.path.expanduser("~"), ".whynotfree", "piper")
HF = "https://huggingface.co/{repo}/resolve/main/{file}"
# Community voices that are not in Piper's official voice list: voice id -> (HF repo, file prefix)
COMMUNITY = {
    "tl_PH-filipino-medium": ("IhorShevchuk/piper-voice-tl-filipino", "tl_PH-filipino-medium-model"),
}


def download(url, dst):
    print(f"piper: downloading {os.path.basename(dst)} ...", file=sys.stderr, flush=True)
    with urllib.request.urlopen(url, timeout=120) as r, open(dst + ".part", "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    os.replace(dst + ".part", dst)


def voice_files(voice):
    """(onnx path, json path), downloading them on first use."""
    os.makedirs(HOME, exist_ok=True)
    model = os.path.join(HOME, voice + ".onnx")
    config = model + ".json"
    if os.path.exists(model) and os.path.exists(config):
        return model, config
    if voice in COMMUNITY:
        repo, prefix = COMMUNITY[voice]
        for suffix, dst in ((".onnx", model), (".onnx.json", config)):
            if not os.path.exists(dst):
                download(HF.format(repo=repo, file=prefix + suffix), dst)
    else:
        # Official voice: en/en_US/lessac/medium/en_US-lessac-medium.onnx on rhasspy/piper-voices
        parts = voice.split("-")
        if len(parts) < 3:
            raise SystemExit(f'piper: voice "{voice}" is not <lang>_<REGION>-<name>-<quality> and not a known community voice ({", ".join(COMMUNITY)})')
        lang_region, name, quality = parts[0], parts[1], "-".join(parts[2:])
        code = lang_region.split("_")[0]
        for suffix, dst in ((".onnx", model), (".onnx.json", config)):
            if not os.path.exists(dst):
                download(HF.format(repo="rhasspy/piper-voices", file=f"{code}/{lang_region}/{name}/{quality}/{voice}{suffix}"), dst)
    return model, config


def synthesize(voice_obj, text, out):
    with wave.open(out, "wb") as w:
        if hasattr(voice_obj, "synthesize_wav"):
            # piper-tts 1.7+: text + an open wave file
            voice_obj.synthesize_wav(text, w)
            return
        # older builds: a generator of chunks with raw 16-bit audio
        sr = getattr(getattr(voice_obj, "config", None), "sample_rate", 22050)
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        for chunk in voice_obj.synthesize(text):
            w.writeframes(chunk.audio_int16_bytes)


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        jobs = json.load(f)
    try:
        from piper_tts import PiperVoice  # piper-tts >= 1.8 (the old name still works until 2.0)
    except ImportError:
        from piper import PiperVoice

    loaded = {}

    def voice_of(vid):
        if vid not in loaded:
            model, _ = voice_files(vid)
            loaded[vid] = PiperVoice.load(model)
        return loaded[vid]

    for j in jobs:
        voice = j.get("voice") or "tl_PH-filipino-medium"
        err = None
        try:
            os.makedirs(os.path.dirname(j["out"]) or ".", exist_ok=True)
            synthesize(voice_of(voice), j["text"], j["out"])
        except Exception as e:  # noqa: BLE001
            err = f"{type(e).__name__}: {e}"
        print(json.dumps({"out": j["out"], "ok": err is None, "error": err}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
