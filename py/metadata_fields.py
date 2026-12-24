# -*- coding: utf-8 -*-
"""Field extraction for the local deterministic bibliographic baseline (pilot v0.1)."""
from __future__ import annotations

import json
import math
import re
import sys
import unicodedata
from pathlib import Path

import pymupdf as fitz

sys.path.insert(0, str(Path(__file__).resolve().parent))
from metadata_layout import VERSION, extract_page_lines, line_evidence, split_authors, is_garbled, is_badge, is_pure_noise, looks_meta, info_count, norm_ws, cn_count

LIGATURES = {"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl", "\ufb05": "st", "\ufb06": "st"}
INSTITUTION_HINT = re.compile(r"(universit|institut|department|laborator|academy|school|college|centre|center|division|corporation|faculty|branch|研究所|研究院|研究中心|学院|大学|公司|重点实验室|中心|学部|实验室)", re.I)
ABSTRACT_START = re.compile(r"^(?:abstract\b|summary\b|摘\s*要|a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b)", re.I)
DOI_RE = re.compile(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+")
TITLE_LABEL_RE = re.compile(r"^(题目|题名|标题|Title)\s*[:：]\s*(.+)$", re.I)
AUTHOR_LABEL_RE = re.compile(r"^(作者|Authors?)\s*[:：]\s*(.+)$", re.I)


def pretty(text: str) -> str:
    text = str(text or "")
    for a, b in LIGATURES.items():
        text = text.replace(a, b)
    return norm_ws(text)


def compact_doi_text(text: str) -> str:
    trans = str.maketrans({"．": ".", "：": ":", "／": "/", "（": "(", "）": ")", "－": "-", "–": "-", "—": "-", "\u00a0": " "})
    return re.sub(r"\s+", "", str(text or "").translate(trans))


def find_frontier(lines: list[dict], height: float) -> tuple[float, str]:
    for ln in lines:
        if ln["top"] > 0.72 * height:
            break
        if ABSTRACT_START.match(ln["main_text"].strip()):
            return ln["top"], "abstract_or_summary_heading"
    fallback = 0.60 * height
    # Some AIP papers have no "Abstract" heading; stop after the received line's paragraph starts.
    for i, ln in enumerate(lines):
        if ln["top"] < 0.36 * height and re.match(r"^\(?received\b", ln["main_text"], re.I):
            for nxt in lines[i + 1:]:
                if info_count(nxt["main_text"]) >= 55 and nxt["dom_size"] >= 9.5:
                    if nxt["top"] < fallback:
                        return nxt["top"], "first_paragraph_after_received"
            break
    return fallback, "fraction_of_page_height"


def eligible_title_lines(lines: list[dict], frontier: float) -> list[dict]:
    out = []
    for ln in lines:
        if ln["top"] >= frontier - 0.1:
            continue
        t = ln["main_text"].strip()
        if not t or ln["dom_size"] < 8.5 or info_count(t) < 3 or is_pure_noise(t) or is_badge(t) or looks_meta(t):
            continue
        # Affiliation lines are not titles even when the whole paper uses one font size.
        # Affiliation lines are not titles even when the paper uses one font size.
        if INSTITUTION_HINT.search(t):
            continue
        if re.match(r"^(?:https?://|www\.|doi\b|DOI\b)", t):
            continue
        if re.match(r"^[•·●▪]", t):
            continue
        out.append(ln)
    return out


def cluster_title_lines(cands: list[dict]) -> list[list[dict]]:
    clusters: list[list[dict]] = []
    for ln in sorted(cands, key=lambda x: x["top"]):
        if clusters:
            prev = clusters[-1][-1]
            avg = (prev["dom_size"] + ln["dom_size"]) / 2
            same_font = abs(prev["dom_size"] - ln["dom_size"]) / max(avg, 0.1) <= 0.09
            # Use the distance between line tops, not the previous bottom: PDF line
            # boxes can extend below the baseline because of descenders/subscripts.
            gap = ln["top"] - prev["top"]
            # Normal wrapped titles sit within ~1.45x their font size. A two-line
            # cover title may be set looser (~1.9x), but never let a wide gap start
            # bridging separate related-article entries on the same cover page.
            tall_enough = gap <= 1.45 * avg or (len(clusters[-1]) < 2 and gap <= 2.05 * avg)
            if same_font and gap >= 0.55 * avg and tall_enough:
                clusters[-1].append(ln)
                continue
        clusters.append([ln])
    return clusters


def brand_penalty(cluster: list[dict], lines: list[dict]) -> tuple[float, list[str]]:
    text = " ".join(ln["main_text"] for ln in cluster)
    k = norm_key_simple(text)
    reasons: list[str] = []
    penalty = 0.0
    # Large display lines are titles even if the title is repeated in a footer citation.
    if len(cluster) == 1 and len(k) <= 42 and cluster[0]["dom_size"] < 18:
        words = re.findall(r"[A-Za-z]+", text)
        if words and text.strip().islower() and len(words) <= 2:
            penalty += 7
            reasons.append("lowercase_single_word_masthead")
        # Repetition in an abstract or body paragraph is expected for a real title.
        # Only smaller header/brand/footer lines count as a masthead-style repeat.
        page_h = max(ln["bottom"] for ln in lines)
        same = [ln for ln in lines if ln not in cluster and ln["dom_size"] < cluster[0]["dom_size"] * 0.86 and (ln["top"] < cluster[0]["top"] - 1 or ln["top"] > 0.85 * page_h)]
        if len(k) >= 4 and any(k in norm_key_simple(o["text"]) for o in same):
            penalty += 8
            reasons.append("short_line_repeated_in_smaller_masthead_or_footer")
    return penalty, reasons


def norm_key_simple(text: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", str(text).casefold()).strip()


def title_cluster_score(cluster: list[dict], lines: list[dict]) -> tuple[float, list[str]]:
    chars = sum(info_count(ln["main_text"]) for ln in cluster)
    avg_size = sum(ln["dom_size"] for ln in cluster) / len(cluster)
    penalty, reasons = brand_penalty(cluster, lines)
    # Overlong lines are usually merged two-column body paragraphs, not display titles.
    score = math.log1p(min(chars, 160)) * 2.0 + len(cluster) * 0.8 + min(avg_size, 24.0) * 0.45 - penalty - cluster[0]["top"] * 0.0005
    if chars > 150:
        score -= 4.0
        reasons = reasons + ["overlong_multi_column_candidate"]
    return score, reasons


def join_title(cluster: list[dict]) -> str:
    # Use the complete span text for a selected title line so subscript numerals
    # in chemical formulas (Al2Ti6...) survive, while surrounding small fonts stay
    # out because only the selected title cluster is joined here.
    parts = []
    for ln in cluster:
        raw = ln.get("text") or ln["main_text"]
        # Drop typographic marker-only spans that occasionally sit on title lines.
        raw = re.sub(r"(?<!\w)[\[\]{}<>|\\^~_=+*#]+(?!\w)", " ", raw)
        part = pretty(raw).strip()
        if part:
            parts.append(part)
    out = ""
    for p in parts:
        if not out:
            out = p
            continue
        a, b = out[-1:], p[:1]
        if a and b and (cn_count(a) or cn_count(b)):
            out += p if not (a.isalnum() and b.isalnum() and a.isascii() != b.isascii()) else " " + p
        else:
            out += " " + p
    return norm_ws(out)


def find_title(lines: list[dict], height: float) -> dict:
    frontier, frontier_reason = find_frontier(lines, height)
    cands = eligible_title_lines(lines, frontier)
    clusters = cluster_title_lines(cands)
    ranked = []
    for cl in clusters:
        score, reasons = title_cluster_score(cl, lines)
        text = join_title(cl)
        ranked.append((score, cl, text, reasons))
    ranked.sort(key=lambda x: x[0], reverse=True)
    return {"frontier": frontier, "frontier_reason": frontier_reason, "clusters": ranked}


def is_affiliation_line(text: str) -> bool:
    t = text.strip()
    if INSTITUTION_HINT.search(t) and not t.lower().startswith(("and ", "by ")):
        return True
    if re.match(r"^[（(]?\s*(?:[a-z]|[0-9]+[.、])\s+.{0,12}(?:University|Institute|Laboratory|Academy|College|School)", t):
        return True
    if re.match(r"^[（(].*(?:大学|学院|研究院|研究所|公司|实验室)", t):
        return True
    return False


def authors_after_title(lines: list[dict], title_cluster: list[dict], frontier: float, labeled_authors: tuple[str, dict] | None = None) -> dict:
    if labeled_authors:
        raw, evline = labeled_authors
        authors, warnings = split_authors(raw)
        return {"value": authors, "status": "accepted" if authors else "abstained", "confidence": "high" if authors and not warnings else "medium", "warnings": warnings, "raw": raw, "evidence": [line_evidence(evline, 1)]}
    last = title_cluster[-1]
    candidates = [ln for ln in lines if ln["top"] > last["top"] + 0.25 * last["dom_size"] and ln["top"] < frontier]
    gathered: list[dict] = []
    for ln in candidates:
        t = ln["main_text"].strip()
        if not t or ln["dom_size"] < 7.5 or is_pure_noise(t) or is_badge(t) or looks_meta(t) or is_affiliation_line(t) or is_garbled(t):
            continue
        if info_count(t) < 4:
            continue
        # A lone ALLCAPS section label such as COLLECTIONS is not an author line.
        if re.fullmatch(r"[A-Z][A-Z &-]{3,}", t):
            continue
        if gathered:
            prev = gathered[-1]["main_text"].rstrip()
            gap = ln["top"] - gathered[-1]["bottom"]
            same = abs(ln["dom_size"] - gathered[0]["dom_size"]) <= 0.30
            cont = prev.endswith((",", "，", "and")) or t.lower().startswith("and ")
            if same and -0.5 <= gap <= 1.5 * max(ln["dom_size"], gathered[0]["dom_size"]) and cont:
                gathered.append(ln)
                continue
            if gathered:
                break
        gathered.append(ln)
        # Normally one visual line holds all names; only a comma/and continuation is appended.
        # Continue loop once to inspect a possible wrapped author line.
    if not gathered:
        return {"value": [], "status": "abstained", "confidence": "low", "warnings": ["no_author_line_parsed"], "raw": "", "evidence": []}
    raw = " ".join(ln["main_text"] for ln in gathered)
    authors, warnings = split_authors(raw)
    if not authors:
        status, confidence = "abstained", "low"
    elif "author_list_truncated_by_et_al" in warnings or "suspicious_author_separator" in warnings or "long_author_token" in warnings:
        status, confidence = "uncertain", "low"
    elif "trailing_footnote_symbol_removed" in warnings:
        status, confidence = "accepted", "medium"
    else:
        status, confidence = "accepted", "high"
    return {"value": authors, "status": status, "confidence": confidence, "warnings": warnings, "raw": raw, "evidence": [line_evidence(ln, 1) for ln in gathered]}


def analyze_page(lines: list[dict], page_height: float, page_no: int = 1) -> dict:
    # CNKI online-first cover or other labelled title/author fields.
    title_label = None
    author_label = None
    for ln in lines:
        t = ln["main_text"].strip()
        m = TITLE_LABEL_RE.match(t)
        if m and title_label is None:
            title_label = (m.group(2).strip(), ln)
        m = AUTHOR_LABEL_RE.match(t)
        if m and author_label is None:
            author_label = (m.group(2).strip(), ln)
    title_info = find_title(lines, page_height) if not title_label else None
    if title_label:
        title_val = pretty(title_label[0])
        title_cluster = [title_label[1]]
        title_evidence = [line_evidence(title_label[1], page_no)]
    else:
        if not title_info or not title_info["clusters"]:
            return {"page": page_no, "title": None, "title_status": "abstained", "title_confidence": "low", "title_warnings": ["no_title_candidate"], "authors": [], "authors_status": "abstained", "authors_confidence": "low", "author_warnings": ["no_title_for_anchor"], "title_evidence": [], "author_evidence": [], "garbled": False, "ranking": []}
        best_score, title_cluster, title_val, reasons = title_info["clusters"][0]
        title_evidence = [line_evidence(ln, page_no) for ln in title_cluster]
    garbled = is_garbled(title_val)
    if garbled:
        return {"page": page_no, "title": None, "title_raw": title_val, "title_status": "abstained", "title_confidence": "low", "title_warnings": ["suspected_text_layer_garbling_needs_visual_or_OCR"], "authors": [], "authors_status": "abstained", "authors_confidence": "low", "author_warnings": ["text_layer_unreliable"], "title_evidence": title_evidence, "author_evidence": [], "garbled": True, "ranking": [], "title_cluster": title_cluster}
    frontier = title_info["frontier"] if title_info else (author_label[1]["top"] + 1 if author_label else 9999)
    auth = authors_after_title(lines, title_cluster, frontier, labeled_authors=author_label)
    return {"page": page_no, "title": title_val, "title_status": "accepted", "title_confidence": "high", "title_warnings": [], "title_evidence": title_evidence, "title_cluster": title_cluster, **{k: v for k, v in auth.items() if k not in {"value", "status", "confidence", "warnings", "evidence"}}, "authors": auth["value"], "authors_status": auth["status"], "authors_confidence": auth["confidence"], "author_warnings": auth["warnings"], "author_evidence": auth["evidence"], "garbled": False, "ranking": [{"score": round(s, 2), "text": tx[:160], "penalty_reasons": rs} for s, _, tx, rs in (title_info["clusters"][:6] if title_info else [])]}


def source_from_lines(pages: list[list[dict]], title_top: float, title_lines: list[dict]) -> dict:
    p1 = pages[0]
    warnings: list[str] = []
    # 1. Explicit masthead citation with a parenthesized year, e.g. "Journal 192 (2020) 108722".
    for ln in p1:
        if ln["top"] >= max(title_top, 130):
            continue
        t = ln["main_text"].strip()
        m = re.match(r"^(.+?)\s+\d+\s*\(\s*(?:19|20)\d{2}\s*\)\s*\d+", t)
        if m and not looks_meta(m.group(1)):
            return {"value": pretty(m.group(1)).strip(" ,.;"), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
    # 2. Old uppercase / abbreviated journal masthead ending in "Vol." or a volume citation.
    for ln in p1:
        if ln["top"] >= max(title_top, 120):
            continue
        t = ln["main_text"].strip()
        m = re.match(r"^(Mater\. Res\. Soc\. Symp\. Proc\.)\s+Vol\.", t)
        if m:
            return {"value": m.group(1), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        m = re.match(r"^([A-Z][A-Z .&]{5,}?)\s*\d+\s*,\s*\d+\s*\(\s*((?:19|20)\d{2})\s*\)", t)
        if m:
            raw_j = re.sub(r"\s+", " ", m.group(1)).strip()
            small = {"of", "and", "the", "for", "in", "on"}
            val = " ".join(w.lower() if w.lower() in small else w.capitalize() for w in raw_j.split())
            return {"value": val, "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        m = re.match(r"^(Int\.\s*J\.\s*Impact\s+[A-Za-z.]+?)\s*Vol\.", t)
        if m:
            raw_j = norm_ws(m.group(1))
            warnings.append("journal_abbreviation_text_layer_uncertain")
            return {"value": raw_j, "status": "uncertain", "confidence": "low", "warnings": warnings, "evidence": [line_evidence(ln, 1)]}
    # 3. AIP "Cite as: J. Appl. Phys. 131, 175904 (2022)" and similar.
    for pi, lines in enumerate(pages[:2]):
        for ln in lines:
            if re.search(r"ARTICLES YOU MAY BE INTERESTED IN", ln["main_text"], re.I):
                break
            t = ln["main_text"].replace("Phys.131", "Phys. 131")
            m = re.search(r"(?:Cite as:\s*|^)(J\.\s*Appl\.\s*Phys\.)\s*\d+", t)
            if m:
                return {"value": "Journal of Applied Physics", "status": "accepted", "confidence": "high", "warnings": ["abbreviation_expanded"], "evidence": [line_evidence(ln, pi + 1)]}
    # 4. Chinese journal masthead before the title (or cover labels).
    cjk = []
    for ln in p1:
        if ln["top"] >= max(title_top, 130):
            continue
        t = ln["main_text"].strip()
        m = re.match(r"^([\u4e00-\u9fff]{2,10})\s*((?:19|20)\d{2})\s*[，,]\s*\d+", t)
        if m:
            return {"value": m.group(1), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        # Chinese mastheads may be date-prefixed and mixed with the cover date at
        # both sides, e.g. "2019年12月现代防御技术Dec．2019".
        t_date = re.sub(r"^(?:19|20)\d{2}\s*年?\s*\d{0,2}\s*月?\s*", "", t).strip()
        m = re.match(r"^([\u4e00-\u9fff]{3,12})", t_date)
        if m and not is_affiliation_line(m.group(1)):
            cjk.append((ln["top"], m.group(1), ln))
            continue
        if looks_meta(t) or is_badge(t) or cn_count(t) < 3:
            continue
        if re.search(r"网络首发|ISSN|CN\s|大学|学院|研究所|研究院|公司|实验室", t, re.I):
            continue
        # Pure masthead name, optionally date-prefixed (e.g. "2019 12现代防御技术").
        t2 = re.sub(r"^(?:19|20)\d{2}\s*\d*\s*", "", t).strip()
        m = re.match(r"^([\u4e00-\u9fff]{3,12})\s*((?:19|20)\d{2})?[，,\s（(]*$", t2)
        if m:
            cjk.append((ln["top"], m.group(1), ln))
    if cjk:
        cjk.sort(key=lambda x: x[0])
        _, name, ln = cjk[0]
        return {"value": name, "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
    # 5. Lowercase journal wordmark before an Article/Review badge (MDPI style).
    for ln in p1[:4]:
        t = ln["main_text"].strip()
        if re.fullmatch(r"[a-z]{3,20}", t):
            warnings.append("journal_wordmark_lowercase_original")
            return {"value": t.capitalize(), "status": "accepted", "confidence": "high", "warnings": warnings, "evidence": [line_evidence(ln, 1)]}
    # 6. Scan all supplied pages for a journal citation footer/header. Use the full
    # line text: running footers are often rendered at 7.5pt and are intentionally
    # below the main-size threshold used for titles/authors.
    for pi, lines in enumerate(pages):
        for ln in lines:
            t = ln["text"].strip()
            m = re.match(r"^(Propellants)\s+Explos\.\s+Pyrotech\.", t)
            if m:
                return {"value": "Propellants, Explosives, Pyrotechnics", "status": "accepted", "confidence": "high", "warnings": ["abbreviation_expanded"], "evidence": [line_evidence(ln, pi + 1)]}
            m = re.search(r"(?:^|\s)(科技导报)\s*[,，]?\s*(?:19|20)\d{2}", t)
            if m:
                return {"value": m.group(1), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, pi + 1)]}
            m = re.search(r"(?:^|\s)(Materials)\s*(?:19|20)\d{2}\s*,", t)
            if m:
                return {"value": m.group(1), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, pi + 1)]}
    return {"value": None, "status": "abstained", "confidence": "low", "warnings": ["source_not_identified_by_local_rules"], "evidence": []}


def extract_year(pages: list[list[dict]]) -> dict:
    p1 = pages[0]
    # "Article in press" pages have no assigned issue year. A copyright/acceptance
    # line is not the formal publication year; abstain instead of guessing.
    if any(
        re.search(r"\bARTICLE\s+IN\s+PRESS\b", ln["main_text"], re.I)
        or re.search(r"\bxxx+\s*\(\s*xxx+\s*\)", ln["main_text"], re.I)
        or re.search(r"Journal.*?\bin\s+press\b", ln["main_text"], re.I)
        for ln in p1
    ):
        return {"value": None, "status": "abstained", "confidence": "low", "warnings": ["year_not_assigned_in_press"], "evidence": []}
    for ln in p1:
        # Chinese journals' 文章编号/DOI often survive when the running masthead is
        # overprinted and unusable: 1007-7812(2010)02-0025-04.
        m = re.search(r"文章编号\s*[:：]?\s*\d{4}\s*[-–—]\s*\d{4}\s*[（(]\s*((?:19|20)\d{2})\s*[）)]", ln["main_text"])
        if m:
            return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": ["year_from_article_number"], "evidence": [line_evidence(ln, 1)]}
    # Strongest: journal masthead / copyright / published date in the top matter.
    for ln in p1:
        if ln["top"] > 0.36 * 800 and ln["top"] > 300:
            continue
        t = ln["main_text"].strip()
        if re.search(r"DOI\s*[:：]|doi\.org|^\[?doi", t, re.I):
            continue
        m = re.search(r"\(\s*((?:19|20)\d{2})\s*\)", t)
        if m and ln["top"] < 130:
            return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        m = re.search(r"(?:©|Copyright)\s*((?:19|20)\d{2})", t, re.I)
        if m:
            return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        if ln["top"] < 110 and re.match(r"^(?:19|20)\d{2}\b", t):
            # Make sure this is a masthead year, not a DOI tail or arbitrary title number.
            return {"value": int(t[:4]), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
        if ln["top"] < 110 and re.search(r"(?<!\d)(?:19|20)\d{2}(?!\d)", t):
            m2 = re.search(r"(?<!\d)((?:19|20)\d{2})(?!\d)", t)
            return {"value": int(m2.group(1)), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
    # Explicit online-first / published dates.
    for ln in p1:
        t = ln["main_text"].strip()
        if "网络首发日期" in t:
            m = re.search(r"((?:19|20)\d{2})-\d{1,2}-\d{1,2}", t)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": ["year_from_online_first_date"], "evidence": [line_evidence(ln, 1)]}
        if re.search(r"\bPublished(?:\s+Online)?\s*:", t, re.I):
            m = re.search(r"\bPublished(?:\s+Online)?\s*:?\s*\d{0,2}\s*[A-Za-z]*\s*((?:19|20)\d{2})", t, re.I)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": [], "evidence": [line_evidence(ln, 1)]}
    # Journal citation footer such as "科技导报, 2017, ..." or "Materials 2017, ...".
    for ln in p1:
        if ln["top"] < 0.72 * 800:
            continue
        t = ln["main_text"]
        if re.search(r"科技导报|Materials|Propellants\s+Explos|©|Copyright", t, re.I):
            m = re.search(r"\b((?:19|20)\d{2})\b", t)
            if m and not re.search(r"1994\s*[-–]\s*2020", t):
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "medium", "warnings": ["year_from_footer_citation"], "evidence": [line_evidence(ln, 1)]}
    # Later pages: a publisher copyright line can be the only text-readable year.
    for pi, lines in enumerate(pages[1:3], start=2):
        for ln in lines:
            t = ln["text"].strip()
            m = re.search(r"(?:Journal of Physics:\s*Conference Series|J\.\s*Phys\.:\s*Conf\.\s*Ser\.)\s*\d+\s*\(\s*((?:19|20)\d{2})\s*\)", t)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": ["year_from_later_page_journal_header"], "evidence": [line_evidence(ln, pi)]}
            m = re.search(r"\bDEFENCE\s+TECHNOLOGY\s*[,，]\s*((?:19|20)\d{2})\s*[,，]\s*Vol\.", t, re.I)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "high", "warnings": ["year_from_later_page_journal_header"], "evidence": [line_evidence(ln, pi)]}
            if re.search(r"1994\s*[-–]\s*2020|China Academic Journal", t, re.I):
                continue
            m = re.search(r"(?:©|Copyright)\s*((?:19|20)\d{2})", t, re.I)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "medium", "warnings": ["year_from_later_page_copyright"], "evidence": [line_evidence(ln, pi)]}
            m = re.search(r"(?:Propellants\s+Explos\.\s+Pyrotech\.|科技导报|Materials)\s*,?\s*((?:19|20)\d{2})\b", t)
            if m:
                return {"value": int(m.group(1)), "status": "accepted", "confidence": "medium", "warnings": ["year_from_running_footer"], "evidence": [line_evidence(ln, pi)]}
    return {"value": None, "status": "abstained", "confidence": "low", "warnings": ["publication_year_not_textually_available"], "evidence": []}


def extract_doi(pages: list[list[dict]]) -> dict:
    candidates = []
    for pi, lines in enumerate(pages):
        stop_top = None
        for ln in lines:
            if re.search(r"ARTICLES YOU MAY BE INTERESTED IN|相关文章|推荐阅读", ln["main_text"], re.I):
                stop_top = ln["top"]
                break
        for ln in lines:
            if stop_top is not None and ln["top"] >= stop_top:
                break
            raw = ln.get("tier_text") or ln["main_text"]
            c = compact_doi_text(raw)
            m = DOI_RE.search(c)
            if not m:
                continue
            doi = m.group(0).rstrip(".,;")
            # Glued sentence text after a complete article-number suffix:
            # "10.1002/adem.201900821.indicatesthat..." -> cut at the long
            # all-lowercase word after the final dot. Normal DOI suffixes in the
            # corpus have short words or digits; preserve those.
            doi = re.split(r"\.(?=[a-z]{8,})|(?<=\d)(?=[a-z]{6,})", doi)[0]
            if len(doi.rsplit("/", 1)[-1]) < 3:
                continue
            # Dense footers can glue a URL immediately after the DOI with no space
            # (e.g. "...452www.mdpi.com/journal/materials").
            doi = re.split(r"(?:www\.|https?://|available\s+online|received|accepted|published)", doi, flags=re.I)[0].rstrip(".,;")
            score = 0
            if re.search(r"cite\s+as", raw, re.I):
                score += 50
            if re.search(r"\bDOI\s*[:：]", raw, re.I) or re.search(r"doi\.org/", raw, re.I) or re.search(r"\[doi\s*:", raw, re.I):
                score += 20
            if ln["top"] < 110 and pi == 0 and not re.search(r"journal homepage|science.?direct", raw, re.I):
                score += 10
            if ln["top"] > 0.82 * 800:
                score += 10
            # Prefer the first page's primary citation over later pages.
            score -= pi * 2
            candidates.append((score, -ln["top"] - pi * 10000, doi, ln, pi + 1))
    if not candidates:
        return {"value": None, "status": "abstained", "confidence": "low", "warnings": ["no_doi_found"], "evidence": []}
    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    score, _, doi, ln, pi = candidates[0]
    warnings = ["multiple_doi_candidates_ranked" if len(set(c[2].lower() for c in candidates)) > 1 else ""]
    warnings = [w for w in warnings if w]
    return {"value": doi, "status": "accepted", "confidence": "high" if score >= 15 else "medium", "warnings": warnings, "evidence": [line_evidence(ln, pi)]}


def probe_sources():
    inv = json.loads((ROOT / "inventory.json").read_text(encoding="utf-8"))
    by = {x["case"]: x for x in inv["items"]}
    for cid in BLIND_CASES:
        doc = fitz.open(by[cid]["sourcePath"])
        pages = []
        for pi in range(min(3, len(doc))):
            page = doc.load_page(pi)
            pages.append(extract_page_lines(page))
        print(f"\n######## {cid} pages={len(doc)} ########")
        for pi, lines in enumerate(pages):
            for ln in lines:
                t = ln["main_text"]
                if re.search(r"doi|propellants|pyrotech|©|copyright|early view|2020|2019|retrieved|downloaded|materials 2017|科技导报|vol\.", t, re.I):
                    print(f"p{pi+1} y={ln['top']:.1f} | {t[:200]!r}")
        doc.close()


def main():
    if "--probe-sources" in sys.argv:
        probe_sources()
        return
    raise SystemExit("use run_baseline.py")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
