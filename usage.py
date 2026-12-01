"""Facility usage records and reporting. Run usage.py to view totals by operator."""

import argparse
import csv
import json
import os
import sys
import time
import uuid
from collections import Counter
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path


def usage_directory():
    return Path(
        os.environ.get("IMAGE_ALIGN_TOOLKIT_USAGE_DIR")
        or Path(__file__).with_name("usage-data")
    )


def operator_name(value):
    if not isinstance(value, str):
        raise TypeError("Enter a name or leave the operator field blank")
    name = " ".join(value.split())
    if len(name) > 100 or not all(char.isprintable() for char in name):
        raise ValueError("Use a name of up to 100 printable characters")
    return name


def record(kind, operator, **fields):
    return dict(
        id=uuid.uuid4().hex,
        kind=kind,
        started=datetime.now(UTC).isoformat(timespec="seconds"),
        operator=operator,
        **fields,
    )


def store(row):
    # Each activity owns its file, including on a shared facility directory.
    # A report sees either the previous checkpoint or the entire new one.
    directory = usage_directory() / row["started"][:7]
    path = directory / (row["id"] + ".json")
    pending = path.with_suffix(".tmp")
    try:
        directory.mkdir(parents=True, exist_ok=True)
        pending.write_text(json.dumps(row, ensure_ascii=False), encoding="utf-8")
        os.replace(pending, path)
    except OSError as error:
        print(f"Facility usage record could not be written: {error}", file=sys.stderr)
        with suppress(OSError):
            pending.unlink(missing_ok=True)


def attributed_job(document, operator):
    # A saved experiment may be submitted by a different person this time.
    result = dict(document, operator=operator)
    if isinstance(document.get("jobs"), list):
        result["jobs"] = [dict(job, operator=operator) for job in document["jobs"]]
    return result


class RunUsage:
    def __init__(self, operator, methods):
        self.start = time.monotonic()
        self.row = record(
            "run",
            operator,
            planned=sum(methods.values()),
            methods=dict(methods),
            aligned=0,
            status="unfinished",
            seconds=0,
        )
        store(self.row)

    def checkpoint(self, state):
        status = state.get("status")
        if not status:
            return  # Tile-level progress has no published alignments.
        aligned = self.row["aligned"]
        if "jobs" in state:
            aligned = sum(
                j["alignments"] for j in state["jobs"] if j["status"] == "complete"
            )
        elif status == "complete":
            aligned = self.row["planned"]
        status = "unfinished" if status == "running" else status
        if (status, aligned) != (self.row["status"], self.row["aligned"]):
            self.row.update(
                status=status,
                aligned=aligned,
                seconds=round(time.monotonic() - self.start, 2),
            )
            store(self.row)


METHOD_COLUMNS = {
    "landmarks": "Manual landmark requests",
    "valis-refine": "Landmark + VALIS requests",
    "valis-auto": "Automatic VALIS requests",
    "spatiomic": "PathoPlex requests",
}


COLUMNS = (
    "Sessions",
    "Previews",
    "Preview failures",
    "Runs",
    "Complete",
    "Partial",
    "Failed",
    "Unfinished",
    "Alignments requested",
    "Alignments completed",
    "Run hours",
    *METHOD_COLUMNS.values(),
)


def summarize(directory, month=None):
    overall = Counter()
    operators = {}
    for path in sorted(directory.glob((month or "????-??") + "/*.json")):
        try:
            row = json.loads(path.read_text(encoding="utf-8"))
            counts = Counter()
            kind = row["kind"]
            if kind == "session":
                counts["Sessions"] = 1
            elif kind == "preview":
                counts["Previews"] = 1
                counts["Preview failures"] = int(row["status"] == "failed")
            elif kind == "run":
                for method, count in row.get("methods", {}).items():
                    if method in METHOD_COLUMNS:
                        counts[METHOD_COLUMNS[method]] += count
                counts.update(
                    {
                        "Runs": 1,
                        row["status"].capitalize(): 1,
                        "Alignments requested": row["planned"],
                        "Alignments completed": row["aligned"],
                        "Run hours": row["seconds"] / 3600,
                    }
                )
            else:
                continue
            name = operator_name(row["operator"])
        except (OSError, KeyError, ValueError, TypeError) as error:
            print(f"Skipping unreadable usage record {path}: {error}", file=sys.stderr)
            continue
        overall.update(counts)
        _, counter = operators.setdefault(name.casefold(), (name, Counter()))
        counter.update(counts)
    return overall, [operators[key] for key in sorted(operators)]


def main():
    parser = argparse.ArgumentParser(
        description="Report ImageAlignToolkit facility usage by operator"
    )
    parser.add_argument(
        "--directory",
        type=Path,
        default=usage_directory(),
        help="Facility usage directory",
    )
    parser.add_argument(
        "--month",
        help="Limit to activity started in a UTC calendar month, e.g. 2026-12",
    )
    parser.add_argument(
        "--csv", type=Path, help="Write the totals and per-operator report as CSV"
    )
    args = parser.parse_args()
    if args.month:
        try:
            if datetime.strptime(args.month, "%Y-%m").strftime("%Y-%m") != args.month:
                raise ValueError
        except ValueError:
            parser.error("Use YYYY-MM for --month")
    overall, people = summarize(args.directory, args.month)
    header = ["Scope", "Operator", *COLUMNS]
    rows = []
    for scope, name, counts in [
        ("Facility", "", overall),
        *(("Operator", name or "(unnamed)", c) for name, c in people),
    ]:
        rows.append(
            [
                scope,
                name,
                *(
                    f"{counts[k]:.3f}" if k == "Run hours" else str(counts[k])
                    for k in COLUMNS
                ),
            ]
        )
    print(
        f"{args.directory} | {args.month or 'All recorded months'} | {sum(bool(n) for n, _ in people)} distinct names"
    )
    for scope, name, *values in rows:
        print(f"\n{scope} {name}".rstrip())
        for key, value in zip(COLUMNS, values, strict=True):
            if scope == "Facility" or float(value):
                print(f"  {key:<26} {value:>8}")
    if args.csv:
        with args.csv.open("w", newline="", encoding="utf-8-sig") as stream:
            writer = csv.writer(stream)
            writer.writerow(header)
            for scope, name, *values in rows:
                writer.writerow(
                    [
                        scope,
                        "'" + name if name.startswith(("=", "+", "-", "@")) else name,
                        *values,
                    ]
                )


if __name__ == "__main__":
    main()
