/* Raster cleanup + tracing pipeline.
   quantize (flat-area histogram k-means, merge near-duplicates) -> snap anti-aliased edge blends
   -> majority smoothing -> remove small regions by area -> stacked Potrace tracing. */
(function (root) {
  "use strict";

  function dist2(r1, g1, b1, r2, g2, b2) {
    var dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
  }

  /* sRGB (0-255) to Oklab, a colour space where equal distances look equally different. */
  var LIN = new Float64Array(256);
  (function () { for (var i = 0; i < 256; i++) { var c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); } })();
  function oklab(r, g, b, out, o) {
    var R = LIN[r | 0], G = LIN[g | 0], B = LIN[b | 0];
    var l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    var m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    var s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    out[o] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    out[o + 1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  }
  /* The same space with lightness scaled down and the two colour axes up, used only to pick
     and assign palette colours. In flat artwork a change of hue (brown against maroon, yellow
     against orange) identifies a colour better than a change of brightness, and thin
     washed-out lines keep their hue better than their darkness. Contrast tests elsewhere use
     the plain space, where a dark line on a light surface counts as the big difference it is. */
  function oklabW(r, g, b, out, o) {
    oklab(r, g, b, out, o);
    out[o] *= 0.6; out[o + 1] *= 1.5; out[o + 2] *= 1.5;
  }

  /* Builds the palette. Colours are clustered in Oklab from a 15-bit histogram: seed twice as
     many clusters as asked for, refine with k-means, then merge the most similar pairs until
     the count fits and no two colours are closer than mergeDist. Small clusters merge more
     readily than large ones. Returns {palette:[{r,g,b,a}], flat, lookup(r,g,b)}. */
  function buildPalette(data, w, h, k, mergeDist, useAll) {
    var BINS = 32768, n = w * h;
    var cnt = new Float64Array(BINS), sr = new Float64Array(BINS), sg = new Float64Array(BINS), sb = new Float64Array(BINS);
    var i, j, key, x, y, pass, flat, total = 0, flatMask = new Uint8Array(n);
    function edge(a, b) {
      return Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]) > 18 ||
        (data[b + 3] < 128);
    }
    /* Pass 0 marks pixels in flat neighbourhoods and, unless useAll, counts only those so that
       anti-aliased edge blends never become palette colours. Pass 1 (all pixels) runs only if
       almost nothing was flat, as in a photo. */
    for (pass = 0; pass < 2; pass++) {
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
        j = (y * w + x) * 4;
        if (data[j + 3] < 128) continue;
        if (pass === 0) {
          flat = !(x > 0 && edge(j, j - 4)) && !(x < w - 1 && edge(j, j + 4)) &&
                 !(y > 0 && edge(j, j - w * 4)) && !(y < h - 1 && edge(j, j + w * 4));
          if (flat) flatMask[y * w + x] = 1;
          else if (!useAll) continue;
        }
        key = ((data[j] >> 3) << 10) | ((data[j + 1] >> 3) << 5) | (data[j + 2] >> 3);
        cnt[key]++; sr[key] += data[j]; sg[key] += data[j + 1]; sb[key] += data[j + 2]; total++;
      }
      if (total > n * 0.1) break;
      if (pass === 0) { cnt.fill(0); sr.fill(0); sg.fill(0); sb.fill(0); total = 0; flatMask = null; }
    }
    var bins = [];
    for (i = 0; i < BINS; i++) if (cnt[i] > 0) bins.push(i);
    var m = bins.length;
    if (!m) return { palette: [], flat: null, lookup: function () { return 0; } };
    var br = new Float64Array(m), bg = new Float64Array(m), bb = new Float64Array(m), bw = new Float64Array(m), lab = new Float64Array(m * 3);
    for (i = 0; i < m; i++) {
      key = bins[i]; bw[i] = cnt[key];
      br[i] = sr[key] / bw[i]; bg[i] = sg[key] / bw[i]; bb[i] = sb[key] / bw[i];
      oklabW(br[i], bg[i], bb[i], lab, i * 3);
    }
    function d2(i3, L, A, B) { var dl = lab[i3] - L, da = lab[i3 + 1] - A, db = lab[i3 + 2] - B; return dl * dl + da * da + db * db; }
    var k0 = Math.min(m, Math.min(64, Math.max(2 * k, k + 8)));

    /* Seeding: most populous bin first, then farthest-from-seeds weighted by sqrt(population). */
    var cL = [], cA = [], cB = [], best = 0, c, d, score, bestScore;
    for (i = 1; i < m; i++) if (bw[i] > bw[best]) best = i;
    cL.push(lab[best * 3]); cA.push(lab[best * 3 + 1]); cB.push(lab[best * 3 + 2]);
    var minD = new Float64Array(m);
    for (i = 0; i < m; i++) minD[i] = d2(i * 3, cL[0], cA[0], cB[0]);
    for (c = 1; c < k0; c++) {
      best = -1; bestScore = 0;
      for (i = 0; i < m; i++) {
        score = minD[i] * Math.sqrt(bw[i]);
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) break;
      cL.push(lab[best * 3]); cA.push(lab[best * 3 + 1]); cB.push(lab[best * 3 + 2]);
      for (i = 0; i < m; i++) { d = d2(i * 3, cL[c], cA[c], cB[c]); if (d < minD[i]) minD[i] = d; }
    }
    k0 = cL.length;

    /* Weighted Lloyd iterations over bins, tracking the RGB mean of each cluster alongside. */
    var it, bd, acc, cl = [];
    for (it = 0; it < 10; it++) {
      acc = new Float64Array(k0 * 7);
      for (i = 0; i < m; i++) {
        best = 0; bd = Infinity;
        for (c = 0; c < k0; c++) { d = d2(i * 3, cL[c], cA[c], cB[c]); if (d < bd) { bd = d; best = c; } }
        j = best * 7;
        acc[j] += lab[i * 3] * bw[i]; acc[j + 1] += lab[i * 3 + 1] * bw[i]; acc[j + 2] += lab[i * 3 + 2] * bw[i];
        acc[j + 3] += br[i] * bw[i]; acc[j + 4] += bg[i] * bw[i]; acc[j + 5] += bb[i] * bw[i]; acc[j + 6] += bw[i];
      }
      for (c = 0; c < k0; c++) if (acc[c * 7 + 6] > 0) {
        j = c * 7; cL[c] = acc[j] / acc[j + 6]; cA[c] = acc[j + 1] / acc[j + 6]; cB[c] = acc[j + 2] / acc[j + 6];
      }
    }
    for (c = 0; c < k0; c++) if (acc[c * 7 + 6] > 0) {
      j = c * 7;
      cl.push({ L: cL[c], A: cA[c], B: cB[c], r: acc[j + 3] / acc[j + 6], g: acc[j + 4] / acc[j + 6], b: acc[j + 5] / acc[j + 6], w: acc[j + 6] });
    }

    /* Merge the cheapest pair while there are too many colours or any pair is too similar.
       The larger colour is kept as is, so big flat areas stay exact. */
    var thr = mergeDist / 1000, pa, pb, pd, cost, dist, P, Q, keep;
    for (;;) {
      pa = -1; pd = Infinity;
      for (i = 0; i < cl.length; i++) for (j = i + 1; j < cl.length; j++) {
        P = cl[i]; Q = cl[j];
        dist = Math.sqrt((P.L - Q.L) * (P.L - Q.L) + (P.A - Q.A) * (P.A - Q.A) + (P.B - Q.B) * (P.B - Q.B));
        cost = dist * Math.pow(Math.min(P.w, Q.w) / total, 0.1);
        if (cost < pd) { pd = cost; pa = i; pb = j; }
      }
      if (pa < 0 || (cl.length <= k && pd >= thr)) break;
      P = cl[pa]; Q = cl[pb]; keep = P.w >= Q.w ? P : Q;
      cl[pa] = { L: keep.L, A: keep.A, B: keep.B, r: keep.r, g: keep.g, b: keep.b, w: P.w + Q.w };
      cl.splice(pb, 1);
    }

    var palette = cl.map(function (q) { return { r: Math.round(q.r), g: Math.round(q.g), b: Math.round(q.b), a: 255 }; });
    var lut = new Int16Array(BINS).fill(-1), tmp = new Float64Array(3);
    function lookup(r, g, b) {
      var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3), v = lut[key];
      if (v >= 0) return v;
      oklabW((r & 248) + 4, (g & 248) + 4, (b & 248) + 4, tmp, 0);
      var bestI = 0, bestD = Infinity, dd, ci, q;
      for (ci = 0; ci < cl.length; ci++) {
        q = cl[ci];
        dd = (tmp[0] - q.L) * (tmp[0] - q.L) + (tmp[1] - q.A) * (tmp[1] - q.A) + (tmp[2] - q.B) * (tmp[2] - q.B);
        if (dd < bestD) { bestD = dd; bestI = ci; }
      }
      lut[key] = bestI;
      return bestI;
    }
    return { palette: palette, flat: flatMask, lookup: lookup, debug: cl };
  }

  /* Returns the dominant corner if (r,g,b) lies inside a triangle of three of the given palette
     colours (a three-way blend at a junction), otherwise -1. */
  function junction(seen, palette, r, g, b) {
    var best = -1, bestOff = 900, i, j, k, A, B, C, e1x, e1y, e1z, e2x, e2y, e2z, ux, uy, uz;
    var d11, d12, d22, u1, u2, det, be, ga, al, rx, ry, rz, off;
    for (i = 0; i < seen.length; i++) for (j = i + 1; j < seen.length; j++) for (k = j + 1; k < seen.length; k++) {
      A = palette[seen[i]]; B = palette[seen[j]]; C = palette[seen[k]];
      if (!A.a || !B.a || !C.a) continue;
      e1x = B.r - A.r; e1y = B.g - A.g; e1z = B.b - A.b;
      e2x = C.r - A.r; e2y = C.g - A.g; e2z = C.b - A.b;
      ux = r - A.r; uy = g - A.g; uz = b - A.b;
      d11 = e1x * e1x + e1y * e1y + e1z * e1z; d12 = e1x * e2x + e1y * e2y + e1z * e2z; d22 = e2x * e2x + e2y * e2y + e2z * e2z;
      det = d11 * d22 - d12 * d12;
      if (det < 1) continue;
      u1 = ux * e1x + uy * e1y + uz * e1z; u2 = ux * e2x + uy * e2y + uz * e2z;
      be = (d22 * u1 - d12 * u2) / det; ga = (d11 * u2 - d12 * u1) / det; al = 1 - be - ga;
      if (al < -0.05 || be < -0.05 || ga < -0.05) continue;
      rx = ux - be * e1x - ga * e2x; ry = uy - be * e1y - ga * e2y; rz = uz - be * e1z - ga * e2z;
      off = rx * rx + ry * ry + rz * rz;
      if (off < bestOff) { bestOff = off; best = al >= be && al >= ga ? seen[i] : (be >= ga ? seen[j] : seen[k]); }
    }
    return best;
  }

  /* Anti-aliased edge pixels are blends of the two regions they sit between. For each non-flat
     pixel, find the pair (nearby flat colour A, any palette colour D) whose mix explains it best;
     if that beats its plain nearest colour, snap it to whichever end of the mix is closer. */
  function snapBlends(idx, data, w, h, palette, flat) {
    var np = palette.length, out = new Uint8Array(idx), stamp = new Int32Array(np).fill(-1), seen = [];
    var x, y, p, j, dx, dy, q, i, a, d, A, D, C, pr, pg, pb, vx, vy, vz, ux, uy, uz, len2, t, off2, dC2, bestOff, bA, bD, localOff, lA, lD, tmax, tq, tri, x0, x1, y0, y1;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x;
      if (flat[p]) continue;
      C = palette[idx[p]];
      if (!C.a) continue;
      j = p * 4; pr = data[j]; pg = data[j + 1]; pb = data[j + 2];
      dC2 = (pr - C.r) * (pr - C.r) + (pg - C.g) * (pg - C.g) + (pb - C.b) * (pb - C.b);
      seen.length = 0;
      y0 = y > 3 ? y - 3 : 0; y1 = y < h - 4 ? y + 3 : h - 1; x0 = x > 3 ? x - 3 : 0; x1 = x < w - 4 ? x + 3 : w - 1;
      for (dy = y0; dy <= y1; dy++) for (dx = x0; dx <= x1; dx++) {
        q = dy * w + dx;
        if (flat[q] && stamp[idx[q]] !== p) { stamp[idx[q]] = p; seen.push(idx[q]); }
      }
      if (!seen.length || (dC2 < 36 && stamp[idx[p]] === p)) continue;
      bestOff = Infinity; bA = -1; bD = -1; localOff = Infinity; lA = -1; lD = -1;
      for (i = 0; i < seen.length; i++) {
        a = seen[i]; A = palette[a];
        if (!A.a) continue;
        ux = pr - A.r; uy = pg - A.g; uz = pb - A.b;
        for (d = 0; d < np; d++) {
          D = palette[d];
          if (d === a || !D.a) continue;
          vx = D.r - A.r; vy = D.g - A.g; vz = D.b - A.b;
          len2 = vx * vx + vy * vy + vz * vz;
          if (len2 < 1) continue;
          t = (ux * vx + uy * vy + uz * vz) / len2;
          if (t <= 0 || t >= 1) continue;
          off2 = ux * ux + uy * uy + uz * uz - t * t * len2;
          if (stamp[d] === p) {
            if (off2 < localOff) { localOff = off2; lA = a; lD = d; }
          } else if (seen.length === 1) {
            /* A colour with no flat area nearby is only considered on a uniform background:
               that is a thin line. At junctions of several regions it would be a false match. */
            off2 = off2 * 4 + 100;
            if (off2 < bestOff) { bestOff = off2; bA = a; bD = d; }
          }
        }
      }
      if (stamp[idx[p]] !== p && lA >= 0 && localOff < 900) { bA = lA; bD = lD; }
      else if (stamp[idx[p]] !== p && seen.length >= 3 && (tri = junction(seen, palette, pr, pg, pb)) >= 0) {
        out[p] = tri;
        continue;
      }
      else {
        if (localOff <= bestOff) { bestOff = localOff; bA = lA; bD = lD; }
        if (bA < 0 || bestOff >= 1225 || bestOff >= 0.36 * dC2) continue;
      }
      /* Where along the A -> D mix does this pixel sit, relative to the furthest any neighbour
         gets? Thin blurred lines never reach D's full colour, so the split point is half of the
         local maximum rather than half of the palette distance. */
      A = palette[bA]; D = palette[bD];
      vx = D.r - A.r; vy = D.g - A.g; vz = D.b - A.b; len2 = vx * vx + vy * vy + vz * vz;
      t = ((pr - A.r) * vx + (pg - A.g) * vy + (pb - A.b) * vz) / len2;
      tmax = t;
      for (dy = y0; dy <= y1; dy++) for (dx = x0; dx <= x1; dx++) {
        j = (dy * w + dx) * 4;
        tq = ((data[j] - A.r) * vx + (data[j + 1] - A.g) * vy + (data[j + 2] - A.b) * vz) / len2;
        if (tq > tmax) tmax = tq;
      }
      if (tmax > 1) tmax = 1;
      out[p] = t < 0.5 * tmax ? bA : bD;
    }
    return out;
  }

  /* Is palette colour m a mix of palette colours a and b (it lies between them)? */
  function mixOf(palette, a, b, m) {
    var A = palette[a], B = palette[b], M = palette[m];
    var vx = B.r - A.r, vy = B.g - A.g, vz = B.b - A.b, len2 = vx * vx + vy * vy + vz * vz;
    if (len2 < 1) return false;
    var ux = M.r - A.r, uy = M.g - A.g, uz = M.b - A.b, t = (ux * vx + uy * vy + uz * vz) / len2;
    if (t < 0.05 || t > 0.95) return false;
    return ux * ux + uy * uy + uz * uz - t * t * len2 < 0.06 * len2 + 100;
  }

  /* Thin, faint lines (leaf veins, soft outlines) never reach their true colour: blur washes
     them toward the surface they sit on, so nearest-colour labelling absorbs them. This pass
     looks at each non-flat pixel against the one or two flat colours around it. If the
     neighbourhood holds a narrow ridge that departs from those colours, the ridge takes the
     palette colour nearest its strongest pixel, and is cut at half of its own peak contrast. */
  function rescueThin(idx, data, w, h, palette, flat) {
    var np = palette.length, out = new Uint8Array(idx), R = 4, e = new Float32Array((2 * R + 1) * (2 * R + 1)), ridge = [], ridgeBase = [];
    var x, y, p, j, q, dx, dy, s0, s1, ns, A, B, x0, x1, y0, y1, cnt, i, ep, peak, pe, pj, wide, d, D, bd, dd, base;
    var vx, vy, vz, ux, uy, uz, len2, tp, tk, ul;
    function dev(r, g, b) {
      /* squared distance from (r,g,b) to the point A, or to the segment A-B */
      var ax = r - A.r, ay = g - A.g, az = b - A.b;
      if (!B) return ax * ax + ay * ay + az * az;
      var sx = B.r - A.r, sy = B.g - A.g, sz = B.b - A.b, l2 = sx * sx + sy * sy + sz * sz;
      var t = l2 > 0 ? (ax * sx + ay * sy + az * sz) / l2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      ax -= t * sx; ay -= t * sy; az -= t * sz;
      return ax * ax + ay * ay + az * az;
    }
    var AX = [1, 0, 0, 1, 1, 1, 1, -1];
    /* Walks from (x,y) and reports which surface the image returns to within R pixels:
       0 for A, 1 for B, -1 for neither. */
    function backToBase(x, y, dx, dy, limit) {
      var k, sx, sy, q, da, db;
      for (k = 1; k <= R; k++) {
        sx = x + dx * k; sy = y + dy * k;
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) return -1;
        q = (sy * w + sx) * 4;
        if (data[q + 3] >= 128 && dev(data[q], data[q + 1], data[q + 2]) < limit) {
          if (!B) return 0;
          da = (data[q] - A.r) * (data[q] - A.r) + (data[q + 1] - A.g) * (data[q + 1] - A.g) + (data[q + 2] - A.b) * (data[q + 2] - A.b);
          db = (data[q] - B.r) * (data[q] - B.r) + (data[q + 1] - B.g) * (data[q + 1] - B.g) + (data[q + 2] - B.b) * (data[q + 2] - B.b);
          return da <= db ? 0 : 1;
        }
      }
      return -1;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x;
      if (flat[p] || !palette[idx[p]].a) continue;
      y0 = y - R < 0 ? 0 : y - R; y1 = y + R >= h ? h - 1 : y + R; x0 = x - R < 0 ? 0 : x - R; x1 = x + R >= w ? w - 1 : x + R;
      s0 = -1; s1 = -1; ns = 0;
      for (dy = y0; dy <= y1 && ns < 3; dy++) for (dx = x0; dx <= x1; dx++) {
        q = dy * w + dx;
        if (!flat[q]) continue;
        i = idx[q];
        if (i === s0 || i === s1) continue;
        if (ns === 0) s0 = i; else if (ns === 1) s1 = i;
        if (++ns > 2) break;
      }
      if (ns < 1 || ns > 2) continue;
      A = palette[s0]; B = ns === 2 ? palette[s1] : null;
      if (!A.a || (B && !B.a)) continue;
      j = p * 4;
      ep = dev(data[j], data[j + 1], data[j + 2]);
      if (ep < 156) continue;
      cnt = 0; pe = -1; pj = j;
      for (dy = y0; dy <= y1; dy++) for (dx = x0; dx <= x1; dx++) {
        q = (dy * w + dx) * 4;
        d = data[q + 3] < 128 ? 0 : dev(data[q], data[q + 1], data[q + 2]);
        e[cnt++] = d;
        if (d > pe) { pe = d; pj = q; }
      }
      if (pe < 625) continue;
      /* A line is thin and lies on one surface: along at least one axis through this pixel
         the image returns to the SAME surrounding colour within R pixels on both sides. The
         edge of a shaded area fails this (one side stays shaded), and so does the soft rim
         between two different surfaces (the sides differ), so neither is mistaken for a line. */
      wide = 1;
      for (i = 0; i < 4 && wide; i++) {
        dx = AX[i * 2]; dy = AX[i * 2 + 1];
        d = backToBase(x, y, dx, dy, 0.25 * pe);
        if (d >= 0 && d === backToBase(x, y, -dx, -dy, 0.25 * pe)) wide = 0;
      }
      if (wide) continue;
      D = -1; bd = Infinity;
      for (d = 0; d < np; d++) {
        if (d === s0 || d === s1 || !palette[d].a) continue;
        ux = data[pj] - palette[d].r; uy = data[pj + 1] - palette[d].g; uz = data[pj + 2] - palette[d].b;
        dd = ux * ux + uy * uy + uz * uz;
        if (dd < bd) { bd = dd; D = d; }
      }
      if (D < 0) continue;
      base = A;
      if (B) {
        ux = data[pj] - A.r; uy = data[pj + 1] - A.g; uz = data[pj + 2] - A.b; dd = ux * ux + uy * uy + uz * uz;
        ux = data[pj] - B.r; uy = data[pj + 1] - B.g; uz = data[pj + 2] - B.b;
        if (ux * ux + uy * uy + uz * uz < dd) base = B;
      }
      vx = palette[D].r - base.r; vy = palette[D].g - base.g; vz = palette[D].b - base.b;
      len2 = vx * vx + vy * vy + vz * vz;
      if (len2 < 1) continue;
      ux = data[pj] - base.r; uy = data[pj + 1] - base.g; uz = data[pj + 2] - base.b;
      ul = ux * ux + uy * uy + uz * uz;
      tk = (ux * vx + uy * vy + uz * vz) / len2;
      /* the ridge must head toward D (within about 45 degrees) and get at least a quarter of the way */
      if (tk < 0.25 || tk * tk * len2 < 0.5 * ul) continue;
      if (tk > 1) tk = 1;
      tp = ((data[j] - base.r) * vx + (data[j + 1] - base.g) * vy + (data[j + 2] - base.b) * vz) / len2;
      if (tp >= 0.5 * tk) { out[p] = D; ridge.push(p); ridgeBase.push(base === A ? s0 : s1); }
    }
    /* One tone per stretch of line. The colour picked above follows local contrast, so a line
       that fades in and out flickers between tones and breaks into short pieces. A washed-out
       stretch is a mix of the surface colour and the line's true colour, so each line pixel
       takes the strongest tone found among nearby line pixels that its own tone is such a mix
       of. The search reaches only three pixels, so a tone travels along a line over several
       rounds but does not jump to a separate line nearby. */
    var isRidge = new Uint8Array(w * h), votes = new Int32Array(np), fin = new Uint8Array(ridge.length), U = 3, c, bq, round, far, best;
    function gap2(a, b) {
      var ex = palette[a].r - palette[b].r, ey = palette[a].g - palette[b].g, ez = palette[a].b - palette[b].b;
      return ex * ex + ey * ey + ez * ez;
    }
    for (i = 0; i < ridge.length; i++) isRidge[ridge[i]] = 1;
    for (round = 0; round < 6; round++) {
      for (i = 0; i < ridge.length; i++) {
        p = ridge[i]; x = p % w; y = (p / w) | 0; c = out[p]; bq = ridgeBase[i];
        y0 = y - U < 0 ? 0 : y - U; y1 = y + U >= h ? h - 1 : y + U; x0 = x - U < 0 ? 0 : x - U; x1 = x + U >= w ? w - 1 : x + U;
        for (dy = y0; dy <= y1; dy++) for (dx = x0; dx <= x1; dx++) {
          q = dy * w + dx;
          if (isRidge[q]) votes[out[q]]++;
        }
        best = c; far = gap2(bq, c);
        for (d = 0; d < np; d++) {
          if (votes[d] >= 3 && d !== c && d !== bq && gap2(bq, d) > far && mixOf(palette, bq, d, c)) { far = gap2(bq, d); best = d; }
          votes[d] = 0;
        }
        fin[i] = best;
      }
      for (i = 0; i < ridge.length; i++) out[ridge[i]] = fin[i];
    }
    return out;
  }

  /* 3x3 majority filter: a pixel flips only when another colour holds 5 or more of the 9 cells. */
  function majority(idx, w, h, np) {
    var out = new Uint8Array(idx), counts = new Int32Array(np);
    var x, y, p, dx, dy, q, best, bc;
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      p = y * w + x; best = -1; bc = 0;
      for (dy = -1; dy <= 1; dy++) for (dx = -1; dx <= 1; dx++) {
        q = idx[p + dy * w + dx];
        if (++counts[q] > bc) { bc = counts[q]; best = q; }
      }
      if (bc >= 5 && best !== idx[p]) out[p] = best;
      for (dy = -1; dy <= 1; dy++) for (dx = -1; dx <= 1; dx++) counts[idx[p + dy * w + dx]] = 0;
    }
    return out;
  }

  /* Labels the 4-connected regions of the index map. Returns each pixel's region id and, per
     region, its area, palette colour, bounding box and perimeter. */
  function components(idx, w, h) {
    var n = w * h, comp = new Int32Array(n).fill(-1), stack = new Int32Array(n);
    var area = [], col = [], bw = [], bh = [], bx = [], by = [], s, p, c, sp, x, y, id, cnt, x0, x1, y0, y1;
    for (s = 0; s < n; s++) {
      if (comp[s] >= 0) continue;
      c = idx[s]; id = area.length; sp = 0; stack[sp++] = s; comp[s] = id; cnt = 0;
      x0 = x1 = s % w; y0 = y1 = (s / w) | 0;
      while (sp) {
        p = stack[--sp]; cnt++; x = p % w; y = (p / w) | 0;
        if (x < x0) x0 = x; else if (x > x1) x1 = x;
        if (y < y0) y0 = y; else if (y > y1) y1 = y;
        if (x > 0 && comp[p - 1] < 0 && idx[p - 1] === c) { comp[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w - 1 && comp[p + 1] < 0 && idx[p + 1] === c) { comp[p + 1] = id; stack[sp++] = p + 1; }
        if (p >= w && comp[p - w] < 0 && idx[p - w] === c) { comp[p - w] = id; stack[sp++] = p - w; }
        if (p < n - w && comp[p + w] < 0 && idx[p + w] === c) { comp[p + w] = id; stack[sp++] = p + w; }
      }
      area.push(cnt); col.push(c); bw.push(x1 - x0 + 1); bh.push(y1 - y0 + 1); bx.push(x0); by.push(y0);
    }
    var perim = new Int32Array(area.length);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x;
      if (x < w - 1 && comp[p + 1] !== comp[p]) { perim[comp[p]]++; perim[comp[p + 1]]++; }
      if (y < h - 1 && comp[p + w] !== comp[p]) { perim[comp[p]]++; perim[comp[p + w]]++; }
    }
    return { comp: comp, area: area, col: col, bw: bw, bh: bh, bx: bx, by: by, perim: perim };
  }

  /* Trims one-pixel-wide nicks and spurs. A pixel with a single same-coloured 4-neighbour
     whose other three neighbours all share one other colour is the tip of a sliver poking out
     of its region. Tips are removed for a few rounds, so slivers up to `passes` pixels long
     vanish. Only regions that are not line-like are trimmed: a thin vein is all sliver and
     must keep its ends. */
  function trimNicks(idx, w, h, passes) {
    var cc = components(idx, w, h), nreg = cc.area.length, wide = new Uint8Array(nreg), i, pass, x, y, p, c, same, d, e, changed, list;
    for (i = 0; i < nreg; i++) wide[i] = cc.perim[i] > 0 && 2 * cc.area[i] / cc.perim[i] > 6 ? 1 : 0;
    for (pass = 0; pass < passes; pass++) {
      list = [];
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
        p = y * w + x; c = idx[p];
        if (!wide[cc.comp[p]]) continue;
        same = 0; d = -1; e = 1;
        if (idx[p - 1] === c) same++; else d = idx[p - 1];
        if (idx[p + 1] === c) same++; else { if (d >= 0 && idx[p + 1] !== d) e = 0; d = idx[p + 1]; }
        if (same > 1) continue;
        if (idx[p - w] === c) same++; else { if (d >= 0 && idx[p - w] !== d) e = 0; d = idx[p - w]; }
        if (same > 1) continue;
        if (idx[p + w] === c) same++; else { if (d >= 0 && idx[p + w] !== d) e = 0; d = idx[p + w]; }
        if (same === 1 && e && d >= 0) list.push(p, d);
      }
      if (!list.length) break;
      for (i = 0; i < list.length; i += 2) idx[list[i]] = list[i + 1];
    }
  }

  /* Smooths the boundaries between broad regions. A pixel of a broad region flips when five
     or more of the nine cells around it belong to one other broad colour, which fills small
     notches and shaves small bumps so edges trace as clean curves. Thin regions (veins, fine
     outlines) neither flip nor count, so they are left exactly as they are. */
  function smoothWide(idx, w, h, passes) {
    var cc = components(idx, w, h), nreg = cc.area.length, wide = new Uint8Array(nreg), i, pass, x, y, p, q, c, k, dx, dy, m, bestC, bestN, list;
    var cols = new Int32Array(9), cnts = new Int32Array(9), nk;
    for (i = 0; i < nreg; i++) wide[i] = cc.perim[i] > 0 && 2 * cc.area[i] / cc.perim[i] > 6 ? 1 : 0;
    for (pass = 0; pass < passes; pass++) {
      list = [];
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
        p = y * w + x; c = idx[p];
        if (idx[p - 1] === c && idx[p + 1] === c && idx[p - w] === c && idx[p + w] === c) continue;
        if (!wide[cc.comp[p]]) continue;
        nk = 0;
        for (dy = -1; dy <= 1; dy++) for (dx = -1; dx <= 1; dx++) {
          q = p + dy * w + dx;
          if (!wide[cc.comp[q]]) continue;
          k = idx[q];
          for (m = 0; m < nk; m++) if (cols[m] === k) { cnts[m]++; break; }
          if (m === nk) { cols[nk] = k; cnts[nk] = 1; nk++; }
        }
        bestC = -1; bestN = 4;
        for (m = 0; m < nk; m++) if (cols[m] !== c && cnts[m] > bestN) { bestN = cnts[m]; bestC = cols[m]; }
        if (bestC >= 0) list.push(p, bestC);
      }
      if (!list.length) break;
      for (i = 0; i < list.length; i += 2) idx[list[i]] = list[i + 1];
    }
  }

  /* Cleans up the label map region by region (4-connected), in two ways.
     Specks: a region small in both area and extent merges into the neighbouring colour most
     like its own, so a thin line broken into several similar tones heals into one line. A
     speck that stands out strongly from every neighbour is deliberate detail (a pupil, a
     highlight) and is only removed when it is tiny.
     Shading islands: a modest region whose border runs mostly along one similar colour, with
     no real edge between them in the image, is a patch of the same gradient. It joins that
     neighbour, which turns blotchy posterised shading into clean flat areas. */
  function despeckle(idx, data, orig, w, h, palette, minArea) {
    if (minArea <= 1) return 0;
    var np = palette.length, n = w * h, label = new Uint8Array(n), stack = new Int32Array(n), comp = new Int32Array(n);
    var border = new Int32Array(np), step = new Float64Array(np), lab = new Float64Array(np * 3);
    var s, p, q, c, sp, cn, x, y, i, j, best, bd, d, tot, need, bx0, bx1, by0, by1, speck, target, mw;
    for (i = 0; i < np; i++) oklab(palette[i].r, palette[i].g, palette[i].b, lab, i * 3);
    function sim(a, b) {
      var dl = lab[a * 3] - lab[b * 3], da = lab[a * 3 + 1] - lab[b * 3 + 1], db = lab[a * 3 + 2] - lab[b * 3 + 2];
      return Math.sqrt(dl * dl + da * da + db * db);
    }
    function simL(a, b) {
      /* colour difference with brightness counted at a quarter: "same hue" */
      var dl = 0.25 * (lab[a * 3] - lab[b * 3]), da = lab[a * 3 + 1] - lab[b * 3 + 1], db = lab[a * 3 + 2] - lab[b * 3 + 2];
      return Math.sqrt(dl * dl + da * da + db * db);
    }
    function edge(p, q) {
      /* p is inside the region, q is outside: tally the border and the colour step across it */
      var k = idx[q], a = p * 4, b = q * 4;
      border[k]++;
      if (liney[cc.comp[q]]) { lineTouch[k]++; if (cc.area[cc.comp[q]] > lineArea[k]) lineArea[k] = cc.area[cc.comp[q]]; }
      step[k] += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
    }
    var reach = 1.25 * Math.sqrt(minArea), changes = [];
    /* Region shapes as they stand at the start of this pass. A region is a line when its mean
       width (area over half its perimeter) is a few pixels and it stands out from what is
       around it: a vein or an outline. A thin cell of leaf between two veins is not one,
       because the leaf colour next to it is nearly its own. */
    var cc = components(idx, w, h), liney = new Uint8Array(cc.area.length), lineTouch = new Int32Array(np), lineArea = new Float64Array(np);
    var close = new Uint8Array(np * np), simB = new Int32Array(cc.area.length), ca, cb;
    for (i = 0; i < np; i++) for (j = 0; j < np; j++) close[i * np + j] = sim(i, j) < 0.12 ? 1 : 0;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x; ca = cc.comp[p];
      if (x < w - 1 && (cb = cc.comp[p + 1]) !== ca && close[idx[p] * np + idx[p + 1]]) { simB[ca]++; simB[cb]++; }
      if (y < h - 1 && (cb = cc.comp[p + w]) !== ca && close[idx[p] * np + idx[p + w]]) { simB[ca]++; simB[cb]++; }
    }
    for (i = 0; i < liney.length; i++)
      liney[i] = cc.perim[i] > 0 && 2 * cc.area[i] / cc.perim[i] <= 6 && simB[i] < 0.2 * cc.perim[i] ? 1 : 0;
    for (s = 0; s < n; s++) {
      if (label[s]) continue;
      c = idx[s]; sp = 0; cn = 0; stack[sp++] = s; label[s] = 1;
      border.fill(0); step.fill(0); lineTouch.fill(0); lineArea.fill(0);
      bx0 = bx1 = s % w; by0 = by1 = (s / w) | 0;
      while (sp) {
        p = stack[--sp]; comp[cn++] = p; x = p % w; y = (p / w) | 0;
        if (x < bx0) bx0 = x; else if (x > bx1) bx1 = x;
        if (y < by0) by0 = y; else if (y > by1) by1 = y;
        if (x > 0)      { q = p - 1; if (idx[q] === c) { if (!label[q]) { label[q] = 1; stack[sp++] = q; } } else edge(p, q); }
        if (x < w - 1)  { q = p + 1; if (idx[q] === c) { if (!label[q]) { label[q] = 1; stack[sp++] = q; } } else edge(p, q); }
        if (p >= w)     { q = p - w; if (idx[q] === c) { if (!label[q]) { label[q] = 1; stack[sp++] = q; } } else edge(p, q); }
        if (p < n - w)  { q = p + w; if (idx[q] === c) { if (!label[q]) { label[q] = 1; stack[sp++] = q; } } else edge(p, q); }
      }
      if (!palette[c].a) continue;
      tot = 0;
      for (i = 0; i < np; i++) tot += border[i];
      if (!tot) continue;
      target = -1;
      /* Fringe: a strip no more than about three pixels wide, of any length, running between
         two regions whose colours it is a mix of (the soft rim of a letter, the glow round a
         leaf). It is leftover edge blur, and joins whichever side it is closer to. */
      if (2 * cn / tot <= 3.2) {
        j = -1; best = -1;
        for (i = 0; i < np; i++) {
          if (border[i] < 0.25 * tot || !palette[i].a) continue;
          if (j < 0) j = i; else if (best < 0) best = i;
        }
        if (j >= 0 && best >= 0 && mixOf(palette, j, best, c)) {
          /* Split it pixel by pixel at the half-way point between the two sides, judged on
             the same sharpened colours that placed every other edge, so this stretch of the
             boundary lines up with the stretches either side of it. */
          var A = palette[j], B = palette[best], vx = B.r - A.r, vy = B.g - A.g, vz = B.b - A.b, len2 = vx * vx + vy * vy + vz * vz, o4;
          for (i = 0; i < cn; i++) {
            o4 = comp[i] * 4;
            changes.push(comp[i], ((data[o4] - A.r) * vx + (data[o4 + 1] - A.g) * vy + (data[o4 + 2] - A.b) * vz) / len2 < 0.5 ? j : best);
          }
          continue;
        }
      }
      /* One tone per line. A thin piece that touches a larger line joins it when
         (a) it is nearly the same colour: the same line drawn in a neighbouring palette tone,
             like an outline flickering between two browns;
         (b) it is narrow, the same hue and no lighter, meets the line end to end, and the
             line is much larger: a stem tip that is darker than the outline it continues; or
         (c) it is a washed-out stretch of the line: hair-thin, lying on one lighter surface,
             meeting the line end to end, its colour a mix of that surface and the line.
         The width limits matter: wider pieces of the same description are real shapes (a
         shadow under an eye, a band of shading on a beak), not stretches of line. */
      mw = 2 * cn / tot; /* mean width of this piece */
      if (cn < minArea * 6 && mw <= 6) {
        j = 0; best = -1; bd = 0;
        for (i = 0; i < np; i++) if (border[i] > j) { j = border[i]; best = i; }
        for (i = 0; i < np; i++) {
          if (!lineTouch[i] || lineArea[i] < cn || !palette[i].a || border[i] <= bd) continue;
          if (sim(c, i) < 0.12 ||
              (mw <= 4.5 && border[i] <= 0.35 * tot && lineArea[i] >= 4 * cn && simL(c, i) < 0.085 && lab[c * 3] <= lab[i * 3] + 0.1) ||
              (mw <= 3.2 && border[i] <= 0.35 * tot && best >= 0 && best !== i && palette[best].a && border[best] >= 0.5 * tot &&
               lab[i * 3] < lab[best * 3] && mixOf(palette, best, i, c))) { bd = border[i]; target = i; }
        }
      }
      if (target < 0 && cn >= minArea) continue;
      speck = target < 0 && cn < minArea && bx1 - bx0 < reach && by1 - by0 < reach;
      if (speck) {
        /* A washed-out piece of a thin line: its colour sits between the surface it lies on
           (the main neighbour) and a stronger piece of the same line that it touches end to
           end. It joins the stronger piece, so a fading vein stays one line instead of
           dissolving. The stronger piece must itself be line-like: a rim speck touching the
           white background is not a faded piece of the background. */
        j = 0; best = -1;
        for (i = 0; i < np; i++) if (border[i] > j) { j = border[i]; best = i; }
        if (best >= 0 && palette[best].a) {
          bd = 0; j = 0;
          for (i = 0; i < np; i++) {
            if (i === best || !border[i] || !palette[i].a) continue;
            if (lineTouch[i] && border[i] <= 0.35 * tot && lab[i * 3] < lab[best * 3] && mixOf(palette, best, i, c) && border[i] > bd) { bd = border[i]; target = i; }
            /* The reverse case: this piece is the strong one and it touches washed-out pieces
               of itself. It is part of a line and stays; those pieces will join it. */
            if (mixOf(palette, best, c, i)) j = 1;
          }
          if (target < 0 && j) continue;
        }
      }
      if (speck && target < 0) {
        need = Math.max(2, 0.15 * tot);
        best = -1; bd = Infinity;
        for (i = 0; i < np; i++) {
          /* a neighbour counts if it takes a fair share of the border, or if it is nearly
             this colour and touches at all: a small fragment of a line then joins the next
             fragment of the same line instead of dissolving into the surface around it */
          if ((border[i] < need && !(mw <= 4 && border[i] >= 2 && close[c * np + i])) || !palette[i].a) continue;
          d = sim(i, c);
          if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) { j = 0; for (i = 0; i < np; i++) if (border[i] > j) { j = border[i]; best = i; } bd = 0; }
        if (bd < 0.18 || cn < minArea * 0.25) target = best;
      }
      if (target < 0) continue;
      for (i = 0; i < cn; i++) changes.push(comp[i], target);
    }
    /* Every region was judged against the map as it stood at the start of the pass; the
       changes go in together, so the outcome does not depend on scan order. */
    for (i = 0; i < changes.length; i += 2) idx[changes[i]] = changes[i + 1];
    return changes.length;
  }

  /* Soft region merging. Two neighbouring regions of similar colour with no real edge between
     them in the picture are bands of one gradient (the two tones of a shaded beak, a soft
     shadow on a cheek). They are joined, larger colour winning, so shading becomes one clean
     flat area instead of ragged patches. `ref` is the original image: across a real edge it
     changes sharply within three pixels, across shading it barely moves. */
  function mergeSoftRegions(idx, ref, w, h, palette, maxSim, maxStep) {
    var np = palette.length, n = w * h, cc = components(idx, w, h), comp = cc.comp, area = cc.area, col = cc.col;
    var p, q, c, x, y, i, lab = new Float64Array(np * 3);
    for (i = 0; i < np; i++) oklab(palette[i].r, palette[i].g, palette[i].b, lab, i * 3);
    var nc = area.length, pairs = new Map(), a, b, key, rec, ia, ib, j, k, liney = new Uint8Array(nc);
    for (i = 0; i < nc; i++) liney[i] = cc.perim[i] > 0 && 2 * area[i] / cc.perim[i] <= 6 ? 1 : 0;
    function tally(p, q, a4, b4) {
      ia = comp[p]; ib = comp[q];
      if (ia === ib) return;
      key = ia < ib ? ia * nc + ib : ib * nc + ia;
      rec = pairs.get(key);
      if (!rec) { rec = [0, 0, ia < ib ? ia : ib, ia < ib ? ib : ia]; pairs.set(key, rec); }
      rec[0]++;
      /* The larger of the step between the two touching pixels and the step three pixels
         apart. The second catches blurred edges; the first catches thin lines, which the
         wider probe would jump straight over. */
      var p4 = p * 4, q4 = q * 4;
      var near = Math.abs(ref[p4] - ref[q4]) + Math.abs(ref[p4 + 1] - ref[q4 + 1]) + Math.abs(ref[p4 + 2] - ref[q4 + 2]);
      var far = Math.abs(ref[a4] - ref[b4]) + Math.abs(ref[a4 + 1] - ref[b4 + 1]) + Math.abs(ref[a4 + 2] - ref[b4 + 2]);
      rec[1] += near > far ? near : far;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      p = y * w + x;
      if (x < w - 1 && comp[p + 1] !== comp[p]) tally(p, p + 1, (x > 0 ? p - 1 : p) * 4, (x < w - 2 ? p + 2 : p + 1) * 4);
      if (y < h - 1 && comp[p + w] !== comp[p]) tally(p, p + w, (y > 0 ? p - w : p) * 4, (y < h - 2 ? p + 2 * w : p + w) * 4);
    }
    var list = Array.from(pairs.values()).filter(function (r) { return r[0] >= 3 && r[1] / r[0] < maxStep; });
    list.sort(function (r1, r2) { return r1[1] / r1[0] - r2[1] / r2[0]; });
    var parent = new Int32Array(nc);
    for (i = 0; i < nc; i++) parent[i] = i;
    function find(v) { while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v]; } return v; }
    var merged = 0, dl, da, db;
    for (i = 0; i < list.length; i++) {
      a = find(list[i][2]); b = find(list[i][3]);
      if (a === b) continue;
      j = col[a]; k = col[b];
      if (!palette[j].a || !palette[k].a) continue;
      if (j !== k) {
        dl = lab[j * 3] - lab[k * 3]; da = lab[j * 3 + 1] - lab[k * 3 + 1]; db = lab[j * 3 + 2] - lab[k * 3 + 2];
        if (Math.sqrt(dl * dl + da * da + db * db) >= maxSim) continue;
      }
      if (area[a] < area[b]) { c = a; a = b; b = c; }
      parent[b] = a; area[a] += area[b]; merged++;
    }
    /* Cells split by a line. Two regions of almost the same colour that sit either side of
       the same thin line (two cells of a leaf divided by a vein) are one surface that the line
       happens to cross. The smaller takes the colour of the larger, which must be a broad
       cell. The colour test is much stricter than above, since there is no shared border to
       check for a real edge, and the two must lie next to each other: a long outline touches
       many unrelated shapes. Decisions are taken from the colours as they stand and applied
       together, so one recolouring cannot set off another. */
    var adj = new Map(), nb, m, ra, rb, ia0, ib0, small, big, gx, gy, GAP = 8;
    var newCol = new Int32Array(nc).fill(-1), newFrom = new Float64Array(nc);
    pairs.forEach(function (r) {
      if (r[0] < 2) return;
      if (liney[r[2]]) { nb = adj.get(r[2]); if (!nb) adj.set(r[2], nb = []); nb.push(r[3]); }
      if (liney[r[3]]) { nb = adj.get(r[3]); if (!nb) adj.set(r[3], nb = []); nb.push(r[2]); }
    });
    adj.forEach(function (list2) {
      for (i = 0; i < list2.length; i++) for (m = i + 1; m < list2.length; m++) {
        ia0 = list2[i]; ib0 = list2[m];
        if (liney[ia0] && liney[ib0]) continue;
        ra = find(ia0); rb = find(ib0);
        if (ra === rb) continue;
        j = col[ra]; k = col[rb];
        if (j === k || !palette[j].a || !palette[k].a) continue;
        dl = lab[j * 3] - lab[k * 3]; da = lab[j * 3 + 1] - lab[k * 3 + 1]; db = lab[j * 3 + 2] - lab[k * 3 + 2];
        if (Math.sqrt(dl * dl + da * da + db * db) >= 0.04) continue;
        gx = Math.max(cc.bx[ia0], cc.bx[ib0]) - Math.min(cc.bx[ia0] + cc.bw[ia0], cc.bx[ib0] + cc.bw[ib0]);
        gy = Math.max(cc.by[ia0], cc.by[ib0]) - Math.min(cc.by[ia0] + cc.bh[ia0], cc.by[ib0] + cc.bh[ib0]);
        if (gx > GAP || gy > GAP) continue;
        /* the broad one stays; if both are broad, the larger stays */
        if (liney[ia0]) { small = ra; big = rb; }
        else if (liney[ib0]) { small = rb; big = ra; }
        else if (area[ra] < area[rb]) { small = ra; big = rb; }
        else { small = rb; big = ra; }
        if (area[big] > newFrom[small]) { newFrom[small] = area[big]; newCol[small] = col[big]; }
      }
    });
    for (i = 0; i < nc; i++) if (newCol[i] >= 0) { col[i] = newCol[i]; merged++; }
    if (merged) for (p = 0; p < n; p++) idx[p] = col[find(comp[p])];
    return merged;
  }

  /* Edge sharpening. A blurred or anti-aliased edge pixel is a mix of the two surfaces on
     either side of it. For each such pixel, walk from it along the brightness gradient, uphill
     and downhill, for as long as brightness keeps rising or falling (at most `radius` pixels).
     The two end points are the surfaces; the pixel takes the colour of the one it is closer
     to. Done in one pass from the untouched image, so every edge lands on the half-way contour
     of its own blur, which is as smooth as the picture itself, and thin lines regain their
     strongest colour. Pixels that are not a mix of the two ends are left alone. */
  function sharpen(data, w, h, radius) {
    if (!(radius > 0)) return data;
    var n = w * h, out = new Uint8ClampedArray(data), lum = new Int32Array(n), x, y, p, j, q, k, sx, sy, gx, gy, m2, inv, ux, uy;
    var hi, lo, last, l, ar, ag, ab, vx, vy, vz, px, py, pz, len2, t, off2, EPS = 512, FLAT = 1536 * 1536;
    for (p = 0; p < n; p++) { j = p * 4; lum[p] = 77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]; }
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      p = y * w + x;
      if (data[p * 4 + 3] < 128) continue;
      gx = lum[p + 1] - lum[p - 1]; gy = lum[p + w] - lum[p - w];
      m2 = gx * gx + gy * gy;
      if (m2 < FLAT) continue;
      inv = 1 / Math.sqrt(m2); ux = gx * inv; uy = gy * inv;
      hi = p; last = lum[p];
      for (k = 1; k <= radius; k++) {
        sx = Math.round(x + ux * k); sy = Math.round(y + uy * k);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) break;
        q = sy * w + sx;
        if (data[q * 4 + 3] < 128) break;
        l = lum[q];
        if (l < last - EPS) break;
        if (l > last) { last = l; hi = q; }
      }
      lo = p; last = lum[p];
      for (k = 1; k <= radius; k++) {
        sx = Math.round(x - ux * k); sy = Math.round(y - uy * k);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) break;
        q = sy * w + sx;
        if (data[q * 4 + 3] < 128) break;
        l = lum[q];
        if (l > last + EPS) break;
        if (l < last) { last = l; lo = q; }
      }
      if (hi === p || lo === p) continue;
      j = lo * 4; ar = data[j]; ag = data[j + 1]; ab = data[j + 2];
      j = hi * 4; vx = data[j] - ar; vy = data[j + 1] - ag; vz = data[j + 2] - ab;
      len2 = vx * vx + vy * vy + vz * vz;
      if (len2 < 400) continue;
      j = p * 4; px = data[j] - ar; py = data[j + 1] - ag; pz = data[j + 2] - ab;
      t = (px * vx + py * vy + pz * vz) / len2;
      if (t <= 0 || t >= 1) continue;
      off2 = px * px + py * py + pz * pz - t * t * len2;
      if (off2 > 0.06 * len2 + 100) continue;
      q = (t < 0.5 ? lo : hi) * 4;
      out[j] = data[q]; out[j + 1] = data[q + 1]; out[j + 2] = data[q + 2];
    }
    return out;
  }

  /* Edge-aware smoothing: each pixel becomes the mean of the neighbours within `radius` whose
     colour is close to its own. Shading noise is evened out so bands of similar tones get clean
     borders, while real edges are not crossed. */
  function flatten(data, w, h, radius, limit) {
    if (!(radius > 0)) return data;
    var out = new Uint8ClampedArray(data), x, y, j, q, dx, dy, r, g, b, sr, sg, sb, c, x0, x1, y0, y1;
    for (y = 0; y < h; y++) {
      y0 = y - radius < 0 ? 0 : y - radius; y1 = y + radius >= h ? h - 1 : y + radius;
      for (x = 0; x < w; x++) {
        j = (y * w + x) * 4;
        if (data[j + 3] < 128) continue;
        r = data[j]; g = data[j + 1]; b = data[j + 2]; sr = sg = sb = c = 0;
        x0 = x - radius < 0 ? 0 : x - radius; x1 = x + radius >= w ? w - 1 : x + radius;
        for (dy = y0; dy <= y1; dy++) for (dx = x0; dx <= x1; dx++) {
          q = (dy * w + dx) * 4;
          if (data[q + 3] < 128) continue;
          if (Math.abs(data[q] - r) + Math.abs(data[q + 1] - g) + Math.abs(data[q + 2] - b) > limit) continue;
          sr += data[q]; sg += data[q + 1]; sb += data[q + 2]; c++;
        }
        out[j] = sr / c; out[j + 1] = sg / c; out[j + 2] = sb / c;
      }
    }
    return out;
  }

  /* Separable Gaussian blur on RGB (alpha untouched). Evens out sensor and compression noise
     so region boundaries land in consistent places. */
  function gaussian(data, w, h, sigma) {
    if (!(sigma > 0)) return data;
    var r = Math.max(1, Math.ceil(sigma * 2.5)), k = [], sum = 0, i, x, y, c, acc, xx, yy, j;
    for (i = -r; i <= r; i++) { k.push(Math.exp(-i * i / (2 * sigma * sigma))); sum += k[k.length - 1]; }
    for (i = 0; i < k.length; i++) k[i] /= sum;
    var tmp = new Float32Array(w * h * 3), out = new Uint8ClampedArray(data.length);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) for (c = 0; c < 3; c++) {
      acc = 0;
      for (i = -r; i <= r; i++) { xx = x + i; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1; acc += data[(y * w + xx) * 4 + c] * k[i + r]; }
      tmp[(y * w + x) * 3 + c] = acc;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      j = (y * w + x) * 4;
      for (c = 0; c < 3; c++) {
        acc = 0;
        for (i = -r; i <= r; i++) { yy = y + i; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1; acc += tmp[(yy * w + x) * 3 + c] * k[i + r]; }
        out[j + c] = acc;
      }
      out[j + 3] = data[j + 3];
    }
    return out;
  }

  /* Grows a layer mask (0 = inside) by `steps` pixels, but only into colours drawn later.
     Later shapes then sit on a margin of their true neighbour, so no seam or foreign colour
     can show through at an anti-aliased edge. */
  function underlap(d, idx, rank, k, w, h, steps) {
    var n = w * h, s, i, x, front = [], next;
    for (i = 0; i < n; i++) if (d[i] === 0) {
      x = i % w;
      if ((x > 0 && d[i - 1]) || (x < w - 1 && d[i + 1]) || (i >= w && d[i - w]) || (i < n - w && d[i + w])) front.push(i);
    }
    function grow(q) { if (d[q] && rank[idx[q]] > k) { d[q] = 0; next.push(q); } }
    for (s = 0; s < steps && front.length; s++) {
      next = [];
      for (i = 0; i < front.length; i++) {
        var p = front[i]; x = p % w;
        if (x > 0) grow(p - 1);
        if (x < w - 1) grow(p + 1);
        if (p >= w) grow(p - w);
        if (p < n - w) grow(p + w);
      }
      front = next;
    }
  }

  /* Box-blurs a 0/255 mask in place (level 1: one 3-tap pass, 2: two passes, 3: two 5-tap
     passes). Potrace then thresholds it, which irons out pixel-scale bumps along boundaries. */
  function smoothMask(d, w, h, level) {
    if (level < 1) return;
    var r = level >= 3 ? 2 : 1, passes = level >= 2 ? 2 : 1;
    var tmp = new Uint8Array(d.length), win = 2 * r + 1, pass, x, y, sum, base, i, a, b;
    for (pass = 0; pass < passes; pass++) {
      for (y = 0; y < h; y++) {
        base = y * w; sum = 0;
        for (i = -r; i <= r; i++) sum += d[base + (i < 0 ? 0 : (i >= w ? w - 1 : i))];
        for (x = 0; x < w; x++) {
          tmp[base + x] = (sum / win + 0.5) | 0;
          a = x - r; b = x + r + 1;
          sum += d[base + (b >= w ? w - 1 : b)] - d[base + (a < 0 ? 0 : a)];
        }
      }
      for (x = 0; x < w; x++) {
        sum = 0;
        for (i = -r; i <= r; i++) sum += tmp[(i < 0 ? 0 : (i >= h ? h - 1 : i)) * w + x];
        for (y = 0; y < h; y++) {
          d[y * w + x] = (sum / win + 0.5) | 0;
          a = y - r; b = y + r + 1;
          sum += tmp[(b >= h ? h - 1 : b) * w + x] - tmp[(a < 0 ? 0 : a) * w + x];
        }
      }
    }
  }

  /* opts: colors, merge, blur, sharpen, thin, majority, minArea, smooth, cleanEdges, corner, tol,
           stacking ("stacked" | "cutouts"), gap, draw ("fill" | "stroke"), strokeWidth,
           scalable, outWidth, outHeight. progress(text) is optional. */
  function run(imgd, opts, lib, progress) {
    var say = progress || function () {};
    var w = imgd.width, h = imgd.height, n = w * h;
    say("Reducing noise");
    var i, j;
    var data = gaussian(imgd.data, w, h, Math.min(opts.blur, 1)), ref = data;
    say("Sharpening edges");
    data = sharpen(data, w, h, opts.sharpen > 0 ? 2 + 2 * opts.sharpen : 0);
    say("Evening out shading");
    for (i = 0; i < (opts.blur > 0 ? 2 : 0); i++) data = flatten(data, w, h, opts.blur >= 1.4 ? 3 : 2, 33);
    say("Choosing colours");
    var q = buildPalette(data, w, h, opts.colors, opts.merge, opts.sharpen > 0);
    var palette = q.palette, hasAlpha = false;
    for (i = 0; i < n; i++) if (data[i * 4 + 3] < 128) { hasAlpha = true; break; }
    var tIndex = -1;
    if (hasAlpha || !palette.length) { tIndex = palette.length; palette.push({ r: 0, g: 0, b: 0, a: 0 }); }
    var np = palette.length;
    var idx = new Uint8Array(n);
    for (i = 0; i < n; i++) {
      j = i * 4;
      idx[i] = data[j + 3] < 128 ? tIndex : q.lookup(data[j], data[j + 1], data[j + 2]);
    }
    say("Cleaning edges");
    if (opts.onStage) opts.onStage("labels", idx, palette, data, q.flat);
    if (opts.thin && q.flat) idx = rescueThin(idx, data, w, h, palette, q.flat);
    if (opts.onStage) opts.onStage("rescued", idx, palette, data, q.flat);
    if (opts.cleanEdges && q.flat) idx = snapBlends(idx, data, w, h, palette, q.flat);
    if (opts.majority) idx = majority(idx, w, h, np);
    /* repeated because each pass lets the next see longer lines and larger regions */
    for (i = 0; i < 6; i++) if (!despeckle(idx, data, imgd.data, w, h, palette, opts.minArea)) break;
    if (opts.onStage) opts.onStage("despeckled", idx, palette, data, q.flat);
    if (opts.soft > 0) {
      say("Merging shading");
      mergeSoftRegions(idx, imgd.data, w, h, palette, opts.soft, 24);
      despeckle(idx, data, imgd.data, w, h, palette, opts.minArea);
    }
    if (opts.onStage) opts.onStage("softmerged", idx, palette, data);
    trimNicks(idx, w, h, 3);
    smoothWide(idx, w, h, 2);
    if (opts.onStage) opts.onStage("final", idx, palette, data);

    /* Colours are ordered by area, largest first. Stacked: each layer extends a few pixels under
       the layers drawn after it. Cut-outs: each layer is exactly its own pixels, and a thin
       same-colour stroke (the gap filler) hides renderer seams. */
    var area = new Float64Array(np);
    for (i = 0; i < n; i++) area[idx[i]]++;
    var order = [];
    for (i = 0; i < np; i++) if (i !== tIndex && area[i] > 0) order.push(i);
    order.sort(function (a, b) { return area[b] - area[a]; });
    var rank = new Int32Array(np).fill(-1);
    for (i = 0; i < order.length; i++) rank[order[i]] = i;
    var outline = opts.draw === "stroke", cut = outline || opts.stacking === "cutouts";
    var ss = 1, W = w, H = h;
    var body = "", paths = 0, k, c, hex, tag, bm, p, style, d, mask = new Uint8Array(n), x, y, row, bx0, by0, bx1, by1, cw, ch, sub;
    for (k = 0; k < order.length; k++) {
      say("Tracing colour " + (k + 1) + " of " + order.length);
      c = palette[order[k]];
      hex = "#" + ((1 << 24) | (c.r << 16) | (c.g << 8) | c.b).toString(16).slice(1);
      if (outline) style = 'fill="none" stroke="' + hex + '" stroke-width="' + opts.strokeWidth * ss + '" stroke-linejoin="round"';
      else if (cut && opts.gap > 0) style = 'fill="' + hex + '" stroke="' + hex + '" stroke-width="' + opts.gap * ss + '" stroke-linejoin="round"';
      else style = 'fill="' + hex + '"';
      if (k === 0 && !hasAlpha && !cut) {
        body += '<rect id="color-' + hex.slice(1) + '" width="' + W + '" height="' + H + '" ' + style + '/>\n';
        paths++;
        continue;
      }
      for (i = 0; i < n; i++) mask[i] = rank[idx[i]] === k ? 0 : 255;
      if (!cut) underlap(mask, idx, rank, k, w, h, 3);
      /* Trace only the layer's bounding box (plus a margin); small colours are then cheap. */
      bx0 = w; by0 = h; bx1 = -1; by1 = -1;
      for (y = 0; y < h; y++) {
        row = y * w;
        for (x = 0; x < w; x++) if (mask[row + x] === 0) {
          if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
          if (y < by0) by0 = y; by1 = y;
        }
      }
      if (bx1 < 0) continue;
      bx0 = Math.max(0, bx0 - 3); by0 = Math.max(0, by0 - 3); bx1 = Math.min(w - 1, bx1 + 3); by1 = Math.min(h - 1, by1 + 3);
      cw = bx1 - bx0 + 1; ch = by1 - by0 + 1;
      sub = new Uint8Array(cw * ch);
      for (y = 0; y < ch; y++) sub.set(mask.subarray((by0 + y) * w + bx0, (by0 + y) * w + bx0 + cw), y * cw);
      bm = new lib.Bitmap(cw * ss, ch * ss);
      smoothMask(sub, cw, ch, opts.smooth);
      bm.data = sub;
      p = new lib.Potrace();
      p.setParameters({
        threshold: 128, blackOnWhite: true, turdSize: 2 * ss, turnPolicy: "minority",
        alphaMax: opts.corner, optCurve: true, optTolerance: opts.tol * ss
      });
      p._luminanceData = bm; p._imageLoaded = true; p._processed = false;
      tag = p.getPathTag(hex);
      if (tag.indexOf('d=""') >= 0) continue;
      body += tag.replace('<path ', '<path id="color-' + hex.slice(1) + '" ' +
                   (bx0 || by0 ? 'transform="translate(' + bx0 * ss + ',' + by0 * ss + ')" ' : ''))
                 .replace(' stroke="none" fill="' + hex + '"', " " + style) + "\n";
      paths++;
    }
    var ow = opts.outWidth || w, oh = opts.outHeight || h;
    var svg =
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
      '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" ' +
      (opts.scalable ? "" : 'width="' + ow + '" height="' + oh + '" ') +
      'viewBox="0 0 ' + W + ' ' + H + '">\n' + body + "</svg>\n";
    return { svg: svg, width: ow, height: oh, traceWidth: w, traceHeight: h, colors: order.length, paths: paths,
      palette: order.map(function (o) { return palette[o]; }) };
  }

  var api = { run: run, _test: { gaussian: gaussian, sharpen: sharpen, flatten: flatten, buildPalette: buildPalette, rescueThin: rescueThin } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Vectorize = api;
})(typeof self !== "undefined" ? self : this);
