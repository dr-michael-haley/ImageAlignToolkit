"""Bounded region resampling and tiled, lossless OME-BigTIFF pyramid export."""

import math
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path

import numpy as np
import tifffile
from scipy.ndimage import map_coordinates

from readers import OmeTiff, crop_level_size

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


def output_grids(reference):
    """Resolve the selected reference grids before opening an output file."""
    w, h = reference["width"], reference["height"]
    chosen = reference.get("outputLevels")
    if chosen is None:
        return [
            {"level": i, "size": [a, b], "scaleXY": [2**i, 2**i]}
            for i, (a, b) in enumerate(pyramid_sizes(w, h))
        ]
    levels = reference["levels"]
    if len(levels) == 1:
        sizes = [(w, h)]
        while max(sizes[-1]) > 1:
            sizes.append(tuple((v + 1) // 2 for v in sizes[-1]))
    else:
        sizes = [crop_level_size(reference, i) for i in range(len(levels))]
    if (
        not isinstance(chosen, list)
        or not chosen
        or any(type(i) is not int or not 0 <= i < len(sizes) for i in chosen)
        or len({sizes[i] for i in chosen}) != len(chosen)
    ):
        raise ValueError(
            "Choose at least one distinct output resolution available for the reference box"
        )
    return [
        {
            "level": i,
            "size": list(sizes[i]),
            "scaleXY": [w / sizes[i][0], h / sizes[i][1]],
        }
        for i in sorted(chosen)
    ]


class SampleGrid:
    """A bounded window of native pixels with optional area reduction for flat inputs."""

    def __init__(self, crop, spacing, order, level=None):
        self.source = crop.source
        dims = self.source.level_dimensions
        crop_size = np.array([crop.width, crop.height])
        # Labels must come from original class IDs. Intensity data can use scanner overviews.
        self.level = (
            level
            if level is not None
            else max(
                (
                    i
                    for i in range(len(dims))
                    if order
                    and np.all(
                        crop_size / spacing
                        <= crop_size / self.source.level_spacing(i) + 0.51
                    )
                ),
                default=0,
            )
        )
        self.step = np.array(self.source.level_spacing(self.level))
        self.factor = (
            max(1, int(spacing / max(self.step))) if order and level is None else 1
        )
        left, top = np.floor(np.array([crop.x, crop.y]) / self.step).astype(int)
        end = np.minimum(
            dims[self.level],
            np.ceil(
                np.array([crop.x + crop.width, crop.y + crop.height]) / self.step
            ).astype(int),
        )
        self.offset = np.array([left, top])
        self.extent = end - self.offset
        self.width, self.height = (self.extent + self.factor - 1) // self.factor
        self.rgb, self.dtype = crop.rgb, crop.dtype

    def coordinates(self, points):
        native = (points + 0.5) / self.step - self.offset
        return np.clip(native / self.factor - 0.5, 0, [self.width - 1, self.height - 1])

    def read(self, rect, size, channel):
        x, y, w, h = rect
        f = self.factor
        if f == 1:
            return self.source.read_native(
                self.level,
                (int(x + self.offset[0]), int(y + self.offset[1]), w, h),
                channel,
            )
        # Sum aligned bins in bounded native blocks. A single very coarse output pixel
        # may cover more source pixels than fit in one block.
        shape = (h, w) + ((3,) if self.rgb else ())
        sums = np.zeros(shape, np.float64)
        x0, y0 = x * f, y * f
        x1, y1 = np.minimum([(x + w) * f, (y + h) * f], self.extent)
        for top in range(y0, y1, 1024):
            for left in range(x0, x1, 1024):
                bw, bh = min(1024, x1 - left), min(1024, y1 - top)
                data = self.source.read_native(
                    self.level,
                    (
                        int(self.offset[0] + left),
                        int(self.offset[1] + top),
                        int(bw),
                        int(bh),
                    ),
                    channel,
                )
                ix = np.r_[0, np.arange(f - left % f, bw, f, dtype=int)]
                iy = np.r_[0, np.arange(f - top % f, bh, f, dtype=int)]
                block = np.add.reduceat(
                    np.add.reduceat(data, iy, axis=0, dtype=np.float64), ix, axis=1
                )
                bx, by = left // f - x, top // f - y
                sums[by : by + len(iy), bx : bx + len(ix)] += block
        areas = np.minimum(f, y1 - np.arange(y0, y1, f))[:, None] * np.minimum(
            f, x1 - np.arange(x0, x1, f)
        )
        values = sums / (areas[..., None] if self.rgb else areas)
        return (np.rint(values) if self.dtype.kind in "iu" else values).astype(
            self.dtype
        )


def grid_sampler(crop, reference, mapping, grid, order):
    scale = np.array(grid["scaleXY"])
    center = np.array([reference["width"], reference["height"]]) / 2
    # Estimate the source sampling density once per grid to keep tiles consistent.
    basis = center + np.array([[0.0, 0.0], [scale[0], 0.0], [0.0, scale[1]]])
    transformed = mapping(basis) if mapping else basis
    spacing = np.linalg.svd(transformed[1:] - transformed[0], compute_uv=False).min()
    ref_level = (
        grid["level"] if mapping is None and len(reference["levels"]) > 1 else None
    )
    source = SampleGrid(crop, max(1.0, spacing), order, ref_level)

    def transform(points):
        fixed = (points + 0.5) * scale - 0.5
        moving = np.round(mapping(fixed) if mapping else fixed, 8)
        valid = ((moving >= 0) & (moving <= [crop.width - 1, crop.height - 1])).all(
            axis=1
        )
        coords = source.coordinates(moving + [crop.x, crop.y])
        coords[~valid] = -1
        return coords

    return source, transform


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


def level_options(level, sizes, metadata, mpp, scale):
    options = (
        {"subfiletype": 1}
        if level
        else {"subifds": len(sizes) - 1, "metadata": metadata}
    )
    if all(mpp):
        options.update(
            resolution=tuple(10000 / (v * s) for v, s in zip(mpp, scale)),
            resolutionunit="CENTIMETER",
        )
    return options


def write_pyramid(path, slide, reference, mapping, interpolation, progress):
    planes = 1 if slide.rgb else len(slide.names)
    grids = output_grids(reference)
    sizes = [g["size"] for g in grids]
    custom = reference.get("outputLevels") is not None
    mpp = reference["mpp"]
    axes = "YXS" if slide.rgb else ("CYX" if planes > 1 else "YX")
    metadata = pixel_metadata(
        axes,
        slide.title,
        [v * s if v else None for v, s in zip(mpp, grids[0]["scaleXY"])],
        None if slide.rgb else slide.names,
        getattr(slide, "colors", None),
    )
    count = planes * sum(math.ceil(w / TILE) * math.ceil(h / TILE) for w, h in sizes)
    done = 0

    def tiles(lw, lh, previous, following, sampler):
        nonlocal done
        for c in range(planes):
            for y in range(0, lh, TILE):
                for x in range(0, lw, TILE):
                    w, h = min(TILE, lw - x), min(TILE, lh - y)
                    if sampler:
                        tile = sample(
                            *sampler,
                            None if slide.rgb else c,
                            x,
                            y,
                            w,
                            h,
                            int(interpolation != "nearest"),
                        )
                    elif previous is None and mapping is None:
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
                    if not custom and level + 1 < len(sizes):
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
                    sampler = None
                    if custom and grids[level]["level"] != 0:
                        sampler = grid_sampler(
                            slide,
                            reference,
                            mapping,
                            grids[level],
                            int(interpolation != "nearest"),
                        )
                    writer.write(
                        tiles(lw, lh, previous, following, sampler),
                        shape=shape,
                        dtype=slide.dtype,
                        tile=(TILE, TILE),
                        photometric="rgb" if slide.rgb else "minisblack",
                        compression="deflate",
                        maxworkers=1,
                        **level_options(
                            level, sizes, metadata, mpp, grids[level]["scaleXY"]
                        ),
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
    grids = output_grids(reference)
    sizes = [g["size"] for g in grids]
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
            for c, label in enumerate(plan.source["outputChannels"]):
                channels.append(
                    {
                        "name": f"{i + 1:02d} {plan.source['outputTitle']} · {label}",
                        "slide": plan.source["id"],
                        "channel": c,
                        "sourceName": plan.source["channels"][c],
                        "alignedFile": plan.filename.as_posix(),
                        **({"linkedTo": plan.linked_to} if plan.linked_to else {}),
                    }
                )
        dtype = np.result_type(*[r.dtype for r in inputs])
        mpp = reference["mpp"]
        metadata = pixel_metadata(
            "CYX",
            plans[0].region,
            [v * s if v else None for v, s in zip(mpp, grids[0]["scaleXY"])],
            [c["name"] for c in channels],
            colors,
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
                    **level_options(
                        level, sizes, metadata, mpp, grids[level]["scaleXY"]
                    ),
                )
    return channels
