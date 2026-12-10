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

import numpy as np

from automatic import CropMatcher
from cycles import RoundSlide, round_descriptor
from display import display_overview
from export import output_grids, write_merged, write_pyramid
from readers import (
    IMAGE_SUFFIXES,
    CroppedSlide,
    descriptor,
    discover,
    existing_input_path,
    open_slide,
    preview,
    series_count,
)
from registration import diagnostics, fit

WORKSPACE = "pyramid-register/workspace/1"
JOB = "pyramid-register/job/1"
REGION_JOB = "pyramid-register/job/2"
LINKED_JOB = "pyramid-register/job/3"
REGION_SCHEMAS = (REGION_JOB, LINKED_JOB)
BATCH = "pyramid-register/batch/1"


def matched_observations(fixed, moving):
    return [
        {"reference": fixed[key], "moving": point}
        for key, point in moving.items()
        if key in fixed
    ]


def landmark_registration(project, reference, moving, target, pairs, preflight):
    mapping = fit(target["transform"], pairs, reference, moving)
    return mapping, {
        **diagnostics(mapping, pairs),
        "method": "landmarks",
        "transform": target["transform"],
    }


def automatic_registration(project, reference, moving, target, pairs, preflight):
    return project.matcher.register(
        project, reference, moving, target, pairs, preflight
    )


# Each method returns an inverse mapping on the reference grid and its fit diagnostics.
REGISTRATION_METHODS = {
    "landmarks": landmark_registration,
    "valis-refine": automatic_registration,
    "valis-auto": automatic_registration,
    "spatiomic": automatic_registration,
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
    linked_to: str | None = None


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


def discover_inputs(inputs, *, scope=None):
    """List image markers and their import roots without opening any images."""
    warnings = []
    paths = {}
    suffixes = (".mrxs", ".vsi") if scope == "scanner" else IMAGE_SUFFIXES

    def warn(error):
        warnings.append(str(error))

    for item in inputs:
        path = Path(item).expanduser().resolve()
        if path.is_dir():
            try:
                for marker in discover(path, scope=scope, onerror=warn):
                    paths.setdefault(marker.resolve(), path)
            except OSError as error:
                warn(error)
        elif path.is_file() and path.suffix.lower() in suffixes:
            paths.setdefault(path, path.parent)
        else:
            warnings.append(f"Choose a slide marker or its parent folder: {path}")
    return paths, warnings


class Project:
    def __init__(self, root, inputs=None):
        self.root = existing_input_path(root)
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

    def add_inputs(self, inputs, *, scope=None):
        selected = []
        paths, warnings = discover_inputs(inputs, scope=scope)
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
        if "cycleSources" in desc:
            return RoundSlide(self, desc)
        return open_slide(self.paths[key], desc["series"])

    def add_round(self, title, sources):
        item = round_descriptor(title, sources)
        key = item["id"]
        with self.catalog_lock:
            if key not in self.slides:
                self.slides[key] = item
                self.locks[key] = RLock()
                self.paths[key] = self.paths[sources[0]["id"]].parent
            return self.slides[key]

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

    def resolve_source(self, record):
        key = record["id"]

        def matches(desc):
            return all(
                record.get(field) == desc[field]
                or (
                    field == "mpp"
                    and desc.get("imagejSpacing")
                    and not record.get("imagejSpacing")
                    and record.get(field) == [None, None]
                )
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
        if desc is None and record.get("cycleSources"):
            sources = [self.resolve_source(s) for s in record["cycleSources"]]
            desc = self.add_round(record["title"], sources)
            if not matches(desc):
                desc = None
        if desc is None:
            raise ValueError(
                f"Slide missing or changed since landmark placement: {key}"
            )
        return desc

    def validate(
        self,
        job,
        *,
        preflight=False,
        on_match=None,
        preview_stage="final",
        on_pair_fit=None,
    ):
        if (
            job.get("schema") not in (JOB, *REGION_SCHEMAS)
            or job.get("coordinates") != "level-0-pixel-centres"
        ):
            raise ValueError("Unsupported job schema or coordinate system")
        strategy = job.get("sequenceMode", "reference")
        if strategy not in ("reference", "previous"):
            raise ValueError("Unknown round matching strategy")

        def resolve(record, box, desc=None):
            if desc is None:
                desc = self.resolve_source(record)
            if job["schema"] == JOB:
                box = [0, 0, desc["width"], desc["height"]]
            crop = crop_descriptor(desc, box)

            def output_name(value, original):
                if value is None:
                    return original
                if (
                    not isinstance(value, str)
                    or len(value) > 120
                    or any(
                        ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF or c in "\ufffe\uffff"
                        for c in value
                    )
                ):
                    raise ValueError("Invalid image or channel name")
                return value.strip() or original

            aliases = record.get("channelAliases")
            if aliases is not None and (
                not isinstance(aliases, list) or len(aliases) != len(desc["channels"])
            ):
                raise ValueError("Supply one channel name per source channel")
            crop["outputTitle"] = output_name(record.get("displayName"), desc["title"])
            crop["outputChannels"] = [
                output_name(aliases[i] if aliases else None, name)
                for i, name in enumerate(desc["channels"])
            ]
            return crop

        reference = resolve(job["reference"], job.get("referenceBox"))
        reference["outputLevels"] = job.get("outputLevels")
        output_grids(reference)
        targets = job["targets"]
        if not isinstance(targets, list) or not targets:
            raise ValueError("Choose at least one moving slide")
        final_method = targets[-1].get("method", "landmarks")
        if preview_stage != "final" and (preview_stage, final_method) not in (
            ("phase", "spatiomic"),
            ("landmarks", "valis-refine"),
        ):
            raise ValueError(
                "The selected preview stage does not belong to this registration method"
            )
        fixed = job["landmarks"]
        # A landmark can first appear in a later round of a chain. Its original
        # observations stay with those images even when the experiment is reordered.
        unanchored = job.get("unanchoredLandmarkIds", [])
        ids = [p["id"] for p in fixed]
        if not isinstance(unanchored, list) or not all(
            type(i) is int and i > 0 for i in (*ids, *unanchored)
        ):
            raise ValueError("Landmark IDs must be positive integers")
        known_ids = set(ids).union(unanchored)
        if len(known_ids) != len(ids) + len(unanchored):
            raise ValueError("Landmark IDs must be unique")
        fixed_by_id = {p["id"]: local_point(p["point"], reference) for p in fixed}
        previous_observations = fixed_by_id
        plans = []
        seen = {reference["id"]}

        def linked_crops(owner, links):
            if not isinstance(links, list) or (links and job["schema"] != LINKED_JOB):
                raise ValueError("Invalid linked image list or job version")
            grid = self.slides[owner["id"]]
            crops = []
            for entry in links:
                if (
                    not isinstance(entry, dict)
                    or not isinstance(entry.get("slide"), dict)
                    or type(entry.get("includeInMerge")) is not bool
                ):
                    raise ValueError(
                        "Each linked image needs a source and a merge choice"
                    )
                record = entry["slide"]
                desc = self.resolve_source(record)
                if desc["id"] in seen:
                    raise ValueError(
                        f"{desc['title']} is already assigned in this section"
                    )
                if any(
                    desc[k] != grid[k] for k in ("width", "height", "origin")
                ) or any(
                    a is not None and b is not None and not np.isclose(a, b)
                    for a, b in zip(desc["mpp"], grid["mpp"])
                ):
                    raise ValueError(
                        f"{desc['title']} must share the level-zero pixel grid of {owner['title']} (dimensions, origin and pixel size)"
                    )
                seen.add(desc["id"])
                crops.append(
                    (resolve(record, owner["box"], desc), entry["includeInMerge"])
                )
            return crops

        reference["linkedImages"] = linked_crops(
            reference, job.get("referenceLinkedImages", [])
        )
        for target in targets:
            moving = resolve(target["slide"], target.get("box"))
            parent = plans[-1] if strategy == "previous" and plans else None
            matched_reference = dict(parent[1] if parent else reference)
            link = dict(target)
            if parent:
                link.update(
                    referenceChannel=parent[0].get("movingChannel"),
                    referenceLevel=parent[0].get("movingLevel"),
                )
            for side, desc in (("reference", matched_reference), ("moving", moving)):
                level = link.get(side + "Level")
                if level is not None and (
                    type(level) is not int or not 0 <= level < len(desc["levels"])
                ):
                    raise ValueError(f"Unknown {side} source level for {desc['title']}")
                desc["matchLevel"] = level
            if moving["id"] in seen:
                raise ValueError(
                    "Each moving slide must be distinct from the reference and other targets"
                )
            seen.add(moving["id"])
            moving["linkedImages"] = linked_crops(
                moving, target.get("linkedImages", [])
            )
            if target["interpolation"] not in ("linear", "nearest"):
                raise ValueError("Choose linear or nearest-neighbour resampling")
            method = REGISTRATION_METHODS.get(target.get("method", "landmarks"))
            if method is None:
                raise ValueError(
                    f"Unsupported registration method for {moving['title']}"
                )
            try:
                observations = {}
                for p in target["points"]:
                    key = p["id"]
                    if (
                        type(key) is not int
                        or key not in known_ids
                        or key in observations
                    ):
                        raise ValueError(
                            "Moving landmarks must use unique declared landmark IDs"
                        )
                    observations[key] = local_point(p["point"], moving)
                anchor_pairs = matched_observations(fixed_by_id, observations)
                pairs = (
                    matched_observations(previous_observations, observations)
                    if parent
                    else anchor_pairs
                )
                previous_observations = observations
                if on_match:
                    on_match(
                        f"Matching round {len(plans) + 2}/{len(targets) + 1} · {moving['title']} to {matched_reference['title']}"
                    )
                args = self, matched_reference, moving, link, pairs, preflight
                if target is targets[-1] and preview_stage == "phase":
                    mapping, stats = self.matcher.register(*args, phase_only=True)
                elif target is targets[-1] and preview_stage == "landmarks":
                    mapping, stats = landmark_registration(*args)
                else:
                    mapping, stats = method(*args)
                if on_pair_fit:
                    on_pair_fit(moving["id"], stats)
                stats = dict(
                    stats, matchedTo=matched_reference["id"], roundNumber=len(plans) + 2
                )
                if "movingToFixedCropMatrix" in stats and (
                    not parent or "referenceToMovingCropMatrix" in parent[3]
                ):
                    inverse = np.linalg.inv(stats["movingToFixedCropMatrix"])
                    if parent:
                        inverse = inverse @ parent[3]["referenceToMovingCropMatrix"]
                    stats["referenceToMovingCropMatrix"] = inverse.tolist()
                if parent and not preflight:
                    edge = mapping

                    def mapping(points, prior=parent[2], edge=edge):
                        return edge(prior(points))

                    if anchor_pairs:
                        stats.update(diagnostics(mapping, anchor_pairs))
                    if parent[3].get("needsReview"):
                        stats["needsReview"] = True
                        stats["reviewReason"] = "; ".join(
                            filter(
                                None,
                                [
                                    stats.get("reviewReason"),
                                    "An earlier round in this chain needs review",
                                ],
                            )
                        )
            except ValueError as error:
                raise ValueError(f"{moving['title']} — {error}") from error
            plans.append(
                (
                    target,
                    moving,
                    mapping,
                    dict(
                        stats,
                        matchingLevels=[
                            matched_reference["matchLevel"],
                            moving["matchLevel"],
                        ],
                    ),
                )
            )
        return reference, plans

    def plan_exports(self, job, *, preflight=False, on_match=None):
        jobs = job.get("jobs") if job.get("schema") == BATCH else [job]
        if not isinstance(jobs, list) or not jobs:
            raise ValueError("Add at least one region job")
        exports = []
        for index, region in enumerate(jobs, 1):
            if (
                job.get("schema") == BATCH
                and region.get("schema") not in REGION_SCHEMAS
            ):
                raise ValueError("Each batch entry must be a region job")
            name = region.get("name", f"Region {index}")
            merge = region.get("mergeChannels", False)
            if type(merge) is not bool or (
                merge and region.get("schema") not in REGION_SCHEMAS
            ):
                raise ValueError(
                    "Merged channels require a region job with a boolean mergeChannels setting"
                )
            if not isinstance(name, str) or not name.strip():
                raise ValueError("Give each region a name")
            try:
                reference, plans = self.validate(
                    region, preflight=preflight, on_match=on_match
                )
            except ValueError as error:
                raise ValueError(f"{name} — {error}") from error
            folder = (
                Path(f"region-{index:02d}") if job.get("schema") == BATCH else Path()
            )

            def add_with_links(owner_plan, round_index):
                exports.append(owner_plan)
                for i, (source, include) in enumerate(
                    owner_plan.source["linkedImages"], 1
                ):
                    filename = f"linked-{round_index:02d}-{i:02d}-{Path(source['path']).stem}.ome.tif"
                    exports.append(
                        owner_plan._replace(
                            filename=owner_plan.filename.with_name(filename),
                            source=source,
                            linked_to=owner_plan.source["id"],
                            residuals={},
                            merge_channels=owner_plan.merge_channels and include,
                        )
                    )

            if region["schema"] in REGION_SCHEMAS:
                add_with_links(
                    PyramidExport(
                        folder / "reference.ome.tif",
                        name,
                        reference,
                        reference,
                        None,
                        "linear",
                        {},
                        merge,
                    ),
                    0,
                )
            for n, (target, moving, mapping, residuals) in enumerate(plans, 1):
                filename = f"{n:02d}-{Path(moving['path']).stem}-aligned.ome.tif"
                add_with_links(
                    PyramidExport(
                        folder / filename,
                        name,
                        reference,
                        moving,
                        mapping,
                        target["interpolation"],
                        residuals,
                        merge,
                    ),
                    n,
                )
        return exports

    def execute(
        self, job, output, progress=lambda label, fraction: None, *, section_folder=None
    ):
        regions = job.get("jobs", []) if job.get("schema") == BATCH else [job]
        steps = sum(
            2 * len(r.get("targets", []))
            + int(r.get("schema") in REGION_SCHEMAS)
            + len(r.get("referenceLinkedImages", []))
            + sum(len(t.get("linkedImages", [])) for t in r.get("targets", []))
            + int(r.get("mergeChannels") is True)
            for r in regions
        )
        matched = 0

        def matching(label):
            nonlocal matched
            progress(label, matched / max(1, steps))
            matched += 1

        exports = self.plan_exports(job, on_match=matching)
        sources = {
            s["id"]: s for plan in exports for s in (plan.reference, plan.source)
        }
        for source in {
            s["id"]: s
            for group in sources.values()
            for s in group.get("cycleSources", [group])
        }.values():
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
                label = f"Writing {i + 1}/{total} · {plan.region} · {source['title']}"
                progress(label, (matched + i) / steps)
                (staging / plan.filename).parent.mkdir(exist_ok=True)
                with closing(self.open(source["id"])) as slide:
                    cropped = CroppedSlide(slide, source["box"])
                    cropped.title = source["outputTitle"]
                    cropped.names = source["outputChannels"]
                    write_pyramid(
                        staging / plan.filename,
                        cropped,
                        plan.reference,
                        plan.mapping,
                        plan.interpolation,
                        lambda fraction, label=label, i=i: progress(
                            label, (matched + i + fraction) / steps
                        ),
                    )
                results.append(
                    dict(
                        file=plan.filename.as_posix(),
                        region=plan.region,
                        role="linked"
                        if plan.linked_to
                        else ("reference" if plan.mapping is None else "moving"),
                        **({"linkedTo": plan.linked_to} if plan.linked_to else {}),
                        slide=source["id"],
                        slideTitle=source["title"],
                        reference=plan.reference["id"],
                        referenceBox=plan.reference["box"],
                        sourceBox=source["box"],
                        outputLevels=output_grids(plan.reference),
                        **plan.residuals,
                    )
                )
            for i, (folder, plans) in enumerate(groups.items(), len(exports)):
                name = plans[0].region
                filename = folder / "merged.ome.tiff"
                label = f"Writing {i + 1}/{total} · {name} · merged channels"
                progress(label, (matched + i) / steps)
                channels = write_merged(
                    staging / filename,
                    staging,
                    plans,
                    lambda fraction, i=i, label=label: progress(
                        label, (matched + i + fraction) / steps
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
                        "outputLevels": output_grids(plans[0].reference),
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
