"""Sample overview intensities and render display windows without modifying slide data."""

import base64
import json
import math
import re
import zlib

import numpy as np
from PIL import Image

from readers import contrast_window, display_image, image_url


def histogram(values, dtype):
    values = values[np.isfinite(values)].astype(np.float64)
    integer = np.issubdtype(dtype, np.integer)
    low = float(values.min()) if values.size else 0.0
    high = float(values.max()) if values.size else 1.0
    start, end = min(0.0, low), max(0.0, high)
    if start == end:
        end = start + 1
    if integer:
        info = np.iinfo(dtype)
        domain = [int(info.min), int(info.max)]
        if start == 0:
            end = min(domain[1], max(255, 2 ** math.ceil(math.log2(end + 1)) - 1))
    else:
        domain = [start, end]
    counts, _ = np.histogram(
        values, bins=256, range=(start, end + (1 if integer else 0))
    )
    if integer and domain[0] == 0:
        signal = values[values > 0]
        white = (
            float(np.quantile(signal, 0.9999, method="higher"))
            if signal.size
            else domain[1]
        )
        auto = [0, max(1, white)]
    else:
        auto = (
            list(map(float, np.percentile(values, [0.5, 99.8])))
            if values.size
            else [start, end]
        )
        if integer:
            auto = [math.floor(auto[0]), math.ceil(auto[1])]
        if auto[0] >= auto[1]:
            auto = [start, end]
    return {
        "range": [start, end],
        "domain": domain,
        "bins": counts.tolist(),
        "count": int(values.size),
        "auto": auto,
        "varies": bool(values.size and low < high),
    }


def display_overview(slide, portable=False):
    """Use the same bounded overview for the histogram, initial window and offline pixels."""
    samples, stats, previews, planes = [], [], [], []
    rgb = slide.overview(None) if slide.rgb else None
    if portable and slide.rgb:
        previews.append(image_url(display_image(rgb, contrast_window(rgb))))
    for c in range(len(slide.names)):
        raw = rgb[..., c] if slide.rgb else slide.overview(c)
        # Keep an evenly distributed sample and release each full plane after encoding.
        flat = raw.reshape(-1)
        sample = flat[:: max(1, math.ceil(flat.size / 65536))].copy()
        stats.append(histogram(sample, slide.dtype))
        if slide.rgb:
            samples.append(sample)
        if portable:
            if not slide.rgb:
                previews.append(image_url(display_image(raw, contrast_window(raw))))
            dtype = raw.dtype.newbyteorder("<")
            planes.append(
                {
                    "dtype": dtype.name,
                    "width": raw.shape[1],
                    "height": raw.shape[0],
                    "data": base64.b64encode(
                        zlib.compress(raw.astype(dtype, copy=False).tobytes())
                    ).decode("ascii"),
                }
            )
    info = {"channels": stats}
    if slide.rgb:
        info["rgb"] = histogram(np.concatenate(samples), slide.dtype)
        info["rgb"]["auto"] = [
            min(s["auto"][0] for s in stats),
            max(s["auto"][1] for s in stats),
        ]
    return (
        {"displayInfo": info, "planes": planes, "previews": previews}
        if portable
        else info
    )


def render_layers(desc, spec, read_raw):
    """Render explicitly windowed native layers for a tile or an alignment preview."""
    layers = json.loads(spec[3:])
    if not isinstance(layers, list) or len(layers) > len(desc["channels"]):
        raise ValueError("Invalid display layers")
    rgb = read_raw(None) if desc["rgb"] else None
    if (
        rgb is not None
        and rgb.dtype == np.uint8
        and layers
        == [[0, "ff0000", 0, 255], [1, "00ff00", 0, 255], [2, "0000ff", 0, 255]]
    ):
        return Image.fromarray(rgb)
    if not layers:
        height, width = (rgb if rgb is not None else read_raw(0)).shape[:2]
        return Image.new("RGB", (width, height))
    seen = set()
    result = None
    for layer in layers:
        if not isinstance(layer, list) or len(layer) != 4:
            raise ValueError("Invalid display layer")
        c, color, low, high = layer
        if (
            type(c) is not int
            or c in seen
            or not 0 <= c < len(desc["channels"])
            or not isinstance(color, str)
            or not re.fullmatch("[0-9a-fA-F]{6}", color)
            or any(
                type(x) not in (int, float) or not math.isfinite(x) for x in [low, high]
            )
            or high <= low
        ):
            raise ValueError("Invalid display channel, colour or intensity limits")
        seen.add(c)
        raw = rgb[..., c] if rgb is not None else read_raw(c)
        scale = np.clip((raw.astype(np.float64) - low) / (high - low), 0, 1)
        np.nan_to_num(scale, copy=False, nan=0)
        tint = np.frombuffer(bytes.fromhex(color), dtype=np.uint8)
        contribution = scale[..., None] * tint
        if result is None:
            result = contribution
        else:
            result += contribution
    return Image.fromarray(np.floor(np.minimum(result, 255) + 0.5).astype(np.uint8))
