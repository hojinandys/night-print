"""Validate and stage the standalone six-place comparison without refreshing observations."""
import json
import re
import shutil
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "dist/hangang"
PAGE = ROOT / ".runtime/hangang-pages"
NAMES = {"여의도한강공원", "여의도역 상권", "이촌한강공원", "반포한강공원", "성수대교남단 상권", "뚝섬한강공원"}
FILES = ("index.html", "river.svg", "narrow.svg")


def validate():
    document = (SOURCE / "index.html").read_text(encoding="utf-8")
    assert "2021 — 2023" in document
    records = json.loads(re.search(r"const places=(\[.*?\]);", document, re.S)[1])
    assert len(records) == 6 and {p["name"] for p in records} == NAMES
    for p in records:
        for key, flag in [("light", "lightUp"), ("activity", "activityUp")]:
            a, b = [float(re.match(r"[0-9.]+", v.replace(",", ""))[0]) for v in p[key].split(" → ")]
            assert (b > a) == p[flag] and a != b, p["name"]
        assert p["activityUp"] == p["percent"].startswith("+")
        for layout in ("wide", "portrait"):
            assert len(p[layout]) == 4 and all(0 < n < 100 for n in p[layout])
    for filename in FILES[1:]:
        assert f'"{filename}"' in document
        root = ElementTree.parse(SOURCE / filename).getroot()
        assert root.tag == "{http://www.w3.org/2000/svg}svg"
        assert len(root.findall(".//{http://www.w3.org/2000/svg}path")) > 100


def stage():
    validate()
    site = PAGE / "hangang"
    site.mkdir(parents=True, exist_ok=True)
    for filename in FILES:
        shutil.copyfile(SOURCE / filename, site / filename)
    (PAGE / "index.html").write_text(
        '<!doctype html><html lang="ko"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta http-equiv="refresh" content="0;url=./hangang/">'
        '<title>밤의 지문 — 한강의 불빛과 사람들</title>'
        '<style>body{background:#0b111b}a{color:#f9f9f6}</style>'
        '<a href="./hangang/">밤의 지문 — 한강의 불빛과 사람들</a></html>',
        encoding="utf-8",
    )


if __name__ == "__main__":
    stage()
