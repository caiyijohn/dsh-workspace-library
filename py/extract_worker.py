#!/usr/bin/env python3
"""Convert local documents to clean Markdown text for workspace knowledge import.

This worker performs deterministic extraction only. It never calls an online
service and never modifies the source file. Node writes final documents into the
workspace knowledge base after validating the returned text.
"""
import argparse
from collections import Counter
import csv
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import traceback

HERE = Path(__file__).resolve().parent
DEPS = HERE.parent / ".pydeps"
if DEPS.is_dir():
    sys.path.insert(0, str(DEPS))

MAX_PAGES = 1200
MAX_CHARS = 1500000
MAX_SHEET_ROWS = 5000
MAX_COLS = 60
MINERU_TIER = "standard"
MINERU_TIMEOUT_SECONDS = 3600
MINERU_TIMEOUT_GRACE_SECONDS = 120
LONG_DOCUMENT_PAGES = 300
LONG_DOC_CHUNK_PAGES = 200
LONG_DOC_OVERLAP_PAGES = 4


class NoTextError(Exception):
    pass


class NoTextLayerError(NoTextError):
    """A PDF could still be usable with OCR; other NoTextError cases are not."""


def clean_text(value):
    value = str(value)
    # MinerU may return the original page pictures inline as multi-megabyte
    # data:image/...;base64 URIs. They are not document text, and counting them
    # towards MAX_CHARS can crowd out later chapters before `trimmed()` runs.
    value = re.sub(r"!\[[^\]]*\]\(data:image/[^)]*\)", "*[OCR 识别到的图像已省略]*", value)
    value = re.sub(r"data:image/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]+", "*[OCR 图像数据已省略]*", value)
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    value = value.replace("\u00ad", "").replace("\ufeff", "")
    out = []
    for ch in value:
        code = ord(ch)
        if ch == "\n" or ch == "\t" or code >= 32:
            out.append(ch)
    text = "".join(out)
    lines = [re.sub(r"[ \t]+$", "", line) for line in text.split("\n")]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def compact(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def trimmed(text, warnings):
    if len(text) > MAX_CHARS:
        warnings.append(f"正文超过 {MAX_CHARS} 字符，已截断")
        return text[:MAX_CHARS].rstrip() + "\n\n> （正文超过导入上限，以上内容已截断）"
    return text


def markdown_table(rows, limit_cols=MAX_COLS):
    rows = [[compact(cell) if not isinstance(cell, str) else cell.replace("\r", " ").replace("\n", "<br>").strip()
             for cell in row[:limit_cols]] for row in rows]
    rows = [row for row in rows if any(cell.strip() for cell in row)]
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    if width == 0:
        return ""
    for row in rows:
        row.extend([""] * (width - len(row)))
    while width > 1 and all(not row[width - 1].strip() for row in rows):
        width -= 1
    rows = [row[:width] for row in rows]
    def esc(cell):
        return cell.replace("|", "\\|").strip()
    header = rows[0]
    lines = ["| " + " | ".join(esc(c) for c in header) + " |", "| " + " | ".join("---" for _ in header) + " |"]
    for row in rows[1:]:
        lines.append("| " + " | ".join(esc(c) for c in row) + " |")
    return "\n".join(lines)


def meaningful_title(value):
    s = compact(value)
    low = s.lower()
    if len(s) < 4 or len(s) > 500:
        return ""
    if low in {"untitled", "title", "无标题", "unknown", "document", "paper", "article", "main menu"}:
        return ""
    if any(word in low for word in ("microsoft word", "microsoft powerpoint", "openoffice", "libreoffice", "untitled document")):
        return ""
    if re.fullmatch(r"(?:[a-z]:\\|/)[^\n]+", low):
        return ""
    return s


def fallback_title(source):
    stem = Path(source).stem
    return compact(stem.replace("_", " ")) or "未命名文档"


def mineru_paths(mineru_dir=None):
    root = Path(mineru_dir or os.environ.get("DSH_WORKSPACE_MINERU_DIR") or (HERE.parent.parent / "mineru-ocr")).expanduser().resolve()
    executable = root / ".venv" / "Scripts" / "mineru-kit.exe"
    models = root / "models"
    onnx_files = list((models / "MinerU-4_models_onnx").rglob("*.onnx")) if (models / "MinerU-4_models_onnx").is_dir() else []
    vlm_ready = any(
        directory.is_dir() and next(directory.rglob("*.gguf"), None) is not None
        for directory in models.glob("MinerU2.5-Pro-*-GGUF")
    ) if models.is_dir() else False
    return root, executable, bool(executable.is_file() and onnx_files and vlm_ready)


def mineru_environment(root):
    cache = root / ".cache"
    tmp = cache / "tmp"
    config = root / "config"
    for directory in (tmp, cache / "modelscope", cache / "huggingface", cache / "torch", config):
        directory.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env.update({
        "MINERU_HOME": str(config),
        "MINERU_CONFIG": str(config / "config.yaml"),
        "MINERU_MODEL_BASE_DIR": str(root / "models"),
        "MINERU_MODEL_SOURCE": "modelscope",
        "MINERU_TELEMETRY_DISABLED": "1",
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "MODELSCOPE_CACHE": str(cache / "modelscope"),
        "HF_HOME": str(cache / "huggingface"),
        "XDG_CACHE_HOME": str(cache),
        "TORCH_HOME": str(cache / "torch"),
        "TEMP": str(tmp),
        "TMP": str(tmp),
    })
    env["PATH"] = str(root / ".venv" / "Scripts") + os.pathsep + env.get("PATH", "")
    return env


def _merge_overlap(previous, current):
    """Drop a duplicated line suffix/prefix shared by two adjacent OCR chunks."""
    old_lines = [line.rstrip() for line in previous.splitlines() if line.strip()]
    new_lines = [line.rstrip() for line in current.splitlines() if line.strip()]
    markers = []
    while new_lines and new_lines[0].startswith("<!-- ") and new_lines[0].endswith(" -->"):
        markers.append(new_lines.pop(0))
    shared = 0
    for size in range(min(len(old_lines), len(new_lines)), 1, -1):
        if old_lines[-size:] == new_lines[:size]:
            shared = size
            break
    body = "\n".join(new_lines[shared:]).strip()
    prefix = (markers[0] + "\n\n") if markers and body else ""
    if not shared:
        return previous.rstrip() + "\n\n" + prefix + body
    if not body:
        return previous.rstrip()
    return previous.rstrip() + "\n\n" + prefix + body


def extract_pdf_mineru(source, warnings, mineru_dir=None, scratch_dir=None, api_url=None):
    root, executable, ready = mineru_paths(mineru_dir)
    if not ready:
        raise NoTextError(
            f"PDF 没有可提取的文字层，且本地 MinerU OCR 未就绪（需要 mineru-ocr 环境、ONNX 与标准版 VLM 模型）：{root}"
        )
    work_parent = Path(scratch_dir) if scratch_dir else root / ".cache" / "tmp"
    work_parent.mkdir(parents=True, exist_ok=True)
    import pymupdf
    with tempfile.TemporaryDirectory(prefix="mineru-", dir=str(work_parent)) as td:
        td_path = Path(td)
        probe = pymupdf.open(source)
        try:
            info = probe.metadata or {}
            pages = probe.page_count
            total_pages = pages
            long_document = pages > LONG_DOCUMENT_PAGES
            ranges = []
            if long_document:
                first = 1
                while first <= total_pages:
                    last = min(total_pages, first + LONG_DOC_CHUNK_PAGES - 1)
                    ranges.append((first, last))
                    if last == total_pages:
                        break
                    first = last - LONG_DOC_OVERLAP_PAGES + 1
                warnings.append(
                    f"长稿识别：共 {total_pages} 页，超过 {LONG_DOCUMENT_PAGES} 页阈值，"
                    f"按每片最多 {LONG_DOC_CHUNK_PAGES} 页、重叠 {LONG_DOC_OVERLAP_PAGES} 页分 {len(ranges)} 片 OCR"
                )
            else:
                ranges = [(1, total_pages)]
            parsed = []
            for seq, (first, last) in enumerate(ranges, 1):
                source_for_chunk = Path(source).resolve()
                if long_document:
                    source_for_chunk = td_path / f"chunk-{seq}-{first}-{last}.pdf"
                    part = pymupdf.open(source)
                    try:
                        part.select(list(range(first - 1, last)))
                        part.save(source_for_chunk)
                    finally:
                        part.close()
                output = td_path / f"result-{seq}.md"
                command = [
                    str(executable), "parse", str(source_for_chunk), "-o", str(output),
                    "-f", "markdown", "--tier", MINERU_TIER, "--ocr-mode", "ocr", "--disable-image-analysis",
                ]
                if api_url:
                    command.extend(["--remote-url", str(api_url)])
                try:
                    completed = subprocess.run(
                        command, cwd=str(root), env=mineru_environment(root), capture_output=True,
                        text=True, encoding="utf-8", errors="replace",
                        timeout=MINERU_TIMEOUT_SECONDS + MINERU_TIMEOUT_GRACE_SECONDS,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    )
                except subprocess.TimeoutExpired as exc:
                    raise RuntimeError(
                        f"MinerU OCR 超过 {MINERU_TIMEOUT_SECONDS} 秒未完成（另留 {MINERU_TIMEOUT_GRACE_SECONDS} 秒收尾宽限）"
                        + (f"（第 {seq}/{len(ranges)} 片，第 {first}-{last} 页）" if long_document else "")
                    ) from exc
                except OSError as exc:
                    raise RuntimeError(f"无法启动 MinerU OCR：{exc}") from exc
                if completed.returncode != 0:
                    detail = (completed.stderr or completed.stdout or "").strip()[-1600:]
                    raise RuntimeError(f"MinerU OCR 失败（退出码 {completed.returncode}）：{detail}")
                if not output.is_file():
                    raise RuntimeError(f"MinerU OCR 未生成预期的 Markdown 输出：{output.name}")
                part_text = clean_text(output.read_text(encoding="utf-8", errors="replace"))
                if long_document:
                    part_text = f"<!-- 第 {first}–{last} 页 OCR 分片 -->\n\n{part_text}"
                parsed.append(part_text)
            if len(parsed) == 1:
                text = parsed[0]
            else:
                text = parsed[0]
                for part_text in parsed[1:]:
                    text = _merge_overlap(text, part_text)
        finally:
            probe.close()
    if len(re.sub(r"\s+", "", text)) < 20:
        raise RuntimeError("MinerU OCR 执行成功，但没有识别出足够的文字")
    title = meaningful_title(info.get("title")) or fallback_title(source)
    return text, {
        "title": title,
        "pages": pages,
        "author": compact(info.get("author")),
        "created": compact(info.get("creationDate")),
        "extractor": f"MinerU 4.4.6 local OCR ({MINERU_TIER})",
        "ocr": True,
        "longDocument": bool(long_document),
        "ocrChunks": len(ranges),
    }

def decode_bytes(data, warnings):
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    for enc in ("utf-8", "gb18030", "utf-16"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, UnicodeError):
            continue
    warnings.append("文本编码无法确定，使用 UTF-8 替换非法字节")
    return data.decode("utf-8", errors="replace")


def extract_pdf(source, warnings):
    import pymupdf
    doc = pymupdf.open(source)
    try:
        if doc.needs_pass:
            raise NoTextError("PDF 已加密，需要密码")
        if doc.page_count > MAX_PAGES:
            warnings.append(f"PDF 页数 {doc.page_count} 超过 {MAX_PAGES}，仅处理前 {MAX_PAGES} 页")
        page_count = min(doc.page_count, MAX_PAGES)
        raw_pages = []
        info = doc.metadata or {}
        for index in range(page_count):
            try:
                raw_pages.append(doc[index].get_text("text", sort=True) or "")
            except Exception as exc:
                warnings.append(f"第 {index + 1} 页提取失败：{type(exc).__name__}: {exc}")
                raw_pages.append("")
        # Repeated running headers/footers are noise in a Markdown document.
        counts = Counter()
        for page in raw_pages:
            lines = {re.sub(r"\d+", "#", compact(line)).lower() for line in page.splitlines() if 0 < len(compact(line)) < 180}
            counts.update(lines)
        nonempty = sum(bool(page.strip()) for page in raw_pages)
        repeated = {line for line, count in counts.items()
                    if nonempty >= 4 and count >= max(3, int(0.6 * nonempty))}
        parts = []
        for index, raw in enumerate(raw_pages):
            kept = []
            raw_lines = raw.splitlines()
            for pos, line in enumerate(raw_lines):
                stripped = compact(line)
                if not stripped:
                    kept.append("")
                    continue
                if re.sub(r"\d+", "#", stripped).lower() in repeated:
                    continue
                if pos < 3 or pos >= len(raw_lines) - 3:
                    if re.fullmatch(r"(?:第\s*)?\d{1,4}(?:\s*页)?(?:\s*/\s*\d+)?", stripped):
                        continue
                kept.append(stripped)
            page_text = "\n".join(kept).strip()
            if page_text:
                if page_count > 1:
                    parts.append(f"<!-- 第 {index + 1} 页 -->\n\n{page_text}")
                else:
                    parts.append(page_text)
        text = clean_text("\n\n".join(parts))
        if len(re.sub(r"\s+", "", text)) < 20:
            raise NoTextLayerError("PDF 没有可提取的文字层（很可能是扫描件）")
        title = meaningful_title(info.get("title"))
        if not title:
            for line in text.splitlines():
                candidate = compact(line.lstrip("# "))
                if candidate and not candidate.startswith("<!--"):
                    title = meaningful_title(candidate) or fallback_title(source)
                    break
            else:
                title = fallback_title(source)
        return text, {
            "title": title,
            "pages": doc.page_count,
            "author": compact(info.get("author")),
            "created": compact(info.get("creationDate")),
            "extractor": f"PyMuPDF {getattr(pymupdf, '__version__', getattr(pymupdf, 'VersionBind', ''))}",
        }
    finally:
        doc.close()


def extract_docx(source, warnings):
    import docx
    from docx.table import Table
    doc = docx.Document(source)
    parts = []
    title = meaningful_title(doc.core_properties.title)
    if getattr(doc, "iter_inner_content", None):
        blocks = doc.iter_inner_content()
    else:
        blocks = list(doc.paragraphs) + list(doc.tables)
    for block in blocks:
        if isinstance(block, Table):
            table = markdown_table([[cell.text for cell in row.cells] for row in block.rows])
            if table:
                parts.append(table)
            continue
        value = compact(block.text)
        if not value:
            continue
        style = compact(block.style.name if block.style is not None else "")
        low = style.lower()
        heading = re.search(r"(?:heading|标题)\s*(\d+)", low)
        if style == "Title" or style in ("标题", "文档标题"):
            parts.append("# " + value)
            if not title:
                title = meaningful_title(value)
        elif heading or low.startswith("heading") or low.startswith("标题"):
            level = min(6, int(heading.group(1)) if heading else 1)
            parts.append("#" * level + " " + value)
        elif low.startswith("list"):
            parts.append("- " + value)
        else:
            parts.append(value)
    text = clean_text("\n\n".join(parts))
    if len(re.sub(r"\s+", "", text)) == 0:
        raise NoTextError("DOCX 中没有可提取的正文")
    if not title:
        for line in text.splitlines():
            candidate = compact(line.lstrip("# -"))
            if candidate:
                title = meaningful_title(candidate) or fallback_title(source)
                break
    props = doc.core_properties
    return text, {"title": title or fallback_title(source), "pages": None,
                  "author": compact(props.author), "created": str(props.created or ""),
                  "extractor": f"python-docx {getattr(docx, '__version__', '')}"}


def extract_pptx(source, warnings):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    deck = Presentation(source)
    parts = []
    for index, slide in enumerate(deck.slides, 1):
        slide_parts = []
        for shape in slide.shapes:
            if getattr(shape, "has_table", False) and shape.has_table:
                table = markdown_table([[cell.text for cell in row.cells] for row in shape.table.rows])
                if table:
                    slide_parts.append(table)
                continue
            if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    value = compact(paragraph.text)
                    if value:
                        slide_parts.append(value)
            elif getattr(shape, "shape_type", None) == MSO_SHAPE_TYPE.GROUP:
                for child in shape.shapes:
                    if getattr(child, "has_text_frame", False) and child.has_text_frame:
                        slide_parts.extend(compact(p.text) for p in child.text_frame.paragraphs if compact(p.text))
        try:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                slide_parts.append("> 备注：" + notes.replace("\n", " "))
        except Exception:
            pass
        if slide_parts:
            parts.append(f"## 幻灯片 {index}\n\n" + "\n\n".join(slide_parts))
    text = clean_text("\n\n".join(parts))
    if not text:
        raise NoTextError("PPTX 中没有可提取的文字")
    title = meaningful_title(deck.core_properties.title) or fallback_title(source)
    return text, {"title": title, "pages": len(deck.slides),
                  "author": compact(deck.core_properties.author), "created": str(deck.core_properties.created or ""),
                  "extractor": f"python-pptx {getattr(__import__('pptx'), '__version__', '')}"}


def extract_xlsx(source, warnings):
    import openpyxl
    workbook = openpyxl.load_workbook(source, read_only=True, data_only=True)
    parts = []
    try:
        for sheet in workbook.worksheets:
            rows = []
            max_rows = sheet.max_row or 0
            max_cols = sheet.max_column or 0
            if max_rows > MAX_SHEET_ROWS or max_cols > MAX_COLS:
                warnings.append(f"工作表 {sheet.title} 过大（{max_rows}×{max_cols}），仅导入前 {min(max_rows, MAX_SHEET_ROWS)} 行/{min(max_cols, MAX_COLS)} 列")
            for row in sheet.iter_rows(max_row=min(max_rows, MAX_SHEET_ROWS) or None, max_col=min(max_cols, MAX_COLS) or None, values_only=True):
                rows.append(["" if value is None else (str(value) if not isinstance(value, str) else value) for value in row])
            table = markdown_table(rows)
            if table:
                parts.append(f"## {sheet.title}\n\n{table}")
        title = meaningful_title(workbook.properties.title) or fallback_title(source)
        meta = {"title": title, "pages": len(workbook.sheetnames), "author": compact(workbook.properties.creator),
                "created": str(workbook.properties.created or ""), "extractor": f"openpyxl {openpyxl.__version__}"}
    finally:
        workbook.close()
    text = clean_text("\n\n".join(parts))
    if not text:
        raise NoTextError("XLSX 中没有可提取的数据")
    return text, meta


def extract_delimited(source, warnings, delimiter):
    data = Path(source).read_bytes()
    text = decode_bytes(data, warnings).replace("\ufeff", "")
    rows = []
    reader = csv.reader(text.splitlines(), delimiter=delimiter)
    truncated = False
    for index, row in enumerate(reader):
        if index >= MAX_SHEET_ROWS:
            truncated = True
            break
        rows.append([cell for cell in row[:MAX_COLS]])
    if truncated:
        warnings.append(f"表格超过 {MAX_SHEET_ROWS} 行，已截断")
    table = markdown_table(rows)
    if not table:
        raise NoTextError("表格文件为空")
    return table, {"title": fallback_title(source), "pages": None, "author": "", "created": "",
                   "extractor": "Python csv", "rows": min(len(rows), MAX_SHEET_ROWS)}


class _TextHTMLParser(HTMLParser):
    BLOCKS = {"p", "div", "section", "article", "main", "header", "footer", "li", "ul", "ol", "tr", "table", "br", "hr", "blockquote", "pre"}
    SKIP = {"script", "style", "noscript", "svg", "template"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = 0
        self.in_title = False
        self.title_parts = []

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in self.SKIP:
            self.skip += 1
        elif tag == "title":
            self.in_title = True
        elif self.skip == 0:
            if re.fullmatch(r"h[1-6]", tag):
                self.parts.append("\n\n" + "#" * int(tag[1]) + " ")
            elif tag in self.BLOCKS:
                self.parts.append("\n\n" if tag not in {"br", "tr"} else "\n")
            elif tag in {"td", "th"}:
                self.parts.append(" | ")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        elif tag == "title":
            self.in_title = False
        elif self.skip == 0 and (tag in self.BLOCKS or re.fullmatch(r"h[1-6]", tag)):
            self.parts.append("\n\n")

    def handle_data(self, data):
        if self.in_title:
            self.title_parts.append(data)
        elif self.skip == 0:
            self.parts.append(re.sub(r"\s+", " ", data))


def extract_html(source, warnings):
    data = Path(source).read_bytes()
    html = decode_bytes(data, warnings).replace("\ufeff", "")
    parser = _TextHTMLParser()
    parser.feed(html)
    parser.close()
    raw = "".join(parser.parts)
    lines = [compact(line) for line in raw.splitlines()]
    text = clean_text("\n".join(line for line in lines if line))
    text = re.sub(r"\n{3,}", "\n\n", text)
    if len(re.sub(r"\s+", "", text)) < 10:
        raise NoTextError("HTML 中没有可提取的正文")
    title = meaningful_title(" ".join(parser.title_parts)) or fallback_title(source)
    return text, {"title": title, "pages": None, "author": "", "created": "", "extractor": "Python html.parser"}


def extract_text(source, warnings, markdown=False):
    data = Path(source).read_bytes()
    text = clean_text(decode_bytes(data, warnings))
    if not text:
        raise NoTextError("文本文件为空")
    title = fallback_title(source)
    if markdown:
        heading = re.search(r"^#\s+(.+)$", text, re.M)
        if heading:
            title = compact(heading.group(1)) or title
    else:
        first = next((compact(line) for line in text.splitlines() if compact(line)), "")
        if 2 <= len(first) <= 150:
            title = first
    return text, {"title": title, "pages": None, "author": "", "created": "", "extractor": "Python text decoder"}


def extract(source, extension, warnings, force_ocr=False, mineru_dir=None, scratch_dir=None, mineru_api_url=None):
    ext = extension.lower()
    if ext == ".pdf":
        if force_ocr:
            warnings.append("已按 ocr:true 强制使用本地 MinerU OCR")
            return extract_pdf_mineru(source, warnings, mineru_dir=mineru_dir, scratch_dir=scratch_dir, api_url=mineru_api_url)
        try:
            return extract_pdf(source, warnings)
        except NoTextLayerError as exc:
            root, executable, ready = mineru_paths(mineru_dir)
            if not ready:
                raise NoTextError(f"{exc}；本地 MinerU OCR 未就绪，请检查 workspace_ingest status 的 ocr 信息") from exc
            warnings.append("PyMuPDF 未提取到足够文字，已回退 MinerU 本地 OCR")
            return extract_pdf_mineru(source, warnings, mineru_dir=mineru_dir, scratch_dir=scratch_dir, api_url=mineru_api_url)
    if ext == ".docx":
        return extract_docx(source, warnings)
    if ext == ".pptx":
        return extract_pptx(source, warnings)
    if ext in {".xlsx", ".xlsm"}:
        return extract_xlsx(source, warnings)
    if ext == ".csv":
        return extract_delimited(source, warnings, ",")
    if ext == ".tsv":
        return extract_delimited(source, warnings, "\t")
    if ext in {".html", ".htm", ".xhtml"}:
        return extract_html(source, warnings)
    if ext == ".md":
        return extract_text(source, warnings, markdown=True)
    if ext in {".txt", ".text", ".log"}:
        return extract_text(source, warnings)
    raise NoTextError(f"暂不支持的文件类型：{ext or '（无扩展名）'}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    jobs = []
    with open(args.input, "r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                jobs.append(json.loads(line))
    output = open(args.output, "w", encoding="utf-8", newline="\n")
    with output:
        for index, job in enumerate(jobs, 1):
            job_id = job.get("id", str(index))
            warnings = []
            try:
                source = job["sourcePath"]
                ext = job.get("extension") or Path(source).suffix.lower()
                out_path = Path(job["outPath"])
                text, meta = extract(source, ext, warnings, force_ocr=job.get("ocr") is True,
                                     mineru_dir=job.get("mineruDir"), scratch_dir=out_path.parent,
                                     mineru_api_url=job.get("mineruApiUrl"))
                out_path.parent.mkdir(parents=True, exist_ok=True)
                text = trimmed(text, warnings)
                tmp = out_path.with_name(out_path.name + f".tmp-{os.getpid()}")
                tmp.write_text(text, encoding="utf-8", newline="\n")
                os.replace(tmp, out_path)
                result = {"id": job_id, "ok": True, "text_chars": len(text), "warnings": warnings, **meta}
            except Exception as exc:
                result = {"id": job_id, "ok": False, "error": f"{type(exc).__name__}: {exc}", "warnings": warnings}
            output.write(json.dumps(result, ensure_ascii=False) + "\n")
            output.flush()
            print(f"extracted {index}/{len(jobs)} {job_id} {'ok' if result['ok'] else 'failed'}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
