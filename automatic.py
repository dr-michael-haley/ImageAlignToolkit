"""VALIS pairwise registration using bounded crop images and an isolated interpreter."""

import json
import os
import subprocess
import tempfile
from collections import OrderedDict
from pathlib import Path
from threading import Lock

import numpy as np
from scipy.ndimage import map_coordinates

from readers import CroppedSlide, contrast_window, display_image, fit_size
from registration import diagnostics, fit

ROOT = Path(__file__).resolve().parent
OVERVIEW_LIMIT = 1024


def worker_python():
    configured = os.environ.get("IMAGE_ALIGN_TOOLKIT_VALIS_PYTHON") or os.environ.get(
        "PYRAMID_REGISTER_VALIS_PYTHON"
    )
    if configured:
        return Path(configured).expanduser().resolve()
    return (
        ROOT
        / ".venv-valis"
        / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    )


def channel_for(slide, chosen):
    if slide["rgb"]:
        if chosen is not None and (type(chosen) is not int or chosen != 0):
            raise ValueError(f"Use brightfield luminance for {slide['title']}")
        return None
    default = next(
        (i for i, name in enumerate(slide["channels"]) if "dapi" in name.lower()), 0
    )
    channel = default if chosen is None else chosen
    if type(channel) is not int or not 0 <= channel < len(slide["channels"]):
        raise ValueError(f"Invalid registration channel for {slide['title']}")
    return channel


def overview_scale(slide):
    full = np.array([slide["width"], slide["height"]])
    return np.array(fit_size(*full, OVERVIEW_LIMIT)) / full


def matching_image(project, slide, channel):
    with project.locks[slide["id"]]:
        crop = CroppedSlide(project.reader(slide["id"]), slide["box"])
        raw = crop.overview(None if slide["rgb"] else channel, OVERVIEW_LIMIT)
    image = display_image(raw, contrast_window(raw))
    # Brightfield absorbance and fluorescence both put tissue above background.
    return 255 - np.asarray(image.convert("L")) if slide["rgb"] else np.asarray(image)


def prewarp(moving, reference_shape, base, ref_scale, moving_scale):
    output = np.empty(reference_shape, np.uint8)
    mask = np.empty_like(output)
    for y in range(0, len(output), 8):
        band = output[y : y + 8]
        yy, xx = np.indices(band.shape)
        points = np.column_stack((xx.ravel(), (yy + y).ravel()))
        source = (base((points + 0.5) / ref_scale - 0.5) + 0.5) * moving_scale - 0.5
        band[:] = map_coordinates(
            moving, source.T[::-1], order=1, mode="nearest"
        ).reshape(band.shape)
        valid = ((source >= -0.5) & (source < np.array(moving.shape[::-1]) - 0.5)).all(
            axis=1
        )
        mask[y : y + 8] = valid.reshape(band.shape) * 255
    output[mask == 0] = 0
    return output, mask


def call_worker(reference, moving, mask):
    with tempfile.TemporaryDirectory(prefix="image-align-toolkit-valis-") as folder:
        folder = Path(folder)
        np.savez(folder / "crops.npz", reference=reference, moving=moving, mask=mask)
        try:
            result = subprocess.run(
                [str(worker_python()), str(ROOT / "valis_worker.py"), str(folder)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
                timeout=600,
                env={**os.environ, "PYTHONIOENCODING": "utf-8", "MPLBACKEND": "Agg"},
            )
        except subprocess.TimeoutExpired as error:
            raise ValueError(
                "VALIS exceeded ten minutes for one crop pair. Run valis_worker.py --check on the workstation."
            ) from error
        if result.returncode:
            message = result.stderr.strip().splitlines()
            raise ValueError(
                message[-1] if message else "The VALIS worker stopped unexpectedly"
            )
        return json.loads((folder / "fit.json").read_text(encoding="utf-8"))


class CropMatcher:
    def __init__(self):
        self.fits = OrderedDict()
        self.lock = Lock()

    def register(self, project, reference, moving, target, pairs, preflight):
        guided = target["method"] == "valis-refine"
        base = fit(target["transform"], pairs, reference, moving) if guided else None
        channels = [
            channel_for(s, target.get(k))
            for s, k in ((reference, "referenceChannel"), (moving, "movingChannel"))
        ]
        if not worker_python().is_file():
            raise ValueError(
                "Set up the optional VALIS worker on this workstation (see README.md)"
            )
        if preflight:
            return base, {}
        key = json.dumps(
            [
                reference["id"],
                reference["box"],
                moving["id"],
                moving["box"],
                channels,
                target["method"],
                target["transform"] if guided else None,
                pairs if guided else None,
            ],
            sort_keys=True,
        )
        ref_scale, mov_scale = overview_scale(reference), overview_scale(moving)
        # Reuse the exact fit from preview for export, and bound simultaneous worker memory.
        with self.lock:
            if key not in self.fits:
                fixed = matching_image(project, reference, channels[0])
                source = matching_image(project, moving, channels[1])
                mask = np.full(source.shape, 255, np.uint8)
                if guided:
                    source, mask = prewarp(
                        source, fixed.shape, base, ref_scale, mov_scale
                    )
                self.fits[key] = call_worker(fixed, source, mask)
                if len(self.fits) > 128:
                    self.fits.popitem(last=False)
            self.fits.move_to_end(key)
            result = self.fits[key]
        matrix = np.array(result["overviewMatrix"], dtype=float)
        output_scale = ref_scale if guided else mov_scale

        def mapping(points):
            fixed = (points + 0.5) * ref_scale - 0.5
            corrected = (
                fixed @ matrix[:, :2].T + matrix[:, 2] + 0.5
            ) / output_scale - 0.5
            return base(corrected) if guided else corrected

        stats = {
            **result,
            "method": target["method"],
            "matchingChannels": channels,
            "referenceOverviewScaleXY": ref_scale.tolist(),
            "movingOverviewScaleXY": mov_scale.tolist(),
        }
        if pairs:
            stats.update(diagnostics(mapping, pairs))
            if guided:
                stats["initialLandmarkRmsMovingPixels"] = diagnostics(base, pairs)[
                    "rmsMovingPixels"
                ]
        return mapping, stats
