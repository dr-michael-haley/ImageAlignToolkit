"""Read one cyclic IF round from co-acquired, single-channel image files."""

import hashlib
import json
import os
import re
from pathlib import Path

import numpy as np

from readers import Slide, existing_input_path, open_slide


class RoundSlide(Slide):
    def __init__(self, project, desc):
        self.files = [
            (project.paths[s["id"]], s["series"]) for s in desc["cycleSources"]
        ]
        self.readers = {}
        self.width, self.height = desc["width"], desc["height"]
        self.mpp, self.origin, self.names, self.colors = (
            desc["mpp"],
            desc["origin"],
            desc["channels"],
            desc["colors"],
        )
        self.title, self.dtype = desc["title"], np.dtype(desc["dtype"])
        self.level_dimensions_saved = desc["levels"]

    @property
    def level_dimensions(self):
        return self.level_dimensions_saved

    def plane(self, c):
        if c not in self.readers:
            self.readers[c] = open_slide(*self.files[c])
        return self.readers[c]

    def read(self, rect, size, channel):
        return self.plane(channel).read(rect, size, 0)

    def read_native(self, level, rect, channel):
        return self.plane(channel).read_native(level, rect, 0)

    def close(self):
        for reader in self.readers.values():
            reader.close()


def channel_name(path):
    return re.sub(r"\.ome$", "", Path(path).stem, flags=re.IGNORECASE)


def round_descriptor(title, sources):
    first = sources[0]
    names = [channel_name(s["path"]) for s in sources]
    if len({n.casefold() for n in names}) != len(names):
        raise ValueError(f"Duplicate channel name in {title}")
    for s in sources:
        if s["rgb"] or len(s["channels"]) != 1:
            raise ValueError(f"Expected a single grayscale plane in {s['path']}")
        if any(
            s[k] != first[k] for k in ("width", "height", "origin", "levels", "dtype")
        ) or any(
            a != b and (a is None or b is None or not np.isclose(a, b))
            for a, b in zip(s["mpp"], first["mpp"])
        ):
            raise ValueError(
                f"Channels in {title} must share dimensions, pixel type, levels and calibration"
            )
    signature = hashlib.sha256(
        json.dumps(
            [(n, s["signature"], s["bytes"]) for n, s in zip(names, sources)]
        ).encode()
    ).hexdigest()
    group_id = hashlib.sha256(
        json.dumps([s["id"] for s in sources]).encode()
    ).hexdigest()
    return dict(
        first,
        id="cycle-" + group_id,
        path=(
            Path(first["path"]).parent / (title.split(" / ")[-1] + ".cycle")
        ).as_posix(),
        title=title,
        channels=names,
        colors=[(s["colors"] or [None])[0] for s in sources],
        cycleSources=sources,
        bytes=sum(s["bytes"] for s in sources),
        signature=signature,
    )


def import_cycles(project, root, marker, order):
    root = existing_input_path(root)
    if not root.is_dir() or not isinstance(marker, str) or not marker.strip():
        raise ValueError(
            "Choose a tissue or experiment folder and enter the shared channel filename stem"
        )
    if (
        not isinstance(order, list)
        or not all(isinstance(s, str) and s.strip() for s in order)
        or len(set(order)) != len(order)
    ):
        raise ValueError("Enter each round name once in acquisition order")
    positions = {}
    for folder, dirs, files in os.walk(root):
        if {"experiment.json", "run.json"} <= set(files) or {
            "job.json",
            "results.json",
        } <= set(files):
            dirs.clear()
            continue
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        folder = Path(folder)
        tiffs = sorted(
            (
                folder / f
                for f in files
                if Path(f).suffix.lower() in (".tif", ".tiff")
                and not re.search(
                    r"(?:^|[ _-])(?:merged|marged)$", channel_name(f), re.IGNORECASE
                )
            ),
            key=lambda p: p.name.casefold(),
        )
        if not tiffs or (order and folder.name not in order):
            continue
        shared = [
            p for p in tiffs if channel_name(p).casefold() == marker.strip().casefold()
        ]
        if len(shared) != 1:
            raise ValueError(f"Expected exactly one {marker} TIFF in {folder}")
        parent = folder.parent
        positions.setdefault(parent, {})[folder.name] = [
            shared[0],
            *(p for p in tiffs if p != shared[0]),
        ]
    if not positions:
        raise ValueError(
            "No matching round folders found. Choose a folder containing round/channel.tif files."
        )
    sequence = order or sorted(
        {r for rounds in positions.values() for r in rounds}, key=str.casefold
    )
    if len(sequence) < 2:
        raise ValueError("A sequence needs at least two rounds")
    sections = []
    for parent, rounds in sorted(positions.items()):
        missing = set(sequence) - rounds.keys()
        if missing:
            raise ValueError(
                f"Missing rounds in {parent}: {', '.join(sorted(missing))}"
            )
        title = parent.relative_to(root).as_posix() if parent != root else root.name
        ids = []
        for name in sequence:
            files = rounds[name]
            keys, warnings = project.add_inputs(files)
            if warnings or len(keys) != len(files):
                raise ValueError(
                    "; ".join(warnings)
                    or f"Expected one image series per channel in {parent / name}"
                )
            ids.append(
                project.add_round(
                    title + " / " + name, [project.slides[k] for k in keys]
                )["id"]
            )
        sections.append({"name": title, "rounds": ids})
    return sections
