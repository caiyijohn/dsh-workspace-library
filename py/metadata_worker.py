# -*- coding: utf-8 -*-
"""Extract local bibliographic suggestions from PDF text/layout.

Input:  UTF-8 JSON file with {"jobs": [{"id": "...", "path": "D:/...pdf"}]}
Output: UTF-8 JSON file with {"version": "...", "results": {id: record}}

Only the printed PDF's text/layout is read (first three pages at most). Source
filenames, existing card titles, Markdown, PDF metadata and the network are never
consulted. Low-quality text layers abstain rather than guessing.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

_DEPS = Path(__file__).resolve().parent.parent / ".pydeps"
if _DEPS.is_dir():
    sys.path.insert(0, str(_DEPS))
import pymupdf as fitz

sys.path.insert(0, str(Path(__file__).resolve().parent))
from metadata_layout import VERSION, extract_page_lines, norm_key
from metadata_fields import analyze_page, extract_year, extract_doi, pretty


def _field(value=None, status="abstained", confidence="low", warnings=None, evidence=None):
    return {
        "value": value,
        "status": status,
        "confidence": confidence,
        "warnings": list(warnings or []),
        "evidence": list(evidence or []),
    }


def _titles_match(a, b):
    ka, kb = norm_key(a or ""), norm_key(b or "")
    if not ka or not kb:
        return False
    if ka == kb:
        return True
    short, long = sorted((ka, kb), key=len)
    return len(short) >= 16 and (short in long or long in short)


_CJK_CHAR = re.compile(r"[\u4e00-\u9fff]")
_ABSTRACT_WORDS = re.compile(
    r"\b(?:is|are|was|were|has|have|had|can|could|this|these|those|our|we|their|"
    r"results?|study|paper|present(?:s|ed)?|shown|found|demonstrat(?:e|es|ed))\b",
    re.I,
)
_ELEMENT_SYMBOL = (
    r"H|He|Li|Be|B|C|N|O|F|Ne|Na|Mg|Al|Si|P|S|Cl|Ar|K|Ca|Sc|Ti|V|Cr|Mn|Fe|Co|Ni|Cu|Zn|"
    r"Ga|Ge|As|Se|Br|Kr|Rb|Sr|Y|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|I|Xe|Cs|Ba|La|Ce|"
    r"Pr|Nd|Pm|Sm|Eu|Gd|Tb|Dy|Ho|Er|Tm|Yb|Lu|Hf|Ta|W|Re|Os|Ir|Pt|Au|Hg|Tl|Pb|Bi|Po|At|Rn|"
    r"Fr|Ra|Ac|Th|Pa|U|Np|Pu|Am|Cm|Bk|Cf|Es|Fm|Md|No|Lr|Rf|Db|Sg|Bh|Hs|Mt|Ds|Rg|Cn|Nh|Fl|Mc|Lv|Ts|Og"
)
_SPACED_ELEMENTS = re.compile(
    rf"(?<![A-Za-z])(?:{_ELEMENT_SYMBOL})(?:\s+(?:{_ELEMENT_SYMBOL})){{2,}}(?![A-Za-z])"
)


def _title_quality_issue(value):
    """Reject running prose that slipped through layout selection.

    This is intentionally conservative: a doubtful title becomes a warning
    (abstained), never a guessed display value. It only operates on extracted
    text, so it cannot distinguish a correct scan from a wrong one; that is what
    the evidence/confirmed-editing layer is for.
    """
    text = str(value or "").strip()
    if not text:
        return "title_empty"
    if len(text) > 320:
        return "title_too_long_likely_running_text"
    if re.search(r"[。；;]", text):
        return "title_contains_sentence_punctuation"
    if re.search(r"\[\d+\]", text):
        return "title_contains_citation_markers"
    cjk = len(_CJK_CHAR.findall(text))
    if cjk >= 34 and len(text) > 58 and ("，" in text or "," in text):
        return "title_looks_like_chinese_running_text"
    words = re.findall(r"[A-Za-z][A-Za-z'’-]*", text)
    # Subscript digits in chemical formulae are sometimes missing from a PDF
    # text layer. "Al2Ti6Zr2Nb3Ta3" then collapses to "Al Ti Zr Nb Ta"; keep
    # the original card title rather than replacing a good title with that.
    if _SPACED_ELEMENTS.search(text):
        return "title_may_have_lost_chemical_subscripts"
    if len(words) >= 20 and _ABSTRACT_WORDS.search(text):
        return "title_looks_like_english_running_text"
    return None


def _authors_quality_issue(authors):
    """Reject obvious prose fragments or garbled tokens masquerading as names."""
    if not authors:
        return None
    if len(authors) > 60:
        return "author_count_implausible"
    for name in authors:
        s = str(name or "").strip()
        if not s:
            return "empty_author_token"
        if len(s) > 48:
            return "author_token_too_long"
        if re.search(r"[。；;]", s):
            return "author_token_contains_sentence_punctuation"
        if re.search(r"(.)\1{5,}", s):
            return "author_token_repeated_glyph_garbage"
        words = re.findall(r"[A-Za-z][A-Za-z'’-]*", s)
        if len(words) >= 6 and _ABSTRACT_WORDS.search(s):
            return "author_token_looks_like_running_text"
        if len(words) >= 8:
            return "author_token_has_too_many_words"
        cjk = _CJK_CHAR.findall(s)
        if cjk and len(cjk) == len(s) and len(s) > 4:
            return "author_token_looks_like_merged_or_garbled_cjk_names"
    return None


def _abstain_all(warning, error=None):
    rec = {
        "version": VERSION,
        "title": _field(warnings=[warning]),
        "authors": _field(warnings=[warning]),
        "year": _field(warnings=[warning]),
        "doi": _field(warnings=[warning]),
        "warnings": [warning],
    }
    if error:
        rec["error"] = error
    return rec


def extract_pdf(path):
    doc = None
    try:
        doc = fitz.open(str(path))
        if doc.needs_pass:
            return _abstain_all("encrypted_pdf_requires_password")
        if len(doc) < 1:
            return _abstain_all("pdf_has_no_pages")
        pages, heights = [], []
        for pi in range(min(3, len(doc))):
            page = doc.load_page(pi)
            pages.append(extract_page_lines(page))
            heights.append(float(page.rect.height))
    except Exception as exc:
        return _abstain_all("pdf_open_or_text_extraction_failed", f"{type(exc).__name__}: {exc}")
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception:
                pass

    primary = analyze_page(pages[0], heights[0], 1)
    if primary.get("garbled"):
        return _abstain_all("text_layer_garbled_requires_visual_or_ocr")

    title_val = primary.get("title")
    title_ev = primary.get("title_evidence")
    title_warn = list(primary.get("title_warnings") or [])
    if title_val and primary.get("title_status") == "accepted":
        # Footnote stars commonly attach to the printed title; they are not
        # part of the title itself.
        title_val = re.sub(r"\s*[*⁎†‡]+$", "", pretty(title_val)).strip()
        title_issue = _title_quality_issue(title_val)
        if title_issue:
            title = _field(None, "abstained", "low", [title_issue], title_ev)
            title_val = None
        else:
            title = _field(title_val, "accepted", "high", title_warn, title_ev)
    else:
        title = _field(None, "abstained", "low", title_warn or ["no_title_candidate"], title_ev)

    auth_val = primary.get("authors") or []
    auth_status = primary.get("authors_status", "abstained")
    auth_conf = primary.get("authors_confidence", "low")
    auth_warn = list(primary.get("author_warnings") or [])
    auth_ev = list(primary.get("author_evidence") or [])
    flags = []

    # A cover/record page may omit authors, list only the first three with "et al.",
    # or be a download cover. Prefer a later title page only when its normalised
    # title matches the selected title and the author list is actually better.
    need_later = (
        not title_val
        or not auth_val
        or auth_status != "accepted"
        or "author_list_truncated_by_et_al" in auth_warn
        or "no_parser_safe_author_names" in auth_warn
    )
    if need_later and title_val:
        for pi in range(1, len(pages)):
            alt = analyze_page(pages[pi], heights[pi], pi + 1)
            alt_auth = alt.get("authors") or []
            if alt.get("garbled") or not alt_auth:
                continue
            if not _titles_match(title_val, alt.get("title")):
                continue
            better = len(alt_auth) > len(auth_val)
            if not auth_val:
                better = True
            if better:
                auth_val = alt_auth
                auth_status = alt["authors_status"]
                auth_conf = alt["authors_confidence"]
                auth_warn = list(alt.get("author_warnings") or []) + ["authors_completed_from_later_page"]
                auth_ev = list(alt.get("author_evidence") or [])
                flags.append("authors_from_later_title_page")
                break

    # An uncertain or suspicious automatic author list is kept for review only.
    auth_issue = _authors_quality_issue(auth_val)
    if auth_issue:
        authors = _field(None, "abstained", "low", [auth_issue] + auth_warn, auth_ev)
    elif auth_val and auth_status == "accepted":
        authors = _field(auth_val, "accepted", auth_conf, auth_warn, auth_ev)
    elif auth_val:
        authors = _field(auth_val, "uncertain", "low", auth_warn, auth_ev)
    else:
        authors = _field(None, "abstained", "low", auth_warn or ["no_author_line_parsed"], auth_ev)

    year = extract_year(pages)
    doi = extract_doi(pages)
    year_field = (
        _field(year["value"], year["status"], year["confidence"], year["warnings"], year["evidence"])
        if year.get("value") is not None
        else _field(None, "abstained", "low", year.get("warnings") or ["publication_year_not_textually_available"], [])
    )
    doi_val = doi.get("value")
    # Final structural guard: never surface a visibly clipped DOI token.
    if doi_val and (len(doi_val) < 12 or "/" not in doi_val or len(doi_val.rsplit("/", 1)[-1]) < 3):
        doi_field = _field(None, "abstained", "low", ["doi_candidate_too_short_or_clipped"], doi.get("evidence") or [])
        doi_val = None
    else:
        doi_field = (
            _field(doi_val, doi.get("status", "accepted"), doi.get("confidence", "high"), doi.get("warnings"), doi.get("evidence"))
            if doi_val
            else _field(None, "abstained", "low", doi.get("warnings") or ["no_doi_found"], [])
        )
    return {"version": VERSION, "title": title, "authors": authors, "year": year_field, "doi": doi_field, "flags": flags, "warnings": []}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    payload = json.loads(Path(args.jobs).read_text(encoding="utf-8"))
    jobs = payload.get("jobs", payload if isinstance(payload, list) else [])
    results = {}
    for job in jobs:
        jid = str(job["id"])
        try:
            if not job.get("path"):
                results[jid] = _abstain_all("source_pdf_not_linked")
            else:
                results[jid] = extract_pdf(job["path"])
        except Exception as exc:
            # One malformed file must never fail the whole batch/import.
            results[jid] = _abstain_all("metadata_worker_item_failed", f"{type(exc).__name__}: {exc}")
    out = {"version": VERSION, "results": results}
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
