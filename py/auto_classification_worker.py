#!/usr/bin/env python3
"""Local keyword + content signals for tentative literature classification.

Reads only local PDFs, extracted Markdown, and the library's existing Nemotron
chunk vectors. No network or paid model is called. This is deliberately
conservative: a category is accepted only when BOTH independent signals are
available, name the same class, and clear the frozen thresholds. Everything
else is an abstention with an optional suggestion for a human to confirm.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE.parent / ".pydeps") not in sys.path:
    sys.path.insert(0, str(HERE.parent / ".pydeps"))

import numpy as np

try:
    import pymupdf as fitz
except Exception:  # keyword extraction falls back to Markdown
    fitz = None

VERSION = "local-auto-0.1"
MODEL_DIR = HERE / "classification-model"
KEYWORD_GAP_MIN = 0.45
CONTENT_CONF_MIN = 0.93
TEMP_FALLBACK = 0.08
DIM = 2048


# --------------------------------------------------------------------------
# Author keywords: the same local PDF/Markdown extraction and cleaning that
# produced the frozen training keywords. No title/old-category/filename signal
# is ever fed to the classifier.
# --------------------------------------------------------------------------
KW_LABEL = re.compile(r"^(?:关\s*键\s*词|关\s*键\s*字|key\s*words?|index\s+terms)\s*[:：]?\s*", re.I)
KW_GARBLED_LABEL = re.compile(r"^[/／]?关\s*键\s*词\s*[0-9]?\s*")
KW_STOP_PREFIX = re.compile(
    r"^(?:abstract\b|摘\s*要\b|introduction\b|引\s*言\b|[01]\s*[.、]\s*(?:introduction|引言)|"
    r"中图分类号|中图法分类号|文献标志码|文章编号|收稿日期|修回日期|基金项目|作者简介|通讯作者|通信作者|"
    r"citation\b|citation format|references?\b|参\s*考\s*文\s*献|©|copyright\b|pacs\b|clc\b|"
    r"document code|article id|e-?mail\b|http|www\.|keywords?\b|关\s*键\s*词)", re.I
)
KW_STOP_ANY = re.compile(
    r"(?:中图分类号|中图法分类号|文献标志码|文章编号|收稿日期|修回日期|基金项目|作者简介|通讯作者|通信作者|"
    r"citation format|pacs\s*[:：]|clc\s*(?:number)?\s*[:：]|document code|article id|"
    r"doi\s*[:：]|do\s*i\s*[:：]|e-?mail\s*[:：]|https?://|www\.)", re.I
)
KW_BAD = re.compile(r"^(?:abstract|摘要|keywords?|关键词|index terms)$", re.I)


def _kw_norm(value):
    s = unicodedata.normalize("NFKC", value or "")
    s = re.sub(r"[\u00ad\u200b-\u200d\ufeff]", "", s)
    return s.replace("\u00a0", " ")


def _kw_parse_lines(lines):
    out = []
    for raw_line in lines:
        line = _kw_norm(raw_line).strip()
        if not line or KW_STOP_PREFIX.search(line):
            continue
        m = KW_STOP_ANY.search(line)
        if m:
            line = line[: m.start()].strip()
        if not line:
            continue
        parts = re.split(r"[;；·•|]\s*", line)
        expanded = []
        for part in parts:
            expanded.extend(re.split(r"[，,]\s*", part))
        for part in expanded:
            k = part.strip().strip(" .:：;；,，、-–—").strip()
            k = re.sub(r"\s+", " ", k)
            if not k or KW_BAD.match(k) or len(k) < 2 or len(k) > 100:
                continue
            if re.search(r"\b(?:doi|issn|isbn|https?|www)\b", k, re.I):
                continue
            if re.fullmatch(r"[\d\W_]+", k):
                continue
            out.append(k)
    return out


def extract_pdf_keywords(pdf_path):
    if fitz is None or not pdf_path:
        return []
    pdf = fitz.open(pdf_path)
    hits = []
    try:
        for pno in range(min(15, pdf.page_count)):
            page = pdf[pno]
            try:
                blocks = sorted(list(page.get_text("blocks")), key=lambda b: (b[1], b[0]))
            except Exception:
                continue
            for bi, b in enumerate(blocks):
                stripped = _kw_norm(str(b[4])).strip()
                if not stripped or len(stripped) > 1800:
                    continue
                garbled = bool(KW_GARBLED_LABEL.match(stripped))
                if not garbled and not KW_LABEL.match(stripped):
                    continue
                rest_lines = stripped.splitlines()[:]
                if garbled:
                    rest_lines[0] = KW_GARBLED_LABEL.sub("", rest_lines[0], count=1)
                    if rest_lines[0] and not re.search(r"[;；,，、·]", rest_lines[0]):
                        rest_lines[0] = re.sub(r"(?<=[\u4e00-\u9fff])[0-9](?=[\u4e00-\u9fff])", "；", rest_lines[0])
                else:
                    rest_lines[0] = KW_LABEL.sub("", rest_lines[0], count=1)
                    rest_lines[0] = KW_GARBLED_LABEL.sub("", rest_lines[0], count=1)
                    rest_lines[0] = KW_LABEL.sub("", rest_lines[0], count=1)
                parsed = _kw_parse_lines(rest_lines)
                prev_y1 = b[3]
                cont = 0
                candidates = []
                for bj, cb in enumerate(blocks):
                    if bj == bi:
                        continue
                    cx0, cy0, cx1, cy1 = map(float, cb[:4])
                    ctext = _kw_norm(str(cb[4])).strip()
                    if ctext and abs(cx0 - float(b[0])) <= 30 and cy0 > float(b[1]) + 2 and cy0 <= prev_y1 + 40:
                        candidates.append((cy0, cx0, cy1, ctext))
                candidates.sort(key=lambda x: (x[0], x[1]))
                for cy0, cx0, cy1, ctext in candidates:
                    if cy0 - prev_y1 > 20 or cont >= 3 or KW_STOP_PREFIX.search(ctext):
                        break
                    if len(ctext) > 500 or (re.search(r"[。；;]\s*$", ctext) and len(ctext) > 120):
                        break
                    parsed.extend(_kw_parse_lines(ctext.splitlines()))
                    prev_y1 = cy1
                    cont += 1
                hits.extend(parsed)
    finally:
        pdf.close()
    seen = set()
    out = []
    for k in hits:
        key = k.casefold()
        if key not in seen:
            seen.add(key)
            out.append(k)
    return out


# Clean-stream rules used to prepare the frozen keyword dataset.
CJK_RANGE = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
CJK_RE = re.compile(f"[{CJK_RANGE}]")
LATIN_RE = re.compile(r"[A-Za-z]")
CUT_MARKERS = re.compile(
    r"(?:本文引用格式|引用格式|Citation\s*[:：]?|Citation/|\[J\]|【J】|中图分类号|文献标志码|文章编号|DOI\s*[:：]|收稿日期|基金项目|作者简介|通信作者|第一作者)", re.I)
STOP_START = re.compile(
    r"^(?:and|or|but|however|although|while|whereas|which|that|this|these|those|the|a|an|of|for|with|to|by|in|on|at|from|as|is|are|was|were|has|have|had|can|could|may|might|will|would|should|finally|also|then|thus|therefore|compared|based)\b", re.I)
SENTENCE_HINT = re.compile(
    r"\b(?:is|are|was|were|has|have|had|shown|shows|shown|indicates|suggest|suggests|demonstrate|demonstrates|investigated|studied|analyzed|observed|obtained|presented|developed|proposed|compared|using|used|can be|due to|in this|in order to)\b", re.I)
ABSTRACT_VERBS = re.compile(
    r"(?:本文|研究表明|研究发现|结果显示|结果表明|通过|采用|分析|研究|探讨|介绍|给出|建立|提出|进行|影响|随着|为了|基于|利用|讨论|对比|计算|试验|实验|模拟|可以|能够|具有|由于|因此|随着|首先|其次|最后|是|包括|属于)")
CJK_SENTENCE_PUNCT = re.compile(r"[。！？；;，,：:]")
AUTHOR_FRAGMENT = re.compile(r"^(?:[A-Z]{2,}[A-Za-z\-']*\d+|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\d)$")


def _norm_text(s):
    s = unicodedata.normalize("NFKC", s or "")
    s = s.replace("\u3000", " ").replace("\xa0", " ").replace("\u200b", "")
    s = s.replace("–", "-").replace("—", "-").replace("−", "-").replace("‐", "-")
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(f"(?<=[{CJK_RANGE}]) +(?=[{CJK_RANGE}])", "", s)
    return s.strip()


def _trim_noise(s):
    s = _norm_text(s).strip(" .。;；,，:：·•|/\\-–—_*#†‡⁎[]{}()（）<>~`'\"")
    m = CUT_MARKERS.search(s)
    if m:
        s = s[: m.start()]
    s = re.sub(r"(?:\s+|^)(?:[A-Z]{1,6}\s+[A-Z][A-Za-z\-']+\d+)+(?:\s+\d+)?$", "", s)
    s = re.sub(r"(?:\s+|^)\d{1,2}$", "", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip(" .。;；,，:：·•|/\\-–—_*#†‡⁎[]{}()（）<>~`'\"")


def _looks_clean(t):
    if len(t) < 2 or len(t) > 60:
        return False
    cjk = len(CJK_RE.findall(t))
    latin = len(LATIN_RE.findall(t))
    if cjk == 0 and latin < 2:
        return False
    if re.search(r"https?://|www\.|@|\[J\]|【J】|本文|引用格式|doi\s*[:：]", t, re.I):
        return False
    if len(t.split()) > 7 and cjk == 0:
        return False
    if AUTHOR_FRAGMENT.match(t) or re.search(r"\b[A-Z]{2,}\d+\b", t):
        return False
    if cjk:
        if len(t) > 28 or re.search(r"[。！？]", t):
            return False
        if len(t) > 16 and (CJK_SENTENCE_PUNCT.search(t) or "、" in t):
            return False
        if len(CJK_RE.findall(t)) >= 14 and ABSTRACT_VERBS.search(t):
            return False
    if latin:
        words = re.findall(r"[A-Za-z][A-Za-z\-']*", t)
        if STOP_START.match(t) or re.search(r"[.!?。！？]", t):
            return False
        if len(words) >= 5 and SENTENCE_HINT.search(t):
            return False
        if len(t) > 55 and len(words) >= 6:
            return False
        if re.search(r"(?:^|\s)\d{1,4}$", t) and len(t) > 20:
            return False
    if cjk and latin and len(t) > 40:
        return False
    return True


def clean_keywords(raw_terms):
    out = []
    seen = set()
    cited_tail = False
    abstract_tail = False
    for raw in raw_terms or []:
        r = _norm_text(raw)
        if CUT_MARKERS.search(r):
            cited_tail = True
            continue
        t = _trim_noise(raw)
        if not t:
            continue
        cjk = len(CJK_RE.findall(t))
        latin = len(LATIN_RE.findall(t))
        if abstract_tail:
            if cjk or (len(t) > 70 and len(t.split()) >= 8):
                continue
        if cited_tail and cjk:
            if len(CJK_RE.findall(t)) >= 10 or ABSTRACT_VERBS.search(t):
                abstract_tail = True
            continue
        if cjk >= 14 and (ABSTRACT_VERBS.search(t) or "、" in t):
            abstract_tail = True
            continue
        if cjk >= 12 and (len(t) > 22 or "、" in t or ABSTRACT_VERBS.search(t)):
            abstract_tail = True
            continue
        if _looks_clean(t):
            key = t.casefold().replace(" ", "")
            if key not in seen:
                seen.add(key)
                out.append(t)
        elif cjk and (len(t) > 28 or re.search(r"[。！？]", t) or (len(t) > 14 and ABSTRACT_VERBS.search(t))):
            abstract_tail = True
    return out


def extract_markdown_keywords(md_path):
    if not md_path:
        return []
    try:
        text = Path(md_path).read_text(encoding="utf-8")[:30000]
    except Exception:
        return []
    zh = re.search(r"(?:^|\n)\s*[#>*\-\s]*关[\s\u3000]*键[\s\u3000]*词[\s\u3000]*[:：]?", text)
    en = re.search(r"(?:^|\n)\s*[#>*\-\s]*(?:key[\s\-]*words?|index\s+terms)[\s\u3000]*[:：]?", text, re.I)
    hits = sorted([m for m in (zh, en) if m], key=lambda m: m.start())
    if not hits:
        return []
    hit = hits[0]
    raw = text[hit.end(): hit.end() + 800].replace("\r", "")
    raw = re.sub(r"\n{2,}[\s\S]*$", "", raw)
    stop = re.search(r"\n\s*(?:中图分类号|中图法分类号|文献标志码|文章编号|DOI|Abstract|摘\s*要|0\s*引\s*言|1\s*引\s*言|收稿日期)", raw, re.I)
    if stop:
        raw = raw[: stop.start()]
    body = " ".join(raw.split("\n")[:3])
    raw_terms = [p.strip() for p in re.split(r"[；;，,、·]", body) if p.strip() and len(p.strip()) <= 60]
    return clean_keywords(raw_terms)


def document_keywords(pdf_path, md_path):
    """PDF layout first; Markdown only when PDF is unavailable/empty."""
    is_pdf = str(pdf_path or "").lower().endswith(".pdf")
    md = extract_markdown_keywords(md_path)
    if is_pdf and pdf_path and Path(pdf_path).is_file():
        try:
            layout = extract_pdf_keywords(pdf_path)
        except Exception:
            layout = []
        cleaned = clean_keywords(layout)
        if cleaned:
            return cleaned, "pdf_layout"
        if md and all(len(t) <= 35 for t in md):
            return md, "md_fallback"
        return [], "none"
    if md:
        return md, "md_nonpdf"
    return [], "none"


# --------------------------------------------------------------------------
# Keyword centroid model (frozen train-fold reference).
# --------------------------------------------------------------------------
CJK_KW = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+")
LATIN_KW = re.compile(r"[a-z][a-z0-9]*(?:[-'][a-z0-9]+)*")
KW_STOP = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "its",
    "of", "on", "or", "the", "their", "to", "via", "with", "using", "used", "based", "under",
    "over", "between", "through", "during", "after", "before", "this", "that", "these", "those",
}


def _kwn(text):
    s = unicodedata.normalize("NFKC", text or "").lower()
    s = s.replace("\u3000", " ").replace("\xa0", " ").replace("\u200b", "")
    return s.replace("–", "-").replace("—", "-").replace("−", "-").replace("‐", "-")


def _stem(w):
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 4 and w.endswith(("ses", "xes", "zes", "ches", "shes")):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w


def keyword_features(keywords):
    """Frozen feature contract: g4=none, cjk(.55,.85,1.05), whole(.6,1.0), en uni/bi/tri."""
    counts = Counter()
    for kw in keywords:
        text = _kwn(kw)
        for run in CJK_KW.findall(text):
            length = len(run)
            if length < 2:
                continue
            for n, wt in ((2, 0.55), (3, 0.85), (4, 1.05)):
                for i in range(max(0, length - n + 1)):
                    counts[f"c{n}:{run[i:i+n]}"] += wt
            counts[f"cw:{run}"] += 1.0 if length >= 5 else 0.6
        words = []
        for tok in LATIN_KW.findall(text):
            for part in [p for p in re.split(r"[-']", tok) if p]:
                if len(part) < 2 or part in KW_STOP or part.isdigit():
                    continue
                st = _stem(part)
                words.append(st)
                counts[f"u:{st}"] += 1.0
        for i in range(len(words) - 1):
            counts[f"b:{words[i]} {words[i + 1]}"] += 1.25
            if i + 2 < len(words):
                counts[f"t:{words[i]} {words[i + 1]} {words[i + 2]}"] += 1.45
    return counts


class KeywordModel:
    def __init__(self):
        data = np.load(MODEL_DIR / "keyword-model.npz", allow_pickle=False)
        self.classes = [str(x) for x in data["classes"]]
        self.features = [str(x) for x in data["features"]]
        self.index = {f: i for i, f in enumerate(self.features)}
        self.idf = data["idf"].astype("float64")
        self.centroids = data["centroids"].astype("float64")
        self.counts = data["counts"].astype("float64")
        self.alpha = float(data["alpha"])
        self.version = str(data["version"])

    def score(self, terms):
        if not terms:
            return {"available": False, "top": [], "gap": None, "terms": []}
        vec = np.zeros(len(self.features), dtype="float64")
        for feat, count in keyword_features(terms).items():
            idx = self.index.get(feat)
            if idx is not None:
                vec[idx] = (1.0 + math.log(1.0 + count)) * self.idf[idx]
        norm = float(np.linalg.norm(vec)) or 1.0
        vec /= norm
        scores = (self.centroids @ vec) * (self.counts ** self.alpha)
        ranked = sorted([(float(s), c) for s, c in zip(scores, self.classes)], key=lambda t: (-t[0], t[1]))
        s1 = ranked[0][0]
        s2 = ranked[1][0] if len(ranked) > 1 else 0.0
        gap = (s1 - s2) / (s1 + 1e-12)
        top = []
        for i, (s, c) in enumerate(ranked[:3]):
            item = {"categoryId": c, "name": c, "score": round(s, 6)}
            if i == 0:
                item["matched"] = terms[:8]
            top.append(item)
        return {"available": True, "top": top, "gap": round(gap, 6), "terms": terms}


# --------------------------------------------------------------------------
# Content Ridge model over the library's existing local Nemotron vectors.
# --------------------------------------------------------------------------
META_KEY = r"(?:分类方式|分类|来源|页数|路径|原始路径|补录分类|归档分类|知识集合|导入时间|抽取器|作者\(原文元数据\)|作者|收录来源|OCR|已合并的重复 PDF|提取提示|SHA-256|原文件|标题)"
META_RE = re.compile(r"^\s*>?\s*(?:-\s*)?(?:" + META_KEY + r")\s*[:：]")
WRAPPER_RE = re.compile(r"dsh-workspace-library|本文件由|自动分类|分类方式")


def _is_meta_chunk(text):
    hits = 0
    for line in [x.strip() for x in str(text or "").splitlines() if x.strip()][:22]:
        if META_RE.match(line) or (line.startswith("> - ") and META_RE.match(line[2:])):
            hits += 1
        if WRAPPER_RE.search(line):
            hits += 1
    return hits >= 2


class ContentModel:
    def __init__(self, embedding_dir):
        data = np.load(MODEL_DIR / "content-model-ridge.npz", allow_pickle=False)
        self.classes = [str(x) for x in data["classes"]]
        self.refs = data["ref814_vectors"].astype("float64")
        self.alpha = data["alpha814"].astype("float64")
        self.temperature = float(data["temperature"])
        self.variant = str(data["variant"])
        self.feature_version = str(data["feature_version"])
        self.version = "content-v1.0"
        self.embedding_dir = Path(embedding_dir)
        self.available = False
        self.error = None
        self.groups = defaultdict(list)
        self.vec = None
        try:
            chunks = json.loads((self.embedding_dir / "chunks.json").read_text(encoding="utf-8"))
            vec = np.memmap(self.embedding_dir / "vectors.f32", dtype=np.float32, mode="r").reshape(-1, DIM)
            if vec.shape[0] != len(chunks):
                raise ValueError("vector/chunk count mismatch")
            for i, c in enumerate(chunks):
                self.groups[c["path"]].append((c["startLine"], i, c["text"]))
            for path in self.groups:
                self.groups[path].sort()
            self.vec = vec
            self.available = True
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"

    def vector_for(self, doc_id):
        if not self.available:
            return None
        cs = self.groups.get(doc_id)
        if not cs:
            return None
        m = len(cs)
        keep = np.ones(m, dtype=bool)
        # The frozen exporter marked meta-like chunks among the first three as
        # excluded. It did not remove the late reference tail (the declared
        # "dropmeta" variant), so production reproduces the vector actually
        # used by the exported Ridge model, not an idealized reimplementation.
        for j in range(min(3, m)):
            if _is_meta_chunk(cs[j][2]):
                keep[j] = False
        if not keep.any():
            keep[:] = True
        rows = np.array([cs[j][1] for j in range(m) if keep[j]], dtype=np.int64)
        x = np.asarray(self.vec[rows], dtype=np.float32)
        norms = np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-9)
        x = x / norms
        v = x.mean(axis=0)
        v = v / max(float(np.linalg.norm(v)), 1e-9)
        u = v.astype("float64")
        return u / max(float(np.linalg.norm(u)), 1e-9)

    def score(self, doc_id):
        u = self.vector_for(doc_id)
        if u is None:
            return {"available": False, "top": [], "confidence": None, "margin": None}
        scores = (u @ self.refs.T) @ self.alpha
        z = scores / self.temperature
        z = z - z.max()
        probs = np.exp(z)
        probs = probs / probs.sum()
        order = sorted(range(len(self.classes)), key=lambda i: (-probs[i], self.classes[i]))
        top = [{"categoryId": self.classes[i], "name": self.classes[i], "score": round(float(probs[i]), 6)} for i in order[:3]]
        return {"available": True, "top": top, "confidence": round(float(probs[order[0]]), 6),
                "margin": round(float(scores[order[0]] - scores[order[1]]), 6)}


def decide(kw, content):
    ka = bool(kw.get("available"))
    ca = bool(content.get("available"))
    ktop = kw["top"][0] if ka and kw.get("top") else None
    ctop = content["top"][0] if ca and content.get("top") else None
    gap = kw.get("gap")
    conf = content.get("confidence")
    same = bool(ktop and ctop and ktop["categoryId"] == ctop["categoryId"])
    kw_ok = ka and gap is not None and gap >= KEYWORD_GAP_MIN
    content_ok = ca and conf is not None and conf >= CONTENT_CONF_MIN
    accepted = bool(same and kw_ok and content_ok)
    reasons = []
    if ka and ktop:
        reasons.append(f"关键词信号首选「{ktop['name']}」，领先优势 {gap:.2f}（门槛 {KEYWORD_GAP_MIN:.2f}）。")
    else:
        reasons.append("没有提取到可用的作者关键词，关键词信号弃权。")
    if ca and ctop:
        reasons.append(f"内容向量信号首选「{ctop['name']}」，置信度 {conf:.3f}（门槛 {CONTENT_CONF_MIN:.2f}）。")
    else:
        reasons.append("没有可用的本文向量或模型资产，内容信号弃权。")
    if ka and ca:
        if same:
            if accepted:
                reasons.append("两条独立信号一致且均达到门槛，自动采用该类别；可在文献详情中修正或撤销。")
            else:
                reasons.append("两条信号方向一致但至少一项未达门槛，只保留候选，等待人工确认。")
        else:
            reasons.append(f"两条信号首选不一致（关键词「{ktop['name']}」；内容「{ctop['name']}」），不自动归类，等待人工确认。")
    suggested = None
    if same:
        suggested = ktop["categoryId"]
    elif ka and ktop:
        suggested = ktop["categoryId"]
    elif ca and ctop:
        suggested = ctop["categoryId"]
    if accepted:
        status, tier, category_id = "accepted", "strong", ktop["categoryId"]
    elif not ka:
        status, tier, category_id = "abstained", "no_keywords", suggested
    elif same:
        status, tier, category_id = "abstained", "maybe", suggested
    elif ka or ca:
        status, tier, category_id = "abstained", "weak", suggested
    else:
        status, tier, category_id = "abstained", "none", None
    top = []
    for item in (content.get("top") or []):
        top.append({"categoryId": item["categoryId"], "name": item["name"], "probability": item["score"]})
    if not top:
        for item in (kw.get("top") or []):
            top.append({"categoryId": item["categoryId"], "name": item["name"], "probability": None})
    return {
        "status": status,
        "categoryId": category_id,
        "tier": tier,
        "confidence": conf,
        "margin": content.get("margin"),
        "top": top,
        "signals": {"keyword": kw, "content": content},
        "reasons": reasons,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--embedding-dir", default=None)
    args = ap.parse_args()
    started = time.time()
    payload = json.loads(Path(args.jobs).read_text(encoding="utf-8"))
    jobs = payload.get("jobs", [])
    embedding_dir = args.embedding_dir or str(HERE.parent.parent / "DSHKnowledge/.workspace-library/embedding-nemotron")
    km = KeywordModel()
    cm = ContentModel(embedding_dir)
    results = {}
    for job in jobs:
        doc_id = job.get("id")
        record = {"version": VERSION, "ruleVersion": VERSION, "modelVersion": f"{km.version} + {cm.version}/{cm.variant}"}
        try:
            md_path = job.get("markdownPath")
            pdf_path = job.get("sourcePath")
            terms, kw_source = document_keywords(pdf_path, md_path)
            kw = km.score(terms)
            kw["source"] = kw_source
            content = cm.score(doc_id)
            decision = decide(kw, content)
            record.update(decision)
            if not cm.available:
                record["contentError"] = cm.error
            record["_debug"] = {
                "keywords": terms,
                "keywordSource": kw_source,
                "keywordTop": [{k: v for k, v in t.items() if k in ("categoryId", "score")} for t in kw.get("top", [])],
                "keywordGap": kw.get("gap"),
                "contentTop": content.get("top", []),
                "contentConfidence": content.get("confidence"),
            }
        except Exception as exc:
            record.update({"status": "abstained", "categoryId": None, "tier": "none", "confidence": None, "margin": None,
                           "top": [], "signals": {"keyword": {"available": False, "top": []}, "content": {"available": False, "top": []}},
                           "reasons": [f"本地自动分类失败，留待人工复核：{type(exc).__name__}: {exc}"],
                           "error": f"{type(exc).__name__}: {exc}"})
        results[doc_id] = record
    out = {"version": VERSION, "modelVersion": f"{km.version} + {cm.version}/{cm.variant}",
           "thresholds": {"keywordGapMin": KEYWORD_GAP_MIN, "contentConfidenceMin": CONTENT_CONF_MIN},
           "elapsedSeconds": round(time.time() - started, 2), "results": results}
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
