"use strict";

const editorSides = ["reference", "moving"];
const sideName = (side) => (side === "reference" ? "fixed" : "moving");
const otherSide = (side) => (side === "reference" ? "moving" : "reference");

// OpenSeadragon pointFromPixel / pixelFromPoint account for rotation. Raw DOM
// pointer positions and screen labels also need the viewport's horizontal flip.
// OSD already applies that flip to its canvas-click event.
function reflectPixel(viewport, pixel) {
  return viewport.getFlip()
    ? new OpenSeadragon.Point(viewport.getContainerSize().x - pixel.x, pixel.y)
    : pixel;
}

function pendingMatches(side) {
  const placed = new Set(observations(side).map((p) => p.id));
  return observations(otherSide(side))
    .map((p) => p.id)
    .filter((id) => !placed.has(id));
}

function selectLandmark(id, centre = false) {
  if (!usesEditorLandmarks()) return;
  current.selected = id;
  current.pointAction = "adjust";
  if (centre) {
    for (const side of editorSides) {
      const p = observations(side).find((p) => p.id === id);
      const pane = panes[side];
      if (p && pane.loaded)
        pane.viewer.viewport.panTo(position(side, p.point), true);
      else if (p)
        pane.centreWhenOpen = { region: current, moving: current.moving, id };
    }
  }
  render();
}

function placeLandmark(side, point) {
  const points = observations(side);
  const own = points.find((p) => p.id === current.selected);
  const pending = pendingMatches(side);
  let id = current.selected;
  if (current.pointAction === "adjust" && own) {
    own.point = point;
  } else {
    if (!pending.includes(id))
      id =
        current.pointAction !== "new" && pending.length
          ? pending[0]
          : current.nextId++;
    points.push({ id, point });
  }
  current.selected = id;
  current.pointAction = null;
  dirty();
}

function removeObservation(side) {
  if (!usesEditorLandmarks() || panes[side].pointsLocked) return;
  const points = observations(side);
  const index = points.findIndex((p) => p.id === current.selected);
  if (index < 0) return;
  points.splice(index, 1);
  if (!observations(otherSide(side)).some((p) => p.id === current.selected))
    current.selected = null;
  current.pointAction = null;
  dirty();
}

function selectionLocked() {
  return editorSides.some(
    (side) =>
      panes[side].pointsLocked &&
      observations(side).some((p) => p.id === current.selected),
  );
}

function landmarkInstruction() {
  if (editorSides.every((side) => panes[side].pointsLocked))
    return "Both views are locked. Unlock a view to edit its landmarks.";
  if (current.pointAction !== "new") {
    for (const side of editorSides) {
      const missing = pendingMatches(side);
      if (missing.includes(current.selected)) {
        return (
          (panes[side].pointsLocked
            ? "Unlock the "
            : "Click the matching feature on the ") +
          sideName(side) +
          " image for P" +
          current.selected +
          "."
        );
      }
    }
    if (current.pointAction === "adjust" && current.selected != null)
      return (
        "P" +
        current.selected +
        " selected. Drag its marker or click an unlocked image to reposition it."
      );
  }
  return "Click a feature in either image, then its match in the other. Drag a marker to adjust it.";
}

function renderPointTools(side) {
  const pane = panes[side],
    el = pane.el;
  const enabled =
    usesEditorLandmarks() &&
    pane.loaded &&
    el.querySelector(".box-drawing").hidden;
  const tools = el.querySelector(".point-tools");
  tools.hidden = !enabled;
  if (!enabled) return;
  const points = observations(side);
  const missing = pendingMatches(side);
  const locked = pane.pointsLocked;
  const count = points.length;
  el.querySelector(".point-count").textContent =
    count + (count === 1 ? " point" : " points");
  const lock = el.querySelector(".point-lock");
  lock.setAttribute("aria-pressed", String(locked));
  lock
    .querySelector("use")
    .setAttribute("href", locked ? "#icon-lock" : "#icon-unlock");
  lock.querySelector("span").textContent = locked ? "Locked" : "Unlocked";
  lock.title =
    (locked ? "Unlock" : "Lock") +
    " landmarks on the " +
    sideName(side) +
    " image";
  const del = el.querySelector(".point-delete");
  const selected = points.some((p) => p.id === current.selected);
  del.disabled = locked || !selected;
  del.title = selected
    ? "Remove P" + current.selected + " from the " + sideName(side) + " image"
    : "Select a landmark to remove it from this image";
  del.setAttribute("aria-label", del.title);
  const badge = el.querySelector(".point-missing");
  badge.hidden = !missing.length;
  if (missing.length) {
    const id = missing.includes(current.selected)
      ? current.selected
      : missing[0];
    badge.textContent =
      "Missing P" +
      id +
      (missing.length > 1 ? " · " + missing.length + " to match" : "");
    badge.title = "Awaiting " + missing.map((id) => "P" + id).join(", ");
  }
  el.querySelector(".point-layer").classList.toggle("locked", locked);
}

function positionLandmarks(side) {
  const pane = panes[side];
  if (
    !pane.loaded ||
    activeStep !== "editor" ||
    !pane.viewer.world.getItemAt(0)
  )
    return;
  const vp = pane.viewer.viewport;
  for (const { row, marker, location } of pane.markers.values()) {
    const at =
      pane.pointDrag?.row === row
        ? position(side, pane.pointDrag.point)
        : location;
    const pixel = reflectPixel(vp, vp.pixelFromPoint(at, true));
    marker.style.left = pixel.x + "px";
    marker.style.top = pixel.y + "px";
  }
}

function syncLandmarks(side) {
  const pane = panes[side];
  const layer = pane.el.querySelector(".point-layer");
  const rows =
    pane.loaded && pane.viewer.world.getItemAt(0) && usesEditorLandmarks()
      ? observations(side)
      : [];
  const ids = new Set(rows.map((p) => p.id));
  for (const [id, entry] of pane.markers) {
    if (!ids.has(id)) {
      entry.marker.remove();
      pane.markers.delete(id);
    }
  }
  for (const row of rows) {
    let entry = pane.markers.get(row.id);
    if (!entry) {
      const marker = document.createElement("button");
      marker.type = "button";
      marker.tabIndex = -1; // The pairs table supplies keyboard navigation.
      marker.className = "marker " + side;
      marker.dataset.pointId = row.id;
      marker.textContent = row.id;
      marker.setAttribute(
        "aria-label",
        sideName(side) + " landmark P" + row.id,
      );
      layer.append(marker);
      entry = { marker, row };
      pane.markers.set(row.id, entry);
    }
    entry.row = row;
    entry.location = position(side, row.point);
    entry.marker.classList.toggle("selected", row.id === current.selected);
  }
  positionLandmarks(side);
}

function cancelPointDrag(pane) {
  const drag = pane.pointDrag;
  if (!drag) return;
  pane.pointDrag = null;
  const layer = pane.el.querySelector(".point-layer");
  if (layer.hasPointerCapture(drag.pointer))
    layer.releasePointerCapture(drag.pointer);
}

function initLandmarkTools(side, pane) {
  const el = pane.el,
    layer = el.querySelector(".point-layer");
  const tools = el.querySelector(".point-tools");
  tools.setAttribute("aria-label", sideName(side) + " image landmark tools");
  const lock = el.querySelector(".point-lock");
  lock.setAttribute(
    "aria-label",
    "Lock landmarks on the " + sideName(side) + " image",
  );
  lock.onclick = () => {
    cancelPointDrag(pane);
    pane.pointsLocked = !pane.pointsLocked;
    dirty();
  };
  el.querySelector(".point-delete").onclick = () => removeObservation(side);
  pane.markers = new Map();
  pane.pointsLocked = false;
  pane.viewer.addHandler("update-viewport", () => positionLandmarks(side));
  // The draggable labels sit above the viewer. Give its normal wheel handler
  // the same cursor and scroll deltas that it receives over the tissue.
  layer.addEventListener(
    "wheel",
    (event) => {
      if (!pane.viewer.canvas.dispatchEvent(new WheelEvent("wheel", event)))
        event.preventDefault();
    },
    { passive: false },
  );
  layer.onpointerdown = (event) => {
    const id = event.target.closest("[data-point-id]")?.dataset.pointId;
    const entry = pane.markers.get(Number(id));
    if (
      !entry ||
      !event.isPrimary ||
      event.button !== 0 ||
      !pane.loaded ||
      pane.pointsLocked ||
      !usesEditorLandmarks()
    )
      return;
    event.preventDefault();
    pane.viewer.canvas.focus({ preventScroll: true });
    const bounds = entry.marker.getBoundingClientRect();
    pane.pointDrag = {
      pointer: event.pointerId,
      row: entry.row,
      point: entry.row.point,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - (bounds.left + bounds.width / 2),
      offsetY: event.clientY - (bounds.top + bounds.height / 2),
      moved: false,
    };
    layer.setPointerCapture(event.pointerId);
    selectLandmark(entry.row.id);
  };
  function dragPoint(event, drag) {
    const bounds = layer.getBoundingClientRect();
    const pixel = new OpenSeadragon.Point(
      event.clientX - bounds.left - drag.offsetX,
      event.clientY - bounds.top - drag.offsetY,
    );
    return slidePixel(side, reflectPixel(pane.viewer.viewport, pixel));
  }
  layer.onpointermove = (event) => {
    const drag = pane.pointDrag;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (
      !drag.moved &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3
    )
      return;
    drag.moved = true;
    const point = dragPoint(event, drag);
    if (point && insideBox(point, editorBox(side))) {
      drag.point = point;
      positionLandmarks(side);
    }
  };
  layer.onpointerup = (event) => {
    const drag = pane.pointDrag;
    if (!drag || drag.pointer !== event.pointerId) return;
    cancelPointDrag(pane);
    if (!drag.moved) return;
    const point = dragPoint(event, drag);
    if (
      point &&
      insideBox(point, editorBox(side)) &&
      usesEditorLandmarks() &&
      !pane.pointsLocked &&
      observations(side).includes(drag.row)
    ) {
      drag.row.point = point;
      current.pointAction = null;
      dirty();
    } else {
      positionLandmarks(side);
      status(
        "Place the landmark inside its crop. The previous position was kept.",
      );
    }
  };
  layer.onlostpointercapture = layer.onpointercancel = () => {
    if (!pane.pointDrag) return;
    cancelPointDrag(pane);
    positionLandmarks(side);
  };
}
