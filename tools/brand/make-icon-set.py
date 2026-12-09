
from PIL import Image
import os
src = r"D:\project\easyoffice3\build-brand\icon.png"
root = r"D:\project\easyoffice3\apps"
for app in ("shell", "docs"):
    outdir = os.path.join(root, app, "build", "icons")
    if not os.path.isdir(outdir):
        continue
    img = Image.open(src).convert("RGBA")
    for name in os.listdir(outdir):
        if not name.endswith(".png"):
            continue
        size = name.split("x")[0]
        try:
            n = int(size)
        except ValueError:
            continue
        img.resize((n, n), Image.LANCZOS).save(os.path.join(outdir, name))
    print("regenerated", outdir)
