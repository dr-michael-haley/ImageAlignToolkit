"""Run the workstation file picker on its own GUI main thread."""

import json
import sys
from tkinter import Tk, filedialog


def choose(mode, folder):
    window = Tk()
    window.withdraw()
    try:
        window.attributes("-topmost", True)
        options = {"parent": window, "initialdir": folder}
        folder_titles = {
            "output": "Choose the experiment output folder",
            "folder": "Choose a folder containing images",
            "scanner": "Choose a folder containing MRXS or VSI markers, or a scanner companion folder",
            "tree": "Choose the root folder to scan, including all subfolders",
        }
        if mode in folder_titles:
            path = filedialog.askdirectory(
                title=folder_titles[mode],
                **options,
            )
            return [path] if path else []
        return list(
            filedialog.askopenfilenames(
                title="Add slide files",
                filetypes=[
                    (
                        "Slide and microscope images",
                        "*.mrxs *.vsi *.tif *.tiff *.png *.jpg *.jpeg",
                    ),
                    ("All files", "*"),
                ],
                **options,
            )
        )
    finally:
        window.destroy()


if __name__ == "__main__":
    print(json.dumps(choose(*sys.argv[1:])))
