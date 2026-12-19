#!/usr/bin/env python3
"""
Embed the CSV data into index.html so the website works without a server
and without loading any files.

Edit data/faculty_staff.csv or data/departments.csv, then run:

    python3 build.py

The text between <!-- DATA:START --> and <!-- DATA:END --> in index.html
is replaced with the current CSV contents.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HTML = ROOT / "index.html"
START = "<!-- DATA:START -->"
END = "<!-- DATA:END -->"


def read_csv(name):
    text = (ROOT / "data" / name).read_text(encoding="utf-8-sig")
    if "</script" in text.lower():
        raise SystemExit(f"{name} contains '</script', which would break the page.")
    return text.strip() + "\n"


block = (
    START + "\n"
    + '<script type="text/csv" id="faculty-data">\n' + read_csv("faculty_staff.csv") + "</script>\n"
    + '<script type="text/csv" id="department-data">\n' + read_csv("departments.csv") + "</script>\n"
    + END
)

html = HTML.read_text(encoding="utf-8")
pattern = re.compile(re.escape(START) + r".*?" + re.escape(END), re.S)
if not pattern.search(html):
    raise SystemExit("Data markers not found in index.html")
HTML.write_text(pattern.sub(lambda _m: block, html), encoding="utf-8")
print("index.html updated with", len(read_csv("faculty_staff.csv").splitlines()) - 1, "faculty/staff rows")
