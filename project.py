"""Dataset discovery, portable overview workspaces and executable job manifests."""

import hashlib
import json
import os
import shutil
import tempfile
import time
import uuid
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from math import isfinite
from pathlib import Path, PurePosixPath
from threading import RLock
from typing import NamedTuple

from automatic import CropMatcher
from display import display_overview
from export import write_merged, write_pyramid
from readers import (
    CroppedSlide,
    descriptor,
    discover,
    open_slide,
    preview,
    series_count,
)
from registration import diagnostics, fit

WORKSPACE = "pyramid-register/workspace/1"
JOB = "pyramid-register/job/1"
REGION_JOB = "pyramid-register/job/2"
BATCH = "pyramid-register/batch/1"


def landmark_pairs(moving, target, fixed_by_id):
    ids = [p["id"] for p in target["points"]]
    if len(set(ids)) != len(ids) or not set(ids) <= fixed_by_id.keys():
        raise ValueError("Moving landmarks must match unique reference landmark IDs")
    return [
        {"reference": fixed_by_id[p["id"]], "moving": local_point(p["point"], moving)}
        for p in target["points"]
    ]


def landmark_registration(project, reference, moving, target, pairs, preflight):
    mapping = fit(target["transform"], pairs, reference, moving)
    return mapping, diagnostics(mapping, pairs)


def valis_registration(project, reference, moving, target, pairs, preflight):
    return project.matcher.register(
        project, reference, moving, target, pairs, preflight
    )


# Each method returns an inverse mapping on the reference grid and its fit diagnostics.
REGISTRATION_METHODS = {
    "landmarks": landmark_registration,
    "valis-refine": valis_registration,
    "valis-auto": valis_registration,
}


def publish_path(source, destination, *, replace=False):
    """Atomically publish an output, allowing short-lived Windows sharing locks."""
    rename = os.replace if replace else os.rename
    delays = iter((0.05, 0.1, 0.2, 0.4, 0.8, 1.0))
    while True:
        try:
            rename(source, destination)
            return
        except PermissionError as error:
            delay = next(delays, None)
            if getattr(error, "winerror", None) not in (5, 32, 33) or delay is None:
                raise
            time.sleep(delay)


class PyramidExport(NamedTuple):
    filename: Path
    region: str
    reference: dict
    source: dict
    mapping: Callable | None
    interpolation: str
    residuals: dict
    merge_channels: bool


def crop_descriptor(slide, box):
    if (
        not isinstance(box, list)
        or len(box) != 4
        or any(type(v) is not int for v in box)
    ):
        raise ValueError(f"Choose a bounding box for {slide['title']}")
    x, y, w, h = box
    if (
        min(x, y) < 0
        or min(w, h) < 1
        or x + w > slide["width"]
        or y + h > slide["height"]
    ):
        raise ValueError(f"Bounding box outside {slide['title']}")
    return dict(slide, box=box, width=w, height=h)


def local_point(point, slide):
    x, y, w, h = slide["box"]
    if (
        not isinstance(point, list)
        or len(point) != 2
        or not all(type(v) in (float, int) and isfinite(v) for v in point)
        or not (x <= point[0] <= x + w - 1 and y <= point[1] <= y + h - 1)
    ):
        raise ValueError(
            f"A landmark lies outside the selected box on {slide['title']}"
        )
    return [point[0] - x, point[1] - y]


def source_signature(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        digest.update(stream.read(65536))
        stream.seek(max(0, path.stat().st_size - 65536))
        digest.update(stream.read(65536))
    companion = {".vsi": "_" + path.stem + "_", ".mrxs": path.stem}.get(
        path.suffix.lower()
    )
    if companion and (path.parent / companion).is_dir():
        for file in sorted((path.parent / companion).rglob("*")):
            if file.is_file():
                digest.update(
                    f"{file.relative_to(path.parent).as_posix()}\0{file.stat().st_size}\n".encode()
                )
    return digest.hexdigest()


class Project:
    def __init__(self, root, inputs=None):
        self.root = Path(root).resolve(strict=True)
        if not self.root.is_dir():
            raise ValueError("Supply a slide project directory")
        self.slides = {}
        self.warnings = []
        self.locks = {}
        self.previews = {}
        self.display_stats = {}
        self.active_readers = {}
        self.paths = {}
        self.by_file = {}
        self.catalog_lock = RLock()
        self.matcher = CropMatcher()
        _, self.warnings = self.add_inputs([self.root] if inputs is None else inputs)

    def add_inputs(self, inputs):
        selected, warnings = [], []
        paths = {}
        for item in inputs:
            path = Path(item).expanduser().resolve()
            if path.is_dir():
                for marker in discover(path):
                    paths.setdefault(marker.resolve(), path)
            elif path.is_file() and path.suffix.lower() in (
                ".mrxs",
                ".vsi",
                ".tif",
                ".tiff",
            ):
                paths.setdefault(path, path.parent)
            else:
                warnings.append(f"Choose a slide marker or its parent folder: {path}")
        for path, base in paths.items():
            with self.catalog_lock:
                if path in self.by_file:
                    selected.extend(self.by_file[path])
                    continue
            try:
                count = series_count(path)
                signature = source_signature(path)
                items = []
                for index in range(count):
                    try:
                        with closing(open_slide(path, index)) as slide:
                            item = descriptor(
                                slide,
                                path,
                                self.root
                                if path.is_relative_to(self.root)
                                else (
                                    base if path.is_relative_to(base) else path.parent
                                ),
                                index,
                            )
                        item["signature"] = signature
                        items.append(item)
                    except Exception as err:  # noqa: BLE001 - isolate failures in native readers
                        warnings.append(f"{path.name}, series {index + 1}: {err}")
                with self.catalog_lock:
                    if items and path not in self.by_file:
                        keys = []
                        for item in items:
                            # Files with the same basename may live in different study folders.
                            if item["id"] in self.slides:
                                label = hashlib.sha256(str(path).encode()).hexdigest()[
                                    :12
                                ]
                                item["path"] = f"{label}/{item['path']}"
                                item["id"] = f"{item['path']}#{item['series']}"
                            key = item["id"]
                            self.slides[key] = item
                            self.paths[key] = path
                            self.locks[key] = RLock()
                            keys.append(key)
                        self.by_file[path] = keys
                    selected.extend(self.by_file.get(path, []))
            except Exception as err:  # noqa: BLE001 - isolate failures in native readers
                warnings.append(f"{path.name}: {err}")
        return selected, warnings

    def open(self, key):
        desc = self.slides[key]
        return open_slide(self.paths[key], desc["series"])

    def reader(self, key):
        # Caller holds the per-slide lock. Tile and overview reads share one native handle.
        if key not in self.active_readers:
            self.active_readers[key] = self.open(key)
        return self.active_readers[key]

    def close(self):
        for key, reader in self.active_readers.items():
            with self.locks[key]:
                reader.close()

    def overview(self, key, channel):
        with self.locks[key]:
            if (key, channel) not in self.previews:
                self.previews[key, channel] = preview(self.reader(key), channel)
            return self.previews[key, channel]

    def manifest(self, portable=False):
        slides = []
        with self.catalog_lock:
            entries = list(self.slides.items())
        for key, item in entries:
            obj = dict(item)
            if portable:
                with self.locks[key]:
                    obj.update(display_overview(self.reader(key), portable=True))
            slides.append(obj)
        return {
            "schema": WORKSPACE,
            "name": self.root.name,
            "slides": slides,
            "warnings": self.warnings,
        }

    def display_info(self, key):
        with self.locks[key]:
            if key not in self.display_stats:
                self.display_stats[key] = display_overview(self.reader(key))
            return self.display_stats[key]

    def validate(self, job, *, preflight=False):
        if (
            job.get("schema") not in (JOB, REGION_JOB)
            or job.get("coordinates") != "level-0-pixel-centres"
        ):
            raise ValueError("Unsupported job schema or coordinate system")

        def resolve(record, box):
            key = record["id"]

            def matches(desc):
                return all(
                    record.get(field) == desc[field]
                    for field in (
                        "signature",
                        "width",
                        "height",
                        "origin",
                        "dtype",
                        "channels",
                        "mpp",
                        "rgb",
                        "bytes",
                    )
                )

            desc = self.slides.get(key)
            if desc is None or not matches(desc):
                with self.catalog_lock:
                    candidates = [
                        s
                        for s in self.slides.values()
                        if s["series"] == record.get("series")
                        and PurePosixPath(s["path"]).name
                        == PurePosixPath(record["path"]).name
                        and matches(s)
                    ]
                desc = candidates[0] if len(candidates) == 1 else None
            if desc is None:
                raise ValueError(
                    f"Slide missing or changed since landmark placement: {key}"
                )
            if job["schema"] == JOB:
                box = [0, 0, desc["width"], desc["height"]]
            return crop_descriptor(desc, box)

        reference = resolve(job["reference"], job.get("referenceBox"))
        targets = job["targets"]
        if not isinstance(targets, list) or not targets:
            raise ValueError("Choose at least one moving slide")
        fixed = job["landmarks"]
        ids = [p["id"] for p in fixed]
        if not all(type(i) is int and i > 0 for i in ids) or len(set(ids)) != len(ids):
            raise ValueError("Landmark IDs must be unique positive integers")
        fixed_by_id = {p["id"]: local_point(p["point"], reference) for p in fixed}
        plans = []
        seen = {reference["id"]}
        for target in targets:
            moving = resolve(target["slide"], target.get("box"))
            if moving["id"] in seen:
                raise ValueError(
                    "Each moving slide must be distinct from the reference and other targets"
                )
            seen.add(moving["id"])
            if target["interpolation"] not in ("linear", "nearest"):
                raise ValueError("Choose linear or nearest-neighbour resampling")
            method = REGISTRATION_METHODS.get(target.get("method", "landmarks"))
            if method is None:
                raise ValueError(
                    f"Unsupported registration method for {moving['title']}"
                )
            try:
                pairs = landmark_pairs(moving, target, fixed_by_id)
                mapping, stats = method(
                    self, reference, moving, target, pairs, preflight
                )
            except ValueError as error:
                raise ValueError(f"{moving['title']} — {error}") from error
            plans.append((target, moving, mapping, stats))
        return reference, plans

    def plan_exports(self, job, *, preflight=False):
        jobs = job.get("jobs") if job.get("schema") == BATCH else [job]
        if not isinstance(jobs, list) or not jobs:
            raise ValueError("Add at least one region job")
        exports = []
        for index, region in enumerate(jobs, 1):
            if job.get("schema") == BATCH and region.get("schema") != REGION_JOB:
                raise ValueError("Each batch entry must be a region job")
            name = region.get("name", f"Region {index}")
            merge = region.get("mergeChannels", False)
            if type(merge) is not bool or (
                merge and region.get("schema") != REGION_JOB
            ):
                raise ValueError(
                    "Merged channels require a region job with a boolean mergeChannels setting"
                )
            if not isinstance(name, str) or not name.strip():
                raise ValueError("Give each region a name")
            try:
                reference, plans = self.validate(region, preflight=preflight)
            except ValueError as error:
                raise ValueError(f"{name} — {error}") from error
            folder = (
                Path(f"region-{index:02d}") if job.get("schema") == BATCH else Path()
            )
            if region["schema"] == REGION_JOB:
                exports.append(
                    PyramidExport(
                        folder / "reference.ome.tif",
                        name,
                        reference,
                        reference,
                        None,
                        "linear",
                        {},
                        merge,
                    )
                )
            for n, (target, moving, mapping, residuals) in enumerate(plans, 1):
                filename = f"{n:02d}-{Path(moving['path']).stem}-aligned.ome.tif"
                exports.append(
                    PyramidExport(
                        folder / filename,
                        name,
                        reference,
                        moving,
                        mapping,
                        target["interpolation"],
                        residuals,
                        merge,
                    )
                )
        return exports

    def execute(
        self, job, output, progress=lambda label, fraction: None, *, section_folder=None
    ):
        exports = self.plan_exports(job)
        sources = {
            s["path"]: s for plan in exports for s in (plan.reference, plan.source)
        }
        for source in sources.values():
            if source_signature(self.paths[source["id"]]) != source["signature"]:
                raise ValueError(
                    f"The slide files changed after opening the workspace: {source['path']}"
                )
        output = Path(output).resolve()
        output.mkdir(parents=True, exist_ok=True)
        final = output / (
            section_folder
            or (
                "registration-"
                + datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
                + "-"
                + uuid.uuid4().hex[:8]
            )
        )
        staging = Path(tempfile.mkdtemp(dir=output, prefix=".register-"))
        try:
            results = []
            groups = {}
            for plan in exports:
                if plan.merge_channels:
                    groups.setdefault(plan.filename.parent, []).append(plan)
            total = len(exports) + len(groups)
            for i, plan in enumerate(exports):
                source = plan.source
                label = f"{i + 1}/{total} · {plan.region} · {source['title']}"
                progress(label, i / total)
                (staging / plan.filename).parent.mkdir(exist_ok=True)
                with closing(self.open(source["id"])) as slide:
                    write_pyramid(
                        staging / plan.filename,
                        CroppedSlide(slide, source["box"]),
                        plan.reference,
                        plan.mapping,
                        plan.interpolation,
                        lambda fraction, label=label, i=i: progress(
                            label, (i + fraction) / total
                        ),
                    )
                results.append(
                    dict(
                        file=plan.filename.as_posix(),
                        region=plan.region,
                        role="reference" if plan.mapping is None else "moving",
                        slide=source["id"],
                        reference=plan.reference["id"],
                        referenceBox=plan.reference["box"],
                        sourceBox=source["box"],
                        **plan.residuals,
                    )
                )
            for i, (folder, plans) in enumerate(groups.items(), len(exports)):
                name = plans[0].region
                filename = folder / "merged.ome.tiff"
                label = f"{i + 1}/{total} · {name} · merged channels"
                progress(label, i / total)
                channels = write_merged(
                    staging / filename,
                    staging,
                    plans,
                    lambda fraction, i=i, label=label: progress(
                        label, (i + fraction) / total
                    ),
                )
                results.append(
                    {
                        "file": filename.as_posix(),
                        "role": "merged",
                        "region": name,
                        "reference": plans[0].reference["id"],
                        "referenceBox": plans[0].reference["box"],
                        "channels": channels,
                    }
                )
            (staging / "job.json").write_text(
                json.dumps(job, indent=2, allow_nan=False), encoding="utf-8"
            )
            (staging / "results.json").write_text(
                json.dumps(results, indent=2), encoding="utf-8"
            )
            publish_path(staging, final)
            return final
        finally:
            if staging.exists():
                shutil.rmtree(staging)
