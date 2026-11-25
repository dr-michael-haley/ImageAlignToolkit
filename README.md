# ImageAlignToolkit

Register tissue sections to a reference crop using manual landmarks, VALIS automatic matching, or both. The static HTML/JavaScript editor uses two OpenSeadragon canvases with the navigation, colours and tile conventions of SlideScannerBrowser. The workstation opens the original scans, serves display tiles, previews each fit and writes the registered pyramids. Each moving slide keeps its own method, transformation and landmark observations.

## Start on a facility workstation

Install once with a 64-bit Python 3.12 environment. On Windows, run these commands from the ImageAlignToolkit directory.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
```

With uv, the equivalent setup is `uv venv --python 3.12` followed by `uv pip install -r requirements.txt`. The readers install from Python wheels on supported platforms. The Windows setup also uses Tk for the folder pickers.

**Double-click `Start-ImageAlignToolkit.cmd`.** Select the folder containing the scans and a destination for the results. The browser opens when the slides have been indexed. Keep the terminal open through export. The folder can contain subdirectories. Keep each scanner file with its original companions.

To bring your own scans into an open session, choose **Add slides**. Select one or more `.mrxs`, `.vsi` or TIFF files, choose a folder, or expand **Enter workstation paths** to paste paths on the compute machine. For `sample.mrxs`, keep the `sample/` folder beside the marker. For an external-pyramid `sample.vsi`, keep `_sample_/` with its ETS files beside the marker. The workstation reads those files in place. You can add more slides while working on a region.

For an explicit workstation session, including a remote desktop session on the facility server, run the following command and open the printed local URL.

```powershell
.\.venv\Scripts\python register.py serve --slides "D:\Study\Slides" --output "D:\Study\Registered"
```

The service listens on loopback. The default port is 8765. Use `--port 0` to select an available port. A session accepts one run at a time. **Save experiment** downloads the entire editable queue, including unfinished and held sections.

## Plan an alignment experiment

For example, a reference scan contains tissue sections A and B. Section A also has two microscope images, and section B has a third. Create two section jobs using the same reference slide. In job A, choose the two microscope images and draw the reference box around section A. In job B, select the third image and draw a fresh box around section B. Each job has its own reference landmarks. Each moving image has its own box, matches, transformation and resampling settings.

1. **Slides** lists the indexed images. Choose **Use as reference** on a slide, name the section, select its moving images and open the landmark editor.
2. **Landmark editor** is where you draw boxes, place matches and preview individual fits. Switch moving images using the selector above the right viewer. **Set moving slides** edits the membership of the current section. **New region** creates a section with a fresh landmark set.
3. **Job queue** shows a thumbnail of each chosen crop, its source, size and origin, and the paired landmark count for each moving image. Thumbnails use RGB or the selected single channel. The workstation reads the selected rectangle directly. The offline editor takes its crop from the embedded overview. **Edit pair** opens that exact section and moving image. Reorder sections with **Up** and **Down**, or use **Set up**, **Copy** and **Remove**. Clear **Include** to hold a section. A copied job starts on hold and keeps its boxes and matches.
4. **Registration & output** lets you review the method, transformation and interpolation for each moving slide. The optional merged pyramid and output subfolder apply to the selected section. Set the experiment name and the workstation destination, then select **Run queued sections**. The worker checks the included jobs and their landmark geometry before accepting the run.

The workstation saves the submitted queue to `experiment.json` in a new timestamped experiment folder. It runs the included sections sequentially. Each completed section folder contains its pyramids, `job.json` and `results.json`. The default folder names use the positions in the queue, including held positions. `run.json` records section outcomes and errors as the run progresses. If a reader or export fails on one section, completed sections remain available and the worker proceeds to the next included section.

For an overnight run, keep the workstation process running and the compute machine awake. You can close the browser and return to the same workstation URL. **Registration & output → Open submitted queue** restores the submitted setup. Changes in the editor apply to the next run. After a workstation restart, use **Open experiment** with the saved JSON, review `run.json`, and include the sections you want to run again. Each new run writes a separate output folder.

A saved workstation experiment includes the paths to its scanner files. Opening it in a fresh workstation session adds those files to the slide library if they are still accessible. If you moved the files, use **Add slides** to open them from the new location, then open the experiment.

## Register tissue regions

1. Select the **reference slide** and a moving slide. Click **Draw box** above each view and drag between opposite corners around the corresponding tissue. The two boxes can have different positions and sizes. **Enter bounds** accepts exact level-zero X, Y, width and height values and offers an explicit whole-slide selection. **Fit box** zooms to the selected region.
2. Click a recognisable feature inside the reference box, then its match inside the moving box. Scroll to zoom and drag to pan independently. On a focused viewer, Enter places or selects a point at the viewport centre. Spread pairs around the tissue and include distinctive internal features. Redrawing a box preserves its landmarks. The editor asks you to move or remove any point that would be excluded.
3. To correct a point, select its numbered marker or its row, then click the corrected position. **New point** ends the selection. **Unpair** removes the observation from the current moving slide. **Delete point** removes the reference landmark and its observations across slides.
4. For another scan of the same tissue, switch the moving slide, draw its box, select an existing reference landmark and click its match. Each moving box includes that slide in the region job. Use **Enter bounds → Remove moving slide from this region** to exclude it. For another tissue section, choose **New region** and draw a fresh set of boxes. You can reuse the same slides, change their roles, rename the region and switch between jobs with the region selector.
5. Use **Preview alignment** on each moving slide. Sweep the opacity slider to compare tissue boundaries and internal structures. The displayed RMS measures the fit on the supplied pairs in moving-slide pixels. Independently identifiable structures between the landmarks provide a separate check of the alignment.
6. On **Registration & output**, choose linear interpolation for intensity images or nearest neighbour for discrete labels. Each included section produces `reference.ome.tif` and an aligned OME-TIFF for each moving box, all on that section’s reference grid. The section’s `results.json` records region names, source and reference boxes, filenames and fit residuals.

### Fluorescence display and merged export

Expand **Image & channels** underneath either slide. The reference and moving panes have independent settings. Choose **Overlay channels**, **Single channel · colour** or **Single channel · grayscale**. Select a channel name to adjust its histogram. Its checkbox controls overlay visibility and its colour chip opens the microscope palette and custom colour picker. **Reset colours** restores the recorded colours or the dye-name matches, including DAPI, FITC, Texas Red, Cy dyes and common Alexa Fluor and DyLight labels.

The histogram samples an overview in source intensity units. Set the black and white points using the sliders or enter exact values. **Auto** sets the selected channel’s window, **Auto visible** adjusts the visible overlay channels, and **Undo auto** restores the previous windows. RGB slides start with linked contrast. **Adjust RGB channels separately** exposes their components. **Retain settings across slides** applies matching channel names on first opening another slide of the same kind and pixel type in that pane. Revisiting a slide restores its pane-specific settings. **Save experiment** stores both viewers’ settings. The alignment preview uses the current windows and colours.

Each viewer also has native **1:1** zoom, calibrated **4×**, **10×**, **20×** and **60×** display presets, 90° rotation and full screen. Presets use the recorded objective and pixel size when available, the SlideScannerBrowser VS200 6.5 µm sensor reference for unlabelled 16-bit fluorescence VSI objectives, or its generic 10× at 1 µm per screen pixel reference. Landmarks stay in the slide’s original coordinates.

To put all registered channels in one file, enable **Also save a merged OME-TIFF for this region** before building the pyramids. Each enabled region gains a `merged.ome.tiff` alongside the individual slide files. The merged pyramid contains one scalar plane per channel on the cropped reference grid. It lists the reference channels first, followed by each moving slide in job order. Each channel label includes its source slide, and `results.json` records the original channel index and name. Brightfield RGB contributes separate red, green and blue planes. Hidden channels are included. Display colours and contrast adjustments have no effect on the exported intensities.

When sources have different pixel types, the merged file uses a common type that preserves their aligned values. For example, mixing 8-bit MRXS with 16-bit unsigned VSI produces a uint16 stack. The merge reads tiles from the completed aligned pyramids at each resolution, so each moving image is resampled only once.

## Static editor and separate compute

Use a portable workspace when landmark placement and export happen on different machines. Prepare it once on a machine with access to the original scans.

```bash
python register.py prepare study.workspace.json --slides /data/study/slides
```

Copy the `web/` directory and the workspace JSON to the annotation computer. Open `web/index.html` in a browser and choose **Open overview JSON**. Newly prepared workspaces include compressed overview samples in source intensity units (up to 1,400 pixels on the longest side), channel histograms, dimensions, relative dataset paths and source signatures. Older JPEG-only workspaces open with controls labelled in 8-bit preview units. Prepare a new workspace for native-unit controls offline. Use the workstation session for native-resolution zoom and fitted previews.

Save the job JSON, then run it on the compute server. Supply the project folder or list individual scanner files and folders after `--slides`. Keep companion folders beside each marker. The worker can match a relocated source when its filename, series, metadata and signature identify it uniquely.

```bash
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python register.py run study.experiment.json \
  --slides /data/study/slides --output /scratch/study/registered
```

The editor and CLI use the existing `pyramid-register/experiment/1` schema, so saved experiments open directly in ImageAlignToolkit. It stores ordered region jobs, inclusion flags, per-section subfolders, the output destination and viewer settings. The CLI uses its explicit `--output` as the destination. Workstation experiments also store paths to the source files so **Open experiment** can reopen accessible scans. The worker verifies source identity against the saved descriptors.

Each version 2 region job stores a reference box and one box per moving slide as integer `[x, y, width, height]` in level-zero scene coordinates. The left and top pixels are included, and the first pixel beyond the right or bottom edge is excluded. Earlier region jobs, batch files and version 1 whole-slide jobs still open and run. Saving them from the editor produces an experiment file.

The JSON also stores each dataset/series identifier, scanner crop origin, dimensions, calibration, dtype, channel list, source signature, reference landmarks, per-slide matches and resampling settings. The source signature samples the main file and records companion paths and sizes. Keep the source data immutable during a session. The worker checks job descriptors against the indexed inputs before export.

## Input and output geometry

| Input | Reader and pixel representation |
| --- | --- |
| MRXS | OpenSlide reads the marker and matching data folder. Brightfield uses 8-bit RGB. For fluorescence, the reader recovers up to three named 8-bit filters packed into a single image group, using the scanner’s channel order and colours. For multiple groups, higher bit depths or unidentified storage layouts, export a channel-preserving OME-TIFF from the scanner first. Coordinates use the OpenSlide tissue bounds offset. [MIRAX channel layout](https://openreadout.github.io/openreadout/formats/mirax.html#channels) |
| Olympus VSI | SlideIO reads each main 2D scene and its ETS companions. Each scene is selectable separately. All same-type fluorescence channels are exported as named planes at their source precision, including uint16. |
| Pyramidal OME-TIFF | tifffile and Zarr read rectangular regions from the selected series and pyramid level. Accepted inputs include grayscale, planar channels and RGB. The output preserves the moving pixel type and channel names exposed by the reader. |

The supported scalar types are uint8, uint16, int8, int16, int32, float32 and float64. Non-singleton Z and time axes require a separately prepared 2D input. Associated label/macro images from MRXS and VSI stay outside the registration. Export carries the spatial calibration and channel metadata described above. Vendor-specific acquisition metadata remains in the originals.

Landmarks are stored as zero-based **pixel centres** `[x, y]` in the level-zero scene. The worker subtracts each box origin before fitting, so the B-spline lattice spans the selected reference region. Output pixel `[0, 0]` corresponds to the top-left reference-box pixel. The inverse map samples level zero inside the moving box and fills pixels beyond it with zero. A cropped reader translates each request back into scanner coordinates. The fit, preview and export use the same box geometry. Rigid and similarity constraints are in pixel coordinates.

| Transform | Minimum pairs | Fit |
| --- | ---: | --- |
| Translation | 1 | Mean point displacement |
| Rigid | 2 | Rotation and translation |
| Similarity | 2 | Rigid motion and uniform scale |
| Affine | 3 | General linear map and translation |
| Thin-plate spline | 3 | Interpolating 2D radial-basis spline with affine polynomial |
| Cubic B-spline | 6 | Affine baseline plus regularised cubic tensor-product displacement |

Affine and spline fitting require non-collinear pairs. The cubic B-spline uses a uniformly spaced lattice with 2–8 intervals per axis, selected from the number of landmarks. The coefficient fit penalises second differences and uses a small ridge term. It can leave a residual at the control points. Sparse landmarks provide limited information about extrapolation near the slide edges.

### Compute and storage

The worker streams 256 × 256 output tiles. It bounds the source region for each tile and subdivides regions with a large spatial stretch. Pyramid reductions are computed from the aligned pixels. Intensity pyramids use 2 × 2 means with edge replication and label pyramids use nearest samples. Intermediate reduced levels are disk-backed in the output directory. Moving slides run sequentially.

For one output, let **B** be reference-box width × height × channels × bytes per sample. Allow space for the output pyramid (approximately 4B/3 before compression) and scratch (approximately 5B/16 at peak for two reduced levels). Count the reference crop once per region and an aligned crop for each moving slide. For five uint16 channels, a 10,000 × 10,000 box has about 0.93 GiB of base pixels, compared with 93 GiB for a 100,000 × 100,000 slide.

### Optional VALIS registration

On Windows, run **Setup-VALIS.cmd** in the ImageAlignToolkit folder once, then start the updated workstation as usual. The installer uses uv, or Python 3.11 and pip, to create a separate `.venv-valis`. It installs the VALIS 1.2.0 package and the binary libvips wheel, then tests the matcher on an image with a known displacement. The first import downloads upstream model weights, including DISK and LightGlue, even when using the CPU SIFT matcher. Run setup under the workstation account, or set `TORCH_HOME` to a cache accessible to the accounts that run jobs. The matching path uses the existing scanner readers and requires neither Conda nor a running JVM.

For a shell installation, run the commands below from ImageAlignToolkit. On Windows, substitute `.venv-valis/Scripts/python.exe` for `.venv-valis/bin/python`. A facility with an existing compatible environment can set `IMAGE_ALIGN_TOOLKIT_VALIS_PYTHON` to its absolute Python executable before launching the workstation or CLI.

```sh
uv venv --python 3.11 .venv-valis
uv pip install --python .venv-valis/bin/python -r requirements-valis.txt
.venv-valis/bin/python valis_worker.py --check
```

Choose the method for each moving slide in **Landmark editor** or **Registration & output**.

| Method | What it fits |
| --- | --- |
| Manual landmarks | The selected landmark transform, including cubic B-spline. This is the default for existing jobs. |
| Landmarks + VALIS refinement | First fits the selected landmark transform. VALIS matches the reference crop to a moving overview warped by that fit. A residual similarity corrects translation, rotation and uniform scale. The correction can move manual landmarks. |
| VALIS automatic similarity | Matches the two selected crops directly and fits a similarity. Landmark pairs are optional and, when supplied, provide a check on the fit. |

In **Registration & output**, choose a matching channel on each fluorescent slide. DAPI is selected when present, otherwise the first channel. RGB slides use inverted luminance for brightfield tissue. Windowing for matching is independent of the viewer. Choose **Preview alignment** to check tissue boundaries and interior features with the opacity slider. The preview gives the feature inlier count and RMS in matching-image pixels. With manual pairs it also reports landmark RMS in full-resolution moving pixels, including the value before refinement. These are fit diagnostics. Inspect structures away from the fitted matches to judge accuracy.

The matcher operates on crop overviews up to 1,024 pixels on the longer edge. It uses OpenCV SIFT descriptors, VALIS descriptor matching and outlier filtering, and a robust similarity fit. It requires six distinct inliers spanning at least 1% of each matching image. A failed fit records a section error and the experiment worker proceeds to the next section. The facility can return to the saved queue, adjust its boxes, channels or landmarks, and rerun that section.

The worker maps reference pixel centres through the residual correction and then through the landmark map when one is present. The existing exporter samples each original channel with the composed map. A previewed fit is reused for export in the same session while cached. The section’s `results.json` records the VALIS version, matching channels, overview scales, matrix and fit diagnostics alongside the crop coordinates. The original landmark inputs are in `job.json`.

Upstream VALIS also offers serial alignment, learned feature matchers and dense non-rigid refinement. The two options here implement pairwise feature-based similarity on a fixed reference crop. A later dense refinement could use VALIS’s backward displacement field on that same grid, with separate validation of the deformation. [VALIS registration API](https://valis.readthedocs.io/en/latest/registration.html)

### Relationship to BigWarp

BigWarp provides the two-view landmark interaction and transform choices that motivated this app. Its transform selector includes thin-plate spline, affine, similarity, rotation and translation. ImageAlignToolkit implements its own inverse maps, including a separate cubic B-spline fit, and reads scanner formats through native workstation libraries. The GUI and headless worker run without ImageJ or a JVM. [BigWarp transform implementation](https://github.com/saalfeldlab/bigwarp/blob/1804bb8a7c53ecbf87d705a7e41db106f29e7e71/src/main/java/bigwarp/transforms/BigWarpTransform.java)

Each moving target records a registration `method` separately from its landmark `transform`. The worker dispatches through `REGISTRATION_METHODS` in `project.py`. Each engine returns an inverse coordinate map and fit diagnostics for preview and export.

The bundled OpenSeadragon 6.1.1 asset and its BSD notice come from the SlideScannerBrowser build at commit `4a35450305a7ab2f94033d1540abb10221ce1290`. Scanner decoding runs on the compute side so the viewer and exporter share coordinate origins and channel interpretation. [OpenSeadragon licence](web/vendor/LICENSE-openseadragon.txt)

## Verification

```bash
python -m unittest -v test_registration
```

The regression tests exercise transform direction, nonlinear fits, invalid geometry, multi-slide export, pyramid levels, label and intensity preservation, reference calibration and portable overviews. Queue tests cover held sections, validation, output-folder conflicts, progress records, cleanup and continuation after a failed export.

With the optional worker installed, set `IMAGE_ALIGN_TOOLKIT_TEST_VALIS=1` before running the suite to exercise the real matcher in both modes and verify the individual and merged output pixels.
