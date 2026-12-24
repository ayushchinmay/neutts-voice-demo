"""Downloads NeuTTS Mini 1's three model files from Hugging Face, checks them, and cuts them into the parts the site serves.

First accept the terms at https://huggingface.co/neuphonic/neutts-mini-1 and run `hf auth login`. Then:
    python tools/get_models.py
"""
import hashlib
import json
from pathlib import Path

from huggingface_hub import hf_hub_download

REPO = "neuphonic/neutts-mini-1"
FILES = {
    "backbone": "neutts-backbone-q8_0.gguf",
    "decoder": "neutts-decoder-q8_0.gguf",
    "encoder": "neutts-voice-encoder-q8_0.gguf",
}
PART = 8 * 1024 * 1024
OUT = Path(__file__).resolve().parent.parent / "docs" / "models"

sums = {}
for line in Path(hf_hub_download(REPO, "SHA256SUMS")).read_text().splitlines():
    digest, name = line.split(maxsplit=1)
    sums[name.strip().lstrip("*").removeprefix("./")] = digest

OUT.mkdir(parents=True, exist_ok=True)
manifest = {"model": REPO, "files": {}}
for key, name in FILES.items():
    data = Path(hf_hub_download(REPO, name)).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if sums.get(name) != digest:
        raise SystemExit(f"{name}: its checksum doesn't match SHA256SUMS")
    parts = []
    for i in range(0, len(data), PART):
        piece = data[i:i + PART]
        # the hash in the name means a browser never mixes parts of two versions of the model
        part = f"{key}-{digest[:8]}-{i // PART:02}.bin"
        (OUT / part).write_bytes(piece)
        parts.append({"name": part, "size": len(piece)})
    manifest["files"][key] = {"source": name, "size": len(data), "sha256": digest, "parts": parts}
    print(f"{name}: {len(data) / 1e6:.1f} MB in {len(parts)} parts")
(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1))
