# ImageAlignToolkit technical reference

For installation and a first alignment, start with the [Windows quick start](../README.md#quick-start-on-windows). Run the commands in this reference from the root of the checkout.

| Topic | Jump to |
| --- | --- |
| Setting up a workstation | [Updates and shared Windows installations](#workstation-operation) · [Drive shortcuts](#configure-drive-shortcuts) · [Importing files and folders](#importing-files-and-folders) · [Usage reports](#usage-reports) |
| Building an experiment | [Jobs and protocols](#plan-an-alignment-experiment) · [Cyclic IF and linked images](#cyclic-if-sequences) · [Landmarks and crops](#register-tissue-regions) |
| Writing aligned images | [Pyramid levels](#choose-registration-and-output-resolutions) · [Fluorescence and merged export](#fluorescence-display-and-merged-export) · [Geometry and file formats](#input-and-output-geometry) · [Storage estimates](#compute-and-storage) |
| Running and maintaining the software | [Offline editor and CLI](#static-editor-and-separate-compute) · [VALIS setup](#optional-valis-registration) · [Verification](#verification) · [Licences](#licences-and-third-party-notices) |

## Workstation operation

On first launch, `Start-ImageAlignToolkit.cmd` creates the local Python environment and installs the workstation requirements. When the checkout is idle and writable, the launcher checks GitHub for updates to `main`, applies a fast-forward and installs changed requirements. It also updates an existing VALIS environment.

**Shared Windows server or thin clients.** Each person starts `Start-ImageAlignToolkit.cmd` inside their own Windows session. Each launch starts a workstation on its own local port with its own image library and queue. While another workstation or CLI job is open, new sessions use the installed version. A launch during an update waits for maintenance. To return to an existing queue, open the URL printed in that session's console.

To install an update without opening the application, let jobs finish, close the workstation consoles and run `.\Start-ImageAlignToolkit.cmd --update-only` from the installation directory. For a shared checkout with read-only clients, run this once with a maintenance account to prepare the shared environment and checkout lock. Client accounts need read and execute access to the installation and its Python runtime, and write access to their results folders.

If GitHub is unreachable, the launcher uses the installed revision. It also preserves tracked local edits and local commits. Keep experiment JSON, scanner files and output folders in your study directory. For an existing clone with the older launcher, close its workstation and run `git pull --ff-only` once. To migrate an installation unpacked from a ZIP, clone into a new directory and open the saved experiment there.

To start a session with a preloaded slide directory and a specific output location, run the following command from the installation directory. Substitute your own paths and open the local URL printed in the terminal.

```powershell
.\.venv\Scripts\python register.py serve --slides "D:\Study\Slides" --output "D:\Study\Registered"
```

The service listens on loopback. The default port for `register.py serve` is 8765. Use `--port 0` to select an available port. The Windows launcher chooses a port automatically and defaults to `ImageAlignToolkit-results` in your user folder for output. A session accepts one run at a time. **Save experiment** downloads the entire editable queue, including unfinished and held sections.

### Configure drive shortcuts

On Windows, **Shared storage** shows the [default drive shortcuts](../storage-drives.json) in Image import and the folder browser. Available shortcuts also appear in the native Windows file and folder pickers. To choose shortcuts for your installation, run this command once from the ImageAlignToolkit folder.

```powershell
Copy-Item storage-drives.json storage-drives.local.json
```

Edit `storage-drives.local.json` with a text editor and save it as UTF-8. List the drives in display order. For example, this pins a mapped network drive and a local data disk.

```json
[
  {"letter": "R:", "name": "Research slides"},
  {"letter": "D:", "name": "Microscope data", "type": "local"}
]
```

Choose **Refresh** in **Shared storage** to see the changes. Each Windows session checks its own drive mappings. A network shortcut needs its drive letter mapped in Windows, and a local shortcut checks that the drive root is accessible. Use `[]` for an empty shortcut list, or remove the local file to restore the defaults. Other folders remain available through the picker. Everyone using the same installation shares this file, and Git updates preserve it.

## Importing files and folders

In **Image import**, choose the source that matches how the images are stored.

- **Choose image files** selects individual MRXS, VSI, TIFF (including OME-TIFF), PNG or JPEG files.
- **Choose scanner folder** finds MRXS and VSI markers directly in the chosen directory. You can also choose a slide’s companion directory. For example, `sample/` opens its adjacent `sample.mrxs` and `_sample_/` opens `sample.vsi`. Keep each marker and its companions together on disk.
- **Scan folder and subfolders** searches the entire chosen tree for supported images and preselects newly discovered files. Scanner companions are read through their markers. **Enter workstation paths** also accepts absolute file or folder paths, one per line, with recursive discovery for folders.
- **Open overview JSON** loads a prepared workspace for offline editing.

Review the selection by folder, file type or name, then choose **Import selected**. The workstation opens all supported series from each selected file. Files already present in full are marked **In library**. Importing leaves the images available to arrange on the **Jobs** tab.

**Choosing folders.** Click a folder to select it or double-click to open it. **Filter folders by name** matches any part of a subfolder name in the current location, ignoring case. You can also paste a mapped-drive or network path into the address bar and press **Enter** to open it. **Browse in File Explorer…** opens the Windows folder dialog over the workstation browser. Use **Scan folder** to review images throughout a selected folder and its subfolders or **Find scanner slides** to review MRXS and VSI datasets. **Choose image files…** opens the desktop file picker directly.

## Plan an alignment experiment

For example, a reference scan contains tissue sections A and B. Section A also has two microscope images, and section B has a third. Create two section jobs using the same reference slide. In job A, choose the two microscope images and draw the reference box around section A. In job B, select the third image and draw a fresh box around section B. Each job has its own reference landmarks. Each moving image has its own box, matches, transformation and resampling settings.

1. **Image import** opens files and organises the library. Search by filename, image alias or channel. Open **Filters** to browse by folder, file type or job usage. Use **Edit names** to give an image or its channels names for the experiment. The worker writes these names into OME metadata and retains the original channel mapping in `results.json`. **Remove from library** hides selected images from the picker and preserves existing job assignments. Choose **Undo removal**, or filter to **Outside library** and choose **Restore to library**.
2. **Jobs** places the library beside the registration plan. Drag one image into **Reference image** and one or more into **Drop moving images here**. You can also select library rows and use **Use selection** or **Add selected**. Each moving image shows its matching destination. Choose **Section reference** for independent pairs or **Previous round** for a sequence. Drag a round by its handle to change its position, use the up and down arrow keys on the handle, or choose **Move earlier** or **Move later** in its actions menu. Its linked files travel with it.

   Use **New job** to reuse a reference for another tissue section. The job options menu (…) holds the job name, Cyclic IF defaults and **Remove job**. Removing a job discards its assignments, boxes and landmarks and leaves its files available in the library. Each job keeps its colour throughout the workflow. **Configure registration** continues with the current pair. To work on a specific round, open its actions menu and choose **Registration settings** or **Open landmark editor**.
3. **Registration** shows each moving image and its matching destination. **Active protocol** identifies the shared settings for the selected alignment by name and colour. Changing its registration method, fixed or moving input level, landmark transform or interpolation updates every pair using it. Select matching channels for each image pair separately. New jobs inherit the current job’s default protocol. The starting manual fit is **Thin-plate spline**, with a minimum of three non-collinear pairs.

   Choose **Apply to all jobs** to assign the active protocol to every pair and make it the default for future pairs in those jobs, including jobs on hold. **Use for all pairs in this job** and **Choose specific jobs…** give you a narrower scope. Choose **New protocol** to edit a variation independently. When an older experiment used different input levels within a shared protocol, the editor creates a protocol for each distinct level combination to preserve its alignments.

   Check **Pair settings**, choose **Mark pair reviewed**, and use **Next unreviewed** to visit the remaining pairs across jobs. The experiment saves reviews and flags pairs whose registration plan changes. Queue and Output show a review advisory for included jobs. Missing crops, insufficient landmark pairs and invalid landmark geometry block the run and link back to the pair. The job selector shows the job colour and its position. Its arrows switch jobs within the current screen.
4. **Landmark editor** uses the same plan to switch between pairs. Its viewers show the fixed and moving images for that alignment. In a previous-round sequence the fixed image is the preceding acquisition. Draw the crops and place corresponding landmarks for a manual or landmark-refined protocol. With an automatic-only protocol, use the viewers to inspect the tissue, adjust crops and set the display channels.
5. **Preview** opens the selected alignment on the workstation. Choose **Generate preview** and blend the moving image over its fixed image with the opacity slider. For landmark + VALIS or phase correlation + SIFT, **Show result after** selects the first stage or the full protocol. A later round initially compares only that round and its predecessor. Choose **Composed onto section reference** to include all earlier alignments. The plan annotates the previewed steps with their measured fits, including a translation fallback when SIFT requires review.
6. **Queue** shows a thumbnail of each chosen crop, its source, size and origin, and the paired landmark count for each moving image. Thumbnails use RGB or the selected single channel. The workstation reads the selected rectangle directly. The offline editor takes its crop from the embedded overview. **Edit pair** opens that exact section and moving image. Reorder sections with **Up** and **Down**, or use **Edit job**, **Copy** and **Remove**. Clear **Include** to hold a section. A copied job starts on hold and keeps its boxes and matches.
7. **Output & run** holds the per-job export settings and experiment destination. New jobs save a merged OME-TIFF by default. Clear the checkbox to export only the separate images. **Apply output settings to all jobs** copies the current output level selection and merged OME-TIFF setting to every configured job, including jobs on hold. Each job keeps its own subfolder and linked image selections. Custom levels must be available for every reference crop. You can edit a job’s output independently after copying. Set the experiment name and workstation destination. **Open folder** opens that destination. Once you start **Run queued sections**, **Open run folder** opens that run’s results.

The workstation saves the submitted queue to `experiment.json` in a new timestamped experiment folder. It runs the included sections sequentially. Each completed section folder contains its pyramids, `job.json` and `results.json`. The default folder names use the positions in the queue, including held positions. `run.json` records section outcomes and errors as the run progresses. If a reader or export fails on one section, completed sections remain available and the worker proceeds to the next included section.

For an overnight run, keep the workstation process running and the compute machine awake. You can close the browser and return to the same workstation URL. **Output & run → Open submitted queue** restores the submitted setup. Changes in the editor apply to the next run. After a workstation restart, use **Open experiment** with the saved JSON, review `run.json`, and include the sections you want to run again. Each new run writes a separate output folder.

A saved workstation experiment includes the paths to its scanner files. Opening it in a fresh workstation session reopens accessible source files and restores the saved library membership and job assignments. If you moved the files, use **Import images** to open them from the new location, then open the experiment.

## Monitor an analysis

The toolbar switches between the seven workflow steps. On narrow screens, use the numbered step selector. The bottom status bar stays visible while scrolling and shows preview and experiment activity. It shows the current round during matching and the file and percentage during export. **Run details** opens the section report, including failures and fits flagged for review. Reopening the workstation URL also reconnects to the current export.

## Cyclic IF sequences

To register separate marker files using an NHS ester image, assign each round’s NHS image as the reference or a moving image. In **Jobs**, drop marker files into **Drop linked images** directly beneath their NHS image, or select them in the library and use that image’s **Link selected** button. Link first-round markers to the reference for a matching crop. A moving round’s markers inherit its crop, interpolation and complete transform onto the reference, including earlier links in a sequential run.

Each linked image gets its own OME-TIFF at the job’s output levels. To also include its channels in the job’s merged OME-TIFF, enable the merged output in **Output & run** and tick **Merge** beside that linked image in Jobs. **Unlink** removes the assignment. The files for a round must already be pixel-aligned with their NHS image, with the same full-resolution dimensions and origin and compatible pixel sizes where calibrated. They can have different channels, pixel types and pyramid levels. The output manifest identifies the source of each linked image’s transform.

For one multichannel file per round, add the files to the slide library, create a section job and open the job options menu (…) and enable **Cyclic IF defaults for new rounds**. Drop the first round as the reference, then add the moving rounds in acquisition order. This preset uses whole-image boxes, spatiomic matching and merged output. The same workflow accepts individual microscope images and scanner pyramids. Adjust the boxes, matching channels and output resolutions for the experiment as needed.

For a study spread across directories, choose **Scan folder and subfolders**. The library adds each selected acquisition independently. Folder names and filenames can follow any convention. Assign the reference and order the moving rounds in **Jobs**. Each round can use a multichannel image or a matching image with linked marker files. Previously saved experiments with grouped rounds retain their source associations.

In **Jobs**, choose **Section reference** to match every moving round directly to the first acquisition. **Previous round** matches successive rounds to each other and composes their transforms onto the first round’s grid. **Move earlier** and **Move later** change the order. For each adjacent link, the previous round supplies its moving-channel and level settings as the fixed input. Manual or landmark-refined adjacent links require corresponding landmark IDs on both contributing rounds. The editor and pair preview show the fixed acquisition for the chosen link. A landmark can first appear on a later round and be paired to the next without an observation on the section reference.

The spatiomic method clips intensities at the 0.5th and 99.8th percentiles, estimates translation with subpixel phase correlation, then uses SIFT/FLANN matches and RANSAC to fit a homography. It uses scikit-image and OpenCV from the workstation requirements. Matching uses a common physical sampling pitch when both images have calibration, or assumes equal native pixel spacing otherwise. Different fields of view are padded for estimation. An unusable feature fit retains the translation and flags the round for review. Preview and results also report SSIM on shared valid pixels at the matching resolution. [Spatiomic registration tutorial](https://spatiomic.org/latest/tutorials/registration.html)

Each moving channel is sampled from its original pixels on the requested output grid. Merged output includes the reference channels followed by all moving channels in round order, including repeated structural stains. The experiment JSON saves that order, strategy, source identities and settings. Each section’s `results.json` records the fixed round for each link, the spatiomic moving-to-fixed matrix in crop-local coordinates, fit diagnostics, and the composed reference-to-moving matrix for spatiomic chains.

## Choose registration and output resolutions

In **Registration**, select a section and a moving image. The protocol’s **Fixed alignment level** and **Moving alignment level** are pyramid indices, with L0 at the original resolution. The displayed dimensions describe the selected job’s crop, or the whole source until a box is drawn. If a source lacks the requested level, that input uses **Auto** and the resolution panel lists the affected images. Each explicit choice sets the finest visible detail in the workstation landmark editor. VALIS uses those levels for feature matching. **Auto** uses adaptive viewer tiles and matches on crops up to 1,024 pixels along the longer edge. Portable viewers show their embedded overviews. All landmarks and boxes use original pixel coordinates, so changing levels preserves their positions.

For a single low-magnification file per image, choose coarse alignment levels on both slides, then set **Output & run → Section output levels** to **Choose levels to save**. Check the desired reference level and clear L0. For example, a 12,000 × 8,000 crop with a 4× downsampled reference level produces a single 3,000 × 2,000 image. To save several resolutions, check each one. The finest selected grid becomes the primary TIFF image and the others become SubIFDs. The reference, moving images and optional merged file all use the same grids. Each custom grid spans the reference box, with pixel spacing adjusted independently in X and Y when calibration is available. The worker warps only the requested grids.

A single-resolution reference offers generated output sizes at successive 2× reductions. It can be paired with another flat image or any supported scanner pyramid. **Automatic pyramid from full resolution** keeps the original export behaviour for existing experiments. The saved job carries both selections, and `results.json` records the written dimensions and scale factors.

## Register tissue regions

1. Open an assigned pair in **Landmark editor**. Above each view, choose **Whole image** to use the entire slide, or **Draw box** and drag between opposite corners of the tissue. To resize an existing crop, drag anywhere along an edge, or drag a corner to change both dimensions. Press **Escape** during a drag to keep the original box. You can use a tissue crop on the reference and the whole image on a moving slide. **Enter bounds** accepts exact level-zero X, Y, width and height values. **Fit box** zooms to the selected region.
2. Click a recognisable feature inside either crop, then its match in the other image. Each viewer counts its observations and highlights missing landmark IDs. You can place several points on one image first. Click a row in **Landmark pairs** to centre each view that has that observation at its current zoom. The next click in the missing view fills that ID. **New point** starts a fresh ID. On a focused viewer, Enter places or selects a point at the centre.
3. Drag a numbered marker to correct its position, or select it and click the corrected location. Use the lock on either viewer to protect its points while inspecting the image. The bin in each viewer removes the selected observation from that image. **Delete across job** removes that ID everywhere in the job. Scroll to zoom and drag the background to pan. **Mirror** reflects that viewer horizontally and changes to **Mirrored** while active. Rotation and reflection are saved with each slide’s view. Crops and landmarks always use the original image coordinates.
4. To edit another assigned pair, choose its moving image in the job navigator. Section-reference landmarks are shared across direct pairs. Adjacent rounds use matching IDs observed on both images. To add or remove a moving image or start a new tissue section, return to **Jobs**.
5. In **Preview**, select the moving slide and choose **Generate preview**. Sweep the opacity slider to compare tissue boundaries and internal structures. The displayed RMS measures the fit on the supplied pairs in moving-slide pixels. Independently identifiable structures between the landmarks provide a separate check of the alignment.
6. On **Registration**, choose linear interpolation for intensity images or nearest neighbour for discrete labels. Each included section produces `reference.ome.tif` and an aligned OME-TIFF for each moving box, all on that section’s reference grid. The section’s `results.json` records region names, source and reference boxes, filenames and fit residuals.

### Fluorescence display and merged export

Expand **Image & channels** underneath either slide. The reference and moving panes have independent settings. Choose **Overlay channels**, **Single channel · colour** or **Single channel · grayscale**. Select a channel name to adjust its histogram. Its checkbox controls overlay visibility and its colour chip opens the microscope palette and custom colour picker. **Reset colours** restores the recorded colours or the dye-name matches, including DAPI, FITC, Texas Red, Cy dyes and common Alexa Fluor and DyLight labels.

The histogram samples an overview in source intensity units. Set the black and white points using the sliders or enter exact values. **Auto** sets the selected channel’s window, **Auto visible** adjusts the visible overlay channels, and **Undo auto** restores the previous windows. RGB slides start with linked contrast. **Adjust RGB channels separately** exposes their components. **Retain settings across slides** applies matching channel names on first opening another slide of the same kind and pixel type in that pane. Revisiting a slide restores its pane-specific settings. **Save experiment** stores both viewers’ settings. The alignment preview uses the current windows and colours.

Each viewer also has native **1:1** zoom, calibrated **4×**, **10×**, **20×** and **60×** display presets, 90° rotation and full screen. Presets use the recorded objective and pixel size when available, the SlideScannerBrowser VS200 6.5 µm sensor reference for unlabelled 16-bit fluorescence VSI objectives, or its generic 10× at 1 µm per screen pixel reference. Landmarks stay in the slide’s original coordinates.

To put registered channels in one file, enable **Also save a merged OME-TIFF for this region** before building the pyramids. Each enabled region gains a `merged.ome.tiff` alongside the individual slide files. The merged pyramid contains one scalar plane per channel on the cropped reference grid. It lists the reference channels first, followed by each moving slide in job order. Linked images marked for merging appear immediately after their source image. Each channel label includes its source slide, and `results.json` records the original channel index and name. Brightfield RGB contributes separate red, green and blue planes. Hidden channels are included. Display colours and contrast adjustments have no effect on the exported intensities.

When sources have different pixel types, the merged file uses a common type that preserves their aligned values. For example, mixing 8-bit MRXS with 16-bit unsigned VSI produces a uint16 stack. The merge reads tiles from the completed aligned pyramids at each resolution, so each moving image is resampled only once.

## Static editor and separate compute

Use a portable workspace when landmark placement and export happen on different machines. On a Windows workstation with the standard setup and access to the original scans, prepare an overview file. Substitute the path to your own images.

```powershell
.\.venv\Scripts\python.exe register.py prepare study.workspace.json --slides "D:\Study\Slides"
```

Copy the `web/` directory and the workspace JSON to the annotation computer. Open `web/index.html` in a browser and choose **Open overview JSON**. Newly prepared workspaces include compressed overview samples in source intensity units (up to 1,400 pixels on the longest side), channel histograms, dimensions, relative dataset paths and source signatures. Older JPEG-only workspaces open with controls labelled in 8-bit preview units. Prepare a new workspace for native-unit controls offline. Use the workstation session for native-resolution zoom and fitted previews.

Use **Save experiment** and take the saved JSON to the compute machine. On a Windows machine with the workstation installed, run the command below using the saved filename and the local input and output paths. Supply the project folder or list individual scanner files and folders after `--slides`. Keep companion folders beside each marker. The worker can match a relocated source when its filename, series, metadata and signature identify it uniquely.

```powershell
.\.venv\Scripts\python.exe register.py run study.experiment.json --slides "D:\Study\Slides" --output "D:\Study\Registered"
```

For a Linux compute host with Python 3.12, the equivalent setup and export are

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python register.py run study.experiment.json \
  --slides /data/study/slides --output /scratch/study/registered
```

The editor and CLI use the existing `pyramid-register/experiment/1` schema, so saved experiments open directly in ImageAlignToolkit. It stores ordered region jobs, inclusion flags, per-section subfolders, the output destination and viewer settings. The CLI uses its explicit `--output` as the destination. Workstation experiments also store paths to the source files so **Open experiment** can reopen accessible scans. The worker verifies source identity against the saved descriptors.

Each region job stores a reference box and one box per moving slide as integer `[x, y, width, height]` in level-zero scene coordinates. Single-level images start with the whole image selected. You can draw a smaller box in the landmark editor, and a saved crop takes precedence. The left and top pixels are included, and the first pixel beyond the right or bottom edge is excluded. Jobs with linked images use region job version 3 so older workers can detect that an update is required. Jobs without links retain version 2, and earlier region jobs, batch files and version 1 whole-slide jobs still open and run.

The JSON also stores each dataset/series identifier, scanner crop origin, dimensions, calibration, dtype, channel list, source signature, reference landmarks, per-slide matches and resampling settings. The source signature samples the main file and records companion paths and sizes. Keep the source data immutable during a session. The worker checks job descriptors against the indexed inputs before export.

## Input and output geometry

| Input | Reader and pixel representation |
| --- | --- |
| MRXS | OpenSlide reads the marker and matching data folder. Brightfield uses 8-bit RGB. For fluorescence, the reader recovers up to three named 8-bit filters packed into a single image group, using the scanner’s channel order and colours. For multiple groups, higher bit depths or unidentified storage layouts, export a channel-preserving OME-TIFF from the scanner first. Coordinates use the OpenSlide tissue bounds offset. [MIRAX channel layout](https://openreadout.github.io/openreadout/formats/mirax.html#channels) |
| Olympus VSI | SlideIO reads each main 2D scene and its ETS companions. On Windows shares that deny SlideIO's full-path lookup, ImageAlignToolkit uses OpenReadout to read tiles directly from the share. Each main scene is selectable separately, with fluorescence channels and their source precision, including uint16. |
| TIFF and OME-TIFF, flat or pyramidal | tifffile and Zarr read rectangular regions from the selected series and pyramid level. Accepted inputs include grayscale, planar channels and RGB. The output preserves the moving pixel type and channel names exposed by the reader. |
| PNG and JPEG | Single-frame grayscale or RGB microscope images. Grayscale PNG retains 8- or 16-bit intensities. Alpha, when present, is exposed as a separate plane. Use TIFF for 16-bit multichannel PNG data. These files are decoded in memory. |

The supported scalar types are uint8, uint16, int8, int16, int32, float32 and float64. Non-singleton Z and time axes require a separately prepared 2D input. Associated label/macro images from MRXS and VSI stay outside the registration. Export carries the spatial calibration and channel metadata described above. Vendor-specific acquisition metadata remains in the originals.

The Windows VSI fallback requires read access to the marker and the ETS files in its companion folder. It keeps the network path in saved experiments. JPEG 2000 decoders can round individual intensities slightly differently. If a stack contains several frame ETS files, the fallback reports the affected stack so you can open a complete local copy with SlideIO.

Landmarks are stored as zero-based **pixel centres** `[x, y]` in the level-zero scene. The worker subtracts each box origin before fitting, so the B-spline lattice spans the selected reference region. At full resolution, output pixel `[0, 0]` corresponds to the top-left reference-box pixel. The inverse map samples inside the moving box and fills pixels beyond it with zero. A cropped reader translates each request back into scanner coordinates. The fit, preview and export use the same box geometry. Rigid and similarity constraints are in pixel coordinates.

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

The worker streams 256 × 256 output tiles. It bounds the source region for each tile and subdivides regions with a large spatial stretch. In automatic output mode, pyramid reductions are computed from the aligned pixels. Intensity pyramids use 2 × 2 means with edge replication and label pyramids use nearest samples. Intermediate reduced levels are disk-backed in the output directory. Moving slides run sequentially. For custom levels, intensity export can read native scanner overviews and area-reduce finer source pixels. Nearest-neighbour moving exports sample the original label values.

For one output, let **B** be reference-box width × height × channels × bytes per sample. Allow space for the output pyramid (approximately 4B/3 before compression) and scratch (approximately 5B/16 at peak for two reduced levels). Count the reference crop once per region and an aligned crop for each moving slide. For five uint16 channels, a 10,000 × 10,000 box has about 0.93 GiB of base pixels, compared with 93 GiB for a 100,000 × 100,000 slide.

## Optional VALIS registration

On Windows, run **Setup-VALIS.cmd** in the ImageAlignToolkit folder once. The worker uses a separate 64-bit Python 3.11 environment in `.venv-valis`. Setup reuses that environment or creates it with an installed Python 3.11 or uv. If the workstation has only Python 3.12, setup uses it to install a temporary copy of uv, which downloads Python 3.11 for the current user and installs the worker packages. Allow internet access on the first installation.

Setup installs VALIS 1.2.0 and the binary libvips wheel, then tests the matcher on an image with a known displacement. Once it reports **VALIS is ready**, launch ImageAlignToolkit. The first import downloads upstream model weights, including DISK and LightGlue, even when using the CPU SIFT matcher. Run setup under the workstation account, or set `TORCH_HOME` to a cache accessible to the accounts that run jobs. The matching path uses the existing scanner readers and requires neither Conda nor a running JVM.

For a shell installation, run the commands below from ImageAlignToolkit. On Windows, substitute `.venv-valis/Scripts/python.exe` for `.venv-valis/bin/python`. To reuse an existing compatible environment, set `IMAGE_ALIGN_TOOLKIT_VALIS_PYTHON` to its absolute Python executable before launching the workstation or CLI.

```sh
uv venv --python 3.11 .venv-valis
uv pip install --python .venv-valis/bin/python -r requirements-valis.txt
.venv-valis/bin/python valis_worker.py --check
```

In **Registration**, choose the method for the shared protocol or assign a separate protocol to a moving image.

| Method | What it fits |
| --- | --- |
| Manual landmarks | The selected landmark transform, including cubic B-spline. This is the default for existing jobs. |
| Landmarks + VALIS refinement | First fits the selected landmark transform. VALIS matches the reference crop to a moving overview warped by that fit. A residual similarity corrects translation, rotation and uniform scale. The correction can move manual landmarks. |
| VALIS automatic similarity | Matches the two selected crops directly and fits a similarity. Previously saved landmark pairs can provide a check on the fit. Landmark entry is available for protocols that use a landmark stage. |

In **Registration**, choose a matching channel on each fluorescent slide. DAPI is selected when present, otherwise the first channel. RGB slides use inverted luminance for brightfield tissue. Windowing for matching is independent of the viewer. In **Preview**, choose **Generate preview** to check tissue boundaries and interior features with the opacity slider. The preview gives the feature inlier count and RMS in matching-image pixels. With manual pairs it also reports landmark RMS in full-resolution moving pixels, including the value before refinement. These are fit diagnostics. Inspect structures away from the fitted matches to judge accuracy.

Choose **L0** in **Registration → Input resolution** to request full-resolution matching. Explicit levels use the selected native crop resolution. Auto uses overviews up to 1,024 pixels on the longer edge. For VALIS and spatiomic, matching crops above 16 megapixels show a memory and runtime advisory. Preview and queue submission remain available at the selected level. On existing installations, `IMAGE_ALIGN_TOOLKIT_MATCH_MEGAPIXELS` now sets the warning threshold in megapixels. **Output & run** sets the export grid independently.

VALIS uses OpenCV SIFT descriptors, VALIS descriptor matching and outlier filtering, and a robust similarity fit. It requires six distinct inliers spanning at least 1% of each matching image. A failed fit records a section error and the experiment worker proceeds to the next section. You can return to the saved queue, adjust its boxes, channels or landmarks, and rerun that section.

The worker maps reference pixel centres through the residual correction and then through the landmark map when one is present. The existing exporter samples each original channel with the composed map. A previewed fit is reused for export in the same session while cached. The section’s `results.json` records the VALIS version, matching channels, overview scales, matrix and fit diagnostics alongside the crop coordinates. The original landmark inputs are in `job.json`.

Upstream VALIS also offers serial alignment, learned feature matchers and dense non-rigid refinement. The two options here implement pairwise feature-based similarity on a fixed reference crop. [VALIS registration API](https://valis.readthedocs.io/en/latest/registration.html)

## Relationship to BigWarp

BigWarp provides the two-view landmark interaction and transform choices that motivated this app. Its transform selector includes thin-plate spline, affine, similarity, rotation and translation. ImageAlignToolkit implements its own inverse maps, including a separate cubic B-spline fit, and reads scanner formats through native workstation libraries. The GUI and headless worker run without ImageJ or a JVM. [BigWarp transform implementation](https://github.com/saalfeldlab/bigwarp/blob/1804bb8a7c53ecbf87d705a7e41db106f29e7e71/src/main/java/bigwarp/transforms/BigWarpTransform.java)

Each moving target records a registration `method` separately from its landmark `transform`. The worker dispatches through `REGISTRATION_METHODS` in `project.py`. Each engine returns an inverse coordinate map and fit diagnostics for preview and export.

## Usage reports

When a live workstation tab opens, the user can enter a name or initials, or leave the field blank. Refreshing the tab keeps the same operator. Use the operator button in the status bar to switch operators. A new tab or a new workstation launch starts a new session. Submitting a saved experiment attributes the new run to the current operator. For headless runs, pass `--operator "Alex Smith"` to `register.py run`. Omit the name to record an unnamed run.

Run these commands from the ImageAlignToolkit directory. The second example exports one month as CSV.

```powershell
.\.venv\Scripts\python.exe usage.py
.\.venv\Scripts\python.exe usage.py --month 2026-12 --csv "$env:USERPROFILE\december-usage.csv"
```

The report includes overall totals, distinct self-entered names, and a breakdown per name. It counts browser sessions, preview requests and failures, accepted export runs, run outcomes, requested and published moving-image alignments, requested registration methods, and export wall-clock hours. A partial run contributes its successfully published sections. Held sections, linked channel exports and merged files add no alignment counts. An unfinished run shows the last recorded checkpoint. Run hours represent elapsed processing time and can overlap across workstations. Month selection uses the UTC start date. Portable offline editing has no reporting service.

Records default to `usage-data/` in the checkout, which Git ignores. They contain the supplied name, UTC time, random activity ID, counts and outcomes. Image data, file paths and experiment names stay out of these records. To combine reports from multiple workstations, set `IMAGE_ALIGN_TOOLKIT_USAGE_DIR` on each workstation to the same writable folder before launching. Point the reporting command at it with `--directory`, or use the same environment setting. Each activity has its own file, so machines can write concurrently. Access to named reports follows the folder’s filesystem permissions. Alignment processing continues if the reporting folder is unavailable. The workstation console reports the missed write.

## Verification

After the first workstation launch, run the Python suite from the repository root in PowerShell. The browser logic tests also require Node.js.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -v
node --test test_protocols.cjs test_landmark_editor.cjs
```

The Python tests cover transform direction, nonlinear fits, source formats, output pixels and calibration, linked images and cyclic sequences. They also exercise queue recovery, folder selection, usage reporting and workstation updates. The Node.js tests cover shared protocol settings, older experiment files, mixed pyramid depths and dragging crop edges.

To include the real VALIS matcher, install the [optional worker](#optional-valis-registration), then run the Python tests with the environment variable set in the current PowerShell session.

```powershell
$env:IMAGE_ALIGN_TOOLKIT_TEST_VALIS = "1"
.\.venv\Scripts\python.exe -m unittest -v test_registration
```

## Licences and third-party notices

ImageAlignToolkit is distributed under the [MIT License](../LICENSE). The bundled JavaScript libraries retain their own notices.

| Bundled library | Used for | Licence |
| --- | --- | --- |
| AG Grid Community 36.3.0 | Image library table | [MIT notice](../web/vendor/LICENSE-ag-grid-community.txt) |
| OpenSeadragon 6.1.1 | Zoomable image viewers | [BSD 3-Clause notice](../web/vendor/LICENSE-openseadragon.txt) |

The OpenSeadragon asset and notice came from the SlideScannerBrowser build at commit `4a35450305a7ab2f94033d1540abb10221ce1290`. Both libraries are served from `web/vendor/`, so opening the static editor requires no JavaScript build or CDN. Python dependencies are listed in the [workstation requirements](../requirements.txt) and [optional VALIS requirements](../requirements-valis.txt).
