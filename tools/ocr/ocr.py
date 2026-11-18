"""Read images, PDFs and PowerPoint files into Markdown, one section per slide or page.

Usage: python ocr.py <file> [--engine auto|easyocr|paddle] [--keep <folder>] [--done 1,2,3]

  .pptx / .ppt   the slide's own text first (text frames, tables, notes). Only slides with under 20
                 characters of own text, or a picture covering most of the slide, are exported to a 1280 px
                 PNG through PowerPoint (COM) and read by OCR.
  .pdf           the page's own text first (PyMuPDF); only pages with under 20 characters are drawn (1280 px
                 wide) and read by OCR.
  images         read by OCR as they are.
OCR engine order (one engine per image, each loaded once per run): EasyOCR (vi + en), then PaddleOCR only if
EasyOCR fails or finds nothing. A slide or page with fewer than NEEDS_VISION_CHARS characters of text is marked
`needs-vision`: Canto then sends it to a vision model.

  --keep <folder>  copy the image of each needs-vision slide/page to <folder>/<n>.<ext>, for the vision step
  --done 1,2,3     skip these slide/page numbers (already finished in an earlier, interrupted run)

Output: Markdown on stdout, each section followed by the line `<!--end-->` and flushed as soon as it is done,
so a caller that stops this script keeps the finished sections. stderr gets progress, and one line
`ocr-plan {json}` (slides total / to OCR) once the text has been looked at. Exit code 1 on failure.
"""

import json
import os
import shutil
import sys
import tempfile

NEEDS_VISION_CHARS = 20
IMAGE_WIDTH = 1280
BIG_PICTURE = 0.5  # a picture covering at least this share of the slide
END = "<!--end-->"
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".tif", ".tiff", ".webp"}

os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")


def log(*args):
    print(*args, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- engines (each loaded once per run)

_paddle = None
_easy = None


def read_paddle(path):
    global _paddle
    if _paddle is None:
        from paddleocr import PaddleOCR

        # enable_mkldnn=False: the oneDNN path fails on some CPUs with Paddle 3.x.
        _paddle = PaddleOCR(
            lang="vi",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            enable_mkldnn=False,
        )
    lines = []
    for page in _paddle.predict(path):
        lines.extend(t for t in page["rec_texts"] if t and t.strip())
    return lines


def read_easyocr(path):
    global _easy
    if _easy is None:
        import easyocr

        _easy = easyocr.Reader(["vi", "en"], gpu=False, verbose=False)
    return [
        t for t in _easy.readtext(path, detail=0, paragraph=False) if t and t.strip()
    ]


def read_image(path, engine):
    """One engine per image. Returns (text, engine_used)."""
    order = {
        "easyocr": ["easyocr"],
        "paddle": ["paddle"],
        "auto": ["easyocr", "paddle"],
    }[engine]
    last = None
    for name in order:
        try:
            lines = read_easyocr(path) if name == "easyocr" else read_paddle(path)
            if lines or name == order[-1]:
                return "\n".join(lines), name
        except Exception as err:  # fall through to the next engine
            last = err
            log(f"{name} failed: {err}")
    if last:
        raise last
    return "", order[-1]


# ---------------------------------------------------------------- own text of slides


def pptx_analyze(path):
    """[{n, text, notes, needs_ocr}] from python-pptx: text frames, tables, notes, big pictures."""
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    prs = Presentation(path)
    area = float(prs.slide_width * prs.slide_height) or 1.0
    out = []

    def walk(shapes, texts, state):
        for sh in shapes:
            try:
                kind = sh.shape_type
            except Exception:
                kind = None
            if kind == MSO_SHAPE_TYPE.GROUP:
                walk(sh.shapes, texts, state)
                continue
            if kind == MSO_SHAPE_TYPE.PICTURE and sh.width and sh.height:
                if sh.width * sh.height / area >= BIG_PICTURE:
                    state["big"] = True
            if getattr(sh, "has_text_frame", False) and sh.has_text_frame:
                texts.append(sh.text_frame.text)
            if getattr(sh, "has_table", False) and sh.has_table:
                for row in sh.table.rows:
                    texts.append(" | ".join(c.text for c in row.cells))

    for n, slide in enumerate(prs.slides, start=1):
        texts, state = [], {"big": False}
        walk(slide.shapes, texts, state)
        notes = ""
        try:
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
                notes = slide.notes_slide.notes_text_frame.text.strip()
        except Exception:
            pass
        text = "\n".join(t.strip() for t in texts if t and t.strip())
        total = len((text + "\n" + notes).strip())
        out.append(
            {
                "n": n,
                "text": text,
                "notes": notes,
                "needs_ocr": total < NEEDS_VISION_CHARS or state["big"],
            }
        )
    return out


def com_shape_text(shape, texts, state, area):
    """Reads one PowerPoint shape through COM (text frame, table, group items) and notes big pictures."""
    try:
        if shape.Type == 6:  # group
            for item in shape.GroupItems:
                com_shape_text(item, texts, state, area)
            return
        if shape.Type in (11, 13) and shape.Width * shape.Height / area >= BIG_PICTURE:
            state["big"] = True
        if shape.HasTextFrame and shape.TextFrame.HasText:
            texts.append(shape.TextFrame.TextRange.Text)
        if shape.HasTable:
            for r in range(1, shape.Table.Rows.Count + 1):
                texts.append(
                    " | ".join(
                        shape.Table.Cell(r, c).Shape.TextFrame.TextRange.Text
                        for c in range(1, shape.Table.Columns.Count + 1)
                    )
                )
    except Exception:
        pass


def com_slide_info(slide, area):
    texts, state = [], {"big": False}
    for shape in slide.Shapes:
        com_shape_text(shape, texts, state, area)
    notes = ""
    try:
        for shape in slide.NotesPage.Shapes:
            # placeholder type 2 = body of the notes page
            if (
                shape.Type == 14
                and shape.PlaceholderFormat.Type == 2
                and shape.TextFrame.HasText
            ):
                notes = shape.TextFrame.TextRange.Text.strip()
    except Exception:
        pass
    text = "\n".join(t.strip() for t in texts if t and t.strip())
    total = len((text + "\n" + notes).strip())
    return {
        "text": text,
        "notes": notes,
        "needs_ocr": total < NEEDS_VISION_CHARS or state["big"],
    }


class PowerPoint:
    """PowerPoint through COM, hidden. close() always quits it."""

    def __init__(self, path):
        import pythoncom
        import win32com.client

        self.pythoncom = pythoncom
        pythoncom.CoInitialize()
        self.app = self.pres = None
        try:
            self.app = win32com.client.DispatchEx("PowerPoint.Application")
            self.pres = self.app.Presentations.Open(
                os.path.abspath(path), True, False, False
            )
        except Exception:
            self.close()
            raise

    def count(self):
        return self.pres.Slides.Count

    def export(self, n, folder):
        out = os.path.join(folder, f"slide-{n:03d}.png")
        w = float(self.pres.PageSetup.SlideWidth)
        h = float(self.pres.PageSetup.SlideHeight)
        self.pres.Slides(n).Export(
            out, "PNG", IMAGE_WIDTH, max(1, round(IMAGE_WIDTH * h / w))
        )
        return out

    def analyze(self, n):
        w = float(self.pres.PageSetup.SlideWidth)
        h = float(self.pres.PageSetup.SlideHeight)
        return com_slide_info(self.pres.Slides(n), w * h)

    def close(self):
        for step in (lambda: self.pres.Close(), lambda: self.app.Quit()):
            try:
                step()
            except Exception:
                pass
        try:
            self.pythoncom.CoUninitialize()
        except Exception:
            pass


# ---------------------------------------------------------------- the run


def emit(label, n, text, keep, image):
    text = (text or "").strip()
    weak = len(text) < NEEDS_VISION_CHARS
    head = f"## {label} {n}" + (" [needs-vision]" if weak else "")
    sys.stdout.write((f"{head}\n\n{text}\n" if text else f"{head}\n") + END + "\n")
    sys.stdout.flush()
    if weak and keep and image:
        os.makedirs(keep, exist_ok=True)
        shutil.copyfile(
            image, os.path.join(keep, f"{n}{os.path.splitext(image)[1].lower()}")
        )
    return weak


def with_notes(text, notes):
    return (
        f"{text}\n\nNotes: {notes}"
        if notes and text
        else (f"Notes: {notes}" if notes else text)
    )


def run_slides(src, ext, work, engine, keep, done):
    """.pptx / .ppt"""
    if ext == ".pptx":
        info = pptx_analyze(src)
        com = None
    else:
        com = PowerPoint(src)
        info = []
        for n in range(1, com.count() + 1):
            item = com.analyze(n)
            item["n"] = n
            info.append(item)
    try:
        todo = [i for i in info if i["needs_ocr"] and i["n"] not in done]
        log("ocr-plan " + json.dumps({"total": len(info), "ocr": len(todo)}))
        images = {}
        if todo:
            if com is None:
                com = PowerPoint(src)
            for item in todo:
                images[item["n"]] = com.export(item["n"], work)
    finally:
        if com is not None:
            com.close()
    for item in info:
        n = item["n"]
        if n in done:
            continue
        if item["needs_ocr"]:
            ocr_text, used = read_image(images[n], engine)
            body = ocr_text.strip() or item["text"]
            emit("Slide", n, with_notes(body, item["notes"]), keep, images[n])
            log(f"slide {n}: ocr ({used})")
        else:
            emit("Slide", n, with_notes(item["text"], item["notes"]), keep, None)


def run_pdf(src, work, engine, keep, done):
    import fitz

    with fitz.open(src) as doc:
        texts = {}
        for i, page in enumerate(doc, start=1):
            if i not in done:
                texts[i] = page.get_text().strip()
        todo = [i for i, t in texts.items() if len(t) < NEEDS_VISION_CHARS]
        log("ocr-plan " + json.dumps({"total": len(doc), "ocr": len(todo)}))
        for i, text in texts.items():
            if i not in todo:
                emit("Page", i, text, keep, None)
                continue
            page = doc[i - 1]
            zoom = IMAGE_WIDTH / max(page.rect.width, 1)
            image = os.path.join(work, f"page-{i:03d}.png")
            page.get_pixmap(matrix=fitz.Matrix(zoom, zoom)).save(image)
            ocr_text, used = read_image(image, engine)
            emit("Page", i, ocr_text or text, keep, image)
            log(f"page {i}: ocr ({used})")


def main(argv):
    engine, keep, done, args = "auto", None, set(), []
    i = 0
    while i < len(argv):
        if argv[i] == "--engine" and i + 1 < len(argv):
            engine = argv[i + 1]
            i += 2
        elif argv[i] == "--keep" and i + 1 < len(argv):
            keep = argv[i + 1]
            i += 2
        elif argv[i] == "--done" and i + 1 < len(argv):
            done = {int(x) for x in argv[i + 1].split(",") if x.strip().isdigit()}
            i += 2
        else:
            args.append(argv[i])
            i += 1
    if engine not in ("auto", "easyocr", "paddle"):
        log("--engine must be auto, easyocr or paddle")
        return 2
    if len(args) != 1:
        log(__doc__)
        return 2
    src = args[0]
    if not os.path.isfile(src):
        log(f"No such file: {src}")
        return 2
    ext = os.path.splitext(src)[1].lower()
    sys.stdout.reconfigure(encoding="utf-8")
    work = tempfile.mkdtemp(prefix="canto-ocr-")
    try:
        if ext in (".pptx", ".ppt"):
            run_slides(src, ext, work, engine, keep, done)
        elif ext == ".pdf":
            run_pdf(src, work, engine, keep, done)
        elif ext in IMAGE_EXT:
            log("ocr-plan " + json.dumps({"total": 1, "ocr": 0 if 1 in done else 1}))
            if 1 not in done:
                text, used = read_image(src, engine)
                emit("Image", 1, text, keep, src)
        else:
            log(f"Unsupported file type: {ext}")
            return 2
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
