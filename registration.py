"""Fit inverse (reference pixel centre -> moving pixel centre) landmark maps."""

import numpy as np
from scipy.interpolate import RBFInterpolator
from scipy.ndimage import map_coordinates

MINIMUM = {
    "translation": 1,
    "rigid": 2,
    "similarity": 2,
    "affine": 3,
    "tps": 3,
    "bspline": 6,
}


def checked_points(pairs, key, slide):
    points = np.asarray([p[key] for p in pairs], dtype=np.float64)
    if points.shape != (len(pairs), 2) or not np.isfinite(points).all():
        raise ValueError(f"Invalid {key} landmarks")
    if (points < 0).any() or (points > [slide["width"] - 1, slide["height"] - 1]).any():
        raise ValueError(f"A {key} landmark lies outside the image")
    if len(np.unique(points, axis=0)) != len(points):
        raise ValueError(f"Two {key} landmarks have the same location")
    return points


def fit(model, pairs, reference, moving):
    if model not in MINIMUM or len(pairs) < MINIMUM[model]:
        raise ValueError(f"Insufficient landmark pairs or unknown transform ({model})")
    fixed = checked_points(pairs, "reference", reference)
    target = checked_points(pairs, "moving", moving)
    center, other = fixed.mean(axis=0), target.mean(axis=0)
    x, y = fixed - center, target - other
    if model == "translation":
        return lambda points: points + (other - center)
    if model in ("rigid", "similarity"):
        u, singular, vt = np.linalg.svd(x.T @ y)
        sign = np.array([1, np.linalg.det(u @ vt)])
        matrix = (u * sign) @ vt
        if model == "similarity":
            matrix *= (singular @ sign) / (x * x).sum()
            if abs(np.linalg.det(matrix)) < 1e-12:
                raise ValueError("Landmarks give a collapsed similarity transform")
        return lambda points: (points - center) @ matrix + other
    if min(np.linalg.matrix_rank(x), np.linalg.matrix_rank(y)) < 2:
        raise ValueError(
            "Spread landmarks across the tissue. These points lie on one line."
        )
    matrix = np.linalg.lstsq(x, y, rcond=None)[0]

    def affine(points):
        return (points - center) @ matrix + other

    if model == "affine":
        if np.linalg.matrix_rank(matrix) < 2:
            raise ValueError("Landmarks give a collapsed affine transform")
        return affine
    if model == "tps":
        # A single isotropic scaling preserves the thin-plate bending metric.
        scale = np.ptp(fixed, axis=0).max()
        rbf = RBFInterpolator(x / scale, y, kernel="thin_plate_spline")
        return lambda points: rbf((points - center) / scale) + other

    # Cardinal cubic tensor-product B-spline displacement on an affine baseline.
    # A one-knot margin gives full cubic support at both image boundaries.
    cells = min(8, max(2, int(np.sqrt(len(fixed) / 3))))
    n = cells + 3
    factor = cells / np.maximum([reference["width"] - 1, reference["height"] - 1], 1)

    def grid(points):
        return (points * factor + 1).T[::-1]

    def evaluate(coefficients, coordinates):
        return map_coordinates(
            coefficients, coordinates, order=3, prefilter=False, mode="nearest"
        )

    coords = grid(fixed)
    identity = np.eye(n * n).reshape(n * n, n, n)
    design = np.column_stack([evaluate(basis, coords) for basis in identity])
    penalty = np.concatenate(
        [np.diff(identity, n=2, axis=axis).reshape(n * n, -1).T for axis in (1, 2)]
    )
    system = np.vstack([design, 0.01 * penalty, 0.001 * np.eye(n * n)])
    rhs = np.zeros((len(system), 2))
    rhs[: len(fixed)] = target - affine(fixed)
    coefficients = np.linalg.lstsq(system, rhs, rcond=None)[0].T.reshape(2, n, n)

    def bspline(points):
        coordinates = grid(points)
        return affine(points) + np.column_stack(
            [evaluate(c, coordinates) for c in coefficients]
        )

    return bspline


def diagnostics(mapping, pairs):
    fixed = np.array([p["reference"] for p in pairs])
    target = np.array([p["moving"] for p in pairs])
    errors = np.linalg.norm(mapping(fixed) - target, axis=1)
    return {
        "rmsMovingPixels": float(np.sqrt(np.mean(errors**2))),
        "maxMovingPixels": float(errors.max()),
    }
