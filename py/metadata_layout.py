# -*- coding: utf-8 -*-
"""Local, deterministic bibliographic layout reader for the metadata worker.

Reads only PDF text/layout. It deliberately ignores filenames, existing cards,
manifest titles/authors and PDF metadata, so that the trial measures how much
the printed page itself supports before any LLM is involved.
"""
from __future__ import annotations

import json
import re
import statistics
import sys
import unicodedata
from collections import Counter
from pathlib import Path

import pymupdf as fitz

VERSION = "local-rules-0.3"


def clean_text(text: str) -> str:
    text = text.replace("\u00a0", " ").replace("\u00ad", "")
    text = "".join(ch for ch in text if ord(ch) >= 32 and not (0xE000 <= ord(ch) <= 0xF8FF))
    # Full-width journal headers and DOIs become searchable ASCII; ligatures are
    # decomposed by the same standard Unicode compatibility mapping.
    text = unicodedata.normalize("NFKC", text)
    # A combining accent separated from its base letter by a PDF span boundary
    # ("Lo ́pez") is an extraction artifact, not a space in the author's name.
    text = re.sub(r"(?<=[A-Za-z])\s+([\u0300-\u036f])", r"\1", text)
    text = unicodedata.normalize("NFC", text)
    return re.sub(r"[ \t]+", " ", text).strip()


def cn_count(text: str) -> int:
    return sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")


def alpha_count(text: str) -> int:
    return sum(1 for ch in text if ch.isalpha() and ord(ch) < 0x2E80)


def info_count(text: str) -> int:
    return sum(1 for ch in text if ch.isalnum() or "\u4e00" <= ch <= "\u9fff")


def norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def norm_key(text: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text.casefold()).strip()


def join_spans(spans: list[dict], include_small: bool = False) -> str:
    """Join spans left-to-right without gluing Latin words or splitting CJK."""
    if not spans:
        return ""
    max_size = max(s["size"] for s in spans)
    chosen = [s for s in spans if include_small or s["size"] >= 0.82 * max_size]
    chosen.sort(key=lambda s: (round(s["bbox"][0], 1), round(s["bbox"][1], 1)))
    out = ""
    prev = None
    for s in chosen:
        t = s["text"]
        if not t.strip():
            continue
        t = re.sub(r"[ \t]+", " ", t).strip()
        if not t:
            continue
        if prev is None:
            out = t
        else:
            gap = s["bbox"][0] - prev["bbox"][2]
            sep = ""
            if gap > 0.16 * max(prev["size"], s["size"]):
                a, b = out[-1:], t[:1]
                # Only a visible word gap between Latin/digit words needs a space.
                if a.isascii() and b.isascii() and a.isalnum() and b.isalnum():
                    sep = " "
            out += sep + t
        prev = s
    return norm_ws(out)


def extract_page_lines(page) -> list[dict]:
    raw = []
    for block in page.get_text("dict", sort=False).get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                text = clean_text(span.get("text", ""))
                if not text:
                    continue
                # Math/fallback fonts can turn subscript glyphs into runs such as
                # "]]]]". They are not metadata text and must not become the anchor
                # of a visual line (which would hide the real title line beside them).
                if re.fullmatch(r"[\[\]{}()<>|\\^~_=+*#]+", text) and len(text) >= 2:
                    continue
                raw.append({"text": text, "bbox": tuple(float(v) for v in span["bbox"]), "size": round(float(span.get("size", 0)), 2), "font": str(span.get("font", "")), "dir": tuple(line.get("dir", (1, 0)))})
    # Ignore vertical/rotated marginal stamps for the reading order.
    raw = [s for s in raw if abs(s["dir"][1]) < 0.2 and s["size"] >= 3]
    raw.sort(key=lambda s: (s["bbox"][1], s["bbox"][0]))
    lines: list[dict] = []
    for s in raw:
        top = s["bbox"][1]
        cy = (s["bbox"][1] + s["bbox"][3]) / 2
        best = None
        best_d = 1e9
        for ln in lines:
            # Group by the top of the dominant-size span. Superscripts may sit 2-3pt higher,
            # so a large span can claim them into the same visual line.
            # Large display titles sometimes contain a fallback/math span whose top
            # is several points above the anchor (P18's broken THOR span). 0.4x the
            # larger size still stays below normal line spacing for 9-10pt body text.
            tol = max(1.5, 0.40 * max(ln["max_size"], s["size"]))
            d = abs(top - ln["anchor_top"])
            if d <= tol and d < best_d:
                best, best_d = ln, d
        if best is None:
            lines.append({"spans": [s], "cy": cy, "anchor_top": top, "left": s["bbox"][0], "right": s["bbox"][2], "top": s["bbox"][1], "bottom": s["bbox"][3], "max_size": s["size"]})
        else:
            # Exact duplicate overlays (bold shadow / CJK fake-bold) are frequent in older PDFs.
            key = re.sub(r"\s+", "", s["text"])
            duplicate = False
            for old in best["spans"]:
                if re.sub(r"\s+", "", old["text"]) != key:
                    continue
                ix0, iy0 = max(old["bbox"][0], s["bbox"][0]), max(old["bbox"][1], s["bbox"][1])
                ix1, iy1 = min(old["bbox"][2], s["bbox"][2]), min(old["bbox"][3], s["bbox"][3])
                inter = max(0, ix1 - ix0) * max(0, iy1 - iy0)
                area = min((old["bbox"][2]-old["bbox"][0])*(old["bbox"][3]-old["bbox"][1]), (s["bbox"][2]-s["bbox"][0])*(s["bbox"][3]-s["bbox"][1])) or 1
                if inter / area > 0.45:
                    duplicate = True
                    break
            if duplicate:
                continue
            best["spans"].append(s)
            if s["size"] > best["max_size"]:
                best["anchor_top"] = top
            best["left"] = min(best["left"], s["bbox"][0])
            best["right"] = max(best["right"], s["bbox"][2])
            best["top"] = min(best["top"], s["bbox"][1])
            best["bottom"] = max(best["bottom"], s["bbox"][3])
            best["max_size"] = max(best["max_size"], s["size"])
    for ln in lines:
        ln["text"] = clean_text(join_spans(ln["spans"], include_small=True))
        ln["main_text"] = clean_text(join_spans(ln["spans"], include_small=False))
        # Same-tier spans exclude smaller interleaved running headers. This is
        # the cleanest text for a DOI printed on top of a journal masthead.
        top_size = max(s["size"] for s in ln["spans"])
        same_tier = [s for s in ln["spans"] if s["size"] >= 0.95 * top_size]
        ln["tier_text"] = clean_text(join_spans(same_tier, include_small=True))
        ln["size"] = max(s["size"] for s in ln["spans"])
        # Dominant size by text mass; max is useful for title tiers but noise-prone.
        mass = Counter()
        for s in ln["spans"]:
            mass[s["size"]] += max(1, info_count(s["text"]))
        ln["dom_size"] = mass.most_common(1)[0][0] if mass else ln["size"]
    lines = [ln for ln in lines if ln["text"]]
    lines.sort(key=lambda ln: (ln["cy"], ln["left"]))
    return lines


def is_garbled(text: str) -> bool:
    if not text:
        return True
    # '*' is an ordinary corresponding-author footnote marker, not corruption.
    bad = set('"#$%^~`|\\')
    symbols = sum(1 for ch in text if ch in bad)
    info = max(1, info_count(text))
    # Normal titles contain / - . ( ) : but not a run of programming/punctuation garbage.
    weird = len(re.findall(r'[#$%^~`|\\]{2,}|["\']', text))
    if symbols / info > 0.12:
        return True
    if re.search(r"[一-龥][\"#$%^~`|\\]", text) or re.search(r"[&=][^ ]*[一-龥]", text):
        return True
    if weird >= 2 and symbols >= 2:
        return True
    return False


def clean_label(text: str) -> str:
    return re.sub(r"[\s:：•·]+", " ", text).strip(" :：-—").casefold()


BADGES = {"article", "full paper", "research article", "review", "review article", "communication", "open access", "paper open access", "original article", "research paper", "regular paper", "short communication", "brief communication", "letter", "supported information", "electronic supplementary material", "网络首发论文", "兵工学报网络首发论文", "paper", "research", "original paper"}


def is_badge(text: str) -> bool:
    k = clean_label(text)
    if k in BADGES:
        return True
    if k.endswith("open access") and len(k) <= 30:
        return True
    return False


META_HINT = re.compile(r"(?:https?://|www\.|\bdoi\b|doi\s*[:：]|issn|isbn|copyright|©|all rights reserved|contents lists|science direct|sciencedirect|journal homepage|available online|received|accepted|published|revised|submitted|correspondence|academic editor|keywords?|abstract|摘\s*要|关键词|中图分类号|文献标识码|文章编号|收稿日期|网络首发日期|引用格式|基金项目|作者简介|第\s*\d+\s*卷|第\s*\d+\s*期|vol\.|\bno\.|pp\.|\bproc\.|©)", re.I)


def looks_meta(text: str) -> bool:
    return bool(META_HINT.search(text))


def is_pure_noise(text: str) -> bool:
    plain = re.sub(r"[\s\d.,;:!?()\[\]{}<>/\\|_\-–—•·*'\"’“”]+", "", text)
    return len(plain) < 2


def line_evidence(ln: dict, page: int) -> dict:
    return {"page": page, "text": ln["text"], "bbox": [round(ln["left"], 1), round(ln["top"], 1), round(ln["right"], 1), round(ln["bottom"], 1)], "font_size": round(ln["size"], 2)}


def split_authors(text: str, cjk_doc: bool | None = None) -> tuple[list[str], list[str]]:
    raw = norm_ws(text)
    warnings = []
    if not raw:
        return [], ["empty_author_line"]
    if re.search(r"\bet\s+al\b", raw, re.I):
        warnings.append("author_list_truncated_by_et_al")
    # Strip affiliation / equal-contribution / corresponding-author markers.
    # Some publishers' text layers lose spaces around initials or the word "and"
    # ("R.Jones", "MockandJason"). Repair only those narrow forms before splitting.
    cleaned = raw.replace("⇑", "").replace("⇩", "").replace("✉", "")
    cleaned = re.sub(r"(?<=[a-z])and(?=[A-Z])", " and ", cleaned)
    cleaned = re.sub(r"\band(?=[A-Z])", "and ", cleaned)
    cleaned = re.sub(r"\[[a-z0-9,*†‡§¶ ]{1,14}\]", "", cleaned, flags=re.I)
    cleaned = cleaned.replace("∗", "*").replace("⁎", "*").replace("†", "").replace("‡", "").replace("§", "").replace("¶", "")
    cleaned = cleaned.replace("*", " ")
    # P25-style rendered affiliation markers whose CJK parenthetical names are not extractable.
    cleaned = re.sub(r"\(\s*[,;]?\s*[a-z]\s*\)\s*,?", " ", cleaned, flags=re.I)
    cleaned = re.sub(r"\(\s*\)", "", cleaned)
    cleaned = re.sub(r"\s*[0-9]+\s*(?=,| and |$)", "", cleaned)
    cleaned = re.sub(r"\s*,?\s*\band\b\s+", " | ", cleaned, flags=re.I)
    cleaned = cleaned.replace("，", ",").replace("；", ",").replace(";", ",").replace("、", ",")
    # A comma before/after affiliation letter junk.
    parts = [re.sub(r"^[\s,*.]+|[\s,*.]+$", "", p).strip() for p in cleaned.split("|")]
    names = []
    for chunk in parts:
        # split on commas not inside parentheses (parentheses already mostly stripped)
        for p in chunk.split(","):
            p = re.sub(r"^\s+|\s+$", "", p).strip(" .")
            if p.endswith("?"):
                warnings.append("trailing_footnote_symbol_removed")
                p = p[:-1].rstrip()
            if not p:
                continue
            if info_count(p) < 2:
                continue
            if re.search(r"[a-z]{2,}\.[a-z]{2,}", p):
                warnings.append("author_looks_like_email_or_domain")
                continue
            # Expand initials written against the surname: "R.Jones" -> "R. Jones".
            p = re.sub(r"\.(?=[A-Z])", ". ", p)
            p = norm_ws(p)
            # A single lowercase trailing fragment glued by a bad PDF word break:
            # "WANG Jingw en" -> "WANG Jingwen".
            if re.match(r"^[A-Z][A-Za-z.'’-]+(?:\s+[A-Z][A-Za-z.'’-]+)*\s+[a-z]{1,2}$", p):
                p = p[:-3] + p[-2:] if p[-3] == " " else p
            names.append(p)
    # Drop leading labels and obvious affiliation leftovers.
    out = []
    for p in names:
        p = re.sub(r"^(?:authors?|by)\s*[:：]?\s*", "", p, flags=re.I).strip()
        if not p or re.search(r"(universit|institut|department|laborator|academy|school|college|centre|center|division|address|correspond)", p, re.I):
            continue
        if "@" in p or re.search(r"\b(?:China|USA|U\.S\.A\.|United States|Beijing|Shanghai|Wuxi|Nanjing|Xi'an|Dalian|Mianyang|Taiyuan|Hefei|Changsha|Wuhan|Guangzhou|Shenzhen|Hangzhou|Tianjin|Chongqing)\b", p, re.I):
            warnings.append("non_person_author_candidate_removed")
            continue
        if re.fullmatch(r"(?i)(?:beijing|china|wuxi|shanghai|usa|united states)", p.strip()):
            warnings.append("non_person_author_candidate_removed")
            continue
        if len(p) > 45 or len(p.split()) > 6:
            warnings.append("long_author_token")
            continue
        out.append(p)
    # Reject an entire list that is only place names / affiliation fragments.
    if len(out) == 1 and re.fullmatch(r"[a-z]{3,}", out[0].strip()):
        warnings.append("non_person_author_candidate_removed")
        out = []
    if out and all(re.fullmatch(r"(?i)(?:beijing|china|wuxi|shanghai|usa|united states|[a-z]+\s+china)", p.strip()) for p in out):
        warnings.append("non_person_author_candidate_removed")
        out = []
    if not out:
        warnings.append("no_parser_safe_author_names")
    if any(re.search(r"[a-z][A-Z]|[’‘`~^]", p) for p in out):
        warnings.append("suspicious_author_separator")
    return out, sorted(set(warnings))


def probe(cases: list[str]):
    inv = json.loads((ROOT / "inventory.json").read_text(encoding="utf-8"))
    by = {x["case"]: x for x in inv["items"]}
    for cid in cases:
        doc = fitz.open(by[cid]["sourcePath"])
        print(f"\n===== {cid} pages={len(doc)} =====")
        for pi in range(1):
            print(f"--- page {pi+1} ---")
            for ln in extract_page_lines(doc.load_page(pi)):
                shown = ln["main_text"]
                print(f"y={ln['top']:6.1f} cy={ln['cy']:6.1f} x={ln['left']:5.1f}-{ln['right']:5.1f} sz={ln['size']:5.2f} dom={ln['dom_size']:5.2f} n={len(ln['spans'])} | {shown[:160]!r}")
        doc.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", nargs="*")
    ap.add_argument("--out")
    args = ap.parse_args()
    if args.probe is not None:
        probe(args.probe or BLIND_CASES)
        return
    raise SystemExit("extractor evaluation not wired yet")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
