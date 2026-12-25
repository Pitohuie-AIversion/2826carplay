"""Regenerate the offline booking reader from the supplied Word contract."""
import base64
import json
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile
from PIL import Image

booking = Path(__file__).resolve().parents[1] / "pages" / "booking"
w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
r = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
blocks = []
with ZipFile(booking / "rental-contract.docx") as doc:
    relationships = {e.get("Id"): e.get("Target") for e in ET.fromstring(doc.read("word/_rels/document.xml.rels"))}
    body = ET.fromstring(doc.read("word/document.xml")).find(w + "body")
    for index, paragraph in enumerate(body):
        if paragraph.tag == w + "sectPr":
            continue
        if paragraph.tag != w + "p":
            raise ValueError("Unexpected contract structure: " + paragraph.tag)
        text = "".join((e.text or "") if e.tag == w + "t" else "\n" if e.tag == w + "br" else "\t"
                       for e in paragraph.iter() if e.tag in (w + "t", w + "br", w + "tab")).strip()
        if text:
            blocks.append({"id": f"p{index}", "text": text})
        for image in paragraph.iter(a + "blip"):
            target = relationships[image.get(r + "embed")]
            if target in ("media/image1.jpeg", "media/image3.png"):  # Decorative rules, 1px wide / 2px high.
                continue
            if target != "media/image2.png":
                raise ValueError("Review new contract attachment: " + target)
            image_path = booking / "rental-inspection.webp"
            with Image.open(BytesIO(doc.read("word/" + target))) as sheet:
                sheet.save(image_path, lossless=True, method=6, exact=True)
                with Image.open(image_path) as preview:
                    if preview.size != sheet.size or preview.convert("RGBA").tobytes() != sheet.convert("RGBA").tobytes():
                        raise ValueError("Inspection sheet pixels changed during encoding")
            blocks.append({"id": f"img{index}", "image": "/pages/booking/rental-inspection.webp"})
(booking / "contractContent.js").write_text("module.exports = " + json.dumps(blocks, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
original = base64.b64encode((booking / "rental-contract.docx").read_bytes()).decode("ascii")
(booking / "contractOriginal.js").write_text(f'module.exports = "{original}"\n', encoding="ascii")
