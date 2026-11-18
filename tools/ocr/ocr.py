"""Read images, PDFs and PowerPoint files into Markdown, one section per slide or page.

Usage: python ocr.py <file> [--engine paddle|easyocr|auto] [--keep <folder>]

  --keep <folder>  copy the image of each needs-vision slide/page to <folder>/<n>.<ext>, for the vision step

  .pptx / .ppt   each slide is exported to PNG through PowerPoint (COM), then read
  .pdf           each page is drawn to an image (PyMuPDF), then read
  images         read as they are
Engine order: PaddleOCR (PP-OCR, Vietnamese/Latin) first; if it fails or finds nothing, EasyOCR (vi + en).
A slide or page with fewer than NEEDS_VISION_CHARS characters of text is marked `needs-vision`: Canto then
sends it to a vision model. Markdown goes to stdout, progress and warnings to stderr. Exit code 1 on failure.
"""

import os
import sys
import tempfile
import shutil
import json

NEEDS_VISION_CHARS = 20
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".tif", ".tiff", ".webp"}

os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")


def log(*args):
    print(*args, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- engines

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
    """Returns (text, engine_used)."""
    order = {
        "paddle": ["paddle"],
        "easyocr": ["easyocr"],
        "auto": ["paddle", "easyocr"],
    }[engine]
    last = None
    for name in order:
        try:
            lines = read_paddle(path) if name == "paddle" else read_easyocr(path)
            if lines or name == order[-1]:
                text = "\n".join(lines)
                # PaddleOCR's Latin model drops stacked Vietnamese marks ("nhập" -> "nhp"). When its
                # text looks Vietnamese, EasyOCR (vi) reads it too and the text with more marks wins.
                if engine == "auto" and name == "paddle" and viet_marks(text) > 0:
                    try:
                        other = "\n".join(read_easyocr(path))
                        if viet_marks(other) > viet_marks(text):
                            return other, "easyocr"
                    except Exception as err:
                        log(f"easyocr cross-check failed: {err}")
                return text, name
        except Exception as err:  # fall through to the next engine
            last = err
            log(f"{name} failed: {err}")
    if last:
        raise last
    return "", order[-1]


VIET_CHARS = set(
    "ăâđêôơưĂÂĐÊÔƠƯ"
    "àáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ"
    "ÀÁẢÃẠẰẮẲẴẶẦẤẨẪẬÈÉẺẼẸỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌỒỐỔỖỘỜỚỞỠỢÙÚỦŨỤỪỨỬỮỰỲÝỶỸỴ"
)


def viet_marks(text):
    return sum(1 for c in text if c in VIET_CHARS)


# ---------------------------------------------------------------- sources of images


def slides_from_powerpoint(path, folder):
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    app = None
    pres = None
    try:
        app = win32com.client.DispatchEx("PowerPoint.Application")
        pres = app.Presentations.Open(
            os.path.abspath(path), True, False, False
        )  # read-only, untitled, no window
        files = []
        for i, slide in enumerate(pres.Slides, start=1):
            out = os.path.join(folder, f"slide-{i:03d}.png")
            slide.Export(out, "PNG", 1920, 1080)
            files.append(out)
        return files
    finally:
        try:
            if pres is not None:
                pres.Close()
        except Exception:
            pass
        try:
            if app is not None:
                app.Quit()
        except Exception:
            pass
        pythoncom.CoUninitialize()


def pages_from_pdf(path, folder):
    import fitz

    files = []
    with fitz.open(path) as doc:
        for i, page in enumerate(doc, start=1):
            out = os.path.join(folder, f"page-{i:03d}.png")
            page.get_pixmap(dpi=200).save(out)
            files.append(out)
    return files


def main(argv):
    engine = "auto"
    keep = None
    args = []
    i = 0
    while i < len(argv):
        if argv[i] == "--engine" and i + 1 < len(argv):
            engine = argv[i + 1]
            i += 2
        elif argv[i] == "--keep" and i + 1 < len(argv):
            keep = argv[i + 1]
            i += 2
        else:
            args.append(argv[i])
            i += 1
    if engine not in ("paddle", "easyocr", "auto"):
        log("--engine must be paddle, easyocr or auto")
        return 2
    if len(args) != 1:
        log(__doc__)
        return 2
    src = args[0]
    if not os.path.isfile(src):
        log(f"No such file: {src}")
        return 2
    ext = os.path.splitext(src)[1].lower()
    work = tempfile.mkdtemp(prefix="canto-ocr-")
    try:
        if ext in (".pptx", ".ppt"):
            files, label = slides_from_powerpoint(src, work), "Slide"
        elif ext == ".pdf":
            files, label = pages_from_pdf(src, work), "Page"
        elif ext in IMAGE_EXT:
            files, label = [src], "Image"
        else:
            log(f"Unsupported file type: {ext}")
            return 2
        parts = []
        meta = []
        for n, f in enumerate(files, start=1):
            text, used = read_image(f, engine)
            text = text.strip()
            weak = len(text) < NEEDS_VISION_CHARS
            head = f"## {label} {n}" + (" [needs-vision]" if weak else "")
            parts.append(f"{head}\n\n{text}\n" if text else f"{head}\n")
            if weak and keep:
                os.makedirs(keep, exist_ok=True)
                shutil.copyfile(
                    f, os.path.join(keep, f"{n}{os.path.splitext(f)[1].lower()}")
                )
            meta.append(
                {"n": n, "chars": len(text), "engine": used, "needsVision": weak}
            )
        sys.stdout.reconfigure(encoding="utf-8")
        print("\n".join(parts))
        log("ocr-meta " + json.dumps(meta))
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
