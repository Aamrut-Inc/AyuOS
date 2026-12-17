"""Extract BNF Appendix 1 (Interactions) from the BNF PDF into JSON lines.

A one-off developer tool, run by hand, not by the app. It reads the PDF's
text layer with PyMuPDF and writes three files:

  tables.jsonl     the shared-effect tables (e.g. TABLE 9, drugs that prolong
                   the QT interval): number, title, page, member drugs
  entries.jsonl    one row per alphabetical entry: name, redirect target
                   ("Abacavir -> see NRTIs"), tables it belongs to
  interactions.jsonl
                   one row per bullet: the entry it was listed under, full
                   text, effect, action, severity, evidence, the drugs and
                   drug classes named in it, page

Every interaction appears twice in the BNF (under each party); both copies
are kept here, with the entry they came from, and deduplicated on load.

Layout facts this relies on (checked against BNF 82, September 2021):
  - two columns per page, left x < 200
  - entry headings: font AdvTT0feaae4e, 6.5 pt, black; "(continued)"
    headings repeat the entry at the top of a column and are skipped
  - bullets start with a "▶" span
  - severity is a glyph in font AdvTT4bb1ccb8: r Severe, o Moderate,
    n Mild, q Unknown; the evidence word follows it
  - drug names: font AdvTT990627ac (bold serif); drug classes: font
    AdvTT290e44b7 (sans), optionally followed by "(member, member)"

Usage:
  python -I extract/bnf/extract_interactions.py PATH/TO/BNF.pdf [--out DIR]
                                               [--first-page N --last-page N]
Requires: pip install pymupdf
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

SEVERITY = {"r": "Severe", "o": "Moderate", "n": "Mild", "q": "Unknown"}
EVIDENCE = ("Study", "Anecdotal", "Theoretical")

HEADING_FONT = "AdvTT0feaae4e"
SEVERITY_FONT = "AdvTT4bb1ccb8"
DRUG_FONT = "AdvTT990627ac"
CLASS_FONT = "AdvTT290e44b7"
BOLD_CLASS_FONT = "AdvTT3db55804.B"  # e.g. "Aluminium-containing antacids"
TABLE_MEMBER_FONT = "AdvTT505399df"
BLACK = 0x231F20
COLUMN_SPLIT_X = 200

# BNF 82 page numbers (1-based, as printed by the PDF viewer, not the book).
DEFAULT_TABLE_PAGES = (1469, 1473)
DEFAULT_LIST_PAGES = (1474, 1675)


@dataclass
class Span:
    text: str
    font: str
    size: float
    color: int


@dataclass
class Line:
    page: int
    col: int
    y: float
    spans: list[Span]

    @property
    def text(self) -> str:
        return "".join(s.text for s in self.spans)


def base_font(font: str) -> str:
    # Subset suffixes ("+20", "+fb") are the same face with extra glyphs.
    return font.split("+")[0]


def page_lines(doc: pymupdf.Document, page_no: int) -> list[Line]:
    """Lines of one page in reading order (left column, then right),
    without the running header/footer (white text on the coloured band)."""
    out: list[Line] = []
    for block in doc[page_no - 1].get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            spans = [Span(s["text"], s["font"], s["size"], s["color"]) for s in line["spans"] if s["text"]]
            spans = [s for s in spans if s.color != 0xFFFFFF]
            if not spans or not "".join(s.text for s in spans).strip():
                continue
            x0, y0 = line["bbox"][0], line["bbox"][1]
            out.append(Line(page_no, 0 if x0 < COLUMN_SPLIT_X else 1, y0, spans))
    out.sort(key=lambda l: (l.col, round(l.y, 1)))
    return out


def join_text(parts: list[str]) -> str:
    """Join wrapped lines: a trailing hyphen joins without a space."""
    text = ""
    for p in parts:
        if not text:
            text = p
        elif text.endswith("-") or p.startswith(("-", ")", ",", ".")):
            text += p.lstrip() if text.endswith("-") else p
        elif text.endswith(" ") or p.startswith(" "):
            text += p
        else:
            text += " " + p
    return re.sub(r"\s+", " ", text).strip()


# ---------------------------------------------------------------- tables

def extract_tables(doc: pymupdf.Document, first: int, last: int) -> list[dict]:
    tables: list[dict] = []
    current: dict | None = None
    pending = ""  # a member wrapped over two lines: "colistemethate (particularly"
    for page_no in range(first, last + 1):
        # The tables are laid out in several narrow columns; plain block order
        # (top to bottom within each column) is what we need here.
        for block in doc[page_no - 1].get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                spans = [s for s in line["spans"] if s["text"].strip()]
                if not spans:
                    continue
                text = "".join(s["text"] for s in spans).strip()
                m = re.fullmatch(r"TABLE (\d+)", text)
                if m:
                    current = {"table": int(m.group(1)), "title": None, "page": page_no, "intro": "", "members": []}
                    tables.append(current)
                    pending = ""
                    continue
                if current is None:
                    continue
                font = base_font(spans[0]["font"])
                if current["title"] is None:
                    current["title"] = text
                elif font == TABLE_MEMBER_FONT and spans[0]["color"] == BLACK and spans[0]["size"] < 6.5:
                    member = f"{pending} {text}".strip() if pending else text
                    if member.count("(") > member.count(")"):
                        pending = member
                        continue
                    pending = ""
                    current["members"].append(member)
                elif spans[0]["color"] == BLACK:
                    current["intro"] = join_text([current["intro"], text])
    return tables


# ---------------------------------------------------------- interactions

@dataclass
class Bullet:
    entry: str
    page: int
    note: bool = False  # blue "▶": a general note on the entry, not a pair
    spans: list[Span] = field(default_factory=list)

    def add_line(self, spans: list[Span]) -> None:
        """Append a wrapped line. The line break becomes a space inside the
        previous span when the font continues (so "Dopamine receptor" +
        "agonists" stays one class name); a trailing hyphen joins directly."""
        if self.spans and spans:
            prev, nxt = self.spans[-1], spans[0]
            if prev.text.endswith("-"):
                pass
            elif base_font(prev.font) == base_font(nxt.font):
                prev.text = prev.text.rstrip() + " "
            else:
                self.spans.append(Span(" ", "", nxt.size, BLACK))
        self.spans.extend(Span(s.text, s.font, s.size, s.color) for s in spans)


def is_heading(line: Line) -> bool:
    s = line.spans[0]
    return base_font(s.font) == HEADING_FONT and s.color == BLACK and round(s.size, 1) == 6.5


def is_continued_heading(line: Line) -> bool:
    return "(continued)" in line.text and round(line.spans[0].size, 1) == 6.5


def is_bullet_start(line: Line) -> bool:
    return line.spans[0].text.strip().startswith("▶")


def parse_heading(text: str) -> dict:
    name, _, rest = text.partition("→")
    rest = rest.strip()
    redirect = None
    tables = [int(n) for n in re.findall(r"TABLE (\d+)", rest)]
    if rest.startswith("see") and not rest.startswith("see TABLE"):
        target = re.sub(r"^see\s+", "", rest)
        target = re.split(r",\s*TABLE|\s+TABLE", target)[0]
        redirect = target.strip().rstrip(",")
    return {"entry": name.strip(), "redirect": redirect, "tables": tables}


def tagged_text(spans: list[Span]) -> str:
    """Text with entity markers: [[C:class]] for drug classes and [[D:drug]]
    for drug names, from the fonts. Consecutive same-kind spans merge."""
    out: list[str] = []
    kind_prev = None
    for s in spans:
        f = base_font(s.font)
        if f == SEVERITY_FONT:
            out.append(f" [[S:{s.text.strip()}]] ")
            kind_prev = None
            continue
        kind = "C" if f in (CLASS_FONT, BOLD_CLASS_FONT) else "D" if f == DRUG_FONT else None
        if kind and kind == kind_prev:
            out[-1] = out[-1][:-2] + s.text + "]]"
        elif kind:
            lead = s.text[: len(s.text) - len(s.text.lstrip())]
            out.append(f"{lead}[[{kind}:{s.text.lstrip()}]]")
        else:
            out.append(s.text)
        kind_prev = kind
    return "".join(out)


ENTITY_RE = re.compile(r"\[\[(C|D):([^\]]+)\]\]")


def clean_name(name: str) -> str:
    name = re.sub(r"\s+", " ", name).strip(" ,.;")
    return name


def parse_entities(tagged: str) -> list[dict]:
    """Drugs and classes named in a bullet. A class followed by a bold
    parenthetical "(a, b)" carries those members."""
    entities: list[dict] = []
    for m in ENTITY_RE.finditer(tagged):
        kind, raw = m.group(1), m.group(2)
        raw_stripped = raw.strip()
        if kind == "D" and raw_stripped.startswith("(") and entities and entities[-1]["type"] == "class" and not entities[-1]["members"]:
            members = [clean_name(x) for x in raw_stripped.strip("()").split(",")]
            entities[-1]["members"] = [x for x in members if x]
            continue
        if kind == "C" and "(" in raw_stripped:
            # class and members in one run: "antifungals, azoles (itraconazole, voriconazole)"
            cname, _, mem = raw_stripped.partition("(")
            members = [clean_name(x) for x in mem.rstrip(")").split(",")]
            entities.append({"type": "class", "name": clean_name(cname), "members": [x for x in members if x]})
            continue
        name = clean_name(raw_stripped)
        if not name or name.lower() in {"also"} or re.fullmatch(r"TABLE \d+", name):
            continue
        if kind == "D" and entities and entities[-1]["type"] == "class" and raw.startswith(",") :
            # ", irreversible" style qualifiers that continue a class name
            entities[-1]["name"] = clean_name(entities[-1]["name"] + raw)
            continue
        entities.append({"type": "class" if kind == "C" else "drug", "name": name, "members": []})
    # Dedupe while keeping order.
    seen: set[tuple] = set()
    unique = []
    for e in entities:
        key = (e["type"], e["name"].lower(), tuple(m.lower() for m in e["members"]))
        if key not in seen:
            seen.add(key)
            unique.append(e)
    return unique


def finish_bullet(b: Bullet) -> dict:
    tagged = re.sub(r"\s+", " ", tagged_text(b.spans)).strip()
    plain = ENTITY_RE.sub(lambda m: m.group(2), tagged)
    sev_match = re.search(r"\[\[S:(\w)\]\]", plain)
    severity = SEVERITY.get(sev_match.group(1)) if sev_match else None
    body = plain[: sev_match.start()] if sev_match else plain
    after = plain[sev_match.end():] if sev_match else ""
    body = body.replace("▶", "").strip()
    ev = next((e for e in EVIDENCE if re.search(rf"\b{e}\b", after)), None)
    if not sev_match:
        ev = next((e for e in EVIDENCE if re.search(rf"\b{e}\b\s*(→|$)", body)), None)
        if ev:
            body = re.sub(rf"\s*\b{ev}\b\s*(?=→|$)", "", body)
    also_tables = [int(n) for n in re.findall(r"TABLE (\d+)", after + (body if not sev_match else ""))]
    body = re.sub(r"\s*→\s*Also see.*$", "", body).strip()
    # First sentence is the effect; anything after it is the action.
    # Sentence ends at ". " followed by a capital; "p. 644" is not an end.
    m = re.search(r"(?<!\bp)\.\s+(?=[A-Z])", body)
    effect, action = (body[: m.start() + 1], body[m.end():].strip()) if m else (body, "")
    entities = parse_entities(tagged)
    return {
        "kind": "note" if b.note else "interaction",
        "entry": b.entry,
        "page": b.page,
        "text": re.sub(r"\s*\[\[S:\w\]\]\s*", " ", plain).replace("▶", "").strip(),
        "effect": effect.strip(),
        "action": action or None,
        "severity": severity,
        "evidence": ev,
        "entities": entities,
        "also_see_tables": also_tables,
    }


def extract_interactions(doc: pymupdf.Document, first: int, last: int) -> tuple[list[dict], list[dict]]:
    entries: list[dict] = []
    bullets: list[dict] = []
    entry_name: str | None = None
    heading_parts: list[str] = []
    current: Bullet | None = None

    def close_heading():
        nonlocal heading_parts
        if heading_parts:
            h = parse_heading(join_text(heading_parts))
            h["page"] = heading_page
            entries.append(h)
            heading_parts = []

    def close_bullet():
        nonlocal current
        if current is not None:
            bullets.append(finish_bullet(current))
            current = None

    heading_page = first
    started = False
    for page_no in range(first, last + 1):
        for line in page_lines(doc, page_no):
            text = line.text
            if not started:
                # Skip the introduction before the first entry heading.
                if is_heading(line):
                    started = True
                else:
                    continue
            if is_continued_heading(line):
                # Top of a column: the open bullet may carry on below it.
                close_heading()
                continue
            if is_heading(line):
                close_bullet()
                close_heading()
                heading_parts = [text]
                heading_page = page_no
                entry_name = text.split("→")[0].strip()
                continue
            if is_bullet_start(line):
                close_heading()
                close_bullet()
                current = Bullet(entry=entry_name or "", page=page_no, note=line.spans[0].color != BLACK)
                current.add_line(line.spans)
                continue
            if current is not None:
                current.add_line(line.spans)
            elif heading_parts:
                heading_parts.append(text)  # a wrapped heading
    close_bullet()
    close_heading()
    return entries, bullets


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pdf", type=Path)
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / ".data")
    ap.add_argument("--table-pages", type=int, nargs=2, default=DEFAULT_TABLE_PAGES)
    ap.add_argument("--list-pages", type=int, nargs=2, default=DEFAULT_LIST_PAGES)
    args = ap.parse_args()

    doc = pymupdf.open(args.pdf)
    args.out.mkdir(parents=True, exist_ok=True)

    tables = extract_tables(doc, *args.table_pages)
    entries, bullets = extract_interactions(doc, *args.list_pages)

    for name, rows in (("tables", tables), ("entries", entries), ("interactions", bullets)):
        with open(args.out / f"{name}.jsonl", "w") as fh:
            for r in rows:
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")

    sev = Counter(b["severity"] for b in bullets)
    ev = Counter(b["evidence"] for b in bullets)
    print(f"source: {doc.metadata.get('title')}")
    print(f"tables: {len(tables)} ({sum(len(t['members']) for t in tables)} memberships)")
    print(f"entries: {len(entries)} ({sum(1 for e in entries if e['redirect'])} redirects)")
    print(f"interactions (both copies): {len(bullets)}")
    print(f"  severity: {dict(sev)}")
    print(f"  evidence: {dict(ev)}")
    print(f"  with fewer than 2 entities: {sum(1 for b in bullets if len(b['entities']) < 2)}")
    print(f"written to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
