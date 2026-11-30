// Squarified layout (Bruls, Huizing, van Wijk) with cushion shading (van Wijk &
// van de Wetering). Shading is done per pixel into one ImageData buffer, so the
// cost is bounded by screen size, not by the number of tiles.
"use strict";

const Treemap = (() => {
  const H0 = 0.5;
  const F = 0.75;
  const IA = 0.4;
  const IS = 0.72;
  const L = (() => {
    const v = [-1, -1, 10];
    const n = Math.hypot(...v);
    return v.map((x) => x / n);
  })();

  function squarify(items, x, y, w, h, place) {
    let total = 0;
    for (const it of items) total += it.s;
    let i = 0;
    while (i < items.length && total > 0 && w > 0 && h > 0) {
      const scale = (w * h) / total;
      const side = Math.min(w, h);
      const side2 = side * side;
      const max = items[i].s;
      let j = i;
      let rowSum = 0;
      let best = Infinity;
      while (j < items.length) {
        const s = items[j].s;
        const rs = rowSum + s;
        const a = rs * scale;
        const worst = Math.max((side2 * max * scale) / (a * a), (a * a) / (side2 * s * scale));
        if (worst > best) break;
        best = worst;
        rowSum = rs;
        j++;
      }
      const area = rowSum * scale;
      if (w >= h) {
        const rw = area / h;
        let yy = y;
        for (let k = i; k < j; k++) {
          const hh = (items[k].s * scale) / rw;
          place(items[k], x, yy, rw, hh);
          yy += hh;
        }
        x += rw;
        w -= rw;
      } else {
        const rh = area / w;
        let xx = x;
        for (let k = i; k < j; k++) {
          const ww = (items[k].s * scale) / rh;
          place(items[k], xx, y, ww, rh);
          xx += ww;
        }
        y += rh;
        h -= rh;
      }
      total -= rowSum;
      i = j;
    }
  }

  function addRidge(s, x, y, w, h, height) {
    const r = Math.max(w, 1);
    const b = Math.max(h, 1);
    const hx = (4 * height) / r;
    s[2] += hx * (2 * x + w);
    s[0] -= hx;
    const hy = (4 * height) / b;
    s[3] += hy * (2 * y + h);
    s[1] -= hy;
  }

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  class Map {
    constructor(canvas, overlay, colorOf) {
      this.canvas = canvas;
      this.overlay = overlay;
      this.ctx = canvas.getContext("2d");
      this.octx = overlay.getContext("2d");
      this.colorOf = colorOf;
      this.leaves = [];
      this.dirs = [];
      this.rgbCache = new globalThis.Map();
    }

    resize(cssW, cssH) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.dpr = dpr;
      this.w = Math.max(1, Math.round(cssW * dpr));
      this.h = Math.max(1, Math.round(cssH * dpr));
      for (const c of [this.canvas, this.overlay]) {
        c.width = this.w;
        c.height = this.h;
      }
    }

    rgb(hex) {
      let v = this.rgbCache.get(hex);
      if (!v) {
        v = hexToRgb(hex);
        this.rgbCache.set(hex, v);
      }
      return v;
    }

    setData(tree, basePath) {
      this.tree = tree;
      this.basePath = basePath;
      this.layout();
    }

    layout() {
      this.leaves = [];
      this.dirs = [];
      if (!this.tree || this.tree.s <= 0) return;
      const walk = (node, path, x, y, w, h, surf, height, depth) => {
        if (w < 0.5 || h < 0.5) return;
        const s = surf.slice();
        addRidge(s, x, y, w, h, height);
        const kids = node.c ? node.c.filter((c) => c.s > 0) : null;
        if (node.d && kids && kids.length) {
          this.dirs.push({ x, y, w, h, node, path, depth });
          kids.sort((a, b) => b.s - a.s);
          squarify(kids, x, y, w, h, (c, cx, cy, cw, ch) => {
            const p = c.r ? path + "/…" : (path === "/" ? "/" : path + "/") + c.n;
            walk(c, p, cx, cy, cw, ch, s, height * F, depth + 1);
          });
        } else {
          this.leaves.push({ x, y, w, h, node, path, surf: s, color: this.colorOf(node, path) });
        }
      };
      walk(this.tree, this.basePath, 0, 0, this.w, this.h, [0, 0, 0, 0], H0, 0);
    }

    render() {
      const { w, h } = this;
      const img = this.ctx.createImageData(w, h);
      const buf = new Uint32Array(img.data.buffer);
      buf.fill(0xff0f0d00);
      const [lx, ly, lz] = L;
      for (const leaf of this.leaves) {
        const x0 = Math.max(0, Math.round(leaf.x));
        const y0 = Math.max(0, Math.round(leaf.y));
        const x1 = Math.min(w, Math.round(leaf.x + leaf.w));
        const y1 = Math.min(h, Math.round(leaf.y + leaf.h));
        if (x1 <= x0 || y1 <= y0) continue;
        const [r, g, b] = this.rgb(leaf.color);
        const s = leaf.surf;
        for (let py = y0; py < y1; py++) {
          const ny = -(2 * s[1] * (py + 0.5) + s[3]);
          const ny2 = ny * ny;
          const nyl = ny * ly;
          let off = py * w + x0;
          for (let px = x0; px < x1; px++) {
            const nx = -(2 * s[0] * (px + 0.5) + s[2]);
            let cos = (nx * lx + nyl + lz) / Math.sqrt(nx * nx + ny2 + 1);
            if (cos < 0) cos = 0;
            const k = IA + IS * cos;
            const rr = Math.min(255, r * k) | 0;
            const gg = Math.min(255, g * k) | 0;
            const bb = Math.min(255, b * k) | 0;
            buf[off++] = 0xff000000 | (bb << 16) | (gg << 8) | rr;
          }
        }
      }
      this.ctx.putImageData(img, 0, 0);
    }

    hit(cssX, cssY) {
      const x = cssX * this.dpr;
      const y = cssY * this.dpr;
      for (const l of this.leaves) {
        if (x >= l.x && x < l.x + l.w && y >= l.y && y < l.y + l.h) return l;
      }
      return null;
    }

    rectFor(path) {
      if (!path) return null;
      for (const l of this.leaves) if (l.path === path) return l;
      for (const d of this.dirs) if (d.path === path) return d;
      let best = null;
      for (const d of this.dirs) {
        if (path.startsWith(d.path === "/" ? "/" : d.path + "/") && (!best || d.depth > best.depth)) best = d;
      }
      return best;
    }

    drawOverlay({ hover, selected, match }) {
      const c = this.octx;
      c.clearRect(0, 0, this.w, this.h);
      if (match) {
        c.fillStyle = "rgba(0, 13, 15, 0.78)";
        c.beginPath();
        for (const l of this.leaves) if (!match(l)) c.rect(l.x, l.y, l.w, l.h);
        c.fill();
      }
      const sel = this.rectFor(selected);
      if (sel) {
        c.lineWidth = 2 * this.dpr;
        c.strokeStyle = "#ffffff";
        c.strokeRect(sel.x + c.lineWidth / 2, sel.y + c.lineWidth / 2, sel.w - c.lineWidth, sel.h - c.lineWidth);
        c.lineWidth = 1 * this.dpr;
        c.strokeStyle = "#001d21";
        c.strokeRect(sel.x + 2.5 * this.dpr, sel.y + 2.5 * this.dpr, sel.w - 5 * this.dpr, sel.h - 5 * this.dpr);
      }
      if (hover && hover !== sel) {
        c.lineWidth = 1 * this.dpr;
        c.strokeStyle = "rgba(255, 255, 255, 0.85)";
        c.strokeRect(hover.x + 0.5, hover.y + 0.5, hover.w - 1, hover.h - 1);
      }
    }
  }

  return { Map, squarify };
})();
