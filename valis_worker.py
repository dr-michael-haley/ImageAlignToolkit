"""Isolated VALIS 1.2 feature worker. Run with --check to exercise the matcher."""

import json
import sys
from pathlib import Path


def match(reference, moving, mask):
    import cv2
    import numpy as np
    from valis import __version__, feature_matcher

    sift = cv2.SIFT_create(nfeatures=1600)
    # Keep features away from the synthetic boundary of a landmark-warped image.
    mask = cv2.erode(mask, np.ones((9, 9), np.uint8))

    def features(image, valid):
        points, descriptors = sift.detectAndCompute(image, valid)
        if len(points) < 6:
            raise ValueError(
                "Too few features. Select a channel and crop with shared tissue structure."
            )
        return np.float32([p.pt for p in points]), descriptors

    fixed_xy, fixed_desc = features(reference, None)
    moving_xy, moving_desc = features(moving, mask)
    matcher = feature_matcher.Matcher(
        metric="euclidean", metric_type="distance", ransac_thresh=3
    )
    try:
        _, matches, _, _ = matcher.match_images(
            desc1=fixed_desc,
            kp1_xy=fixed_xy,
            desc2=moving_desc,
            kp2_xy=moving_xy,
        )
    except (ValueError, IndexError, AttributeError, cv2.error) as error:
        raise ValueError(
            "VALIS could not establish feature correspondences. Review the crop and matching channel on each slide."
        ) from error
    fixed_xy, moving_xy = matches.matched_kp1_xy, matches.matched_kp2_xy
    # SIFT can give several orientations to the same point.
    _, unique = np.unique(fixed_xy, axis=0, return_index=True)
    fixed_xy, moving_xy = fixed_xy[unique], moving_xy[unique]
    failure = "Insufficient spatially distributed feature matches for a similarity fit. Review the crops or use landmarks."
    if len(fixed_xy) < 6:
        raise ValueError(failure)
    matrix, inliers = cv2.estimateAffinePartial2D(
        fixed_xy, moving_xy, method=cv2.RANSAC, ransacReprojThreshold=3
    )
    if matrix is None or not np.isfinite(matrix).all() or int(inliers.sum()) < 6:
        raise ValueError(failure)
    keep = inliers.ravel().astype(bool)
    a, b = fixed_xy[keep], moving_xy[keep]
    for points, image in ((a, reference), (b, moving)):
        if cv2.contourArea(cv2.convexHull(points)) < 0.01 * image.size:
            raise ValueError(failure)
    errors = np.linalg.norm(a @ matrix[:, :2].T + matrix[:, 2] - b, axis=1)
    return {
        "valisVersion": __version__,
        "featureDetector": "SIFT",
        "featureModel": "similarity",
        "inliers": len(a),
        "featureRmsOverviewPixels": float(np.sqrt(np.mean(errors**2))),
        "overviewMatrix": matrix.tolist(),
    }


def main(argument):
    import numpy as np

    if argument == "--check":
        image = np.random.default_rng(21).integers(0, 256, (240, 300), dtype=np.uint8)
        moving = np.roll(image, (4, -7), axis=(0, 1))
        fit = match(image, moving, np.full_like(image, 255))
        if not np.allclose(np.asarray(fit["overviewMatrix"])[:, 2], [-7, 4], atol=0.5):
            raise ValueError("VALIS did not recover the known test displacement")
        print(f"VALIS {fit['valisVersion']} ready ({fit['inliers']} test matches).")
        return
    folder = Path(argument)
    with np.load(folder / "crops.npz", allow_pickle=False) as data:
        result = match(data["reference"], data["moving"], data["mask"])
    (folder / "fit.json").write_text(
        json.dumps(result, allow_nan=False), encoding="utf-8"
    )


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as error:  # noqa: BLE001 - report third-party worker failures to the queue
        sys.exit(f"VALIS matching failed. {type(error).__name__}: {error}")
