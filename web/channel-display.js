"use strict";

const microscopeColours = {
  Red: "#ff0000",
  Green: "#00ff00",
  Blue: "#0000ff",
  Cyan: "#00ffff",
  Magenta: "#ff00ff",
  Yellow: "#ffff00",
  Grey: "#ffffff",
};
const intensityNumber = (n) =>
  n.toLocaleString("en-GB", { maximumSignificantDigits: 6 });

function drawHistogram(canvas, h, range, limits, colour, integer) {
  const ctx = canvas.getContext("2d"),
    w = canvas.width,
    height = canvas.height;
  ctx.clearRect(0, 0, w, height);
  const counts = new Float64Array(w),
    span = range[1] - range[0] + (integer ? 1 : 0);
  h.bins.forEach((count, i) => {
    const value =
      h.range[0] +
      (i * (h.range[1] - h.range[0] + (integer ? 1 : 0))) / h.bins.length;
    const x = Math.floor(((value - range[0]) * w) / span);
    if (x >= 0 && x < w) counts[x] += count;
  });
  const peak = Math.log1p(Math.max(...counts));
  const rgb = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
  ctx.fillStyle =
    "rgb(" + rgb.map((v) => Math.round(v * 0.76 + 255 * 0.24)).join(",") + ")";
  for (let x = 0; x < w; x++)
    if (counts[x]) {
      const bar = Math.max(1, (Math.log1p(counts[x]) / peak) * (height - 4));
      ctx.fillRect(x, height - bar, 1, bar);
    }
  ctx.fillStyle = "#edf5f2";
  for (const limit of limits)
    ctx.fillRect(
      Math.round(((limit - range[0]) / (range[1] - range[0])) * (w - 1)),
      0,
      1,
      height,
    );
}

function setupChannelControls(pane, slide, data, state, refresh) {
  const el = pane.el,
    find = (s) => el.querySelector(s);
  const panel = find(".display-settings"),
    rows = find(".channel-rows"),
    palette = find(".palette");
  panel.hidden = false;
  // The controls stay mounted while tiles refresh, keeping keyboard focus and slider drags local.
  function changed() {
    draw();
    app.dirty = true;
    if ("v1:" + JSON.stringify(visibleLayers(state)) !== pane.channelSpec)
      refresh();
  }
  function select(i) {
    state.selected = i;
    state.full = false;
    palette.hidden = true;
    changed();
  }
  const rowNodes = state.layers.map((layer, i) => {
    const row = document.createElement("div"),
      show = document.createElement("input"),
      colour = document.createElement("button"),
      name = document.createElement("button");
    row.className = "channel-row";
    show.type = "checkbox";
    show.setAttribute("aria-label", "Show " + channelLabel(slide, i));
    show.onchange = () => {
      layer.enabled = show.checked;
      changed();
    };
    colour.className = "colour-chip";
    colour.setAttribute("aria-label", "Colour for " + channelLabel(slide, i));
    colour.title = "Colour for " + channelLabel(slide, i) + " · " + layer.basis;
    colour.onclick = () => {
      const opening = palette.hidden || state.selected !== i;
      state.selected = i;
      state.full = false;
      palette.hidden = !opening;
      changed();
      if (opening)
        (
          find('.swatches [aria-pressed="true"]') || find(".custom-colour")
        ).focus();
    };
    name.className = "channel-name";
    name.textContent = channelLabel(slide, i);
    name.title = "Adjust " + channelLabel(slide, i);
    name.onclick = () => select(i);
    row.append(show, colour, name);
    return { row, show, colour, name };
  });
  rows.replaceChildren(...rowNodes.map((r) => r.row));
  function setColour(colour) {
    state.layers[state.selected].colour = colour;
    palette.hidden = true;
    rowNodes[state.selected].colour.focus();
    changed();
  }
  find(".swatches").replaceChildren(
    ...Object.entries(microscopeColours).map(([name, colour]) => {
      const b = document.createElement("button");
      b.className = "preset";
      b.value = colour;
      b.style.setProperty("--swatch", colour);
      b.setAttribute("aria-label", name);
      b.title = name;
      b.onclick = () => setColour(colour);
      return b;
    }),
  );
  find(".custom-colour").onchange = (e) => setColour(e.target.value);
  palette.hidden = true;
  palette.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      palette.hidden = true;
      rowNodes[state.selected].colour.focus();
      draw();
    }
  };
  find(".reset-colours").onclick = () => {
    state.layers.forEach((l) => (l.colour = l.automatic));
    palette.hidden = true;
    changed();
  };
  pane.channel.onchange = () => {
    state.mode = pane.channel.value;
    palette.hidden = true;
    changed();
  };
  find(".rgb-individual").onchange = (e) => {
    state.linked = !e.target.checked;
    if (state.linked) {
      const low = Math.min(...state.layers.map((l) => l.low)),
        high = Math.max(...state.layers.map((l) => l.high));
      state.layers.forEach((l) =>
        Object.assign(l, { low, high, colour: l.automatic, enabled: true }),
      );
      state.mode = "composite";
    }
    state.undo = null;
    state.full = false;
    palette.hidden = true;
    changed();
  };
  const histogram = () =>
    state.linked ? data.info.rgb : data.info.channels[state.selected];
  const targets = () =>
    state.linked ? state.layers : [state.layers[state.selected]];
  const integer = data.legacy || !slide.dtype.startsWith("float");
  function chartRange() {
    const h = histogram(),
      selected = state.layers[state.selected];
    const base = state.full ? h.domain : h.range;
    return [Math.min(base[0], selected.low), Math.max(base[1], selected.high)];
  }
  function changeLimit(which, value, commit) {
    const active = state.layers[state.selected],
      h = histogram();
    if (!Number.isFinite(value)) {
      draw();
      return;
    }
    if (integer) {
      value = Math.round(Math.min(h.domain[1], Math.max(h.domain[0], value)));
      value =
        which === "black"
          ? Math.min(value, active.high - 1)
          : Math.max(value, active.low + 1);
    }
    if (which === "black" ? value >= active.high : value <= active.low) {
      draw();
      return;
    }
    if (commit) {
      targets().forEach((l) => (l[which === "black" ? "low" : "high"] = value));
      state.undo = null;
      changed();
    } else {
      find("." + which + "-value").value = value;
      find("." + which + "-range").value = value;
      drawHistogram(
        find(".histogram"),
        h,
        chartRange(),
        which === "black" ? [value, active.high] : [active.low, value],
        chartColour(),
        integer,
      );
    }
  }
  for (const point of ["black", "white"]) {
    const range = find("." + point + "-range"),
      input = find("." + point + "-value");
    range.oninput = () => changeLimit(point, range.valueAsNumber, false);
    range.onchange = () => changeLimit(point, range.valueAsNumber, true);
    input.onchange = () => changeLimit(point, input.valueAsNumber, true);
  }
  function auto(all) {
    const before = state.layers.map((l) => [l.low, l.high]);
    let applied = false;
    state.layers.forEach((l, i) => {
      if (!state.linked && (all ? !l.enabled : i !== state.selected)) return;
      const h = state.linked ? data.info.rgb : data.info.channels[i];
      if (h.varies) {
        [l.low, l.high] = h.auto;
        applied = true;
      }
    });
    if (applied) {
      state.undo = before;
      changed();
    }
  }
  find(".auto").onclick = () => auto(false);
  find(".auto-visible").onclick = () => auto(true);
  find(".undo").onclick = () => {
    if (state.undo)
      state.layers.forEach((l, i) => ([l.low, l.high] = state.undo[i]));
    state.undo = null;
    changed();
  };
  find(".reset-window").onclick = () => {
    targets().forEach((l) => ([l.low, l.high] = histogram().domain));
    state.undo = null;
    changed();
  };
  find(".hist-fit").onclick = () => {
    state.full = !state.full;
    draw();
  };
  function chartColour() {
    return state.linked
      ? "#92d9c1"
      : state.mode === "grayscale"
        ? "#cdd5d3"
        : state.layers[state.selected].colour;
  }
  function draw() {
    const layer = state.layers[state.selected],
      h = histogram(),
      range = chartRange(),
      name = state.linked
        ? "All RGB colours"
        : channelLabel(slide, state.selected);
    find(".view-mode").textContent = state.linked
      ? "RGB"
      : state.mode === "composite"
        ? state.layers.filter((l) => l.enabled).length + " channels visible"
        : channelLabel(slide, state.selected);
    find(".rgb-option").hidden = !slide.rgb;
    find(".rgb-individual").checked = !state.linked;
    find(".channel-options").hidden = state.linked;
    pane.channel.value = state.mode;
    for (const [i, { row, show, colour, name }] of rowNodes.entries()) {
      const l = state.layers[i];
      row.classList.toggle("selected", i === state.selected);
      show.checked = l.enabled;
      show.disabled = state.mode !== "composite";
      colour.style.setProperty("--swatch", l.colour);
      colour.setAttribute(
        "aria-expanded",
        String(!palette.hidden && i === state.selected),
      );
      name.setAttribute("aria-pressed", String(i === state.selected));
    }
    find(".palette-name").textContent =
      channelLabel(slide, state.selected) + " colour";
    find(".custom-colour").value = layer.colour;
    for (const b of palette.querySelectorAll(".preset"))
      b.setAttribute("aria-pressed", String(b.value === layer.colour));
    find(".hist-name").textContent = name;
    find(".hist-min").textContent = intensityNumber(range[0]);
    find(".hist-max").textContent = intensityNumber(range[1]);
    find(".hist-fit").textContent = state.full
      ? "Chart · full range"
      : "Chart · fit data";
    for (const [point, value] of [
      ["black", layer.low],
      ["white", layer.high],
    ]) {
      const slider = find("." + point + "-range"),
        input = find("." + point + "-value");
      slider.min = range[0];
      slider.max = range[1];
      slider.step = integer ? "1" : "any";
      slider.value = value;
      input.step = integer ? "1" : "any";
      input.value = value;
      input.setAttribute("aria-label", point + " point value for " + name);
    }
    find(".auto").disabled = !h.varies;
    find(".auto-visible").hidden =
      state.mode !== "composite" || state.linked || state.layers.length < 2;
    find(".auto-visible").disabled = !state.layers.some(
      (l, i) => l.enabled && data.info.channels[i].varies,
    );
    find(".undo").disabled = !state.undo;
    find(".sample-note").textContent =
      intensityNumber(h.count) +
      (data.legacy
        ? " preview samples · 8-bit overview values"
        : " overview samples") +
      " · log count";
    const canvas = find(".histogram");
    canvas.setAttribute(
      "aria-label",
      name +
        " intensity histogram, black point " +
        layer.low +
        ", white point " +
        layer.high,
    );
    drawHistogram(
      canvas,
      h,
      range,
      [layer.low, layer.high],
      chartColour(),
      integer,
    );
  }
  draw();
}
