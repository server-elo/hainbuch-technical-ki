#!/usr/bin/env python3
"""In-place PNG optimizer for oversized HAINBUCH catalog & public/hero-img assets.
Resizes images larger than MAX_DIM and applies palette-quantized PNG compression
while preserving alpha transparency and exact filenames so zero links break.
"""
import os
import sys
import tempfile
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIRS = [os.path.join(ROOT, "catalog"), os.path.join(ROOT, "public", "hero-img")]
MAX_DIM = 760
THRESHOLD_BYTES = 160_000
DRY = "--dry-run" in sys.argv


def optimize_png(path: str) -> tuple[int, int]:
    orig_size = os.path.getsize(path)
    if orig_size <= THRESHOLD_BYTES:
        return orig_size, orig_size

    with Image.open(path) as im:
        im.load()
        w, h = im.size
        if max(w, h) > MAX_DIM:
            im.thumbnail((MAX_DIM, MAX_DIM), Image.Resampling.LANCZOS)

        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        if has_alpha:
            rgba = im.convert("RGBA")
            # FASTOCTREE handles RGBA alpha channel cleanly in Pillow
            quant = rgba.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
        else:
            rgb = im.convert("RGB")
            quant = rgb.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)

        fd, tmp_path = tempfile.mkstemp(suffix=".png", dir=os.path.dirname(path))
        os.close(fd)
        try:
            quant.save(tmp_path, format="PNG", optimize=True, compress_level=9)
            new_size = os.path.getsize(tmp_path)
            if new_size < orig_size and new_size > 2000:
                if DRY:
                    os.remove(tmp_path)
                else:
                    os.replace(tmp_path, path)
                return orig_size, new_size
            os.remove(tmp_path)
            return orig_size, orig_size
        except Exception:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            raise


def main():
    total_before = 0
    total_after = 0
    changed = 0
    for d in DIRS:
        if not os.path.isdir(d):
            continue
        for fn in sorted(os.listdir(d)):
            if not fn.lower().endswith(".png"):
                continue
            p = os.path.join(d, fn)
            if not os.path.isfile(p):
                continue
            b, a = optimize_png(p)
            total_before += b
            total_after += a
            if a < b:
                changed += 1
                print(f"[optimize_media] {os.path.relpath(p, ROOT)}: {b//1024}KB -> {a//1024}KB (-{100*(b-a)//b}%)")
    saved_mb = (total_before - total_after) / 1048576
    print(f"[optimize_media] Done ({'dry-run' if DRY else 'applied'}): {changed} files optimized, saved {saved_mb:.2f} MB ({total_before/1048576:.2f} MB -> {total_after/1048576:.2f} MB)")


if __name__ == "__main__":
    main()
