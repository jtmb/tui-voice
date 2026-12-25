"""Generate original opaque Voice icons with only the Python standard library."""

from pathlib import Path
import struct
import zlib


def chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data))
    )


def icon(size, scale):
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            u, v = ((p + 0.5 - size / 2) / size / scale for p in (x, y))
            bar = round(u / 0.135)
            height = (0.32, 0.19, 0.075)[min(2, abs(bar))]
            d = ((u - bar * 0.135) ** 2 + max(0, abs(v) - height) ** 2) ** 0.5
            alpha = (
                min(1, max(0, (0.048 - d) * size * scale + 0.5)) if abs(bar) <= 2 else 0
            )
            for bg, fg in zip((23, 27, 54), (147 - 70 * v, 218 - 85 * v, 244)):
                rows.append(round(bg + alpha * (fg - bg)))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows, 9))
        + chunk(b"IEND", b"")
    )


if __name__ == "__main__":
    dest = Path(__file__).resolve().parents[1] / "rust/web/install"
    for name, size in (("apple", 180), ("small", 192), ("large", 512), ("mask", 512)):
        (dest / f"{name}.png").write_bytes(icon(size, 0.86 if name == "mask" else 1))
