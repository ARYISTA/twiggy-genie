// Twiggy's pixel art. Everything is painted by this code, so there are no image files and every shop looks different.
// Light always comes from the top left. Shading uses a few flat colours and an ordered dither, as in hand-made sprites.

/** From dark to light. @type {Record<string, string[]>} */
const RAMPS = {
  mango: ["#8f3f0c", "#c8640f", "#ef8c18", "#ffb52a", "#ffd564", "#fff1b8"],
  tomato: ["#6d1420", "#9e2024", "#cf3428", "#ea5638", "#fb8a62", "#ffc4a0"],
  leaf: ["#153f2c", "#1f6135", "#2f8742", "#55ab4a", "#8dcc5c", "#d0ec92"],
  sky: ["#1f4f7d", "#2f79ab", "#4fa6d3", "#86cbea", "#b9e4f5", "#e8f8fb"],
  steel: ["#48505e", "#6d7886", "#98a4ae", "#c0cbd0", "#e2eae9", "#ffffff"],
  wood: ["#43241a", "#673720", "#8f5128", "#b77336", "#d99c50", "#f2c981"],
  crust: ["#6d3111", "#9c4f16", "#cb7c22", "#e9a53a", "#f8c961", "#ffe9a6"],
  cream: ["#a37d55", "#c9a375", "#e6c899", "#f5e2bd", "#fdf3da", "#ffffff"],
  rice: ["#b59a6c", "#d6bf90", "#ecdcb4", "#f8eed2", "#fffaea", "#ffffff"],
  clay: ["#50201a", "#7a3322", "#a44d2c", "#c76b3b", "#e29058", "#f5ba87"],
  brown: ["#30140f", "#4c2116", "#6f3320", "#93502f", "#b87446", "#dba06c"],
  gravy: ["#74210f", "#a53813", "#d2581a", "#ec7f2a", "#f9a94d", "#ffd58c"],
  pink: ["#7c2d3a", "#ad4a4f", "#d9736a", "#f09c86", "#fbc3a8", "#ffe3cf"],
  road: ["#3d3b47", "#4c4a57", "#5c5a67", "#6f6d79", "#86848d", "#a19fa5"],
  stone: ["#8d7b6b", "#a99683", "#c5b39d", "#dccdb6", "#eee2cd", "#faf3e4"],
  night: ["#2a1b17", "#3b2822", "#50382e", "#6a4d3e", "#86654f", "#a58265"],
};
const INK = "#2a1b17";
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** @type {Map<string, number>} */
const packed = new Map();
/** `#rrggbb` as one number, in the byte order of a canvas. @param {string} hex */
function pack(hex) {
  let value = packed.get(hex);
  if (value === undefined) {
    const n = parseInt(hex.slice(1), 16);
    value = (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
    packed.set(hex, value);
  }
  return value;
}
/** The same numbers for the same seed, so a shop looks the same on every visit. @param {string | number} seed */
export function dice(seed) {
  let a = 2166136261;
  for (const c of String(seed)) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @typedef {string | string[]} Paint one colour, or a ramp from dark to light */

export class Sprite {
  /** @param {number} w @param {number} h */
  constructor(w, h) {
    this.w = Math.max(1, Math.round(w));
    this.h = Math.max(1, Math.round(h));
    this.px = new Uint32Array(this.w * this.h);
  }
  /** @param {number} x @param {number} y */
  at(x, y) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? (this.px[y * this.w + x] ?? 0) : 0;
  }
  /** `light` from 0 to 1 picks a colour of a ramp. @param {number} x @param {number} y @param {Paint} paint @param {number} [light] */
  dot(x, y, paint, light = 0.5) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return this;
    let colour = paint;
    if (typeof colour !== "string") {
      const level = light * (colour.length - 1) + ((BAYER[(y & 3) * 4 + (x & 3)] ?? 0) / 16 - 0.47) * 0.75;
      colour = colour[Math.max(0, Math.min(colour.length - 1, Math.round(level)))] ?? INK;
    }
    this.px[y * this.w + x] = pack(colour);
    return this;
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {Paint} paint @param {number} [top] light at the top @param {number} [bottom] light at the bottom */
  box(x, y, w, h, paint, top = 0.5, bottom = top) {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        this.dot(x + i, y + j, paint, top + ((bottom - top) * j) / Math.max(1, h - 1));
    return this;
  }
  /** A round body. `from` and `to` cut it, as parts of its height from 0 to 1. @param {number} cx @param {number} cy @param {number} rx @param {number} ry @param {Paint} paint @param {{ from?: number, to?: number, gain?: number, lift?: number }} [o] */
  ball(cx, cy, rx, ry, paint, { from = 0, to = 1, gain = 0.62, lift = 0.36 } = {}) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) {
      const part = (y - (cy - ry)) / (2 * ry);
      if (part < from || part > to) continue;
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const r = nx * nx + ny * ny;
        // A single pixel at the tip of a curve looks like a thorn.
        if (r > (rx > 4 ? 0.975 : 1)) continue;
        this.dot(x, y, paint, lift + gain * (-0.5 * nx - 0.62 * ny + 0.6 * Math.sqrt(1 - r)) * 0.9);
      }
    }
    return this;
  }
  /** @param {[number, number][]} points @param {Paint} paint @param {(x: number, y: number) => number} [light] */
  poly(points, paint, light = () => 0.5) {
    const ys = points.map((p) => p[1]);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.max(...ys); y++) {
      /** @type {number[]} */
      const cuts = [];
      points.forEach(([ax, ay], i) => {
        const [bx, by] = points[(i + 1) % points.length] ?? [0, 0];
        if (ay <= y !== by <= y) cuts.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
      });
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2)
        for (let x = Math.round(cuts[i] ?? 0); x < Math.round(cuts[i + 1] ?? 0); x++)
          this.dot(x, y, paint, light(x, y));
    }
    return this;
  }
  /** @param {number} ax @param {number} ay @param {number} bx @param {number} by @param {Paint} paint @param {number} [thick] @param {number} [light] */
  line(ax, ay, bx, by, paint, thick = 1, light = 0.5) {
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let i = 0; i <= n; i++)
      this.box(
        Math.round(ax + ((bx - ax) * i) / n - (thick - 1) / 2),
        Math.round(ay + ((by - ay) * i) / n - (thick - 1) / 2),
        thick,
        thick,
        paint,
        light,
      );
    return this;
  }
  /** Crumbs, spots and seeds, only on what is painted already. @param {number} cx @param {number} cy @param {number} rx @param {number} ry @param {string[]} colours @param {number} count @param {() => number} rnd @param {number} [size] */
  sprinkle(cx, cy, rx, ry, colours, count, rnd, size = 1) {
    for (let i = 0; i < count; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd());
      const x = Math.round(cx + Math.cos(a) * r * rx);
      const y = Math.round(cy + Math.sin(a) * r * ry);
      if (this.at(x, y)) this.box(x, y, size, 1, colours[Math.floor(rnd() * colours.length)] ?? INK);
    }
    return this;
  }
  /** A dark line around everything that is painted. @param {string} [colour] */
  outline(colour = INK) {
    const before = this.px.slice();
    const full = (/** @type {number} */ x, /** @type {number} */ y) =>
      x >= 0 && y >= 0 && x < this.w && y < this.h && before[y * this.w + x];
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++)
        if (!full(x, y) && (full(x - 1, y) || full(x + 1, y) || full(x, y - 1) || full(x, y + 1)))
          this.dot(x, y, colour);
    return this;
  }
  /** @param {Sprite} other @param {number} x @param {number} y @param {{ flip?: boolean, tint?: string }} [o] */
  put(other, x, y, { flip = false, tint } = {}) {
    x = Math.round(x);
    y = Math.round(y);
    for (let j = 0; j < other.h; j++)
      for (let i = 0; i < other.w; i++) {
        const c = other.px[j * other.w + (flip ? other.w - 1 - i : i)] ?? 0;
        const tx = x + i;
        const ty = y + j;
        if (c && tx >= 0 && ty >= 0 && tx < this.w && ty < this.h)
          this.px[ty * this.w + tx] = tint ? pack(tint) : c;
      }
    return this;
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h */
  cut(x, y, w, h) {
    const part = new Sprite(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) part.px[j * part.w + i] = this.at(x + i, y + j);
    return part;
  }
  /** @param {HTMLCanvasElement} canvas */
  paintOn(canvas) {
    canvas.width = this.w;
    canvas.height = this.h;
    canvas
      .getContext("2d")
      ?.putImageData(new ImageData(new Uint8ClampedArray(this.px.slice().buffer), this.w, this.h), 0, 0);
  }
}
const R = (/** @type {string} */ name) => RAMPS[name] ?? [INK];

// ---------- Food, 40 × 40 ----------

/** A bowl seen from slightly above, with a heap of something in it. @param {string} pot @param {(s: Sprite, rnd: () => number) => void} heap */
const bowl = (pot, heap) => (/** @type {Sprite} */ s, /** @type {() => number} */ rnd) => {
  s.ball(20, 21, 17, 14, R(pot), { from: 0.45, lift: 0.3 });
  s.box(14, 34, 12, 2, R(pot), 0.12);
  s.ball(20, 20, 17, 6, R(pot), { gain: 0.3, lift: 0.62 });
  s.ball(20, 20, 15, 4.6, R(pot), { gain: 0.1, lift: 0.08 });
  heap(s, rnd);
  // The front edge covers the lower part of the heap.
  for (let x = 4; x <= 36; x++) {
    const y = 20 + Math.sqrt(Math.max(0, 1 - ((x - 20) / 16.5) ** 2)) * 5.6;
    s.dot(x, y, R(pot), 0.95 - (x / 40) * 0.5).dot(x, y + 1, R(pot), 0.62 - (x / 40) * 0.35);
  }
};
/** Only the part of a heap that is above the bowl's front edge. @param {Sprite} s @param {number} height @param {string} what @param {{ gain?: number, lift?: number }} [o] */
const heapOf = (s, height, what, o) => {
  for (let y = 20 - height; y <= 25; y++)
    for (let x = 5; x <= 35; x++) {
      const nx = (x - 20) / 15;
      const top = 20 - height * Math.sqrt(Math.max(0, 1 - nx * nx));
      const bottom = 20 + 4.6 * Math.sqrt(Math.max(0, 1 - nx * nx));
      if (y < top || y > bottom || Math.abs(nx) > 1) continue;
      const part = (y - top) / Math.max(1, bottom - top);
      s.dot(x, y, R(what), (o?.lift ?? 0.86) - part * (o?.gain ?? 0.45) - nx * 0.2);
    }
};
const liquid = (/** @type {Sprite} */ s, /** @type {string} */ what) =>
  s.ball(20, 20, 15, 4.6, R(what), { gain: 0.3, lift: 0.42 }).line(9, 19, 15, 18, R(what), 1, 1);
const coriander = (
  /** @type {Sprite} */ s,
  /** @type {() => number} */ rnd,
  /** @type {number} */ y,
  n = 12,
) => s.sprinkle(20, y, 11, 4, ["#2f8742", "#55ab4a", "#8dcc5c"], n, rnd, 2);
const cubes = (
  /** @type {Sprite} */ s,
  /** @type {string} */ what,
  /** @type {[number, number][]} */ places,
) =>
  places.forEach(([x, y]) =>
    s
      .box(x, y, 6, 2, R(what), 0.95)
      .box(x, y + 2, 6, 3, R(what), 0.55)
      .box(x + 5, y + 1, 1, 4, R(what), 0.3),
  );
const plate = (/** @type {Sprite} */ s, y = 30) =>
  s
    .ball(20, y, 19, 6, R("steel"), { gain: 0.35, lift: 0.5 })
    .ball(20, y - 1, 15, 4, R("steel"), { gain: 0.2, lift: 0.8 });

/** @type {Record<string, (s: Sprite, rnd: () => number) => void>} */
const FOOD = {
  dosa(s, rnd) {
    plate(s);
    s.poly(
      [
        [3, 27],
        [28, 8],
        [38, 13],
        [37, 20],
        [12, 31],
      ],
      R("crust"),
      (x, y) => 0.95 - (y - 8) / 34 - ((x + y) % 9 < 2 ? 0.2 : 0),
    );
    s.poly(
      [
        [28, 8],
        [38, 13],
        [37, 20],
        [31, 17],
      ],
      R("crust"),
      (x, y) => 0.3 + (y - 8) / 50,
    );
    s.sprinkle(20, 20, 14, 7, ["#9c4f16", "#cb7c22"], 26, rnd, 2);
    s.ball(32, 30, 5, 3.4, R("steel"), { lift: 0.3 }).ball(32, 29, 4, 2, R("leaf"), { lift: 0.5 });
    s.ball(23, 33, 5, 3.4, R("steel"), { lift: 0.3 }).ball(23, 32, 4, 2, R("rice"), { lift: 0.7 });
  },
  idli(s) {
    plate(s, 29);
    s.ball(12, 24, 9, 6, R("rice"), { lift: 0.5 })
      .ball(24, 26, 9, 6, R("rice"), { lift: 0.5 })
      .ball(18, 18, 9, 6, R("rice"), { lift: 0.55 });
    s.ball(33, 27, 6, 5, R("steel"), { from: 0.3, lift: 0.3 }).ball(33, 25, 5, 2.4, R("gravy"), {
      lift: 0.45,
    });
    s.dot(32, 25, "#2f8742").dot(34, 24, "#2f8742");
  },
  vada(s) {
    plate(s, 30);
    for (const [x, y] of /** @type {const} */ ([
      [12, 24],
      [28, 25],
      [20, 17],
    ])) {
      s.ball(x, y, 9, 7, R("crust"), { lift: 0.3 });
      s.ball(x, y - 1, 3, 2, R("brown"), { lift: 0.05 });
    }
  },
  biryani: bowl("clay", (s, rnd) => {
    heapOf(s, 13, "rice");
    s.sprinkle(20, 14, 12, 7, ["#f59a24", "#ffb52a", "#ea7a1c"], 46, rnd, 3);
    s.ball(14, 13, 4.5, 3.5, R("brown"), { lift: 0.4 }).ball(26, 15, 5, 3.5, R("brown"), { lift: 0.4 });
    s.ball(20, 9, 3.5, 3, R("rice"), { lift: 0.6 }).ball(20.5, 9.5, 1.5, 1.5, R("mango"), { lift: 0.6 });
    coriander(s, rnd, 14, 9);
  }),
  rice: bowl("steel", (s, rnd) => {
    heapOf(s, 11, "rice");
    s.sprinkle(20, 15, 12, 6, ["#6f3320", "#d6bf90", "#e9a53a"], 30, rnd, 2);
    coriander(s, rnd, 15, 6);
  }),
  lemonrice: bowl("steel", (s, rnd) => {
    heapOf(s, 11, "mango", { lift: 0.95, gain: 0.35 });
    s.sprinkle(20, 14, 12, 6, ["#fff1b8", "#c8640f"], 40, rnd, 2);
    s.ball(26, 11, 5, 4, R("mango"), { lift: 0.6 }).ball(26, 11, 3, 2.4, "#fff1b8");
    coriander(s, rnd, 15, 8);
  }),
  curry: bowl("clay", (s, rnd) => {
    liquid(s, "gravy");
    cubes(s, "cream", [
      [10, 15],
      [18, 13],
      [25, 16],
      [16, 18],
    ]);
    coriander(s, rnd, 18, 9);
  }),
  chickencurry: bowl("clay", (s, rnd) => {
    liquid(s, "tomato");
    s.ball(14, 16, 6, 4.5, R("brown"), { lift: 0.42 })
      .ball(25, 17, 6, 4.5, R("brown"), { lift: 0.42 })
      .ball(20, 13, 5, 4, R("clay"), { lift: 0.45 });
    s.line(12, 20, 19, 21, "#fff3da", 1).line(24, 21, 28, 19, "#fff3da", 1);
    coriander(s, rnd, 17, 9);
  }),
  dal: bowl("brown", (s, rnd) => {
    liquid(s, "clay");
    s.ball(20, 19, 5, 2, R("cream"), { lift: 0.7 }).line(17, 19, 22, 20, "#ea7a1c");
    coriander(s, rnd, 20, 7);
  }),
  noodles: bowl("tomato", (s, rnd) => {
    heapOf(s, 11, "crust", { lift: 0.75 });
    for (let i = 0; i < 9; i++) {
      const x = 8 + i * 2.8;
      for (let y = 0; y < 13; y++)
        s.dot(
          x + Math.sin(y / 1.6 + i) * 1.6,
          11 + y * 0.8 + Math.abs(i - 4) * 0.9,
          i % 2 ? "#ffe9a6" : "#cb7c22",
        );
    }
    s.sprinkle(20, 14, 11, 5, ["#ea5638", "#2f8742", "#8dcc5c"], 12, rnd, 3);
    s.line(24, 14, 37, 1, R("wood"), 1, 0.9).line(27, 15, 39, 4, R("wood"), 1, 0.7);
  }),
  manchurian: bowl("tomato", (s, rnd) => {
    liquid(s, "brown");
    for (const [x, y] of /** @type {const} */ ([
      [12, 16],
      [21, 14],
      [29, 17],
      [17, 19],
      [25, 20],
    ]))
      s.ball(x, y, 4.6, 4, R("clay"), { lift: 0.32 });
    s.sprinkle(20, 16, 12, 5, ["#8dcc5c", "#55ab4a", "#ea5638"], 14, rnd, 2);
  }),
  salad: bowl("wood", (s, rnd) => {
    heapOf(s, 10, "leaf", { lift: 0.8 });
    s.ball(12, 13, 4, 3.5, R("leaf"), { lift: 0.55 }).ball(27, 12, 5, 4, R("leaf"), { lift: 0.6 });
    s.ball(18, 11, 3, 3, R("tomato"), { lift: 0.5 }).ball(24, 17, 3, 3, R("tomato"), { lift: 0.5 });
    cubes(s, "cream", [
      [11, 17],
      [19, 15],
    ]);
    s.sprinkle(20, 15, 12, 5, ["#ffd564", "#fdf3da"], 10, rnd, 2);
  }),
  sprouts: bowl("wood", (s, rnd) => {
    heapOf(s, 9, "crust", { lift: 0.8 });
    s.sprinkle(20, 15, 13, 6, ["#8dcc5c", "#2f8742", "#ea5638", "#fdf3da"], 46, rnd, 2);
  }),
  upma: bowl("steel", (s, rnd) => {
    heapOf(s, 11, "cream", { lift: 0.85 });
    s.sprinkle(20, 14, 12, 6, ["#ea5638", "#2f8742", "#ffb52a", "#6f3320"], 24, rnd, 2);
  }),
  gulab: bowl("steel", (s) => {
    liquid(s, "crust");
    s.ball(13, 16, 6, 5.5, R("brown"), { lift: 0.4 })
      .ball(26, 16, 6, 5.5, R("brown"), { lift: 0.4 })
      .ball(20, 19, 6, 5, R("brown"), { lift: 0.45 });
    s.box(19, 15, 3, 1, "#8dcc5c").box(12, 12, 2, 1, "#8dcc5c");
  }),
  rasmalai: bowl("steel", (s) => {
    liquid(s, "mango");
    s.ball(13, 18, 6, 4, R("rice"), { lift: 0.62 })
      .ball(26, 18, 6, 4, R("rice"), { lift: 0.62 })
      .ball(20, 15, 6, 4, R("rice"), { lift: 0.66 });
    s.box(19, 13, 3, 1, "#55ab4a").box(12, 17, 2, 1, "#55ab4a").box(26, 16, 2, 1, "#cf3428");
  }),
  custard(s) {
    s.poly(
      [
        [9, 10],
        [31, 10],
        [27, 32],
        [13, 32],
      ],
      R("sky"),
      (x) => 0.98 - (x - 9) / 60,
    );
    s.poly(
      [
        [11, 16],
        [29, 16],
        [26, 31],
        [14, 31],
      ],
      R("mango"),
      (x) => 0.9 - (x - 11) / 40,
    );
    s.ball(20, 14, 10, 5, R("cream"), { lift: 0.55 });
    s.ball(15, 11, 3, 3, R("tomato"), { lift: 0.5 })
      .ball(24, 11, 3.5, 3, R("leaf"), { lift: 0.6 })
      .ball(20, 9, 3, 3, R("mango"), { lift: 0.5 });
    s.box(16, 21, 3, 3, "#ea5638")
      .box(22, 25, 3, 3, "#55ab4a")
      .box(18, 32, 4, 3, R("sky"), 0.6)
      .box(13, 35, 14, 2, R("sky"), 0.8);
  },
  brownie(s, rnd) {
    plate(s);
    s.poly(
      [
        [6, 19],
        [22, 12],
        [35, 18],
        [19, 26],
      ],
      R("brown"),
      () => 0.62,
    );
    s.poly(
      [
        [6, 19],
        [19, 26],
        [19, 33],
        [6, 26],
      ],
      R("brown"),
      () => 0.3,
    );
    s.poly(
      [
        [19, 26],
        [35, 18],
        [35, 25],
        [19, 33],
      ],
      R("brown"),
      () => 0.12,
    );
    s.sprinkle(20, 19, 11, 4, ["#dba06c", "#4c2116"], 16, rnd, 2);
    s.ball(21, 13, 6, 5, R("cream"), { lift: 0.6 })
      .line(17, 14, 19, 19, "#4c2116", 2)
      .line(24, 12, 25, 18, "#4c2116", 2);
  },
  chikki(s, rnd) {
    plate(s);
    for (const [x, y] of /** @type {const} */ ([
      [4, 20],
      [13, 13],
      [18, 22],
    ])) {
      s.poly(
        [
          [x, y],
          [x + 9, y - 4],
          [x + 18, y],
          [x + 9, y + 4],
        ],
        R("crust"),
        () => 0.62,
      );
      s.poly(
        [
          [x, y],
          [x + 9, y + 4],
          [x + 9, y + 8],
          [x, y + 4],
        ],
        R("crust"),
        () => 0.32,
      );
      s.poly(
        [
          [x + 9, y + 4],
          [x + 18, y],
          [x + 18, y + 4],
          [x + 9, y + 8],
        ],
        R("crust"),
        () => 0.12,
      );
      s.sprinkle(x + 9, y, 7, 2, ["#fff1b8", "#9c4f16"], 9, rnd, 2);
    }
  },
  roll(s, rnd) {
    plate(s);
    s.poly(
      [
        [3, 24],
        [27, 8],
        [35, 17],
        [11, 33],
      ],
      R("crust"),
      (x, y) => 0.92 - Math.abs((y - 24 + (x - 3) * 0.67) / 12) * 0.6,
    );
    s.ball(30, 13, 5.4, 6, R("crust"), { lift: 0.5 }).ball(30, 13, 4, 4.4, R("gravy"), { lift: 0.4 });
    s.sprinkle(30, 13, 4, 4, ["#8dcc5c", "#fdf3da", "#9e2024"], 14, rnd, 2);
    s.sprinkle(18, 21, 11, 6, ["#9c4f16"], 16, rnd, 2);
    s.poly(
      [
        [2, 24],
        [13, 17],
        [21, 26],
        [10, 34],
      ],
      R("rice"),
      (x) => 0.95 - x / 50,
    );
    s.line(6, 25, 13, 32, "#cf3428").line(10, 22, 17, 29, "#cf3428");
  },
  bun(s, rnd) {
    plate(s);
    s.ball(20, 27, 15, 6, R("crust"), { lift: 0.3 });
    s.box(5, 22, 30, 3, R("leaf"), 0.6).ball(20, 21, 13, 5, R("gravy"), { lift: 0.5 });
    s.sprinkle(20, 23, 14, 2, ["#ea5638", "#8dcc5c", "#fdf3da"], 18, rnd, 2);
    s.ball(20, 17, 16, 12, R("crust"), { to: 0.55, lift: 0.42 });
    s.sprinkle(18, 11, 10, 4, ["#ffe9a6"], 12, rnd, 2);
  },
  pavbhaji(s, rnd) {
    plate(s, 28);
    s.ball(27, 14, 10, 8, R("crust"), { lift: 0.4, to: 0.8 }).ball(12, 13, 9, 7, R("crust"), {
      lift: 0.4,
      to: 0.8,
    });
    s.ball(17, 25, 13, 7, R("tomato"), { lift: 0.5 })
      .box(15, 21, 5, 3, "#ffd564")
      .box(15, 24, 5, 1, "#ef8c18");
    s.sprinkle(18, 25, 10, 4, ["#2f8742", "#fb8a62", "#fdf3da"], 18, rnd, 2);
    s.ball(33, 27, 4, 3, R("leaf"), { lift: 0.75 });
  },
  puri(s) {
    plate(s, 31);
    for (const [x, y] of /** @type {const} */ ([
      [10, 25],
      [21, 27],
      [15, 17],
      [26, 18],
    ])) {
      s.ball(x, y, 6.5, 6.5, R("crust"), { lift: 0.42 })
        .ball(x, y - 3, 3.4, 2.2, R("brown"), { lift: 0.1 })
        .ball(x, y - 3, 2.6, 1.4, R("leaf"), { lift: 0.6 });
    }
    s.box(30, 9, 8, 14, R("sky"), 0.95, 0.7).box(31, 13, 6, 9, R("leaf"), 0.7, 0.4);
  },
  bhel(s, rnd) {
    s.poly(
      [
        [7, 15],
        [33, 15],
        [21, 38],
        [18, 38],
      ],
      R("rice"),
      (x) => 0.95 - (x - 7) / 40,
    );
    for (let i = 0; i < 5; i++) s.line(11 + i * 5, 18, 16 + i * 2, 33, "#cf3428");
    s.ball(20, 13, 13, 8, R("crust"), { lift: 0.55 });
    s.sprinkle(20, 12, 12, 7, ["#fff1b8", "#2f8742", "#ea5638", "#fdf3da", "#c8640f"], 60, rnd, 2);
  },
  fish(s, rnd) {
    plate(s);
    s.poly(
      [
        [27, 20],
        [38, 11],
        [36, 20],
        [38, 28],
      ],
      R("crust"),
      (x, y) => 0.8 - y / 60,
    );
    s.ball(17, 20, 14, 8, R("crust"), { lift: 0.4 });
    s.sprinkle(18, 20, 12, 6, ["#9c4f16", "#ffe9a6"], 34, rnd, 2);
    s.box(8, 17, 2, 2, INK).line(12, 15, 13, 25, R("crust"), 1, 0.1);
    s.ball(31, 31, 5, 3, R("mango"), { lift: 0.7 }).ball(31, 31, 3, 1.6, "#fff1b8");
  },
  prawn: bowl("clay", (s, rnd) => {
    liquid(s, "gravy");
    for (const [x, y] of /** @type {const} */ ([
      [13, 15],
      [26, 15],
      [20, 18],
    ])) {
      for (let i = 0; i < 8; i++)
        s.ball(
          x + Math.cos(i / 2.1 - 2.6) * 5,
          y + Math.sin(i / 2.1 - 2.6) * 3.6,
          2.6 - i * 0.18,
          2.4 - i * 0.16,
          R("pink"),
          { lift: 0.5 },
        );
      s.dot(x - 5, y - 2, INK);
    }
    coriander(s, rnd, 18, 8);
  }),
  crab(s) {
    plate(s, 31);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++)
        s.line(20 + side * 9, 22 + i * 2, 20 + side * (16 - i), 26 + i * 3, R("tomato"), 2, 0.45);
      s.line(20 + side * 8, 19, 20 + side * 14, 13, R("tomato"), 3, 0.5);
      s.ball(20 + side * 14, 9, 5, 5, R("tomato"), { lift: 0.45 }).poly(
        [
          [20 + side * 14 - 1, 3],
          [20 + side * 14 + 3, 3],
          [20 + side * 14 + 1, 9],
        ],
        R("steel"),
        () => 0.8,
      );
    }
    s.ball(20, 21, 12, 8, R("tomato"), { lift: 0.42 });
    s.box(15, 12, 2, 4, R("tomato"), 0.6)
      .box(23, 12, 2, 4, R("tomato"), 0.6)
      .box(15, 11, 2, 2, INK)
      .box(23, 11, 2, 2, INK);
    s.line(16, 25, 24, 25, R("tomato"), 1, 0);
  },
  tikka(s, rnd) {
    plate(s);
    s.line(2, 30, 38, 8, R("steel"), 1, 0.7);
    [
      [9, 25],
      [17, 20],
      [25, 15],
      [32, 11],
    ].forEach(([x = 0, y = 0], i) => s.ball(x, y, 5, 5, R(i % 2 ? "tomato" : "gravy"), { lift: 0.4 }));
    s.sprinkle(20, 18, 15, 9, ["#4c2116"], 22, rnd, 2);
    s.ball(28, 28, 5, 3, R("leaf"), { lift: 0.6 }).ball(13, 33, 4, 2.4, R("pink"), { lift: 0.7 });
  },
  bread(s, rnd) {
    plate(s, 31);
    s.ball(20, 26, 16, 6, R("crust"), { lift: 0.36 })
      .ball(19, 22, 16, 6, R("crust"), { lift: 0.46 })
      .ball(20, 18, 16, 6.4, R("crust"), { lift: 0.55 });
    s.sprinkle(20, 18, 13, 4, ["#9c4f16", "#cb7c22"], 26, rnd, 3);
    s.box(17, 15, 6, 3, "#ffd564").box(17, 18, 6, 1, "#ef8c18");
  },
  bhature(s, rnd) {
    plate(s, 31);
    s.ball(25, 16, 13, 11, R("crust"), { lift: 0.5 });
    s.sprinkle(25, 14, 9, 7, ["#cb7c22", "#ffe9a6"], 22, rnd, 2);
    s.ball(12, 25, 10, 7, R("steel"), { from: 0.3, lift: 0.3 }).ball(12, 23, 8.6, 3.4, R("clay"), {
      lift: 0.45,
    });
    s.sprinkle(12, 23, 7, 2.4, ["#e29058", "#f5ba87", "#55ab4a"], 16, rnd, 2);
  },
  thali(s, rnd) {
    s.ball(20, 23, 19, 13, R("steel"), { gain: 0.35, lift: 0.5 }).ball(20, 22, 16.5, 10.6, R("steel"), {
      gain: 0.15,
      lift: 0.78,
    });
    s.ball(20, 24, 7, 4.6, R("rice"), { lift: 0.6 });
    const katori = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ what) =>
      s.ball(x, y + 1, 5, 4, R("steel"), { lift: 0.25 }).ball(x, y, 4, 2.6, R(what), { lift: 0.5 });
    katori(10, 17, "gravy");
    katori(20, 14, "leaf");
    katori(30, 17, "tomato");
    s.ball(31, 26, 5, 4, R("crust"), { lift: 0.5 }).ball(9, 27, 4, 3, R("mango"), { lift: 0.55 });
    s.sprinkle(20, 23, 6, 3, ["#8dcc5c", "#c9a375"], 8, rnd, 2);
  },
};
/** The dataset's dishes, matched by the words in their names. The first hit counts. @type {[RegExp, string][]} */
const DISHES = [
  [/biryani/, "biryani"],
  [/dosa/, "dosa"],
  [/idli/, "idli"],
  [/vada pav|dabeli/, "bun"],
  [/pav bhaji/, "pavbhaji"],
  [/vada/, "vada"],
  [/lemon rice/, "lemonrice"],
  [/rice|khichdi/, "rice"],
  [/noodle/, "noodles"],
  [/manchurian|kung pao/, "manchurian"],
  [/chilli paneer|kadai paneer|paneer butter/, "curry"],
  [/dal /, "dal"],
  [/bhature/, "bhature"],
  [/paratha/, "bread"],
  [/crab/, "crab"],
  [/prawn/, "prawn"],
  [/fish/, "fish"],
  [/thali/, "thali"],
  [/sprout/, "sprouts"],
  [/salad/, "salad"],
  [/chicken bowl/, "tikka"],
  [/roll/, "roll"],
  [/chicken|rogan|mutton/, "chickencurry"],
  [/upma/, "upma"],
  [/gulab/, "gulab"],
  [/rasmalai/, "rasmalai"],
  [/custard/, "custard"],
  [/brownie/, "brownie"],
  [/chikki/, "chikki"],
  [/pani puri/, "puri"],
  [/bhel/, "bhel"],
];
/** @param {string} name a dish's name, or the name of a drawing */
export function food(name) {
  const text = `${name.toLowerCase()} `;
  const kind = FOOD[name] ? name : (DISHES.find(([word]) => word.test(text))?.[1] ?? "thali");
  const s = new Sprite(42, 42);
  const inner = new Sprite(40, 40);
  FOOD[kind]?.(inner, dice(kind));
  return s.put(inner, 1, 1).outline();
}

// ---------- People ----------

/** @typedef {"idle" | "greet" | "think" | "search" | "cook" | "happy" | "confused" | "success" | "celebrate" | "help" | "listen" | "talk"} Mood */

/** A block seen slightly from the right and above: front, top and side. @param {Sprite} s @param {number} x @param {number} y @param {number} w @param {number} h @param {Paint} paint @param {number} [d] depth @param {number} [light] */
function block(s, x, y, w, h, paint, d = 3, light = 0.62) {
  for (let i = 1; i <= d; i++) {
    s.box(x + i, y - i, w, 1, paint, light + 0.34);
    s.box(x + w - 1 + i, y - i + 1, 1, h - 1, paint, light - 0.36);
  }
  s.box(x, y, w, h, paint, light + 0.08, light - 0.1);
  // Light catches the front edges.
  return s.box(x, y, w, 1, paint, light + 0.24).box(x, y, 1, h, paint, light + 0.18);
}

/** Drawings that were made already. There are only a few poses, and each is painted many times. @type {Map<string, Sprite>} */
const poses = new Map();
const W = 72;
const H = 92;

/**
 * Twiggy, a curry-leaf genie who cooks: chef's hat, apron and a brass lamp. 72 × 92.
 * Do not change the returned drawing, because it is shared.
 * @param {Mood} [mood] @param {{ blink?: boolean, frame?: number, look?: number, dish?: string }} [o] `dish` is what is served in "success"
 */
export function genie(mood = "idle", { blink = false, frame = 0, look = 0, dish = "biryani" } = {}) {
  const f = frame % 4;
  const key = `${mood} ${f} ${blink} ${look} ${mood === "success" ? dish : ""}`;
  let done = poses.get(key);
  if (!done) poses.set(key, (done = drawGenie(mood, f, blink, look, dish)));
  return done;
}
/** A dish on a steel plate, held in front of the apron. @param {string} dish */
function plated(dish) {
  const s = new Sprite(W, H).ball(35, 73, 21, 4, R("steel"), { lift: 0.6, gain: 0.4 }).outline();
  return s.put(food(dish), 14, 36);
}
/** @param {Mood} mood @param {number} f @param {boolean} blink @param {number} look @param {string} dish */
function drawGenie(mood, f, blink, look, dish) {
  const all = new Sprite(W, H);
  /** Every part has its own dark line. @param {(s: Sprite) => void} paint */
  const part = (paint) => {
    const s = new Sprite(W, H);
    paint(s);
    all.put(s.outline(), 0, 0);
  };
  const skin = R("mango");
  const tunic = R("leaf");
  const cloth = R("rice");
  const gold = R("crust");
  const glad = mood === "happy" || mood === "celebrate" || mood === "success";
  const up = mood === "celebrate" ? ([0, 1, 2, 1][f] ?? 0) : f % 2;
  // Searching turns the head from side to side. A confused head leans.
  const turn =
    mood === "search" ? ([-2, -1, 2, 1][f] ?? 0) : mood === "confused" || mood === "listen" ? 1 : 0;

  // The lamp.
  part((s) => {
    s.ball(56, 77, 7, 6.5, gold, { lift: 0.45 });
    for (let y = 73; y <= 81; y++)
      for (let x = 52; x <= 60; x++) if ((x - 56) ** 2 + (y - 77) ** 2 < 11) s.px[y * W + x] = 0;
  });
  part((s) => {
    s.poly(
      [
        [20, 73],
        [20, 84],
        [10, 79],
        [4, 72],
        [3, 67],
        [9, 67],
        [12, 72],
      ],
      gold,
      (x, y) => 1 - (y - 66) / 22,
    );
    s.ball(34, 79, 18, 7.5, gold, { lift: 0.42 });
    block(s, 27, 86, 15, 3, gold, 2, 0.45);
    block(s, 23, 72, 22, 3, gold, 2, 0.62);
    s.line(22, 78, 29, 77, R("crust"), 2, 1);
    s.box(33, 79, 4, 4, R("tomato"), 0.75, 0.45).box(33, 79, 2, 1, R("tomato"), 1);
  });
  // A body that comes out of the lamp in steps, like a stack of blocks.
  part((s) => {
    block(s, 30 + (f % 2), 68, 8, 5, tunic, 2, 0.45);
    block(s, 27, 64 - up, 14, 5 + up, tunic, 2, 0.52);
  });

  /** @param {number} side @param {number} hx @param {number} hy @param {number} [ex] elbow @param {number} [ey] */
  const arm = (side, hx, hy, ex = 34 + side * 19, ey = 54 - up) =>
    part((s) => {
      const light = side < 0 ? 0.68 : 0.42;
      s.line(34 + side * 12, 50 - up, ex, ey, skin, 6, light).line(ex, ey, hx, hy, skin, 5, light);
      // A rolled cream sleeve.
      s.line(34 + side * 12, 50 - up, 34 + side * 15, 51 - up, cloth, 8, side < 0 ? 0.8 : 0.5);
      block(s, hx - 3, hy - 3, 6, 6, skin, 2, 0.66);
    });
  /** A brass ladle that floats beside the genie. @param {number} x @param {number} y */
  const ladle = (x, y) => {
    part((s) => {
      s.line(x, y, x + 1, y - 17, gold, 2, 0.75).ball(x - 2, y + 3, 5, 3.6, gold, { lift: 0.42 });
    });
    all.box(x - 5, y + 1, 7, 1, "#6d3111");
    spark(x + 5, y - 20 + (f % 2), f % 2);
  };
  /** @param {number} x @param {number} y @param {number} [big] */
  const spark = (x, y, big = 0) =>
    all
      .line(x - 1 - big, y, x + 1 + big, y, "#ffd564")
      .line(x, y - 1 - big, x, y + 1 + big, "#ffd564")
      .dot(x, y, "#ffffff");

  // Arms behind the body.
  if (mood === "idle") arm(1, 53, 60);
  if (mood === "confused") (arm(-1, 9, 47 - up, 14, 56), arm(1, 60, 47 - up, 55, 56));
  if (mood === "celebrate") (arm(-1, 8, 34 - up, 13, 47 - up), arm(1, 61, 34 - up, 56, 47 - up));
  if (mood === "happy") (arm(-1, 11, 42 - up, 14, 52), arm(1, 58, 42 - up, 54, 52));
  if (mood === "help") arm(-1, 14, 63);
  // One hand behind the ear.
  if (mood === "listen") arm(1, 60, 36 - up, 63, 50);
  if (mood === "greet") arm(1, 62 + ([0, 2, 0, -2][f] ?? 0), 33, 58, 47);

  // Chest and apron.
  part((s) => {
    block(s, 23, 47 - up, 22, 18, tunic, 3, 0.62);
    s.box(26, 47 - up, 16, 17, cloth, 0.9, 0.62).box(23, 58 - up, 22, 2, R("tomato"), 0.6);
    s.box(29, 60 - up, 10, 4, cloth, 0.38).box(30, 61 - up, 8, 3, cloth, 0.78);
  });
  // The neckerchief.
  part((s) => {
    block(s, 24, 44 - up, 20, 4, R("tomato"), 3, 0.6);
    s.poly(
      [
        [31, 47 - up],
        [39, 47 - up],
        [35, 54 - up],
      ],
      R("tomato"),
      (x) => 0.9 - (x - 30) / 14,
    );
  });

  // The head, with ears like two curry leaves.
  const hx = 18 + turn;
  const top = 23 - up;
  for (const side of [-1, 1])
    part((s) => {
      const x = side < 0 ? hx : hx + 34;
      const tip = mood === "help" ? 6 : mood === "confused" && side > 0 ? 4 : -4;
      s.poly(
        [
          [x, top + 8],
          [x + side * 5, top + 7 + tip / 2],
          [x + side * 11, top + 10 + tip],
          [x + side * 6, top + 15 + tip / 3],
          [x, top + 15],
        ],
        tunic,
        (px, y) => 1 - (y - top - 4) / 18,
      );
      s.line(x, top + 12, x + side * 8, top + 11 + tip * 0.8, tunic, 1, 0.12);
    });
  part((s) => {
    block(s, hx, top, 32, 22, skin, 4, 0.66);
    // Soft corners.
    for (const [x = 0, y = 0] of [
      [hx, top + 21],
      [hx + 31, top + 21],
      [hx, top],
      [hx + 35, top + 17],
    ])
      s.px[y * W + x] = 0;
  });
  face();

  // The hat: a band and three puffs, with the sprout of Twiggy's sign.
  const hy = top - 2;
  const lean = mood === "confused" ? 2 : mood === "help" ? -2 : 0;
  part((s) => {
    s.line(hx + 19 + lean, hy - 12, hx + 20 + lean, hy - 16, R("wood"), 2, 0.6);
    s.ball(hx + 14 + lean, hy - 15, 5, 2.6, tunic, { lift: 0.6 }).ball(
      hx + 25 + lean,
      hy - 16,
      5,
      2.6,
      tunic,
      { lift: 0.62 },
    );
  });
  part((s) => {
    block(s, hx + 1 + lean, hy - 9, 14, 7, cloth, 3, 0.66);
    block(s, hx + 20 + lean, hy - 9, 13, 7, cloth, 3, 0.56);
    block(s, hx + 9 + lean, hy - 11, 16, 9, cloth, 3, 0.68);
    s.box(hx + 13 + lean, hy - 8, 1, 5, cloth, 0.3).box(hx + 20 + lean, hy - 8, 1, 5, cloth, 0.3);
    block(s, hx + 4, hy - 3, 25, 6, cloth, 4, 0.72);
    s.box(hx + 4, hy + 1, 25, 2, R("tomato"), 0.6);
  });

  // Arms and things in front.
  if (mood === "idle") {
    arm(-1, 13, 58);
    ladle(64, 45 - (f % 2) * 2);
  } else if (mood === "greet") arm(-1, 14, 60);
  else if (mood === "think") {
    arm(-1, 14, 60);
    arm(1, 45, 46 - up, 56, 56);
    for (let i = 0; i <= Math.min(f, 2); i++)
      part((s) => s.box(56 + i * 5, 22 - i * 6, 2 + i, 2 + i, "#fffaea"));
  } else if (mood === "search") {
    arm(-1, 14, 60);
    arm(1, 50 + turn, 44 - up, 58, 54);
    part((s) => {
      s.line(50 + turn, 42 - up, 47 + turn, 38 - up, R("wood"), 3, 0.5);
      s.ball(42 + turn, 32 - up, 8.5, 8.5, gold, { lift: 0.6 });
    });
    all
      .ball(42 + turn, 32 - up, 6.4, 6.4, "#e8f8fb")
      .ball(42 + turn, 33 - up, 3.6, 4.6, INK)
      .box(39 + turn, 28 - up, 3, 3, "#ffffff");
  } else if (mood === "cook") {
    const toss = [0, 9, 13, 7][f] ?? 0;
    arm(-1, 15, 58, 13, 55);
    arm(1, 50, 58, 57, 56);
    const pan = 60 - (f === 1 ? 2 : 0);
    part((s) => {
      s.ball(34, pan, 14, 7, R("night"), { from: 0.42, lift: 0.5 }).box(47, pan, 9, 2, R("night"), 0.5);
      s.box(20, pan - 1, 28, 2, R("night"), 0.85);
    });
    [
      [27, 0, "tomato"],
      [33, 3, "leaf"],
      [38, 1, "mango"],
      [31, -3, "cream"],
    ].forEach(([x, y, c]) =>
      part((s) => block(s, Number(x), pan - 5 - toss - Number(y), 3, 3, R(String(c)), 1, 0.62)),
    );
    for (const x of [28, 34, 40])
      all.ball(x, pan + 9, 2.4, 2 + ((x + f) % 3), ["#ea5638", "#ffb52a", "#ffe9a6"], { lift: 0.5 });
  } else if (mood === "success") {
    all.put(plated(dish), 0, 0);
    arm(-1, 16, 70, 11, 60);
    arm(1, 54, 70, 59, 60);
    spark(6, 40, f % 2);
    spark(66, 34, (f + 1) % 2);
  } else if (mood === "help") {
    arm(1, 58, 52, 56, 56);
    part((s) => {
      s.box(59, 34, 2, 18, R("wood"), 0.6);
      block(s, 52, 20, 15, 15, R("tomato"), 2, 0.55);
    });
    all.box(58, 23, 3, 6, "#ffffff").box(58, 31, 3, 2, "#ffffff");
  }
  if (mood === "confused") {
    const y = 6 + (f % 2);
    part((s) => {
      s.box(58, y, 7, 2, "#ffb52a")
        .box(64, y + 2, 2, 4, "#ffb52a")
        .box(61, y + 6, 3, 2, "#ffb52a")
        .box(60, y + 7, 2, 3, "#ffb52a")
        .box(60, y + 12, 2, 2, "#ffb52a");
    });
  }
  if (mood === "listen") {
    arm(-1, 14, 60);
    // Sound arrives from the side.
    for (let i = 0; i <= f % 3; i++)
      all.box(68 - i * 2, 26 - i * 2, 1, 5 + i * 4, i % 2 ? "#ea5638" : "#5c2a12");
  } else if (mood === "talk") {
    // Both hands help to explain.
    arm(-1, 12, 56 - (f % 2) * 4, 14, 58);
    arm(1, 58, 52 + (f % 2) * 4, 56, 58);
  }
  if (mood === "happy") (spark(6, 30, f % 2), spark(65, 26, (f + 1) % 2));
  if (mood === "celebrate") {
    const rnd = dice("confetti");
    for (let i = 0; i < 16; i++) {
      const x = 2 + rnd() * 66;
      const y = (rnd() * 60 + f * 9) % 60;
      if (x < 14 || x > 55 || y < 4)
        all.box(x, y, 2, 2, ["#ea5638", "#ffb52a", "#8dcc5c", "#86cbea"][i % 4] ?? INK);
    }
  }
  return all;

  function face() {
    const y = top + 6;
    const [l, r] = [hx + 6, hx + 19];
    const dy = mood === "think" ? -2 : mood === "cook" ? 1 : 0;
    const dx = mood === "think" ? 1 : look;
    for (const x of [l, r]) {
      if (glad || (blink && mood !== "search")) {
        const rise = glad ? 2 : 0;
        all
          .box(x, y + 4, 2, 2, INK)
          .box(x + 2, y + 4 - rise, 3, 2, INK)
          .box(x + 5, y + 4, 2, 2, INK);
      } else {
        const small = mood === "confused" && x === l ? 2 : 0;
        all.box(x, y + 1 + small, 7, 7 - small, "#ffffff").box(x + 1, y + small, 5, 9 - small, "#ffffff");
        all
          .box(x + 1 + dx, y + 2 + dy + small, 5, 6 - small, INK)
          .box(x + 2 + dx, y + 1 + dy + small, 3, 8 - small, INK);
        all.box(x + 2 + dx, y + 2 + dy + small, 2, 2, "#ffffff").dot(x + 4 + dx, y + 6 + dy, "#8f5128");
      }
    }
    if (mood === "help")
      all.line(l, y - 2, l + 6, y - 4, "#5c2a12", 2).line(r, y - 4, r + 6, y - 2, "#5c2a12", 2);
    if (mood === "confused")
      all.line(r, y - 4, r + 6, y - 5, "#5c2a12", 2).line(l, y, l + 6, y, "#5c2a12", 2);
    if (mood === "think") all.line(r, y - 4, r + 6, y - 4, "#5c2a12", 2);
    all.box(hx + 2, y + 10, 5, 2, "#ea5638").box(hx + 25, y + 10, 5, 2, "#ea5638");
    const m = hx + 12;
    if (glad)
      all
        .box(m, y + 9, 8, 2, "#7a1a20")
        .box(m + 1, y + 11, 6, 2, "#7a1a20")
        .box(m + 2, y + 12, 4, 2, "#fb8a62")
        .box(m + 2, y + 9, 4, 1, "#ffffff");
    else if (mood === "help")
      all
        .box(m + 1, y + 11, 6, 1, INK)
        .dot(m, y + 12, INK)
        .dot(m + 7, y + 12, INK);
    else if (mood === "confused")
      all
        .box(m, y + 11, 3, 1, INK)
        .box(m + 3, y + 10, 3, 1, INK)
        .box(m + 6, y + 11, 2, 1, INK);
    else if (mood === "think") all.box(m + 3, y + 10, 3, 3, INK);
    else if (mood === "talk" && f !== 3) {
      const open = [4, 2, 5][f] ?? 2;
      all.box(m + 1, y + 10, 6, open, "#7a1a20").box(m + 2, y + 9 + open, 4, 1, "#fb8a62");
    } else
      all
        .box(m + 1, y + 11, 6, 1, INK)
        .dot(m, y + 10, INK)
        .dot(m + 7, y + 10, INK)
        .box(m + 3, y + 12, 3, 1, "#cf3428");
  }
}
/** Only the head with its hat, for the chat and the logo. 44 × 46. @param {Mood} [mood] @param {Parameters<typeof genie>[1]} [o] */
export const genieHead = (mood, o) => genie(mood, o).cut(13, 0, 44, 46);

/** A rider on a green scooter with a food box, facing right. 60 × 48. @param {{ frame?: number, parked?: boolean }} [o] */
export function courier({ frame = 0, parked = false } = {}) {
  const s = new Sprite(60, 48);
  const up = parked ? 0 : frame % 2;
  const wheel = (/** @type {number} */ x) => {
    s.ball(x, 40, 6.4, 6.4, R("night"), { lift: 0.12 }).ball(x, 40, 3, 3, R("steel"), { lift: 0.55 });
    s.box(x - (frame % 2 ? 1 : 0), 38 + (frame % 2), 1 + (frame % 2), 4 - (frame % 2) * 2, "#6d7886");
  };
  // The box with a sprout, Twiggy's sign.
  s.box(4, 13 - up, 17, 16, R("tomato"), 0.68, 0.42).box(4, 13 - up, 17, 2, R("tomato"), 0.9);
  s.ball(9.5, 20 - up, 3, 2, R("leaf"), { lift: 0.8 })
    .ball(15.5, 19 - up, 3, 2, R("leaf"), { lift: 0.8 })
    .box(12, 20 - up, 1, 5, "#fff3da");
  s.box(6, 29 - up, 18, 2, R("steel"), 0.3);
  // The scooter.
  s.poly(
    [
      [7, 31 - up],
      [28, 30 - up],
      [32, 37 - up],
      [44, 36 - up],
      [44, 40 - up],
      [22, 41 - up],
      [6, 38 - up],
    ],
    R("leaf"),
    (x, y) => 0.85 - (y - 30) / 16,
  );
  s.poly(
    [
      [42, 18 - up],
      [46, 18 - up],
      [51, 36 - up],
      [45, 38 - up],
    ],
    R("leaf"),
    (x) => 1 - (x - 40) / 14,
  );
  s.box(24, 28 - up, 10, 3, R("brown"), 0.35)
    .line(38, 17 - up, 46, 17 - up, R("night"), 2, 0.3)
    .ball(48, 21 - up, 2.4, 2.4, R("mango"), { lift: 0.8 });
  s.line(44, 35 - up, 48, 34 - up, R("leaf"), 2, 0.4);
  if (parked) s.line(27, 40, 24, 46, R("steel"), 1, 0.3);
  // The rider.
  if (!parked) {
    s.line(28, 28 - up, 37, 30 - up, R("sky"), 5, 0.15)
      .line(37, 30 - up, 36, 37 - up, R("sky"), 4, 0.1)
      .box(35, 37 - up, 6, 2, "#2a1b17");
    s.poly(
      [
        [23, 16 - up],
        [32, 15 - up],
        [34, 28 - up],
        [23, 29 - up],
      ],
      R("mango"),
      (x) => 0.85 - (x - 23) / 24,
    );
    s.line(29, 18 - up, 38, 19 - up, R("mango"), 4, 0.45).ball(39, 18 - up, 2, 2, R("brown"), { lift: 0.6 });
    s.ball(30, 9 - up, 6, 6, R("brown"), { lift: 0.62 }).ball(29, 7 - up, 7.4, 6.4, R("tomato"), {
      to: 0.68,
      lift: 0.45,
    });
    s.box(32, 9 - up, 5, 2, R("sky"), 0.9).box(32, 11 - up, 5, 1, "#2a1b17");
  }
  s.outline();
  wheel(14);
  wheel(46);
  return s;
}

// ---------- The street ----------

/** Awning, wall and giant rooftop dishes for each cuisine. @type {Record<string, { awning: [string, string], wall: string, dishes: string[] }>} */
const SHOPS = {
  "South Indian": { awning: ["leaf", "rice"], wall: "cream", dishes: ["dosa", "idli", "vada"] },
  Chinese: { awning: ["tomato", "mango"], wall: "pink", dishes: ["noodles", "manchurian"] },
  "Street Food": { awning: ["mango", "tomato"], wall: "sky", dishes: ["puri", "bun", "bhel", "pavbhaji"] },
  Healthy: { awning: ["leaf", "mango"], wall: "stone", dishes: ["salad", "sprouts", "thali"] },
  "North Indian": { awning: ["tomato", "rice"], wall: "stone", dishes: ["curry", "bhature", "bread"] },
  Seafood: { awning: ["sky", "rice"], wall: "rice", dishes: ["crab", "fish", "prawn"] },
  Biryani: { awning: ["mango", "leaf"], wall: "clay", dishes: ["biryani"] },
  Desserts: { awning: ["pink", "rice"], wall: "cream", dishes: ["gulab", "custard", "brownie", "rasmalai"] },
};
/** The drawing for a cuisine's signature dish. @param {string} cuisine */
export const signature = (cuisine) => SHOPS[cuisine]?.dishes[0] ?? "thali";

/** One shop with a giant dish on its roof. 92 × 100, standing on the lower edge. @param {string} cuisine @param {string} seed @param {{ open?: boolean }} [o] */
export function shop(cuisine, seed, { open = true } = {}) {
  const look = SHOPS[cuisine] ?? { awning: ["tomato", "rice"], wall: "cream", dishes: ["thali"] };
  const rnd = dice(seed);
  const pick = (/** @type {any[]} */ list) => list[Math.floor(rnd() * list.length)];
  const s = new Sprite(92, 100);
  const wall = R(look.wall);
  const dish = food(pick(look.dishes));
  const doorLeft = rnd() < 0.5;
  // Roof edge.
  const roof = pick(["parapet", "tiles", "steps"]);
  s.box(8, 50, 76, 50, wall, 0.78, 0.6);
  for (let y = 54; y < 100; y += 5)
    for (let x = 8 + ((y / 5) % 2) * 5; x < 68; x += 10) if (rnd() < 0.35) s.box(x, y, 7, 1, wall, 0.42);
  s.box(76, 50, 8, 50, wall, 0.42, 0.3);
  if (roof === "tiles")
    for (let x = 4; x < 88; x += 6)
      for (let y = 0; y < 3; y++) s.ball(x + 3, 45 + y * 3, 4, 3, R("clay"), { lift: 0.5 - y * 0.08 });
  else if (roof === "steps")
    s.box(26, 40, 40, 4, wall, 0.85)
      .box(14, 44, 64, 4, wall, 0.8)
      .box(6, 48, 80, 4, wall, 0.92)
      .box(6, 51, 80, 1, wall, 0.2);
  else
    s.box(5, 43, 82, 9, wall, 0.95, 0.72)
      .box(5, 51, 82, 1, wall, 0.15)
      .box(10, 46, 72, 3, R(look.awning[0]), 0.5);
  // Door and window.
  const dx = doorLeft ? 15 : 58;
  const wx = doorLeft ? 38 : 14;
  s.box(dx - 1, 69, 19, 31, R("wood"), 0.25).box(dx + 1, 71, 15, 29, R("wood"), 0.62, 0.4);
  s.box(dx + 3, 74, 11, 10, open ? R("mango") : R("night"), open ? 0.95 : 0.3, open ? 0.7 : 0.2).box(
    dx + 8,
    74,
    1,
    10,
    R("wood"),
    0.3,
  );
  s.box(dx + 12, 88, 2, 2, R("mango"), 0.9);
  s.box(wx - 1, 69, 38, 20, R("wood"), 0.25).box(
    wx + 1,
    71,
    34,
    16,
    open ? R("mango") : R("night"),
    open ? 1 : 0.35,
    open ? 0.72 : 0.2,
  );
  if (open) {
    // Someone at the counter, and jars.
    s.ball(wx + 11, 80, 4, 4, R("brown"), { lift: 0.55 })
      .ball(wx + 11, 77, 4.6, 3, R("rice"), { lift: 0.65 })
      .ball(wx + 11, 88, 6, 5, R(look.awning[0]), { to: 0.45, lift: 0.5 });
    for (let i = 0; i < 3; i++)
      s.box(wx + 20 + i * 5, 80 + (i % 2), 4, 7, R(pick(["tomato", "leaf", "sky", "gravy"])), 0.6, 0.35).box(
        wx + 20 + i * 5,
        79 + (i % 2),
        4,
        1,
        R("steel"),
        0.6,
      );
  } else for (let y = 71; y < 87; y += 3) s.box(wx + 1, y, 34, 2, R("steel"), 0.4);
  s.box(wx - 3, 88, 42, 3, R("wood"), 0.8).box(wx - 3, 91, 42, 1, R("wood"), 0.15);
  s.box(wx + 1, 92, 34, 8, wall, 0.4);
  // Awning with scallops.
  for (let i = 0; i < 10; i++) {
    const ramp = R(look.awning[i % 2 ? 1 : 0]);
    s.poly(
      [
        [6 + i * 8, 55],
        [14 + i * 8, 55],
        [11.6 + i * 8.6, 67],
        [3 + i * 8.6, 67],
      ],
      ramp,
      (x, y) => 0.92 - (y - 55) / 26 - i * 0.02,
    );
    s.ball(7.3 + i * 8.6, 67, 4.3, 4, ramp, { from: 0.5, lift: 0.4 });
  }
  s.box(5, 54, 82, 1, R("wood"), 0.3);
  s.outline();
  return new Sprite(92, 100).put(s, 0, 0).put(dish, 25, roof === "steps" ? 0 : 3);
}

/** A curry-leaf tree. 34 × 52. @param {string} seed */
export function tree(seed) {
  const rnd = dice(seed);
  const s = new Sprite(34, 52);
  s.box(15, 30, 4, 22, R("wood"), 0.6, 0.3)
    .line(16, 36, 9, 28, R("wood"), 2, 0.5)
    .line(18, 34, 25, 26, R("wood"), 2, 0.3);
  for (const [x, y, r] of /** @type {const} */ ([
    [10, 25, 9],
    [24, 25, 9],
    [17, 17, 12],
    [11, 14, 8],
    [24, 14, 8],
    [17, 9, 8],
  ]))
    s.ball(x, y, r, r * 0.85, R("leaf"), { lift: 0.34 + rnd() * 0.08 });
  s.sprinkle(17, 17, 14, 13, ["#d0ec92", "#8dcc5c", "#1f6135"], 46, rnd, 2);
  return s.outline("#153f2c");
}
/** A cloud of idlis. 74 × 26. */
export function cloud() {
  const s = new Sprite(74, 26);
  for (const [x, y, rx, ry] of /** @type {const} */ ([
    [16, 17, 15, 8],
    [56, 18, 16, 7],
    [36, 12, 18, 11],
    [38, 19, 20, 6],
  ]))
    s.ball(x, y, rx, ry, ["#c3dbe4", "#dcecec", "#f3f6ea", "#fffdf2", "#ffffff"], { lift: 0.5 });
  return s;
}
/** Mountains are samosas. @param {number} w @param {number} h @param {string[]} ramp @param {string} seed */
function samosa(w, h, ramp, seed) {
  const rnd = dice(seed);
  const s = new Sprite(w, h);
  const top = w * (0.42 + rnd() * 0.16);
  s.poly(
    [
      [0, h],
      [w * 0.05, h * 0.9],
      [top - 3, 2],
      [top, 0],
      [top + 3, 2],
      [w * 0.95, h * 0.9],
      [w, h],
    ],
    ramp,
    (x, y) => {
      const ridge = top + (y / h) * w * 0.12;
      return (x < ridge ? 0.86 : 0.42) - (y / h) * 0.22;
    },
  );
  s.sprinkle(
    w / 2,
    h * 0.65,
    w * 0.36,
    h * 0.3,
    [ramp[1] ?? INK, ramp[ramp.length - 1] ?? INK],
    Math.round((w * h) / 90),
    rnd,
    2,
  );
  // The folded seam.
  for (let i = 0; i < w * 0.9; i += 5) s.ball(w * 0.06 + i, h * 0.95, 3.6, 3, ramp, { lift: 0.55 });
  return s;
}

/** The sky and the far mountains. @param {Sprite} s @param {number} ground @param {string} seed */
function backdrop(s, ground, seed) {
  const rnd = dice(seed);
  s.box(0, 0, s.w, ground, ["#5db4de", "#74c2e4", "#8ecfe9", "#a9dcee", "#c6e8ef", "#e4f4ea"], 0, 1);
  const far = ["#a8b98a", "#b9c491", "#cbd09a", "#dcdca8", "#ece6ba"];
  for (let x = -20; x < s.w; x += 50 + rnd() * 40) {
    const w = 80 + rnd() * 60;
    s.put(samosa(w, w * 0.5, far, `${seed}${x}`), x, ground - w * 0.5);
  }
  for (let x = -40; x < s.w; x += 120 + rnd() * 60) {
    const w = Math.min(190, 110 + rnd() * 60);
    const high = Math.min(w * 0.62, ground * 0.62);
    s.put(samosa(w, high, RAMPS["crust"]?.slice(1) ?? [], `n${seed}${x}`), x, ground - high + 4);
  }
  // Bushes in front.
  for (let x = 0; x < s.w; x += 9) s.ball(x, ground + 2, 9, 7 + rnd() * 6, R("leaf"), { lift: 0.32 });
}
/** Pavement and road. @param {Sprite} s @param {number} y */
function road(s, y) {
  s.box(0, y, s.w, 6, R("stone"), 0.85, 0.7);
  for (let x = 0; x < s.w; x += 14) s.box(x, y, 1, 6, R("stone"), 0.4);
  s.box(0, y + 6, s.w, 2, R("stone"), 0.25).box(0, y + 8, s.w, s.h - y - 8, R("road"), 0.42, 0.28);
  for (let x = 4; x < s.w; x += 26)
    s.box(x, y + 8 + Math.max(4, Math.round((s.h - y - 8) * 0.45)), 13, 2, "#ffd564");
}
/** A street lamp. 14 × 46. */
function lamp() {
  const s = new Sprite(14, 46);
  s.box(6, 8, 2, 38, R("night"), 0.5)
    .box(4, 43, 6, 3, R("night"), 0.4)
    .ball(7, 7, 5, 5, R("mango"), { lift: 0.75 })
    .box(3, 1, 8, 2, R("night"), 0.4);
  return s.outline();
}

const CUISINES = Object.keys(SHOPS);
/** The food street of the landing page, for any size. @param {number} w @param {number} h */
export function street(w, h) {
  const s = new Sprite(w, h);
  const ground = s.h - 30;
  backdrop(s, ground, "twiggy");
  s.ball(s.w * (s.w > 300 ? 0.62 : 0.56), 26, 13, 13, ["#ffd564", "#ffe68c", "#fff1b8"], { lift: 0.6 });
  const order = [
    "South Indian",
    "Desserts",
    "Biryani",
    "Street Food",
    "Seafood",
    "Chinese",
    "Healthy",
    "North Indian",
  ];
  const step = 118;
  const count = Math.ceil(s.w / step) + 1;
  const start = Math.round((s.w - count * step) / 2);
  for (let i = 0; i < count; i++) {
    const x = start + i * step + 13;
    s.put(tree(`t${i}`), x - 26, ground - 50).put(
      shop(order[i % order.length] ?? "", `street${i}`),
      x,
      ground - 98,
    );
  }
  road(s, ground);
  for (let i = 0; i < count; i++) s.put(lamp(), start + i * step - 3, ground - 41);
  return s;
}
/** The view on a restaurant's card. @param {string} cuisine @param {string} id @param {boolean} open */
export const storefront = (cuisine, id, open) => (/** @type {number} */ w, /** @type {number} */ h) => {
  const s = new Sprite(w, h);
  const rnd = dice(`v${id}`);
  const ground = s.h - 10;
  const middle = Math.round((s.w - 92) / 2 + (rnd() - 0.5) * 16);
  backdrop(s, ground, id);
  for (let x = middle - 32; x > -34; x -= 30) s.put(tree(`${id}${x}`), x, ground - 50 + rnd() * 6);
  for (let x = middle + 90; x < s.w; x += 30) s.put(tree(`${id}${x}`), x, ground - 50 + rnd() * 6);
  s.put(shop(cuisine, id, { open }), middle, ground - 99);
  s.box(0, ground, s.w, 10, R("stone"), 0.85, 0.6);
  for (let x = 6; x < s.w; x += 14) s.box(x, ground, 1, 10, R("stone"), 0.4);
  if (rnd() < 0.45) s.put(courier({ parked: true }), rnd() < 0.5 ? middle - 46 : middle + 80, ground - 39);
  else s.put(lamp(), rnd() < 0.5 ? middle - 14 : middle + 92, ground - 41);
  return s;
};

/** A small house with a green door: the customer's. 70 × 76. @param {boolean} lit */
function home(lit) {
  const s = new Sprite(70, 76);
  s.box(8, 34, 54, 42, R("rice"), 0.75, 0.5).box(54, 34, 8, 42, R("rice"), 0.25);
  s.poly(
    [
      [2, 36],
      [35, 8],
      [68, 36],
    ],
    R("tomato"),
    (x, y) => (x < 35 ? 0.72 : 0.4) - (y % 5 === 0 ? 0.25 : 0),
  );
  s.box(48, 10, 7, 14, R("clay"), 0.5);
  s.box(15, 50, 15, 26, R("wood"), 0.25)
    .box(17, 52, 11, 24, R("leaf"), 0.55, 0.4)
    .box(25, 64, 2, 2, R("mango"), 0.9);
  s.box(37, 48, 18, 15, R("wood"), 0.25)
    .box(39, 50, 14, 11, lit ? R("mango") : R("sky"), lit ? 1 : 0.35, lit ? 0.75 : 0.2)
    .box(45, 50, 2, 11, R("wood"), 0.3);
  s.box(36, 63, 20, 3, R("wood"), 0.7)
    .ball(41, 62, 3, 3, R("leaf"), { lift: 0.5 })
    .ball(49, 62, 3, 3, R("leaf"), { lift: 0.55 })
    .dot(41, 60, "#ea5638")
    .dot(49, 60, "#ffd564");
  return s.outline();
}
/** The view for tracking: the restaurant on the left, home on the right. The courier is a separate sprite. @param {string} cuisine @param {string} id @param {{ home: boolean, open: boolean }} o */
export const route = (cuisine, id, o) => (/** @type {number} */ w, /** @type {number} */ h) => {
  const s = new Sprite(w, h);
  const ground = s.h - 26;
  backdrop(s, ground, `r${id}`);
  for (let x = 104; x < s.w - 76; x += 38) s.put(tree(`${id}${x}`), x, ground - 50);
  s.put(shop(cuisine, id, { open: o.open }), 4, ground - 98).put(home(o.home), s.w - 74, ground - 74);
  road(s, ground);
  return s;
};

/** Steam for a busy kitchen. 16 × 24. @param {number} frame */
export function steam(frame) {
  const s = new Sprite(16, 24);
  for (let i = 0; i < 3; i++) {
    const y = 20 - ((i * 8 + frame * 4) % 24);
    s.ball(8 + Math.sin((y + i) / 3) * 3, y, 4 - (20 - y) / 9, 3.4 - (20 - y) / 10, ["#dcecec", "#ffffff"], {
      lift: 0.6,
    });
  }
  return s;
}
/** Small signs, 16 × 16. @param {"cart" | "chat" | "shops" | "orders" | "star" | "clock" | "chilli" | "check" | "bang" | "search" | "pin" | "leaf" | "home" | "sound" | "mute" | "mic" | "micoff" | "play" | "pause" | "close" | "back" | "send" | "exit"} name */
export function sign(name) {
  const s = new Sprite(18, 18);
  if (name === "cart")
    s.line(1, 3, 4, 3, INK, 2)
      .poly(
        [
          [4, 4],
          [16, 4],
          [14, 11],
          [6, 11],
        ],
        R("tomato"),
        (x, y) => 0.9 - y / 20,
      )
      .box(6, 12, 9, 1, INK)
      .box(6, 14, 3, 3, INK)
      .box(12, 14, 3, 3, INK);
  else if (name === "chat")
    s.box(2, 3, 14, 9, R("mango"), 0.8, 0.55)
      .box(4, 12, 4, 3, R("mango"), 0.5)
      .box(5, 6, 2, 3, INK)
      .box(11, 6, 2, 3, INK);
  else if (name === "shops") {
    s.box(3, 8, 12, 9, R("cream"), 0.8, 0.6).box(8, 11, 4, 6, R("wood"), 0.5);
    for (let i = 0; i < 5; i++) s.box(2 + i * 3, 2, 3, 6, R(i % 2 ? "rice" : "tomato"), 0.7, 0.5);
  } else if (name === "orders")
    s.box(4, 2, 11, 14, R("rice"), 0.95, 0.75)
      .box(6, 5, 7, 1, INK)
      .box(6, 8, 7, 1, INK)
      .box(6, 11, 4, 1, "#cf3428");
  else if (name === "star")
    s.poly(
      [
        [9, 1],
        [11.5, 6.5],
        [17, 7],
        [13, 11],
        [14.4, 17],
        [9, 14],
        [3.6, 17],
        [5, 11],
        [1, 7],
        [6.5, 6.5],
      ],
      R("mango"),
      (x, y) => 0.95 - (x + y) / 50,
    );
  else if (name === "clock")
    s.ball(9, 9, 7.4, 7.4, R("rice"), { lift: 0.7, gain: 0.2 })
      .line(9, 9, 9, 5, INK, 1)
      .line(9, 9, 12, 11, INK, 1);
  else if (name === "chilli")
    s.ball(8, 9, 6, 4, R("tomato"), { lift: 0.45 })
      .line(3, 11, 2, 15, R("tomato"), 2, 0.4)
      .line(13, 6, 16, 3, R("leaf"), 2, 0.6);
  else if (name === "check") s.line(3, 9, 7, 13, "#237a3a", 3).line(7, 13, 15, 4, "#237a3a", 3);
  else if (name === "bang") s.box(7, 2, 4, 9, "#c8640f").box(7, 13, 4, 3, "#c8640f");
  else if (name === "search")
    s.ball(8, 8, 5.4, 5.4, R("sky"), { lift: 0.75 }).line(12, 12, 16, 16, R("wood"), 3, 0.5);
  else if (name === "pin")
    s.ball(9, 7, 5.4, 5.4, R("tomato"), { lift: 0.5 })
      .poly(
        [
          [5, 10],
          [13, 10],
          [9, 17],
        ],
        R("tomato"),
        () => 0.4,
      )
      .ball(9, 7, 2, 2, "#fff3da");
  else if (name === "home")
    s.box(4, 8, 11, 8, R("cream"), 0.8, 0.6)
      .box(8, 11, 4, 5, R("leaf"), 0.5)
      .poly(
        [
          [1, 9],
          [9.5, 1],
          [18, 9],
        ],
        R("tomato"),
        (x) => 0.85 - x / 30,
      );
  else if (name === "sound" || name === "mute") {
    s.box(1, 7, 4, 5, R("mango"), 0.6).poly(
      [
        [4, 7],
        [9, 3],
        [9, 16],
        [4, 12],
      ],
      R("mango"),
      (x, y) => 0.95 - y / 26,
    );
    s.outline();
    if (name === "sound")
      s.box(12, 7, 1, 5, INK).box(14, 5, 1, 2, INK).box(15, 7, 1, 5, INK).box(14, 12, 1, 2, INK);
    else s.line(12, 7, 16, 11, "#cf3428", 2).line(16, 7, 12, 11, "#cf3428", 2);
    return s;
  } else if (name === "mic" || name === "micoff") {
    s.box(6, 1, 6, 10, R("tomato"), 0.85, 0.5).box(6, 4, 6, 1, INK).box(6, 6, 6, 1, INK);
    s.outline();
    s.box(3, 7, 1, 5, INK)
      .box(14, 7, 1, 5, INK)
      .box(4, 12, 10, 1, INK)
      .box(8, 13, 2, 3, INK)
      .box(5, 16, 8, 1, INK);
    if (name === "micoff") s.line(2, 16, 16, 2, "#cf3428", 2);
    return s;
  } else if (name === "play")
    s.poly(
      [
        [4, 2],
        [15, 9],
        [4, 16],
      ],
      R("leaf"),
      (x, y) => 0.9 - y / 30,
    );
  else if (name === "pause")
    s.box(3, 3, 4, 12, R("tomato"), 0.7, 0.45).box(10, 3, 4, 12, R("tomato"), 0.7, 0.45);
  else if (name === "close") return s.line(4, 4, 13, 13, INK, 2).line(13, 4, 4, 13, INK, 2);
  else if (name === "back")
    return s.line(3, 9, 15, 9, INK, 2).line(3, 9, 8, 4, INK, 2).line(3, 9, 8, 14, INK, 2);
  else if (name === "exit") {
    // A door, and an arrow out of it.
    s.box(2, 2, 7, 14, R("tomato"), 0.8, 0.5);
    s.outline();
    return s.line(7, 9, 16, 9, INK, 2).line(16, 9, 13, 6, INK, 2).line(16, 9, 13, 12, INK, 2);
  } else if (name === "send")
    return s.line(2, 9, 14, 9, "#ffffff", 2).line(14, 9, 9, 4, "#ffffff", 2).line(14, 9, 9, 14, "#ffffff", 2);
  else if (name === "leaf") s.ball(9, 9, 7, 5, R("leaf"), { lift: 0.5 }).line(4, 13, 13, 5, "#d0ec92");
  return name === "check" || name === "bang" ? s : s.outline();
}
export { CUISINES };
