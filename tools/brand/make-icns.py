
from PIL import Image
import io, os, struct

SRC = r"D:\project\easyoffice3\tools\brand\icon.png"
OUT_APPS = r"D:\project\easyoffice3\apps"
img = Image.open(SRC).convert("RGBA")

def png(size):
    b = io.BytesIO()
    img.resize((size, size), Image.LANCZOS).save(b, format="PNG")
    return b.getvalue()

# PNG-carrying icns element types (pixel size each type stands for)
ELEMENTS = [
    ("ic07", 128),
    ("ic08", 256),
    ("ic09", 512),
    ("ic10", 1024),
    ("ic11", 32),
    ("ic12", 64),
    ("ic13", 256),
    ("ic14", 512),
]

body = b""
seen = set()
for kind, size in ELEMENTS:
    if kind in seen:
        continue
    seen.add(kind)
    data = png(size)
    body += kind.encode("ascii") + struct.pack(">I", len(data) + 8) + data

icns = b"icns" + struct.pack(">I", len(body) + 8) + body
for app in ("shell", "docs"):
    out = os.path.join(OUT_APPS, app, "build", "icon.icns")
    with open(out, "wb") as f:
        f.write(icns)
    print("wrote", out, len(icns), "bytes")

# verify Pillow can read it back
check = Image.open(os.path.join(OUT_APPS, "shell", "build", "icon.icns"))
print("roundtrip:", check.size, check.mode)
