#!/usr/bin/env python3
"""Draw the app icon (crescent moon on a night gradient) as PNGs. No dependencies."""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "web" / "icons"
TOP, BOTTOM = (34, 28, 58), (18, 16, 32)
MOON = (244, 201, 139)


def png(path: Path, size: int, rows: list[bytes]) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    raw = b"".join(b"\x00" + r for r in rows)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def draw(size: int, moon_scale: float) -> list[bytes]:
    c = size / 2
    r = size * 0.30 * moon_scale
    cut_dx, cut_dy, cut_r = r * 0.45, -r * 0.30, r * 0.85
    aa = max(size / 256, 0.75)
    rows = []
    for y in range(size):
        t = y / (size - 1)
        bg = [TOP[i] + (BOTTOM[i] - TOP[i]) * t for i in range(3)]
        row = bytearray()
        for x in range(size):
            dx, dy = x + 0.5 - c, y + 0.5 - c
            inside = min(1.0, max(0.0, (r - math.hypot(dx, dy)) / aa + 0.5))
            outside_cut = min(1.0, max(0.0, (math.hypot(dx - cut_dx, dy - cut_dy) - cut_r) / aa + 0.5))
            a = inside * outside_cut
            row += bytes(round(bg[i] * (1 - a) + MOON[i] * a) for i in range(3))
        rows.append(bytes(row))
    return rows


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    png(OUT / "icon-192.png", 192, draw(192, 1.0))
    png(OUT / "icon-512.png", 512, draw(512, 1.0))
    png(OUT / "maskable-512.png", 512, draw(512, 0.8))  # keeps the moon inside the safe zone
    png(OUT / "apple-touch-icon.png", 180, draw(180, 1.0))
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))
