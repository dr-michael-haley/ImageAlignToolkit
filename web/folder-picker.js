"use strict";

async function pickWorkstationFolder(purpose, initial = "") {
  const dialog = $("folderPicker");
  if (dialog.open) return null;
  const field = $("folderPath");
  const children = $("folderChildren");
  const message = $("folderMessage");
  const drive = $("folderDrive");
  const up = $("folderUp");
  const select = $("folderSelect");
  const session = app.token;
  let revision = 0;
  let parent = null;

  $("folderPickerTitle").textContent = {
    scanner: "Choose scanner folder",
    tree: "Scan folder and subfolders",
    output: "Choose output folder",
  }[purpose];
  dialog.returnValue = "";
  field.value = initial;
  up.disabled = true;
  drive.hidden = true;
  children.replaceChildren();
  $("folderLocation").textContent = "";
  select.disabled = !initial.trim();
  const closed = new Promise((resolve) => {
    dialog.onclose = () => {
      ++revision;
      resolve(session === app.token ? dialog.returnValue || null : null);
    };
  });

  async function openPath(directory, action = "list") {
    const current = ++revision;
    if (action === "list") {
      field.value = directory;
      select.disabled = !directory.trim();
    }
    message.textContent = action === "select" ? "Checking folder…" : "Loading folders…";
    try {
      const data = await request("/api/browse-folders", { purpose, directory, action });
      if (!dialog.open || current !== revision) return;
      if (action === "select") {
        dialog.close(data.directory);
        return;
      }
      field.value = data.directory;
      select.disabled = false;
      if (action === "initial" && document.activeElement === field) field.select();
      parent = data.parent;
      up.disabled = !parent;
      drive.replaceChildren(
        new Option("Go to drive…", ""),
        ...data.roots.map((root) => new Option(root, root)),
      );
      drive.hidden = !data.roots.length;
      $("folderLocation").textContent = data.listing;
      $("folderLocation").title = data.listing;
      const rows = document.createDocumentFragment();
      for (const folder of data.folders) {
        const button = document.createElement("button");
        button.type = "button";
        button.append(planIcon("folder"), folder.name);
        button.onclick = () => {
          field.focus();
          openPath(folder.path);
        };
        rows.append(button);
      }
      children.replaceChildren(rows);
      children.scrollTop = 0;
      message.textContent = data.folders.length ? "" : "No subfolders.";
    } catch (error) {
      if (dialog.open && current === revision) message.textContent = error.message;
    }
  }

  field.oninput = () => {
    ++revision; // A slow folder listing must not overwrite a pasted path.
    select.disabled = !field.value.trim();
    message.textContent = "";
  };
  $("folderPickerForm").onsubmit = (event) => {
    event.preventDefault();
    if (field.value.trim()) openPath(field.value, "select");
  };
  $("folderCancel").onclick = () => dialog.close("");
  $("folderGo").onclick = () => openPath(field.value);
  up.onclick = () => openPath(parent);
  drive.onchange = () => {
    if (drive.value) openPath(drive.value);
    drive.selectedIndex = 0;
  };
  dialog.showModal();
  field.focus();
  field.select();
  openPath(initial, "initial");
  return closed;
}
