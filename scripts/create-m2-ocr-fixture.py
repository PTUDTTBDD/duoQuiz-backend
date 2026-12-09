"""Create a scanned PDF fixture with no selectable text (requires Pillow)."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


directory = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "m2"
directory.mkdir(parents=True, exist_ok=True)
image = Image.new("RGB", (1600, 900), "white")
draw = ImageDraw.Draw(image)
font_path = Path("C:/Windows/Fonts/arial.ttf")
font = ImageFont.truetype(str(font_path), 48) if font_path.exists() else ImageFont.load_default()
lines = [
    "Database systems organize records for learning applications.",
    "A student can search, review, and verify each source page.",
    "This page is an image, so text extraction requires OCR.",
]
for index, line in enumerate(lines):
    draw.text((65, 90 + index * 120), line, fill="black", font=font)
image.save(directory / "scanned-ocr.pdf", "PDF", resolution=150)
