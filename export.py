"""Bounded region resampling and tiled, lossless OME-BigTIFF pyramid export."""

import math
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path

import numpy as np
import tifffile
from scipy.ndimage import map_coordinates

from readers import OmeTiff

TILE = 256


def sample(slide, mapping, channel, x, y, w, h, order):
    yy, xx = np.mgrid[y : y + h, x : x + w]
    points = mapping(np.column_stack((xx.ravel(), yy.ravel())))
    # Close integer round-off at image edges without extending the valid field.
    points = np.round(points, 8)
    valid = np.all(
        (points >= 0) & (points <= (slide.width - 1, slide.height - 1)), axis=1
    )
    shape = (h, w, 3) if slide.rgb else (h, w)
    result = np.zeros(shape, dtype=slide.dtype)
    if not valid.any():
        return result
    pts = points[valid]
    left, top = np.floor(pts.min(axis=0)).astype(int)
    right, bottom = np.ceil(pts.max(axis=0)).astype(int)
    rw, rh = int(right - left + 1), int(bottom - top + 1)
    if rw * rh > 1024**2:
        # A highly stretched or folded warp can span a huge source bounding box.
        axis = 1 if w >= h else 0
        split = (w if axis == 1 else h) // 2
        if axis == 1:
            parts = [(x, y, split, h), (x + split, y, w - split, h)]
        else:
            parts = [(x, y, w, split), (x, y + split, w, h - split)]
        return np.concatenate(
            [sample(slide, mapping, channel, *part, order) for part in parts], axis=axis
        )
    block = slide.read((int(left), int(top), rw, rh), (rw, rh), channel)
    coords = (pts - [left, top]).T[::-1]
    if slide.rgb:
        values = np.column_stack(
            [
                map_coordinates(block[..., c], coords, order=order, prefilter=False)
                for c in range(3)
            ]
        )
    else:
        values = map_coordinates(block, coords, order=order, prefilter=False)
    result.reshape(len(valid), -1)[valid] = values.reshape(valid.sum(), -1)
    return result


def reduce_tile(tile):
    h, w = tile.shape[:2]
    padded = np.pad(
        tile, [(0, h % 2), (0, w % 2)] + [(0, 0)] * (tile.ndim - 2), mode="edge"
    )
    hh, ww = padded.shape[:2]
    reduced = padded.reshape(hh // 2, 2, ww // 2, 2, *tile.shape[2:]).mean(axis=(1, 3))
    if tile.dtype.kind in "iu":
        reduced = np.rint(reduced)
    return reduced.astype(tile.dtype)


def pyramid_sizes(width, height):
    sizes = [(width, height)]
    while max(sizes[-1]) > TILE:
        sizes.append(tuple((v + 1) // 2 for v in sizes[-1]))
    return sizes


def pixel_metadata(axes, title, mpp, names=None, colors=None):
    metadata = {"axes": axes, "Name": title}
    if names:
        channels = [{"Name": name} for name in names]
        for channel, color in zip(channels, colors or []):
            if color:
                channel["Color"] = int.from_bytes(
                    bytes.fromhex(color[1:] + "ff"), "big", signed=True
                )
        metadata["Channel"] = channels
    for axis, spacing in zip("XY", mpp):
        if spacing:
            metadata["PhysicalSize" + axis] = spacing
            metadata["PhysicalSize" + axis + "Unit"] = "µm"
    return metadata


def level_options(level, sizes, metadata, mpp):
    options = (
        {"subfiletype": 1}
        if level
        else {"subifds": len(sizes) - 1, "metadata": metadata}
    )
    if all(mpp):
        options.update(
            resolution=tuple(10000 / (v * 2**level) for v in mpp),
            resolutionunit="CENTIMETER",
        )
    return options


def write_pyramid(path, slide, reference, mapping, interpolation, progress):
    planes = 1 if slide.rgb else len(slide.names)
    sizes = pyramid_sizes(reference["width"], reference["height"])
    axes = "YXS" if slide.rgb else ("CYX" if planes > 1 else "YX")
    metadata = pixel_metadata(
        axes,
        slide.title,
        reference["mpp"],
        None if slide.rgb else slide.names,
        getattr(slide, "colors", None),
    )
    count = planes * sum(math.ceil(w / TILE) * math.ceil(h / TILE) for w, h in sizes)
    done = 0

    def tiles(lw, lh, previous, following):
        nonlocal done
        for c in range(planes):
            for y in range(0, lh, TILE):
                for x in range(0, lw, TILE):
                    w, h = min(TILE, lw - x), min(TILE, lh - y)
                    if previous is None and mapping is None:
                        tile = slide.read(
                            (x, y, w, h), (w, h), None if slide.rgb else c
                        )
                    elif previous is None:
                        tile = sample(
                            slide,
                            mapping,
                            None if slide.rgb else c,
                            x,
                            y,
                            w,
                            h,
                            0 if interpolation == "nearest" else 1,
                        )
                    else:
                        tile = previous[c, y : y + h, x : x + w]
                    if following is not None:
                        reduced = (
                            tile[::2, ::2]
                            if interpolation == "nearest"
                            else reduce_tile(tile)
                        )
                        following[
                            c,
                            y // 2 : (y + h + 1) // 2,
                            x // 2 : (x + w + 1) // 2,
                        ] = reduced
                    done += 1
                    if done == count or done % 32 == 0:
                        progress(done / count)
                    yield np.ascontiguousarray(tile)

    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".levels-") as scratch:
        previous = following = None
        try:
            with tifffile.TiffWriter(path, bigtiff=True, ome=True) as writer:
                for level, (lw, lh) in enumerate(sizes):
                    if level + 1 < len(sizes):
                        nw, nh = sizes[level + 1]
                        following = np.memmap(
                            Path(scratch) / str(level),
                            dtype=slide.dtype,
                            mode="w+",
                            shape=(planes, nh, nw) + ((3,) if slide.rgb else ()),
                        )

                    shape = (
                        ((planes,) if planes > 1 else ())
                        + (lh, lw)
                        + ((3,) if slide.rgb else ())
                    )
                    writer.write(
                        tiles(lw, lh, previous, following),
                        shape=shape,
                        dtype=slide.dtype,
                        tile=(TILE, TILE),
                        photometric="rgb" if slide.rgb else "minisblack",
                        compression="deflate",
                        maxworkers=1,
                        **level_options(level, sizes, metadata, reference["mpp"]),
                    )
                    if previous is not None:
                        previous._mmap.close()
                        Path(previous.filename).unlink()
                    previous, following = following, None
        finally:
            for mapped in (previous, following):
                if mapped is not None:
                    mapped._mmap.close()


def write_merged(path, staging, plans, progress):
    """Stack each aligned pyramid level, including RGB samples, as named OME channels."""
    reference = plans[0].reference
    sizes = pyramid_sizes(reference["width"], reference["height"])
    channels = []
    colors = []
    with ExitStack() as stack:
        inputs = []
        for i, plan in enumerate(plans):
            reader = stack.enter_context(closing(OmeTiff(staging / plan.filename, 0)))
            inputs.append(reader)
            colors.extend(
                ["#ff0000", "#00ff00", "#0000ff"]
                if reader.rgb
                else reader.colors or [None] * len(reader.names)
            )
            for c, label in enumerate(reader.names):
                channels.append(
                    {
                        "name": f"{i + 1:02d} {plan.source['title']} · {label}",
                        "slide": plan.source["id"],
                        "channel": c,
                        "sourceName": label,
                        "alignedFile": plan.filename.as_posix(),
                    }
                )
        dtype = np.result_type(*[r.dtype for r in inputs])
        mpp = reference["mpp"]
        metadata = pixel_metadata(
            "CYX", plans[0].region, mpp, [c["name"] for c in channels], colors
        )
        n = len(channels)
        total = n * sum(math.ceil(w / TILE) * math.ceil(h / TILE) for w, h in sizes)
        done = 0

        def tiles(level, w, h):
            nonlocal done
            for r in inputs:
                array = r.levels[level]
                for c in range(len(r.names)):
                    for y in range(0, h, TILE):
                        for x in range(0, w, TILE):
                            selectors = {
                                "C": c,
                                "S": c,
                                "Y": slice(y, y + TILE),
                                "X": slice(x, x + TILE),
                            }
                            tile = array[tuple(selectors[a] for a in r.axes)]
                            done += 1
                            if done % 32 == 0 or done == total:
                                progress(done / total)
                            yield np.ascontiguousarray(tile, dtype=dtype)

        with tifffile.TiffWriter(path, bigtiff=True, ome=True) as writer:
            for level, (w, h) in enumerate(sizes):
                writer.write(
                    tiles(level, w, h),
                    shape=(n, h, w),
                    dtype=dtype,
                    photometric="minisblack",
                    compression="deflate",
                    tile=(TILE, TILE),
                    maxworkers=1,
                    **level_options(level, sizes, metadata, mpp),
                )
    return channels
