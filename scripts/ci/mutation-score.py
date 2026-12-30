#!/usr/bin/env python3
"""Mutation тестийн дүн (docs/14): файл бүр ≥ 70%. PIT-ийн mutations.xml эсвэл Stryker-ийн mutation.json.

  scripts/ci/mutation-score.py stream/build/reports/mutation/mutations.xml

Нийлбэр дүн хангалтгүй: сайн файл муугаа нууна. Тест хүрээгүй mutant-ыг барьж чадаагүйд тооцно.
"""

import collections
import json
import os
import sys
import xml.etree.ElementTree as ET

MIN = 70
CAUGHT = {"KILLED", "TIMED_OUT", "MEMORY_ERROR", "RUN_ERROR", "Killed", "Timeout"}
MISSED = {"SURVIVED", "NO_COVERAGE", "Survived", "NoCoverage"}


def mutants(path):
    """(файл, төлөв, мөр, юуг өөрчилсөн)"""
    if path.endswith(".xml"):
        for m in ET.parse(path).getroot():
            name = m.findtext("mutatedClass").split(".")[-1].split("$")[0]
            yield name, m.get("status"), int(m.findtext("lineNumber")), m.findtext("description")
        return
    with open(path, encoding="utf8") as f:
        files = json.load(f)["files"]
    for name, body in files.items():
        for m in body["mutants"]:
            what = f"{m['mutatorName']}: {m.get('replacement', '')}".replace("\n", " ")
            yield name, m["status"], m["location"]["start"]["line"], what


def main():
    path = sys.argv[1]
    counts = collections.defaultdict(collections.Counter)
    missed = []
    for name, status, line, what in mutants(path):
        if status in CAUGHT:
            counts[name]["caught"] += 1
        elif status in MISSED:
            counts[name]["missed"] += 1
            missed.append((name, line, what))
    if not counts:
        sys.exit(f"{path}: mutant алга")
    rows = ["| Файл | Дүн | Барьсан | Алдсан |", "|---|---:|---:|---:|"]
    low = []
    for name, c in sorted(counts.items()):
        # Доош бүхэлчилнэ: 69.9 нь 70 биш.
        score = 100 * c["caught"] // (c["caught"] + c["missed"])
        if score < MIN:
            low.append(name)
        rows.append(f"| {name}{' ❌' if score < MIN else ''} | {score}% | {c['caught']} | {c['missed']} |")
    table = "\n".join(rows)
    print(table)
    for name, line, what in sorted(missed):
        print(f"{name}:{line} {what[:100]}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf8") as f:
            f.write(f"### {path}\n\n{table}\n\n")
    if low:
        sys.exit(f"{MIN}%-иас доош: {', '.join(low)}")


main()
