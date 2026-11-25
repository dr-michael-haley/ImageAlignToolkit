"use strict";

// Dye aliases and display colours follow SlideScannerBrowser/src/channels.js.
const dyeRules = [
  [/\b(DAPI|HOECHST(?:\s*\d+)?|BFP|EBFP|UV)\b/, "#0000ff"],
  [/\b(FITC|EGFP|GFP|CY\s*2)\b/, "#00ff00"],
  [/\b(TX\s*RED|TEXAS\s*RED|MCHERRY)\b/, "#ff0000"],
  [/\b(TRITC|CY\s*3(?:\.5)?|RHODAMINE)\b/, "#ff8000"],
  [/\b(CY\s*5(?:\.5)?|DRAQ\s*5|APC)(?!\s*CY\s*7)\b/, "#ff00ff"],
  [/\bCY\s*7\b/, "#00ffff"],
];
const dyeBands = {
  350: "#0000ff",
  405: "#0000ff",
  430: "#00ffff",
  488: "#00ff00",
  514: "#00ff00",
  532: "#ffff00",
  546: "#ff8000",
  555: "#ff8000",
  568: "#ff8000",
  594: "#ff0000",
  610: "#ff0000",
  633: "#ff00ff",
  635: "#ff00ff",
  647: "#ff00ff",
  650: "#ff00ff",
  660: "#ff00ff",
  680: "#ff00ff",
  700: "#00ffff",
  750: "#00ffff",
  755: "#00ffff",
  770: "#00ffff",
  790: "#00ffff",
};
const rgbColours = ["#ff0000", "#00ff00", "#0000ff"];
function channelColour(slide, i) {
  if (slide.rgb)
    return { colour: rgbColours[i], basis: "Original RGB component" };
  const metadata = slide.colors?.[i];
  if (/^#[0-9a-f]{6}$/i.test(metadata))
    return { colour: metadata.toLowerCase(), basis: "Recorded channel colour" };
  const name = slide.channels[i]
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[_\-/]+/g, " ")
    .replace(/\s+/g, " ");
  const matches = new Set(
    dyeRules.filter(([rule]) => rule.test(name)).map(([, colour]) => colour),
  );
  for (const match of name.matchAll(
    /\b(?:ALEXA\s*(?:FLUOR\s*)?|AF\s*|DY\s*LIGHT\s*)(\d{3})\b/g,
  )) {
    if (dyeBands[match[1]]) matches.add(dyeBands[match[1]]);
  }
  if (matches.size === 1)
    return { colour: [...matches][0], basis: "Matched channel name" };
  const fallback = [
    "#ffffff",
    "#ffff00",
    "#00ffff",
    "#ff8000",
    "#8080ff",
    "#80ff80",
  ];
  return {
    colour: fallback[i % fallback.length],
    basis: matches.size
      ? "Ambiguous channel name"
      : "Unrecognised channel name",
  };
}
function makeDisplay(slide, data) {
  const layers = slide.channels.map((name, i) => {
    const { colour, basis } = channelColour(slide, i),
      h = data.info.channels[i];
    const limits = slide.rgb
      ? data.info.rgb.domain
      : slide.dtype === "uint8" || data.legacy
        ? h.domain
        : h.auto;
    return {
      name,
      colour,
      automatic: colour,
      basis,
      enabled: true,
      low: limits[0],
      high: limits[1],
    };
  });
  return {
    mode: layers.length > 1 ? "composite" : "colour",
    selected: 0,
    linked: slide.rgb,
    layers,
    full: false,
    undo: null,
    kind: slide.rgb ? "rgb" : "planes",
    dtype: data.legacy ? "preview8" : slide.dtype,
  };
}
function visibleLayers(state) {
  return state.layers.flatMap((layer, i) => {
    if (state.mode === "composite" ? !layer.enabled : i !== state.selected)
      return [];
    return [
      [
        i,
        state.mode === "grayscale" ? "ffffff" : layer.colour.slice(1),
        layer.low,
        layer.high,
      ],
    ];
  });
}
function retainChannels(next, previous) {
  if (!previous || next.kind !== previous.kind || next.dtype !== previous.dtype)
    return;
  const key = (n) =>
    n
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const unique = (layers, name) => layers.filter((l) => key(l.name) === name);
  let matched = false;
  for (const [i, layer] of next.layers.entries()) {
    const name = key(layer.name),
      found = unique(previous.layers, name);
    if (found.length !== 1 || unique(next.layers, name).length !== 1) continue;
    const { colour, enabled, low, high } = found[0];
    Object.assign(layer, { colour, enabled, low, high });
    if (found[0] === previous.layers[previous.selected]) next.selected = i;
    matched = true;
  }
  if (matched) {
    next.linked = previous.linked;
    next.mode = previous.mode;
  }
}
const sampleTypes = {
  uint8: Uint8Array,
  uint16: Uint16Array,
  int8: Int8Array,
  int16: Int16Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
};
async function decodePlane(plane) {
  const Type = sampleTypes[plane.dtype];
  if (
    !Type ||
    !Number.isSafeInteger(plane.width) ||
    !Number.isSafeInteger(plane.height) ||
    Math.min(plane.width, plane.height) < 1 ||
    Math.max(plane.width, plane.height) > 1400
  )
    throw Error("Invalid overview plane dimensions or type.");
  const encoded = Uint8Array.from(atob(plane.data), (c) => c.charCodeAt(0));
  const stream = new Blob([encoded])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const buffer = await new Response(stream).arrayBuffer();
  if (buffer.byteLength !== plane.width * plane.height * Type.BYTES_PER_ELEMENT)
    throw Error("Incomplete overview plane.");
  return new Type(buffer);
}
function previewHistogram(bins) {
  const count = bins.reduce((a, b) => a + b, 0),
    positive = count - bins[0];
  let accumulated = 0,
    white = 255;
  for (let i = 1; i < 256 && positive; i++) {
    accumulated += bins[i];
    if (accumulated >= positive * 0.9999) {
      white = i;
      break;
    }
  }
  return {
    bins,
    range: [0, 255],
    domain: [0, 255],
    auto: [0, white],
    count,
    varies: bins.filter((n) => n > 0).length > 1,
  };
}
async function loadDisplayData(slide, live) {
  if (live)
    return {
      info: await request(
        "/api/display?" + new URLSearchParams({ id: slide.id }),
      ),
    };
  if (slide.planes || slide.displayInfo) {
    const info = slide.displayInfo;
    const validRange = (r) =>
      Array.isArray(r) &&
      r.length === 2 &&
      r.every(Number.isFinite) &&
      r[1] > r[0];
    const validHistogram = (h) =>
      h &&
      [h.range, h.domain, h.auto].every(validRange) &&
      Array.isArray(h.bins) &&
      h.bins.length === 256 &&
      h.bins.every((n) => Number.isSafeInteger(n) && n >= 0) &&
      Number.isSafeInteger(h.count) &&
      h.count >= 0;
    if (
      !Array.isArray(info?.channels) ||
      info.channels.length !== slide.channels.length ||
      !info.channels.every(validHistogram) ||
      (slide.rgb && !validHistogram(info.rgb))
    )
      throw Error(
        "The workspace contains an incomplete channel histogram. Prepare the overview JSON again.",
      );
    if (
      !Array.isArray(slide.planes) ||
      slide.planes.length !== slide.channels.length ||
      slide.planes.some(
        (p) =>
          p.width !== slide.planes[0].width ||
          p.height !== slide.planes[0].height,
      )
    )
      throw Error("Overview channel dimensions differ.");
    return {
      info: slide.displayInfo,
      width: slide.planes[0].width,
      height: slide.planes[0].height,
      pixels: await Promise.all(slide.planes.map(decodePlane)),
    };
  }
  // Legacy workspaces have windowed JPEG overviews only. Their sliders use preview units.
  const pixels = [],
    channels = [],
    canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  for (const url of slide.previews) {
    const img = new Image();
    img.src = url;
    await img.decode();
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    for (let c = 0; c < (slide.rgb ? 3 : 1); c++) {
      const plane = new Uint8Array(img.width * img.height),
        bins = new Array(256).fill(0);
      const stride = Math.max(1, Math.ceil(plane.length / 65536));
      for (let i = 0; i < plane.length; i++) {
        plane[i] = rgba[4 * i + c];
        if (i % stride === 0) bins[plane[i]]++;
      }
      pixels.push(plane);
      channels.push(previewHistogram(bins));
    }
  }
  const info = { channels };
  if (slide.rgb)
    info.rgb = previewHistogram(
      channels[0].bins.map((_, i) =>
        channels.reduce((n, h) => n + h.bins[i], 0),
      ),
    );
  return {
    info,
    pixels,
    width: canvas.width,
    height: canvas.height,
    legacy: true,
  };
}
function portableDisplay(data, layers) {
  const canvas = document.createElement("canvas");
  canvas.width = data.width;
  canvas.height = data.height;
  const ctx = canvas.getContext("2d"),
    out = ctx.createImageData(canvas.width, canvas.height);
  const sources = layers.map(([c, hex, low, high]) => ({
    pixels: data.pixels[c],
    low,
    width: high - low,
    rgb: [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)),
  }));
  for (let p = 0, o = 0; p < canvas.width * canvas.height; p++, o += 4) {
    let red = 0,
      green = 0,
      blue = 0;
    for (const { pixels, low, width, rgb } of sources) {
      const v = Math.max(0, Math.min(1, (pixels[p] - low) / width)) || 0;
      red += v * rgb[0];
      green += v * rgb[1];
      blue += v * rgb[2];
    }
    out.data[o] = Math.round(red);
    out.data[o + 1] = Math.round(green);
    out.data[o + 2] = Math.round(blue);
    out.data[o + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/png");
}
