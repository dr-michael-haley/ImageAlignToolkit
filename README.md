<p align="center">
  <img src="web/imagealign-icon.png" width="88" height="88" alt="ImageAlignToolkit icon">
</p>
<h1 align="center">ImageAlignToolkit</h1>
<p align="center"><strong>Align whole-slide scans and microscopy images on your Windows workstation.</strong></p>
<p align="center">
  <a href="#quick-start-on-windows">Quick start</a> ·
  <a href="#your-first-alignment">Your first alignment</a> ·
  <a href="docs/README.md">Technical reference</a>
</p>

Use one image as a **reference** and bring the same tissue in one or more **moving images** into its coordinate system. You can align a microscope field to a small region of a whole-slide scan, or align successive rounds of cyclic immunofluorescence using a shared stain. Link other channels acquired with that stain to apply the same alignment to them.

Set up and preview alignments in your browser. Your workstation reads the original images and writes the registered results as OME-TIFFs.

| Feature | Supported options |
| --- | --- |
| **Input images** | MRXS, Olympus VSI, TIFF and OME-TIFF (single-level or pyramidal), PNG and JPEG. Keep scanner files beside their companion folders. |
| **Registration** | Manual landmarks with rigid, affine or spline fits, including thin-plate and cubic B-splines. Automatic options include phase correlation with SIFT and optional VALIS matching or landmark refinement. |
| **Output** | Separate aligned images and an optional merged multichannel OME-TIFF. Save a full-resolution pyramid, selected levels or a single low-magnification image. |

## Quick start on Windows

1. Install **Git for Windows** and **uv**. The launcher uses uv to set up Python. If you already have 64-bit Python 3.12 with the Windows `py` launcher, Git and that installation are sufficient. [Git for Windows](https://git-scm.com/install/windows) · [Install uv](https://docs.astral.sh/uv/getting-started/installation/)
2. Open PowerShell in a folder you can write to and run these commands.

   ```powershell
   git clone https://github.com/dr-michael-haley/ImageAlignToolkit.git
   cd ImageAlignToolkit
   .\Start-ImageAlignToolkit.cmd
   ```

3. The first launch downloads dependencies and opens **Image import** in your browser. You can leave the name prompt blank. It is used for [local usage reports](docs/README.md#usage-reports). Keep the terminal open while working. For later sessions, double-click `Start-ImageAlignToolkit.cmd`. The launcher checks for GitHub updates when the installation is idle.

**Using VALIS?** Between sessions, run `Setup-VALIS.cmd` once, then launch ImageAlignToolkit again. Manual landmarks and phase correlation with SIFT work with the standard installation. [VALIS setup and verification](docs/README.md#optional-valis-registration)

To pin your own network drives or local data disks in the file pickers, see [Configure drive shortcuts](docs/README.md#configure-drive-shortcuts).

## Your first alignment

1. **Image import → Jobs.** Choose individual files or scan a folder and its subfolders. Click **Import selected**, then drag your fixed image into **Reference image** and the image you want to align into **Moving images**.
2. **Registration → Landmark editor.** For a first manual alignment, use the default thin-plate spline. Draw a box around the tissue in each viewer or choose **Whole image**. Mark the same recognisable feature in both views. Start with three pairs that form a triangle across the tissue. Add more where you need a closer fit.
3. **Preview.** Choose **Generate preview** and move the opacity slider. Check a recognisable structure between your landmarks. If its edges separate as you blend the images, return to the editor and adjust the points.
4. **Queue → Output & run.** Include the jobs you want and set their order. Choose the output folder, pyramid levels and whether to save a merged OME-TIFF. Click **Run queued sections**, then **Open run folder** to find the results.

For an illustrated walkthrough, open **Help → Manual registration with control points** in the app. For multi-image jobs, scanner format details, offline processing and usage reporting, see the [technical reference](docs/README.md).

## Licence

ImageAlignToolkit is distributed under the [MIT License](LICENSE).
