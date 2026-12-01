"""Ordered, independently committed section jobs in one alignment experiment."""

import copy
import json
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path

from project import REGION_SCHEMAS, publish_path

EXPERIMENT = "pyramid-register/experiment/1"


def timestamp():
    return datetime.now(UTC).isoformat(timespec="seconds")


def write_record(path, document):
    pending = path.with_suffix(".tmp")
    pending.write_text(
        json.dumps(document, indent=2, allow_nan=False), encoding="utf-8"
    )
    publish_path(pending, path, replace=True)


class ExperimentRun:
    def __init__(self, project, document, output):
        if document.get("schema") != EXPERIMENT or not isinstance(
            document.get("jobs"), list
        ):
            raise ValueError("Choose a saved alignment experiment")
        self.project = project
        self.document = document
        self.jobs = []
        rows = []
        ids = set()
        folders = {"run.json", "experiment.json", "run.tmp", "experiment.tmp"}
        name = document.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Give the experiment a name")
        for index, job in enumerate(document["jobs"], 1):
            key = job.get("id")
            enabled = job.get("enabled", True)
            if (
                job.get("schema") not in REGION_SCHEMAS
                or not isinstance(key, str)
                or not key
                or key in ids
                or type(enabled) is not bool
            ):
                raise ValueError(
                    f"Invalid or duplicate section job at position {index}"
                )
            ids.add(key)
            folder = job.get("subfolder") or f"region-{index:02d}"
            if enabled:
                if (
                    not isinstance(folder, str)
                    or not folder
                    or len(folder) > 100
                    or re.search(r'[<>:"/\\|?*\x00-\x1f]', folder)
                    or folder.endswith((".", " "))
                    or folder.casefold() in folders
                    or re.fullmatch(
                        r"(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?",
                        folder,
                        re.IGNORECASE,
                    )
                ):
                    raise ValueError(
                        f"Choose a unique, valid output subfolder for {job['name']}"
                    )
                folders.add(folder.casefold())
                self.project.plan_exports(job, preflight=True)
                self.jobs.append((index, job, folder))
            rows.append(
                {
                    "id": key,
                    "name": job["name"],
                    **(
                        {"colour": job["colour"]}
                        if isinstance(job.get("colour"), str)
                        and re.fullmatch(r"#[0-9a-fA-F]{6}", job["colour"])
                        else {}
                    ),
                    "status": "queued" if enabled else "held",
                    "alignments": len(job["targets"]),
                }
            )
        if not self.jobs:
            raise ValueError("Include at least one section in the queue")
        slug = re.sub(r"[^\w-]+", "-", name).strip("-")[:64] or "run"
        self.folder = Path(output).resolve() / (
            f"experiment-{slug}-{datetime.now(UTC):%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:8]}"
        )
        self.state = {
            "name": name,
            "operator": document.get("operator", ""),
            "status": "running",
            "folder": str(self.folder),
            "jobs": rows,
            "progress": 0.0,
            "label": "Starting experiment",
            "started": timestamp(),
        }

    def prepare(self):
        self.folder.mkdir(parents=True, exist_ok=False)
        write_record(self.folder / "experiment.json", self.document)
        write_record(self.folder / "run.json", self.state)

    def execute(self, notify=lambda state: None):
        def publish(checkpoint=False):
            if checkpoint:
                write_record(self.folder / "run.json", self.state)
            notify(
                copy.deepcopy(self.state)
                if checkpoint
                else {"label": self.state["label"], "progress": self.state["progress"]}
            )

        total = len(self.jobs)
        for done, (number, job, subfolder) in enumerate(self.jobs):
            row = self.state["jobs"][number - 1]
            row.update(status="running", started=timestamp())
            self.state.update(label=job["name"], progress=done / total)
            publish(True)

            def progress(label, fraction, done=done):
                self.state.update(label=label, progress=(done + fraction) / total)
                publish()

            try:
                folder = self.project.execute(
                    job, self.folder, progress, section_folder=subfolder
                )
                row.update(status="complete", folder=folder.name)
                results_file = folder / "results.json"
                if results_file.is_file():
                    review = [
                        f"{item.get('slideTitle', item['slide'])} · {item.get('reviewReason') or 'Check this fit'}"
                        for item in json.loads(results_file.read_text(encoding="utf-8"))
                        if item.get("needsReview")
                    ]
                    if review:
                        row["review"] = review
            except Exception as error:  # noqa: BLE001 - record this section's failure and continue the queue
                row.update(status="failed", error=str(error))
            row["finished"] = timestamp()
            self.state["progress"] = (done + 1) / total
            publish(True)
        failures = sum(row["status"] == "failed" for row in self.state["jobs"])
        if failures == total:
            self.state["error"] = (
                "All included sections failed. See the section errors in run.json."
            )
        self.state.update(
            status="failed"
            if failures == total
            else "partial"
            if failures
            else "complete",
            finished=timestamp(),
            label=f"{total - failures} of {total} sections completed",
        )
        publish(True)
        return self.state
