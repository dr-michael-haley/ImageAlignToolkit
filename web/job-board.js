"use strict";

let planKey = "";
const ownerZones = [];

function planIcon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"),
    use = document.createElementNS(ns, "use");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("tool-icon");
  use.setAttribute("href", "#icon-" + name);
  svg.append(use);
  return svg;
}

function planDropZone(element, accept) {
  const zone = {
    getContainer: () => element,
    onDragEnter: () => element.classList.add("drag-over"),
    onDragLeave: () => element.classList.remove("drag-over"),
    onDragStop: (e) => {
      element.classList.remove("drag-over");
      const rows = e.nodes?.length ? e.nodes : [e.node];
      accept(
        rows
          .filter((n) => n.rowIndex != null)
          .sort((a, b) => a.rowIndex - b.rowIndex)
          .map((n) => n.data.id),
      );
    },
  };
  libraryGrid.addRowDropZone(zone);
  return zone;
}

function sourceLinks(ownerId) {
  const links = linksFor(current, ownerId),
    ownerName = slideLabel(app.slides.get(ownerId));
  const group = node("div", undefined, "owner-links");
  group.dataset.owner = ownerId;
  const well = node("div", undefined, "link-well");
  const assign = action(
    "Link selected",
    () => addLinked(ownerId, selectedImages()),
    "Link selected images to " + ownerName,
  );
  assign.className = "assign-linked";
  assign.dataset.planFocus = "assign/" + ownerId;
  well.append(planIcon("link"), node("span", "Drop linked images"), assign);
  ownerZones.push(planDropZone(well, (ids) => addLinked(ownerId, ids)));
  if (links.length) {
    const list = node("ul", undefined, "owner-files");
    list.setAttribute("aria-label", "Images linked to " + ownerName);
    for (const link of links) {
      const row = node("li"),
        name = slideLabel(app.slides.get(link.id));
      const label = node("label"),
        check = node("input");
      check.type = "checkbox";
      check.checked = link.includeInMerge;
      check.setAttribute(
        "aria-label",
        "Include " + name + " in merged OME-TIFF",
      );
      check.dataset.planFocus = "merge/" + link.id;
      check.onchange = () => {
        link.includeInMerge = check.checked;
        dirty();
      };
      label.title =
        "Include in the merged OME-TIFF when enabled in Output & run";
      label.append(check, document.createTextNode("Merge"));
      const unlink = action(
        "",
        () => {
          links.splice(links.indexOf(link), 1);
          $("builderStatus").textContent = name + " unlinked.";
          dirty();
        },
        "Unlink " + name,
      );
      unlink.title = "Unlink " + name;
      unlink.className = "icon-button";
      unlink.dataset.planFocus = "unlink/" + link.id;
      unlink.append(planIcon("close"));
      row.append(
        planIcon("link"),
        node("span", name, "linked-name"),
        label,
        unlink,
      );
      list.append(row);
    }
    group.append(list);
  }
  group.append(well);
  return group;
}

function roundRow(id, target, index, entries) {
  const slide = app.slides.get(id),
    name = slideLabel(slide);
  const row = node("li", undefined, "plan-owner");
  row.dataset.roundId = id;
  const head = node("div", undefined, "round-head");
  const grip = action(
    "",
    () => {
      menu.open = true;
      summary.focus();
    },
    "Reorder " + name,
  );
  grip.className = "round-grip icon-button";
  grip.draggable = true;
  grip.title = "Drag to reorder, or use the up and down arrow keys";
  grip.dataset.planFocus = "grip/" + id;
  grip.append(planIcon("grip"));
  grip.onkeydown = (e) => {
    if (["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      moveRound(id, e.key === "ArrowUp" ? -1 : 1);
    }
  };
  const copy = node("div", undefined, "round-description");
  const meta = node("span", undefined, "plan-round-meta");
  const details = node("small");
  details.append(
    node("span", "Moving " + (index + 1), "round-order"),
    " · " + cropDetail(slide, target.box),
  );
  meta.append(
    details,
    protocolLabel(protocolFor(current, target)),
  );
  const fixed =
    current.sequenceMode === "previous" && index
      ? entries[index - 1][0]
      : current.reference;
  copy.append(
    meta,
    node("strong", name),
    node(
      "span",
      "Aligns to " + slideLabel(app.slides.get(fixed)),
      "match-destination",
    ),
  );
  const menu = node("details", undefined, "job-menu round-menu");
  const summary = node("summary");
  summary.setAttribute("aria-label", "Actions for " + name);
  summary.title = "Round actions";
  summary.dataset.planFocus = "menu/" + id;
  summary.append(planIcon("more"));
  const actions = node("div", undefined, "job-menu-content");
  function command(label, run, disabled = false) {
    const button = action(label, () => {
      menu.open = false;
      summary.focus();
      run();
    });
    button.disabled = disabled;
    actions.append(button);
  }
  command("Registration settings", () => {
    chooseMoving(id);
    updateSlides(true);
    showStep("registration", true);
  });
  command("Open landmark editor", () => editPair(current, id));
  command("Move earlier", () => moveRound(id, -1), index === 0);
  command("Move later", () => moveRound(id, 1), index === entries.length - 1);
  command("Remove moving image…", () => removeMovingImage(id));
  menu.append(summary, actions);
  head.append(
    grip,
    thumbnail(slide, target.box, "moving", !target.box),
    copy,
    menu,
  );
  row.append(head, sourceLinks(id));
  return row;
}

function renderJobBoard() {
  const entries = activeTargets(),
    ref = getSlide("reference");
  const owners = ref
    ? [[ref.id, current.referenceBox], ...entries.map(([id, t]) => [id, t.box])]
    : [];
  const key = JSON.stringify([
    current.id,
    current.sequenceMode,
    owners.map(([id, box], i) => {
      const slide = app.slides.get(id);
      return [
        id,
        slideLabel(slide),
        i ? protocolFor(current, current.targets.get(id)) : null,
        box,
        thumbChannel(slide, i ? "moving" : "reference"),
        linksFor(current, id).map((l) => [
          l.id,
          slideLabel(app.slides.get(l.id)),
          l.includeInMerge,
        ]),
      ];
    }),
  ]);
  if (planKey === key) return;
  planKey = key;
  const focus = document.activeElement?.dataset.planFocus;
  const owner = document.activeElement?.closest(".owner-links")?.dataset.owner;
  for (const zone of ownerZones.splice(0)) libraryGrid.removeRowDropZone(zone);
  $("referenceDrop").classList.toggle("filled", !!ref);
  $("linkHelp").hidden = !ref;
  $("referenceImage").replaceChildren(
    ref
      ? slideCell({
          data: {
            slide: ref,
            side: "reference",
            box: current.referenceBox,
            name: slideLabel(ref),
            detail: cropDetail(ref, current.referenceBox),
          },
        })
      : node("span", "Drop one reference image here"),
  );
  $("referenceLinks").replaceChildren(...(ref ? [sourceLinks(ref.id)] : []));
  $("roundList").replaceChildren(
    ...entries.map(([id, t], i) => roundRow(id, t, i, entries)),
  );
  $("movingCount").textContent = String(entries.length);
  if (focus) {
    const controls = [...document.querySelectorAll("[data-plan-focus]")];
    const el =
      controls.find((e) => e.dataset.planFocus === focus && !e.disabled) ||
      controls.find((e) => e.dataset.planFocus === "menu/" + owner);
    (el || $("jobOptions").querySelector("summary")).focus({
      preventScroll: true,
    });
  }
}

function initJobBoard() {
  planDropZone($("referenceDrop"), setReference);
  planDropZone($("movingDrop"), addMoving);
  const list = $("roundList");
  let dragged = null;
  function clearMarker() {
    list
      .querySelectorAll(".insert-before,.insert-after")
      .forEach((el) => el.classList.remove("insert-before", "insert-after"));
  }
  list.ondragstart = (e) => {
    if (!e.target.closest(".round-grip")) {
      e.preventDefault();
      return;
    }
    dragged = e.target.closest("[data-round-id]").dataset.roundId;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragged);
  };
  list.ondragover = (e) => {
    const row = e.target.closest("[data-round-id]");
    if (!dragged || !row) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = row.getBoundingClientRect();
    clearMarker();
    if (row.dataset.roundId !== dragged)
      row.classList.add(
        e.clientY < rect.top + rect.height / 2
          ? "insert-before"
          : "insert-after",
      );
  };
  list.ondragleave = (e) => {
    if (!list.contains(e.relatedTarget)) clearMarker();
  };
  list.ondrop = (e) => {
    const row = e.target.closest("[data-round-id]");
    if (!dragged || !row) return;
    e.preventDefault();
    const from = dragged,
      to = row.dataset.roundId,
      rect = row.getBoundingClientRect();
    dragged = null;
    clearMarker();
    if (from === to || !current.targets.has(from)) return;
    const ids = activeTargets()
      .map(([id]) => id)
      .filter((id) => id !== from);
    ids.splice(
      ids.indexOf(to) + Number(e.clientY >= rect.top + rect.height / 2),
      0,
      from,
    );
    reorderMoving(ids);
  };
  list.ondragend = () => {
    dragged = null;
    clearMarker();
  };
  document.addEventListener("pointerdown", (e) => {
    for (const menu of document.querySelectorAll(".job-menu[open]"))
      if (!menu.contains(e.target)) menu.open = false;
  });
  document.addEventListener("keydown", (e) => {
    const menu = e.target.closest(".job-menu[open]");
    if (menu && e.key === "Escape") {
      e.preventDefault();
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
}
