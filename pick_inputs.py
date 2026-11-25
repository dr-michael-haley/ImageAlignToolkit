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
        if mode in ("folder", "output"):
            path = filedialog.askdirectory(
                title="Choose the experiment output folder"
                if mode == "output"
                else "Add a folder containing slides",
                **options,
            )
            return [path] if path else []
        return list(
            filedialog.askopenfilenames(
                title="Add slide files",
                filetypes=[
                    ("Slide images", "*.mrxs *.vsi *.tif *.tiff"),
                    ("All files", "*"),
                ],
                **options,
            )
        )
    finally:
        window.destroy()


if __name__ == "__main__":
    print(json.dumps(choose(*sys.argv[1:])))
