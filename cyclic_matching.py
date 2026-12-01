"""CPU adaptation of the CyclicIF spatiomic phase/SIFT registration workflow."""

import cv2
import numpy as np
from scipy.ndimage import map_coordinates, shift
from skimage.metrics import structural_similarity
from skimage.registration import phase_cross_correlation


def project_points(matrix, points):
    xy = points @ matrix[:2, :2].T + matrix[:2, 2]
    return xy / (points @ matrix[2, :2] + matrix[2, 2])[:, None]


def _refine(fixed, coarse):
    detector = cv2.SIFT_create(nfeatures=8000)
    features = [
        detector.detectAndCompute(np.uint8(np.rint(np.clip(im, 0, 1) * 255)), None)
        for im in (fixed, coarse)
    ]
    (fk, fd), (mk, md) = features
    if min(len(fk), len(mk)) < 4:
        raise ValueError("Too few SIFT features")
    matcher = cv2.FlannBasedMatcher({"algorithm": 1, "trees": 5}, {"checks": 50})
    pairs = [
        a for a, b in matcher.knnMatch(fd, md, k=2) if a.distance < 0.75 * b.distance
    ]
    if len(pairs) < 4:
        raise ValueError("Too few distinct feature matches")
    dst = np.float32([fk[m.queryIdx].pt for m in pairs])
    src = np.float32([mk[m.trainIdx].pt for m in pairs])
    h, mask = cv2.findHomography(src, dst, cv2.RANSAC, 3.0)
    if h is None or not np.isfinite(h).all() or abs(np.linalg.det(h)) < 1e-10:
        raise ValueError("Singular feature fit")
    return h, int(mask.sum())


def _check_geometry(matrix, shape):
    h, w = shape
    corners = np.float64([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]])
    denom = corners @ matrix[2, :2] + matrix[2, 2]
    if abs(denom).min() < 1e-8 or denom.min() * denom.max() <= 0:
        raise ValueError("Projective horizon crosses the crop")
    polygon = project_points(matrix, corners).astype(np.float32)
    if (
        not cv2.isContourConvex(polygon)
        or not 0.5 < cv2.contourArea(polygon, oriented=True) / ((w - 1) * (h - 1)) < 2
    ):
        raise ValueError("Implausible change in crop area or orientation")


def _large_quality_warp(moving, matrix, shape):
    """Sample the moving image and its support without OpenCV's short-coordinate limit."""
    inverse = np.linalg.inv(matrix)
    image = np.empty(shape, moving.dtype)
    valid = np.empty(shape, bool)
    height, width = moving.shape
    for top in range(0, shape[0], 512):
        for left in range(0, shape[1], 512):
            tile = np.s_[top : top + 512, left : left + 512]
            y, x = np.indices(image[tile].shape, dtype=np.float64)
            x += left
            y += top
            denominator = inverse[2, 0] * x + inverse[2, 1] * y + inverse[2, 2]
            with np.errstate(divide="ignore", invalid="ignore"):
                mx = (inverse[0, 0] * x + inverse[0, 1] * y + inverse[0, 2]) / denominator
                my = (inverse[1, 0] * x + inverse[1, 1] * y + inverse[1, 2]) / denominator
            valid[tile] = (
                (mx >= -0.5) & (mx < width - 0.5)
                & (my >= -0.5) & (my < height - 0.5)
            )
            # Map positions outside the interpolation footprint (including projective
            # poles) to a finite coordinate with constant zero padding.
            mx = np.clip(np.nan_to_num(mx, nan=-1), -1, width)
            my = np.clip(np.nan_to_num(my, nan=-1), -1, height)
            image[tile] = map_coordinates(moving, [my, mx], order=1, mode="grid-constant")
    return image, valid


def _quality(fixed, moving, transforms):
    h, w = fixed.shape
    valid = np.ones((h, w), np.uint8)
    large = max(*fixed.shape, *moving.shape) >= 32767
    source = None if large else np.ones(moving.shape, np.uint8)
    images = []
    for matrix in transforms:
        if large:
            image, support = _large_quality_warp(moving, matrix, fixed.shape)
            valid &= support
            images.append(image)
        else:
            valid &= cv2.warpPerspective(source, matrix, (w, h), flags=cv2.INTER_NEAREST)
            images.append(cv2.warpPerspective(moving, matrix, (w, h)))
    # Score the same tissue at all three stages, excluding padding and SSIM windows
    # that touch an unsupported pixel.
    my, mx = max(3, round(0.12 * h)), max(3, round(0.12 * w))
    valid[:my] = valid[-my:] = 0
    valid[:, :mx] = valid[:, -mx:] = 0
    mask = cv2.erode(valid, np.ones((7, 7), np.uint8)).astype(bool)
    if not mask.any() or np.ptp(fixed[mask]) == 0:
        return [None] * len(transforms)
    return [
        float(
            structural_similarity(fixed, img, data_range=1.0, full=True)[1][mask].mean()
        )
        for img in images
    ]


def match(project, slides, channels, sizes, *, phase_only=False):
    full = np.array([[s["width"], s["height"]] for s in slides])
    # Match at a common physical pitch. With missing calibration assume equal
    # native pixel spacing, as in the notebook. Preserve differing fields of view.
    mpp = np.array([s["mpp"] for s in slides], dtype=float)
    calibrated = np.isfinite(mpp).all() and (mpp > 0).all()
    if not calibrated:
        mpp = np.ones((2, 2))
    pitch = (mpp * full / sizes).max(axis=0)
    sizes = np.maximum(1, np.rint(full * mpp / pitch).astype(int))
    w, h = sizes.max(axis=0)
    if min(sizes.ravel()) < 8:
        raise ValueError("Choose matching crops with at least 8 pixels per side.")
    images = []
    grids = []
    for slide, channel, size, scale in zip(slides, channels, sizes, sizes / full):
        with project.locks[slide["id"]]:
            raw = project.reader(slide["id"]).read_detail(
                slide["box"],
                tuple(int(n) for n in size),
                channel,
                slide.get("matchLevel"),
                exact=True,
            )
        raw = raw.astype(np.float32)
        if slide["rgb"]:
            raw = -(raw @ np.float32([0.299, 0.587, 0.114]))
        if not np.isfinite(raw).all():
            raise ValueError("Matching channel contains nonfinite pixels")
        lo, hi = np.percentile(raw, [0.5, 99.8])
        if hi <= lo:
            raise ValueError(
                "Matching channel has no contrast after percentile clipping"
            )
        images.append(np.clip((raw - lo) / (hi - lo), 0, 1).astype(np.float32))
        sx, sy = scale
        grids.append(
            np.array([[sx, 0, (sx - 1) / 2], [0, sy, (sy - 1) / 2], [0, 0, 1]])
        )
    fixed, moving = images
    a, b = [
        np.pad(img, ((0, h - img.shape[0]), (0, w - img.shape[1]))) for img in images
    ]
    delta = phase_cross_correlation(a, b, upsample_factor=10)[0]
    if not np.isfinite(delta).all():
        raise ValueError("Phase correlation could not estimate a translation")
    trans = np.eye(3)
    trans[:2, 2] = delta[::-1]
    reason = ""
    inliers = 0
    forward = trans
    model = "phase translation"
    if not phase_only:
        try:
            cv2.setRNGSeed(0)
            refinement, inliers = _refine(a, shift(b, delta, mode="constant"))
            forward = refinement @ trans
            _check_geometry(forward, moving.shape)
            _check_geometry(np.linalg.inv(forward), fixed.shape)
            model = "homography"
        except (ValueError, cv2.error, np.linalg.LinAlgError) as error:
            forward = trans
            reason = str(error)
            model = "translation fallback"
            inliers = 0
    transforms = (np.eye(3), trans) if phase_only else (np.eye(3), trans, forward)
    scores = _quality(fixed, moving, transforms)
    if scores[-1] is None or scores[-1] + 1e-6 < max(scores[:-1]):
        reason = (
            reason + "; " if reason else ""
        ) + "Review similarity on the shared field"
    native = np.linalg.inv(grids[0]) @ forward @ grids[1]
    return {
        "model": model,
        "reviewReason": reason,
        "needsReview": bool(reason),
        "featureInliers": inliers,
        "matchingSSIM": {
            "before": scores[0],
            "translation": scores[1],
            "final": scores[-1],
        },
        "shiftMatchingYX": delta.tolist(),
        "movingToFixedCropMatrix": native.tolist(),
        "matchingSizesXY": sizes.tolist(),
        "usedPhysicalSpacing": bool(calibrated),
    }
