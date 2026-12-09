
from PIL import Image, ImageDraw
import os, sys

OUT = r"D:\project\easyoffice3\build-brand"
os.makedirs(OUT, exist_ok=True)

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# rounded square, two-tone (top lighter) for a flat, original mark
r = int(S * 0.22)
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=(37, 99, 235, 255))
d.rounded_rectangle([0, 0, S - 1, int(S * 0.55)], radius=r, fill=(59, 130, 246, 255))
# square off the bottom of the top band so the seam is flat
d.rectangle([0, int(S * 0.45), S - 1, int(S * 0.55)], fill=(59, 130, 246, 255))

# white "E" built from three bars and a stem (no font dependency)
x0, x1 = int(S * 0.30), int(S * 0.70)
y0, y1 = int(S * 0.27), int(S * 0.73)
t = int(S * 0.085)
d.rectangle([x0, y0, x0 + t, y1], fill=(255, 255, 255, 255))          # stem
d.rectangle([x0, y0, x1, y0 + t], fill=(255, 255, 255, 255))          # top
d.rectangle([x0, y0 + (y1 - y0 - t) // 2, x1 - int(S*0.06), y0 + (y1 - y0 - t) // 2 + t], fill=(255, 255, 255, 255))  # middle
d.rectangle([x0, y1 - t, x1, y1], fill=(255, 255, 255, 255))          # bottom

img.save(os.path.join(OUT, "icon.png"))
img.resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, "icon-512.png"))
img.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, "icon-256.png"))
sizes = [(16,16), (24,24), (32,32), (48,48), (64,64), (128,128), (256,256)]
img.save(os.path.join(OUT, "icon.ico"), sizes=sizes)
print("written", sorted(os.listdir(OUT)))
