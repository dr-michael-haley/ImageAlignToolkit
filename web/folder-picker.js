"use strict";

async function pickWorkstationFolder(purpose, initial = "") {
  const dialog = $("folderPicker");
  if (dialog.open) return null;
  const form = $("folderPickerForm");
  const field = $("folderPath");
  const children = $("folderChildren");
  const message = $("folderMessage");
  const desktop = $("folderDesktop");
  const select = $("folderSelect");
  const session = app.token;
  const history = [];
  let at = -1;
  let revision = 0;
  let location = null;
  let selected = null;

  const [title, help, action] = {
    scanner: ["Choose scanner folder", "Choose the folder containing MRXS or VSI slides, or a slide’s companion folder.", "Find scanner slides"],
    tree: ["Scan folder and subfolders", "Choose a folder to review images in it and all its subfolders.", "Scan folder"],
    output: ["Choose output folder", "Choose where to save results. For a new folder, paste its path and select Use folder.", "Use folder"],
  }[purpose];
  $("folderPickerTitle").textContent = title;
  $("folderHelp").textContent = help;
  select.textContent = action;
  desktop.hidden = !app.desktopFolderPicker;
  desktop.disabled = false;
  desktop.querySelector("span").textContent =
    app.desktopFolderPicker === "windows" ? "Browse in File Explorer…" : "Browse on desktop…";
  dialog.returnValue = "";
  field.value = initial;
  $("folderPlaces").replaceChildren();
  children.replaceChildren();
  children.removeAttribute("aria-activedescendant");
  $("folderEmpty").hidden = true;

  function updateChoice(row = null) {
    if (selected) selected.setAttribute("aria-selected", "false");
    selected = row;
    if (row) {
      row.setAttribute("aria-selected", "true");
      children.setAttribute("aria-activedescendant", row.id);
    } else {
      children.removeAttribute("aria-activedescendant");
    }
    const path = row?.dataset.path ?? field.value.trim();
    $("folderSelection").textContent = path || "Choose a folder";
    $("folderSelection").title = path;
    select.disabled = !path;
    $("folderGo").disabled = !field.value.trim();
  }

  function updateArrows() {
    $("folderBack").disabled = at <= 0;
    $("folderForward").disabled = at + 1 >= history.length;
    $("folderUp").disabled = !location?.parent;
  }

  function showLocations(data) {
    const places = [];
    function shortcut(path, name, icon) {
      const button = document.createElement("button");
      button.type = "button";
      button.title = path;
      button.append(planIcon(icon), name);
      if (path === data.listing) button.setAttribute("aria-current", "location");
      button.onclick = () => openPath(path);
      places.push(button);
    }
    if (data.start) shortcut(data.start, "Workspace", "folder");
    for (const root of data.roots) shortcut(root, root, "drive");
    $("folderPlaces").replaceChildren(...places);
  }

  const isCurrent = (id) => dialog.open && id === revision && session === app.token;
  async function openPath(directory, action = "list", historyIndex = null) {
    const id = ++revision;
    select.disabled = true;
    message.textContent = action === "select" ? "Checking folder…" : "Loading folders…";
    try {
      const data = await request("/api/browse-folders", { purpose, directory, action });
      if (!isCurrent(id)) return;
      if (action === "select") {
        dialog.close(data.directory);
        return;
      }
      location = data;
      field.value = data.directory;
      field.scrollLeft = field.scrollWidth;
      if (historyIndex !== null) at = historyIndex;
      else if (history[at] !== data.listing) {
        history.splice(at + 1, Infinity, data.listing);
        at = history.length - 1;
      }
      updateArrows();
      showLocations(data);
      updateChoice();
      const rows = document.createDocumentFragment();
      for (const [index, folder] of data.folders.entries()) {
        const row = document.createElement("div");
        row.id = "folder-option-" + index;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        row.dataset.path = folder.path;
        row.title = "Double-click to open " + folder.name;
        row.append(planIcon("folder"), folder.name);
        rows.append(row);
      }
      children.replaceChildren(rows);
      children.scrollTop = 0;
      $("folderEmpty").hidden = Boolean(data.folders.length);
      message.textContent = "";
    } catch (error) {
      if (isCurrent(id)) {
        updateChoice(selected);
        message.textContent = error.message;
      }
    }
  }

  function selectRow(row) {
    if (!row) return;
    ++revision;
    field.value = location.listing;
    updateChoice(row);
    row.scrollIntoView({ block: "nearest" });
    message.textContent = "";
  }
  children.onclick = (event) => {
    selectRow(event.target.closest('[role="option"]'));
    children.focus({ preventScroll: true });
  };
  children.ondblclick = (event) => {
    const row = event.target.closest('[role="option"]');
    if (row) openPath(row.dataset.path);
  };
  children.onkeydown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = children.children;
    switch (event.key) {
      case "ArrowDown": selectRow(selected?.nextElementSibling || selected || rows[0]); break;
      case "ArrowUp": selectRow(selected?.previousElementSibling || selected || rows[rows.length - 1]); break;
      case "Home": selectRow(rows[0]); break;
      case "End": selectRow(rows[rows.length - 1]); break;
      case "Enter": if (selected) openPath(selected.dataset.path); break;
      default: return;
    }
    event.preventDefault();
  };

  form.onkeydown = (event) => {
    if (event.key === "Enter" && event.target === field) {
      event.preventDefault();
      if (field.value.trim()) openPath(field.value);
    } else if (event.altKey) {
      if (event.key.toLowerCase() === "d") {
        event.preventDefault();
        field.focus();
        field.select();
        return;
      }
      const nav = { ArrowLeft: "folderBack", ArrowRight: "folderForward", ArrowUp: "folderUp" }[event.key];
      if (nav) {
        event.preventDefault();
        $(nav).click();
      }
    }
  };
  field.oninput = () => {
    ++revision; // A slow listing must not overwrite a pasted path.
    updateChoice();
    message.textContent = "";
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const path = selected?.dataset.path ?? field.value.trim();
    if (path) openPath(path, "select");
  };
  $("folderCancel").onclick = () => dialog.close("");
  $("folderGo").onclick = () => openPath(field.value);
  $("folderBack").onclick = () => openPath(history[at - 1], "list", at - 1);
  $("folderForward").onclick = () => openPath(history[at + 1], "list", at + 1);
  $("folderUp").onclick = () => openPath(location.parent);
  desktop.onclick = async () => {
    const id = ++revision;
    desktop.disabled = true;
    message.textContent = app.desktopFolderPicker === "windows"
      ? "Choose a folder in the Windows dialog. You can also reach it from the taskbar."
      : "Choose a folder in the workstation dialog.";
    try {
      // New output folders are listed from their nearest existing parent.
      const address = field.value.trim().replace(/^"(.*)"$/, "$1");
      const start = address === location?.directory ? location.listing : address;
      const { directory } = await request("/api/pick-folder", {
        purpose, directory: selected?.dataset.path ?? start,
      });
      if (!isCurrent(id)) return;
      if (directory) await openPath(directory);
      else if (!location) await openPath(initial, "initial");
      else {
        updateChoice(selected);
        message.textContent = "";
      }
    } catch (error) {
      if (isCurrent(id)) message.textContent = error.message;
    } finally {
      if (dialog.open && dialog.onclose === onClose) desktop.disabled = false;
    }
  };

  let onClose;
  const closed = new Promise((resolve) => {
    onClose = dialog.onclose = () => {
      ++revision;
      resolve(session === app.token ? dialog.returnValue || null : null);
    };
  });
  updateChoice();
  updateArrows();
  dialog.showModal();
  children.focus();
  openPath(initial, "initial");
  return closed;
}
