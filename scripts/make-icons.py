#!/usr/bin/env python3
"""Draw the app icon (a vinyl record with a tonearm on a night gradient) as PNGs. No dependencies."""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "web" / "icons"
TOP, BOTTOM = (40, 31, 66), (17, 15, 30)
VINYL = (22, 20, 28)
GROOVE = (40, 37, 50)
SHEEN = (92, 86, 112)
LABEL_IN, LABEL_OUT = (250, 214, 160), (236, 168, 112)
ARM = (226, 222, 236)
SS = 3  # supersamples per axis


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


def mix(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def seg_dist(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)))
    return math.hypot(px - ax - vx * t, py - ay - vy * t)


def shade(u: float, v: float, k: float, groove: float) -> tuple:
    """Colour at (u, v) in a unit square; k scales the artwork (maskable icons need a smaller one)."""
    col = mix(TOP, BOTTOM, v)
    # Work in artwork space centred slightly left/down so the tonearm fits on the right.
    x, y = (u - 0.5) / k, (v - 0.5) / k
    rx, ry = x + 0.035, y - 0.02
    d = math.hypot(rx, ry)
    R, L = 0.36, 0.135
    if d <= R:
        col = VINYL
        if d > L + 0.02 and d < R - 0.012:
            # fine grooves plus two wider bands between tracks
            if (d / groove) % 1 < 0.35:
                col = mix(VINYL, GROOVE, 0.7)
            if abs(d - 0.235) < 0.004 or abs(d - 0.3) < 0.004:
                col = mix(VINYL, (8, 8, 12), 0.8)
            # soft light reflected across the record
            ang = math.atan2(ry, rx)
            glow = max(0.0, math.cos(2 * (ang + 0.8))) ** 6
            col = mix(col, SHEEN, 0.42 * glow)
        if d <= L:
            col = mix(LABEL_IN, LABEL_OUT, min(1.0, d / L))
            if abs(d - L * 0.72) < 0.0045:
                col = mix(col, (190, 120, 80), 0.5)
        if d <= 0.016:
            col = mix(TOP, BOTTOM, v)
    # tonearm: pivot top right, arm down to a short headshell resting on the record
    px, py = 0.285, -0.3
    ex, ey = 0.205, 0.075
    hx, hy = 0.12, 0.155
    arm = min(seg_dist(x, y, px, py, ex, ey) - 0.014, seg_dist(x, y, ex, ey, hx, hy) - 0.024)
    if arm <= 0:
        col = ARM
    if math.hypot(x - px, y - py) <= 0.052:
        col = ARM
        if math.hypot(x - px, y - py) <= 0.022:
            col = (150, 144, 168)
    return col


def draw(size: int, k: float) -> list[bytes]:
    rows = []
    n = SS * SS
    groove = max(3.2 / size, 1 / 180) / k  # groove spacing of at least ~3 px, so small icons don't moiré
    for y in range(size):
        row = bytearray()
        for x in range(size):
            acc = [0.0, 0.0, 0.0]
            for sy in range(SS):
                for sx in range(SS):
                    c = shade((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, k, groove)
                    acc[0] += c[0]
                    acc[1] += c[1]
                    acc[2] += c[2]
            row += bytes(round(a / n) for a in acc)
        rows.append(bytes(row))
    return rows


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    png(OUT / "icon-192.png", 192, draw(192, 1.0))
    png(OUT / "icon-512.png", 512, draw(512, 1.0))
    png(OUT / "maskable-512.png", 512, draw(512, 0.78))  # keeps the artwork inside the safe zone
    png(OUT / "apple-touch-icon.png", 180, draw(180, 1.0))
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))
