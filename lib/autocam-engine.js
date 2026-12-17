/*
 * AutoCAM engine for ncSender.
 * STEP mesh (from occt-import-js) -> 2.5D features -> automatic operations -> grblHAL G-code.
 * Plain browser JavaScript; needs ClipperLib (clipper-lib 6.4.2) loaded globally.
 * All lengths in mm, Z up, part machined from the top in one setup.
 */
(function (root) {
  'use strict';

  var SCALE = 1000; // Clipper integer units per mm
  var EPS = 1e-3;
  var SLICE = 0.25; // Z spacing of sections through sloped or curved walls, mm

  // ------------------------------------------------------------------ 2D regions
  // A region is an array of closed paths [{x, y}, ...]; outers CCW, holes CW (Clipper convention).

  function C() { return root.ClipperLib; }

  function toC(paths) {
    return paths.map(function (p) {
      return p.map(function (q) { return { X: Math.round(q.x * SCALE), Y: Math.round(q.y * SCALE) }; });
    });
  }

  function fromC(paths) {
    return paths.map(function (p) {
      return p.map(function (q) { return { x: q.X / SCALE, y: q.Y / SCALE }; });
    });
  }

  function clip(type, subj, clipPaths, subjFill) {
    var L = C();
    var c = new L.Clipper();
    if (subj.length) c.AddPaths(toC(subj), L.PolyType.ptSubject, true);
    if (clipPaths && clipPaths.length) c.AddPaths(toC(clipPaths), L.PolyType.ptClip, true);
    var out = new L.Paths();
    c.Execute(type, out, subjFill === undefined ? L.PolyFillType.pftNonZero : subjFill, L.PolyFillType.pftNonZero);
    return fromC(out);
  }

  var Region = {
    union: function (a, b) { return clip(C().ClipType.ctUnion, a, b || []); },
    evenOdd: function (a) { return clip(C().ClipType.ctUnion, a, [], C().PolyFillType.pftEvenOdd); },
    diff: function (a, b) { return clip(C().ClipType.ctDifference, a, b); },
    inter: function (a, b) { return clip(C().ClipType.ctIntersection, a, b); },
    // tol: how far arc chords may sit inside the true arc. 5 µm by default (finish walls);
    // roughing passes a coarser value because it leaves stock on the walls anyway.
    offset: function (a, d, tol) {
      if (!a.length) return [];
      var L = C();
      var co = new L.ClipperOffset(2, (tol || 0.005) * SCALE);
      co.AddPaths(toC(a), L.JoinType.jtRound, L.EndType.etClosedPolygon);
      var out = new L.Paths();
      co.Execute(out, d * SCALE);
      return fromC(out);
    },
    area: function (a) {
      var L = C();
      return toC(a).reduce(function (s, p) { return s + L.Clipper.Area(p); }, 0) / (SCALE * SCALE);
    },
    rect: function (x0, y0, x1, y1) {
      return [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]];
    },
    circle: function (cx, cy, r) {
      var n = Math.max(24, Math.ceil(2 * Math.PI * r / 0.2));
      var p = [];
      for (var i = 0; i < n; i++) p.push({ x: cx + r * Math.cos(2 * Math.PI * i / n), y: cy + r * Math.sin(2 * Math.PI * i / n) });
      return [p];
    },
    contains: function (a, x, y) { // even-odd ray cast
      var inside = false;
      a.forEach(function (p) {
        for (var i = 0, j = p.length - 1; i < p.length; j = i++) {
          if ((p[i].y > y) !== (p[j].y > y) &&
              x < (p[j].x - p[i].x) * (y - p[i].y) / (p[j].y - p[i].y) + p[i].x) inside = !inside;
        }
      });
      return inside;
    },
    clean: function (a, d) { return Region.offset(Region.offset(a, -d), d); },
    // Separate pieces of a region, each an outer path with the holes inside it.
    pieces: function (a) {
      if (!a.length) return [];
      var L = C(), c = new L.Clipper(), tree = new L.PolyTree(), out = [];
      c.AddPaths(toC(a), L.PolyType.ptSubject, true);
      c.Execute(L.ClipType.ctUnion, tree, L.PolyFillType.pftNonZero, L.PolyFillType.pftNonZero);
      (function walk(node) {
        node.Childs().forEach(function (ch) {
          if (ch.IsHole()) return;
          var piece = [ch.Contour()];
          ch.Childs().forEach(function (h) { piece.push(h.Contour()); walk(h); });
          out.push(fromC(piece));
        });
      })(tree);
      return out;
    },
    outers: function (a) { return Region.union(a.filter(function (p) { return Region.area([p]) > 0; })); }
  };

  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function segRectDistance(p, q, r) { // r = [x0, y0, x1, y1]
    function inside(pt) { return pt.x >= r[0] && pt.x <= r[2] && pt.y >= r[1] && pt.y <= r[3]; }
    if (inside(p) || inside(q)) return 0;
    function ptRect(pt) {
      var dx = Math.max(r[0] - pt.x, 0, pt.x - r[2]), dy = Math.max(r[1] - pt.y, 0, pt.y - r[3]);
      return Math.hypot(dx, dy);
    }
    var d = Math.min(ptRect(p), ptRect(q));
    var corners = [{ x: r[0], y: r[1] }, { x: r[2], y: r[1] }, { x: r[2], y: r[3] }, { x: r[0], y: r[3] }];
    corners.forEach(function (c) { d = Math.min(d, ptSeg(c, p, q)); });
    return d;
  }

  function ptSeg(c, p, q) {
    var dx = q.x - p.x, dy = q.y - p.y, L2 = dx * dx + dy * dy;
    var t = L2 ? Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / L2)) : 0;
    return Math.hypot(c.x - (p.x + t * dx), c.y - (p.y + t * dy));
  }

  function nearestOnRegion(a, pt) {
    var best = null, bd = Infinity;
    a.forEach(function (p) {
      for (var i = 0; i < p.length; i++) {
        var u = p[i], v = p[(i + 1) % p.length];
        var dx = v.x - u.x, dy = v.y - u.y, L2 = dx * dx + dy * dy;
        var t = L2 ? Math.max(0, Math.min(1, ((pt.x - u.x) * dx + (pt.y - u.y) * dy) / L2)) : 0;
        var q = { x: u.x + t * dx, y: u.y + t * dy }, d = dist(q, pt);
        if (d < bd) { bd = d; best = q; }
      }
    });
    return best;
  }

  function segmentInside(a, p, q, step) {
    var n = Math.max(2, Math.ceil(dist(p, q) / (step || 0.2)));
    for (var i = 0; i <= n; i++) {
      if (!Region.contains(a, p.x + (q.x - p.x) * i / n, p.y + (q.y - p.y) * i / n)) return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ mesh + features

  // Which way the part sits: rows of the rotation taking model coordinates to machine (Z-up) ones.
  // '+Z' keeps the model as drawn; '-Y' puts the model's front face (-Y) on top, and so on.
  var UP_MATRIX = {
    '+Z': [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    '-Z': [[1, 0, 0], [0, -1, 0], [0, 0, -1]],
    '+Y': [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    '-Y': [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
    '+X': [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
    '-X': [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]
  };

  function matrixOf(up) { return Array.isArray(up) ? up : UP_MATRIX[up || '+Z']; }

  function mulMat(a, b) {
    return [0, 1, 2].map(function (i) { return [0, 1, 2].map(function (j) { return a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]; }); });
  }

  /** Rotation that turns direction n (unit) to +Z, the shortest way. */
  function alignToZ(n) {
    var c = n[2];
    if (c > 1 - 1e-9) return UP_MATRIX['+Z'];
    if (c < -1 + 1e-9) return UP_MATRIX['-Z'];
    var kx = n[1], ky = -n[0], s = Math.hypot(kx, ky); // axis = n x Z, normalised
    kx /= s; ky /= s;
    var C = 1 - c;
    return [[c + kx * kx * C, kx * ky * C, ky * s], [kx * ky * C, c + ky * ky * C, -kx * s], [-ky * s, kx * s, c]];
  }

  // Turning the part over for a second setup: half a turn about the X or the Y axis.
  var FLIP = {
    X: function (x, y, z) { return [x, -y, -z]; },
    Y: function (x, y, z) { return [-x, y, -z]; }
  };

  /** Flatten an occt-import-js result into triangles (Z up per `up`, then turned over per `flip`) plus B-rep face ranges.
   *  up: '+Z' / '-Y' / ... or a 3x3 rotation matrix. */
  function readMesh(occt, up, flip) {
    var M = matrixOf(up);
    var base = function (x, y, z) {
      return [M[0][0] * x + M[0][1] * y + M[0][2] * z, M[1][0] * x + M[1][1] * y + M[1][2] * z, M[2][0] * x + M[2][1] * y + M[2][2] * z];
    };
    var turn = flip ? FLIP[flip] : null;
    var tf = turn ? function (x, y, z) { var p = base(x, y, z); return turn(p[0], p[1], p[2]); } : base;
    var tris = [], faces = [];
    occt.meshes.forEach(function (m) {
      var pos = m.attributes.position.array, idx = m.index.array;
      var nrm = m.attributes.normal ? m.attributes.normal.array : null;
      var base = tris.length, body = occt.meshes.indexOf(m);
      function v(i) { var p = tf(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); return { x: p[0], y: p[1], z: p[2] }; }
      for (var t = 0; t < idx.length / 3; t++) {
        var i0 = idx[3 * t], i1 = idx[3 * t + 1], i2 = idx[3 * t + 2];
        var a = v(i0), b = v(i1), c = v(i2), n;
        if (nrm) {
          var s = [0, 0, 0];
          [i0, i1, i2].forEach(function (i) {
            var q = tf(nrm[3 * i], nrm[3 * i + 1], nrm[3 * i + 2]);
            s[0] += q[0]; s[1] += q[1]; s[2] += q[2];
          });
          n = s;
        } else {
          var ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, wx = c.x - a.x, wy = c.y - a.y, wz = c.z - a.z;
          n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
        }
        var len = Math.hypot(n[0], n[1], n[2]) || 1;
        tris.push({ a: a, b: b, c: c, n: { x: n[0] / len, y: n[1] / len, z: n[2] / len }, body: body });
      }
      (m.brep_faces || []).forEach(function (f) { faces.push({ start: base + f.first, end: base + f.last }); });
    });
    return { tris: tris, faces: faces };
  }

  /** The part cut at height z. Each body is cut on its own and then joined: where two bodies cross, the overlap is solid. */
  function section(tris, z) {
    var bodies = {}, out = [];
    tris.forEach(function (t) {
      if ((t.a.z >= z) === (t.b.z >= z) && (t.b.z >= z) === (t.c.z >= z)) return;
      var k = t.body || 0;
      (bodies[k] = bodies[k] || []).push(t);
    });
    Object.keys(bodies).forEach(function (k, i) { var one = sectionOf(bodies[k], z); out = i ? Region.union(out, one) : one; });
    return out;
  }

  function sectionOf(tris, z) {
    var segs = [];
    function key(p) { return p.x.toFixed(5) + ',' + p.y.toFixed(5); }
    function cut(p, q) {
      if (p.x > q.x || (p.x === q.x && (p.y > q.y || (p.y === q.y && p.z > q.z)))) { var t0 = p; p = q; q = t0; }
      var t = (z - p.z) / (q.z - p.z);
      return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
    }
    tris.forEach(function (t) {
      var vs = [t.a, t.b, t.c], up = vs.map(function (v) { return v.z >= z; });
      if (up[0] === up[1] && up[1] === up[2]) return;
      var pts = [];
      for (var i = 0; i < 3; i++) {
        var j = (i + 1) % 3;
        if (up[i] !== up[j]) pts.push(cut(vs[i], vs[j]));
      }
      if (pts.length === 2 && key(pts[0]) !== key(pts[1])) segs.push(pts);
    });
    // Chain segments into loops by shared end points.
    var at = {};
    segs.forEach(function (s, i) {
      [0, 1].forEach(function (e) { (at[key(s[e])] = at[key(s[e])] || []).push([i, e]); });
    });
    var used = new Array(segs.length), loops = [];
    for (var s0 = 0; s0 < segs.length; s0++) {
      if (used[s0]) continue;
      used[s0] = true;
      var loop = [segs[s0][0], segs[s0][1]], startKey = key(segs[s0][0]), curKey = key(segs[s0][1]);
      while (curKey !== startKey) {
        var next = (at[curKey] || []).filter(function (h) { return !used[h[0]]; })[0];
        if (!next) break;
        used[next[0]] = true;
        var far = segs[next[0]][1 - next[1]];
        loop.push(far);
        curKey = key(far);
      }
      if (loop.length >= 4) loops.push(loop);
    }
    return Region.evenOdd(loops);
  }

  function fitCircle(pts) {
    // Kasa least-squares fit: x^2 + y^2 + D x + E y + F = 0
    var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0, n = pts.length;
    pts.forEach(function (p) {
      var zz = p.x * p.x + p.y * p.y;
      sx += p.x; sy += p.y; sxx += p.x * p.x; syy += p.y * p.y; sxy += p.x * p.y;
      sxz += p.x * zz; syz += p.y * zz; sz += zz;
    });
    var A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], b = [-sxz, -syz, -sz];
    var det = function (m) {
      return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
        m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    };
    var d = det(A);
    if (Math.abs(d) < 1e-9) return null;
    var sol = [0, 1, 2].map(function (k) {
      var M = A.map(function (row, i) { return row.map(function (v, j) { return j === k ? b[i] : v; }); });
      return det(M) / d;
    });
    var cx = -sol[0] / 2, cy = -sol[1] / 2, r2 = cx * cx + cy * cy - sol[2];
    return r2 > 0 ? { x: cx, y: cy, r: Math.sqrt(r2) } : null;
  }

  function findHoles(mesh, zmin) {
    var groups = {};
    mesh.faces.forEach(function (f, fi) {
      var tris = mesh.tris.slice(f.start, f.end + 1);
      if (tris.length < 2 || !tris.every(function (t) { return Math.abs(t.n.z) < 0.02; })) return;
      var seen = {}, pts = [], zlo = Infinity, zhi = -Infinity;
      tris.forEach(function (t) {
        [t.a, t.b, t.c].forEach(function (v) {
          zlo = Math.min(zlo, v.z); zhi = Math.max(zhi, v.z);
          var k = v.x.toFixed(4) + ',' + v.y.toFixed(4);
          if (!seen[k]) { seen[k] = 1; pts.push(v); }
        });
      });
      if (pts.length < 6) return;
      var c = fitCircle(pts);
      if (!c || c.r > 500) return;
      var dev = Math.max.apply(null, pts.map(function (p) { return Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - c.r); }));
      if (dev > 0.01 + c.r * 0.002) return;
      var concave = tris.filter(function (t) {
        var g = { x: (t.a.x + t.b.x + t.c.x) / 3, y: (t.a.y + t.b.y + t.c.y) / 3 };
        return (c.x - g.x) * t.n.x + (c.y - g.y) * t.n.y > 0;
      }).length;
      if (concave * 2 < tris.length) return; // a boss, not a hole
      var ang = pts.map(function (p) { return Math.atan2(p.y - c.y, p.x - c.x); }).sort(function (a, b) { return a - b; });
      var gap = ang[0] + 2 * Math.PI - ang[ang.length - 1];
      for (var i = 1; i < ang.length; i++) gap = Math.max(gap, ang[i] - ang[i - 1]);
      var key = c.x.toFixed(2) + ',' + c.y.toFixed(2) + ',' + c.r.toFixed(3);
      var g = groups[key] || (groups[key] = { x: c.x, y: c.y, r: c.r, span: 0, zlo: zlo, zhi: zhi, faces: [] });
      g.faces.push(fi);
      g.span += 2 * Math.PI - gap;
      g.zlo = Math.min(g.zlo, zlo); g.zhi = Math.max(g.zhi, zhi);
    });
    return Object.keys(groups).map(function (k) { return groups[k]; })
      .filter(function (g) { return g.span >= 2 * Math.PI - 0.15; })
      .map(function (g) {
        return { x: g.x, y: g.y, diameter: Math.round(g.r * 2000) / 1000, zTop: g.zhi, zBottom: g.zlo,
                 depth: g.zhi - g.zlo, through: g.zlo <= zmin + EPS, faces: g.faces, under: underHole(mesh, g) };
      });
  }

  /** The part's surface under a hole, as [distance from the centre, z] pairs: how deep a drill's point may go.
   *  Empty for a hole that goes right through. */
  function underHole(mesh, g) {
    var near = mesh.tris.filter(function (t) {
      return t.n.z > 0.02 && Math.min(t.a.z, t.b.z, t.c.z) <= g.zlo + EPS &&
        Math.min(t.a.x, t.b.x, t.c.x) <= g.x + g.r && Math.max(t.a.x, t.b.x, t.c.x) >= g.x - g.r &&
        Math.min(t.a.y, t.b.y, t.c.y) <= g.y + g.r && Math.max(t.a.y, t.b.y, t.c.y) >= g.y - g.r;
    }), out = [];
    [0, 0.25, 0.5, 0.75, 0.95].forEach(function (share) {
      var best = -Infinity;
      for (var k = 0; k < (share ? 8 : 1); k++) {
        var x = g.x + g.r * share * Math.cos(k * Math.PI / 4 + 0.1), y = g.y + g.r * share * Math.sin(k * Math.PI / 4 + 0.1);
        near.forEach(function (t) {
          var a = t.a, b = t.b, c = t.c, d = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
          if (Math.abs(d) < 1e-12) return;
          var w1 = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / d, w2 = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / d, w3 = 1 - w1 - w2;
          if (w1 < -1e-6 || w2 < -1e-6 || w3 < -1e-6) return;
          var z = w1 * a.z + w2 * b.z + w3 * c.z;
          if (z <= g.zlo + EPS && z > best) best = z;
        });
      }
      if (best > -Infinity) out.push([g.r * share, best]);
    });
    return out;
  }

  /** Analyse the part: bounding box, Z slabs with their cross-sections, floors and vertical holes. */
  function analyze(mesh) {
    var bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    mesh.tris.forEach(function (t) {
      [t.a, t.b, t.c].forEach(function (v) {
        bb[0] = Math.min(bb[0], v.x); bb[1] = Math.min(bb[1], v.y); bb[2] = Math.min(bb[2], v.z);
        bb[3] = Math.max(bb[3], v.x); bb[4] = Math.max(bb[4], v.y); bb[5] = Math.max(bb[5], v.z);
      });
    });
    var zmin = bb[2], zmax = bb[5];
    var flat = {}, floors = {};
    mesh.tris.forEach(function (t) {
      // Truly flat triangles only: fillets near a face can be almost horizontal without being level.
      if (Math.abs(t.n.z) < 0.999 || Math.max(t.a.z, t.b.z, t.c.z) - Math.min(t.a.z, t.b.z, t.c.z) > 1e-4) return;
      var z = Math.round((t.a.z + t.b.z + t.c.z) / 3 * 1000) / 1000;
      flat[z] = 1;
      if (t.n.z > 0) floors[z] = 1;
    });
    var levels = Object.keys(flat).map(Number).concat([zmin, zmax]).sort(function (a, b) { return a - b; });
    var uniq = [];
    levels.forEach(function (z) { if (!uniq.length || z - uniq[uniq.length - 1] > EPS) uniq.push(z); });
    // Z ranges of sloped triangles (neither vertical nor flat): bands containing them are sliced densely.
    var sloped = [];
    mesh.tris.forEach(function (t) {
      var nz = Math.abs(t.n.z);
      if (nz > 0.01 && nz < 0.999) sloped.push([Math.min(t.a.z, t.b.z, t.c.z), Math.max(t.a.z, t.b.z, t.c.z)]);
    });
    var slabs = [], samples = [];
    for (var i = 0; i + 1 < uniq.length; i++) {
      var lo = uniq[i], hi = uniq[i + 1];
      var isSloped = hi - lo > 0.05 && sloped.some(function (iv) { return iv[1] > lo + EPS && iv[0] < hi - EPS; });
      var hs = [];
      if (isSloped) {
        // End slices hug the flat levels: a shallow slope can spread far sideways within 0.01 mm.
        var n = Math.max(2, Math.ceil((hi - lo - 0.004) / SLICE));
        for (var k = 0; k <= n; k++) hs.push(lo + 0.002 + (hi - lo - 0.004) * k / n);
      } else {
        hs = hi - lo > 0.05 ? [lo + 0.01, (lo + hi) / 2, hi - 0.01] : [(lo + hi) / 2];
      }
      var slab = { zLo: lo, zHi: hi, sloped: isSloped, section: [] };
      hs.forEach(function (z) {
        var sec = section(mesh.tris, z);
        samples.push({ z: z, slab: slab, section: sec });
        slab.section = Region.union(slab.section, sec);
      });
      slabs.push(slab);
    }
    var floorList = Object.keys(floors).map(Number)
      .filter(function (z) { return z > zmin + EPS && z < zmax - EPS; })
      .sort(function (a, b) { return b - a; });
    samples.sort(function (a, b) { return b.z - a.z; });
    return new PartModel(bb, slabs, samples, floorList, findHoles(mesh, zmin));
  }

  function PartModel(bbox, slabs, samples, floors, holes) {
    this.bbox = bbox;
    this.slabs = slabs;
    this.samples = samples; // sections, highest first
    this.floors = floors;
    this.holes = holes;
    this.filledHoles = [];
    this._cum = [[]]; // _cum[n] = union of the n highest sections
    this._cache = {};
  }

  PartModel.prototype.zTop = function () { return this.bbox[5]; };
  PartModel.prototype.zBottom = function () { return this.bbox[2]; };

  /** Material at or above z (the tool tip at z must stay out of it); drilled holes count as solid. */
  // Sections that count at height z: everything above it, plus, inside a band, the whole band when its
  // walls are vertical, or the section just below z when they slope (covers the wall between sections).
  // A tool tip exactly on a flat level never sees the band below it.
  PartModel.prototype.materialAbove = function (z) {
    var t = z - EPS;
    this.slabs.forEach(function (s) {
      if (z > s.zLo + EPS && z < s.zHi - EPS) t = s.sloped ? Math.max(s.zLo, z - SLICE - 0.01) : s.zLo;
    });
    var n = 0;
    while (n < this.samples.length && this.samples[n].z >= t) n++;
    var inHoles = this.filledHoles.filter(function (h) { return h.zTop > z + EPS; });
    var key = n + '/' + inHoles.map(function (h) { return h.x.toFixed(3) + ',' + h.y.toFixed(3) + ',' + h.diameter; }).join(';');
    if (this._cache[key]) return this._cache[key];
    while (this._cum.length <= n) {
      var i = this._cum.length;
      this._cum.push(Region.union(this._cum[i - 1], this.samples[i - 1].section));
    }
    var out = this._cum[n];
    var holes = [];
    inHoles.forEach(function (h) { holes = holes.concat(Region.circle(h.x, h.y, h.diameter / 2 + 0.05)); });
    if (holes.length) out = Region.union(out, holes);
    out = out.slice();
    out.key = key;
    return (this._cache[key] = out);
  };

  // ------------------------------------------------------------------ what the part looks like from the top

  var FACE = { other: 0, pocket: 1, hole: 2, outline: 3 };

  /** Classify each B-rep face for display (FACE.*) and summarise pockets, holes and the outline. */
  function features(mesh, model) {
    var bb = model.bbox, zmin = bb[2], zmax = bb[5];
    var cls = new Int8Array(mesh.faces.length);
    model.holes.forEach(function (h) { (h.faces || []).forEach(function (i) { cls[i] = FACE.hole; }); });
    var outline = Region.outers(model.materialAbove(zmin - 1));
    var band = Region.diff(Region.offset(outline, 0.05), Region.offset(outline, -0.05));
    var sloped = false;
    mesh.faces.forEach(function (f, i) {
      var n = f.end - f.start + 1, step = Math.max(1, Math.floor(n / 6)), top = true, bottom = true, onOutline = true;
      for (var k = f.start; k <= f.end; k++) {
        var t = mesh.tris[k];
        [t.a, t.b, t.c].forEach(function (v) { if (v.z < zmax - 1e-3) top = false; if (v.z > zmin + 1e-3) bottom = false; });
        var nz = Math.abs(t.n.z);
        if (nz > 0.01 && nz < 0.999) sloped = true;
        if ((k - f.start) % step === 0 && onOutline &&
            !Region.contains(band, (t.a.x + t.b.x + t.c.x) / 3, (t.a.y + t.b.y + t.c.y) / 3)) onOutline = false;
      }
      if (cls[i]) return;
      if (onOutline && !top && !bottom) cls[i] = FACE.outline;
      else if (!top && !bottom) cls[i] = FACE.pocket;
    });
    // Pockets: openings in the top layer inside the outline, holes left out.
    var topSec = model.slabs.length ? model.slabs[model.slabs.length - 1].section : [];
    var bottomSec = model.slabs.length ? model.slabs[0].section : [];
    var voids = Region.diff(outline, topSec);
    model.holes.forEach(function (h) { voids = Region.diff(voids, Region.circle(h.x, h.y, h.diameter / 2 + 0.1)); });
    voids = Region.clean(voids, 0.1);
    var pockets = voids.filter(function (p) { return Region.area([p]) > 1; }).map(function (p) {
      var inner = Region.offset([p], -0.2)[0] || p;
      return { area: Region.area([p]), through: !Region.contains(bottomSec, inner[0].x, inner[0].y) };
    });
    var holeGroups = {};
    model.holes.forEach(function (h) {
      var k = Math.round(h.diameter * 100) / 100 + (h.through ? ' through' : '');
      holeGroups[k] = (holeGroups[k] || 0) + 1;
    });
    return { faceClass: cls, pockets: pockets, holeGroups: holeGroups, height: zmax - zmin, sloped: sloped };
  }

  /** Share of the space under the top view that overhangs hide from the cutter (0 = all reachable, < 1).
   *  With both, also the share hidden from the top AND the bottom: what two setups (turned over) can't reach. */
  function hiddenFraction(model, both) {
    // Walk the sections from the top down; each stands for the Z range half way to its neighbours.
    var sm = model.samples, cum = [], hidden = 0, volume = 0, tops = [], ts = [];
    for (var i = 0; i < sm.length; i++) {
      var above = i ? (sm[i - 1].z + sm[i].z) / 2 : sm[i].slab.zHi;
      var below = i + 1 < sm.length ? (sm[i].z + sm[i + 1].z) / 2 : sm[i].slab.zLo;
      var t = above - below, a = Region.area(sm[i].section);
      cum = Region.union(cum, sm[i].section);
      hidden += (Region.area(cum) - a) * t;
      volume += a * t;
      tops.push(cum); ts.push(t);
    }
    var one = volume ? hidden / (hidden + volume) : 0;
    if (!both) return one;
    // From the bottom up: hidden from both sides = (covered from above) ∩ (covered from below) − the section itself.
    var cumB = [], hidden2 = 0;
    for (var j = sm.length - 1; j >= 0; j--) {
      cumB = Region.union(cumB, sm[j].section);
      hidden2 += Math.max(0, Region.area(Region.inter(tops[j], cumB)) - Region.area(sm[j].section)) * ts[j];
    }
    return { one: one, two: volume ? hidden2 / (hidden2 + volume) : 0 };
  }

  // ------------------------------------------------------------------ tools + cutting data

  var MATERIALS = {
    aluminum: { label: 'Aluminium', flat: [300, 0.008], face: [300, 0.05], drill: [50, 0.01], spot: [60, 0.02], doc: 0.5, step: 0.4 },
    wood: { label: 'Wood / MDF', flat: [350, 0.01], face: [500, 0.08], drill: [100, 0.02], spot: [150, 0.03], doc: 1.0, step: 0.45 },
    plastic: { label: 'Plastic (acrylic, HDPE)', flat: [250, 0.006], face: [350, 0.06], drill: [60, 0.015], spot: [100, 0.03], doc: 0.75, step: 0.45 },
    brass: { label: 'Brass', flat: [150, 0.003], face: [200, 0.04], drill: [40, 0.01], spot: [50, 0.02], doc: 0.4, step: 0.35 },
    steel: { label: 'Mild steel', flat: [80, 0.002], face: [120, 0.03], drill: [20, 0.008], spot: [30, 0.015], doc: 0.3, step: 0.3 }
  };

  /** Map an ncSender tool (from /api/tools/active) to the CAM's tool kind, or null if CAM can't use it. */
  function kindOf(ncTool) {
    switch (ncTool.type) {
      case 'flat': return 'flat';
      case 'surfacing': return 'face';
      case 'drill': return 'drill';
      case 'chamfer': case 'v-bit': return 'spot';
      default: return null; // ball, thread-mill, probe: not used by 2.5D CAM
    }
  }

  /** Default flutes, cutting speed and feed for a tool; per-tool overrides win. */
  // Router-bit names often carry what the tool table leaves empty, e.g. "Single Flute 1/4 6mm 22mm".
  var FLUTE_WORDS = { single: 1, one: 1, o: 1, two: 2, double: 2, three: 3, triple: 3, four: 4 };

  function flutesFromName(name) {
    var n = /(\d)\s*-?\s*(fl|flute)/i.exec(name) || /\b(single|one|o|two|double|three|triple|four)[\s-]*flutes?\b/i.exec(name);
    return n ? (Number(n[1]) || FLUTE_WORDS[n[1].toLowerCase()]) : null;
  }

  /** Cutting length from a name: the largest "<n>mm" well above the diameter. */
  function fluteLengthFromName(name, D) {
    var best = null, re = /(\d+(?:\.\d+)?)\s*mm/gi, m;
    while ((m = re.exec(name))) {
      var v = Number(m[1]);
      if (v > D * 1.5 && v <= 150 && (best === null || v > best)) best = v;
    }
    return best;
  }

  function angleFromName(name) {
    var m = /(\d{2,3})\s*(°|deg|%)/i.exec(name);
    return m && Number(m[1]) > 10 && Number(m[1]) < 180 ? Number(m[1]) : null;
  }

  function defaultCutting(ncTool, materialKey) {
    var kind = kindOf(ncTool), m = MATERIALS[materialKey] || MATERIALS.aluminum, D = ncTool.diameter;
    // Unknown flute count: 2, the safe guess (more flutes would mean a higher feed).
    var flutes = flutesFromName(ncTool.name || '') || 2;
    var preset = m[kind] || m.flat;
    var fz = kind === 'flat' || kind === 'drill' ? preset[1] * D : preset[1];
    fz = Math.max(0.005, Math.min(fz, kind === 'drill' ? 0.3 : 0.1));
    return { flutes: flutes, vc: preset[0], fz: Math.round(fz * 10000) / 10000 };
  }

  function cuttingData(tool, machine) {
    // A V-bit listed by its tip cuts mostly with its cone: take the speed at about a 1/8" width.
    var D = tool.kind === 'spot' && tool.diameter < 1 ? 3.175 : tool.diameter;
    var rpm = tool.rpm || tool.vc * 1000 / (Math.PI * D);
    var ideal = rpm;
    rpm = Math.max(machine.minRpm > 0 ? machine.minRpm : 0, Math.min(machine.maxRpm > 0 ? machine.maxRpm : 24000, rpm));
    var feed = tool.feed || rpm * tool.flutes * tool.fz;
    feed = Math.min(machine.maxFeed > 0 ? machine.maxFeed : 1000, feed);
    var zMax = machine.maxZFeed > 0 ? machine.maxZFeed : Infinity; // $112: grblHAL slows faster Z moves anyway
    // A drill only moves down, so its feed is the feed down: the one typed in, or a third of what its size would give.
    if (tool.kind === 'drill') feed = Math.min(tool.feed ? feed : feed * 0.3, zMax);
    function whole(v) { return Math.max(1, Math.round(v)); } // F0 would stop the machine
    return { rpm: Math.round(rpm), feed: whole(feed), plunge: whole(tool.kind === 'drill' ? feed : Math.min(feed * 0.3, zMax)), ramp: whole(Math.min(feed * 0.5, zMax)),
             clampedRpm: !tool.rpm && Math.abs(ideal - rpm) > 1 ? Math.round(ideal) : null };
  }

  /** Build CAM tools from ncSender tools + per-tool settings. */
  function buildTools(ncTools, overrides, materialKey) {
    var m = MATERIALS[materialKey] || MATERIALS.aluminum;
    return ncTools.filter(function (t) { return kindOf(t) && t.diameter > 0 && t.toolId > 0; }).map(function (t) {
      var kind = kindOf(t), o = (overrides || {})[t.toolId] || {}, d = defaultCutting(t, materialKey);
      if (o.enabled === false) return null;
      var D = t.diameter;
      var flute = (t.dimensions && t.dimensions.flute_length) || o.fluteLength || (kind !== 'spot' && fluteLengthFromName(t.name || '', D)) ||
        (kind === 'drill' ? D * 8 : kind === 'face' ? 3 : kind === 'spot' ? D : D * 3);
      var point = kind === 'spot' ? (t.dimensions && t.dimensions.taper_angle) || angleFromName(t.name || '') || 90 :
        kind === 'drill' ? (t.dimensions && t.dimensions.taper_angle) || 118 : 180;
      // A V-bit listed by its tip (0.1 mm) cuts with its whole cone, up to a 1/4" shank.
      if (kind === 'spot' && D < 1 && !(t.dimensions && t.dimensions.flute_length) && !o.fluteLength) flute = Math.round(3.175 / Math.tan(point / 2 * Math.PI / 180) * 10) / 10;
      return {
        number: t.toolId, label: 'T' + t.toolId + ' ' + (t.name || t.type) + ' D' + D, name: t.name || '', kind: kind,
        diameter: D, radius: D / 2, fluteLength: flute, flutes: o.flutes || d.flutes, vc: o.vc || d.vc, fz: o.fz || d.fz,
        rpm: o.rpm || 0, feed: o.feed || 0, pointAngle: point,
        maxDoc: o.maxDoc || Math.min(flute * 0.9, kind === 'face' ? 0.5 : D * m.doc),
        stepover: o.stepover || D * (kind === 'face' ? 0.7 : m.step),
        tipLength: point >= 180 ? 0 : (D / 2) / Math.tan(point / 2 * Math.PI / 180)
      };
    }).filter(Boolean);
  }

  // ------------------------------------------------------------------ planning

  function Path(op, safeZ) { this.op = op; this.safeZ = safeZ; this.pos = null; }
  Path.prototype.rapid = function (x, y, z) { this.op.moves.push({ r: 1, x: x, y: y, z: z }); this.pos = { x: x, y: y, z: z }; };
  Path.prototype.feed = function (x, y, z, f) { this.op.moves.push({ r: 0, x: x, y: y, z: z, f: f }); this.pos = { x: x, y: y, z: z }; };
  Path.prototype.goSafe = function (x, y) {
    if (this.pos && this.pos.z < this.safeZ) this.rapid(this.pos.x, this.pos.y, this.safeZ);
    this.rapid(x, y, this.safeZ);
  };
  Path.prototype.retract = function () { if (this.pos) this.goSafe(this.pos.x, this.pos.y); };

  function closed(p) { return p.concat([p[0]]); }

  /**
   * Stretches of closed loop `loop` that lie outside region `covered`, each lengthened by `over` mm at both ends so
   * neighbouring passes overlap. Stretches closer than 2 x over merge; the whole loop comes back if little is covered.
   */
  function stretches(loop, covered, over) {
    if (!covered.length) return [loop];
    var L = C(), c = new L.Clipper(), tree = new L.PolyTree();
    c.AddPath(toC([loop])[0], L.PolyType.ptSubject, false);
    c.AddPaths(toC(covered), L.PolyType.ptClip, true);
    c.Execute(L.ClipType.ctDifference, tree, L.PolyFillType.pftNonZero, L.PolyFillType.pftNonZero);
    var runs = fromC(L.Clipper.OpenPathsFromPolyTree(tree)).filter(function (r) { return r.length > 1; });
    if (!runs.length) return [];
    var cum = [0];
    for (var i = 1; i < loop.length; i++) cum.push(cum[i - 1] + dist(loop[i - 1], loop[i]));
    var total = cum[cum.length - 1];
    if (total < 1e-6) return [];
    function at(pt) { // arc length of the point on the loop nearest pt
      var best = 0, bd = Infinity;
      for (var k = 1; k < loop.length; k++) {
        var u = loop[k - 1], v = loop[k], dx = v.x - u.x, dy = v.y - u.y, L2 = dx * dx + dy * dy;
        var t = L2 ? Math.max(0, Math.min(1, ((pt.x - u.x) * dx + (pt.y - u.y) * dy) / L2)) : 0;
        var d = Math.hypot(pt.x - u.x - t * dx, pt.y - u.y - t * dy);
        if (d < bd) { bd = d; best = cum[k - 1] + t * (cum[k] - cum[k - 1]); }
      }
      return best;
    }
    // Each run as an interval [start, end] of arc length along the loop's own direction (Clipper may reverse runs).
    var iv = runs.map(function (r) {
      var len = 0;
      for (var k = 1; k < r.length; k++) len += dist(r[k - 1], r[k]);
      var a = at(r[0]), b = at(r[r.length - 1]);
      var fwd = (b - a + total) % total, back = (a - b + total) % total;
      var s0 = Math.abs(fwd - len) <= Math.abs(back - len) ? a : b;
      return [s0 - over, s0 + len + over];
    }).sort(function (p, q) { return p[0] - q[0]; });
    var merged = [];
    iv.forEach(function (v) {
      var m = merged[merged.length - 1];
      if (m && v[0] <= m[1] + over) m[1] = Math.max(m[1], v[1]); else merged.push(v.slice());
    });
    if (merged.length > 1 && merged[merged.length - 1][1] - total >= merged[0][0] - over) { // wraps round to the first
      var last = merged.pop();
      merged[0] = [last[0], Math.max(last[1], merged[0][1] + total)];
    }
    var need = merged.reduce(function (t, m) { return t + m[1] - m[0]; }, 0);
    if (need >= total - 2 * over) return [loop];
    function pointAt(sv) {
      sv = ((sv % total) + total) % total;
      var k = 1;
      while (k < cum.length - 1 && cum[k] < sv) k++;
      var u = loop[k - 1], v = loop[k], t = (sv - cum[k - 1]) / ((cum[k] - cum[k - 1]) || 1);
      return { x: u.x + t * (v.x - u.x), y: u.y + t * (v.y - u.y) };
    }
    return merged.map(function (m) {
      var out = [pointAt(m[0])];
      for (var lap = Math.floor(m[0] / total) * total; lap < m[1]; lap += total) {
        for (var k = 1; k < loop.length; k++) { var sv = lap + cum[k]; if (sv > m[0] && sv < m[1]) out.push(loop[k]); }
      }
      out.push(pointAt(m[1]));
      return out;
    });
  }

  /** Drop vertices that sit within tol of the chord to the next kept vertex (closed path). */
  function simplify(p, tol) {
    if (p.length < 5) return p;
    var out = [p[0]];
    for (var i = 1; i < p.length; i++) {
      var next = p[(i + 1) % p.length];
      if (ptSeg(p[i], out[out.length - 1], next) > tol) out.push(p[i]);
    }
    return out.length >= 3 ? out : p;
  }

  /** Rings of a region that come within `reach` of the stock (skips pure-air rings beyond it). */
  function rings(region, stockRect, reach) {
    return region.filter(function (p) {
      for (var i = 0; i < p.length; i++) {
        if (segRectDistance(p[i], p[(i + 1) % p.length], stockRect) < reach) return true;
      }
      return false;
    }).map(function (p) { return closed(simplify(p, 0.002)); });
  }

  function rotateTo(loop, pt) {
    var ring = loop.slice(0, -1), bi = 0, bd = Infinity;
    ring.forEach(function (q, i) { var d = dist(q, pt); if (d < bd) { bd = d; bi = i; } });
    ring = ring.slice(bi).concat(ring.slice(0, bi));
    return closed(ring);
  }

  function loopLength(loop) {
    var L = 0;
    for (var i = 1; i < loop.length; i++) L += dist(loop[i - 1], loop[i]);
    return L;
  }

  /** Ramp down along the loop itself (whole laps), then cut one lap at depth. */
  function rampThenLoop(path, loop, zFrom, zTo, cut, angle) {
    var length = loopLength(loop);
    path.feed(loop[0].x, loop[0].y, zFrom, cut.ramp);
    if (length < 1e-3) { path.feed(loop[0].x, loop[0].y, zTo, cut.plunge); return; }
    var need = (zFrom - zTo) / Math.tan(angle * Math.PI / 180);
    var laps = Math.max(1, Math.ceil(need / length)), total = laps * length, d = 0;
    for (var l = 0; l < laps; l++) {
      for (var i = 1; i < loop.length; i++) {
        d += dist(loop[i - 1], loop[i]);
        path.feed(loop[i].x, loop[i].y, zFrom - (zFrom - zTo) * d / total, cut.ramp);
      }
    }
    for (var k = 1; k < loop.length; k++) path.feed(loop[k].x, loop[k].y, zTo, cut.feed);
  }

  /** Ramp down along a run (whole laps of a closed one, there and back along an open one), ending at its start. */
  function rampAlong(path, run, zFrom, zTo, cut, angle) {
    var length = loopLength(run);
    if (length < 1e-3) { path.feed(run[0].x, run[0].y, zTo, cut.plunge); return; }
    var loop = dist(run[0], run[run.length - 1]) < 1e-6, pts = loop ? run : run.concat(run.slice(0, -1).reverse());
    var lap = loop ? length : 2 * length, need = (zFrom - zTo) / Math.tan(angle * Math.PI / 180);
    var laps = Math.max(1, Math.ceil(need / lap)), total = laps * lap, d = 0;
    for (var l = 0; l < laps; l++) {
      for (var i = 1; i < pts.length; i++) {
        d += dist(pts[i - 1], pts[i]);
        path.feed(pts[i].x, pts[i].y, zFrom - (zFrom - zTo) * d / total, cut.ramp);
      }
    }
  }

  /** Offset (contour-parallel) clearing of a tool-centre region, from the inside out. */
  function clearRegion(path, region, z, zPrev, tool, cut, stockRect, s) {
    var loops = [], cur = region;
    while (cur.length) {
      loops = loops.concat(rings(cur, stockRect, tool.radius - 0.01));
      cur = Region.offset(cur, -tool.stepover, 0.05);
    }
    loops.reverse();
    var allowed = Region.offset(region, 0.01);
    var atDepth = false;
    loops.forEach(function (loop) {
      if (atDepth) {
        loop = rotateTo(loop, path.pos);
        if (dist(path.pos, loop[0]) <= tool.stepover * 1.5 && segmentInside(allowed, path.pos, loop[0])) {
          loop.forEach(function (q) { path.feed(q.x, q.y, z, cut.feed); });
          return;
        }
      }
      path.goSafe(loop[0].x, loop[0].y);
      path.rapid(loop[0].x, loop[0].y, zPrev + 0.5);
      rampThenLoop(path, loop, zPrev + 0.5, z, cut, s.rampAngle);
      atDepth = true;
    });
  }

  function levelsBetween(top, floors, bottom, step) {
    var bounds = [top].concat(floors.filter(function (f) { return f > bottom && f < top; })).concat([bottom]);
    var out = [];
    for (var i = 0; i + 1 < bounds.length; i++) {
      var a = bounds[i], b = bounds[i + 1], n = Math.max(1, Math.ceil((a - b) / step - 1e-9));
      for (var k = 1; k <= n; k++) out.push(a - (a - b) * k / n);
    }
    return out;
  }

  var DEFAULTS = {
    stockXY: 2, stockTop: 1, leave: 0.2, skin: 1, safeZ: 5, rampAngle: 3, coverage: 0.9, origin: 'front-left',
    // Two setups: setup 1 (from the top) or 2 (turned over); 0 = one setup.
    setup: 0, split: 0, stockBottom: 1, frame: 6, web: 0.5, overlap: 0.2, skipHoles: [],
    zZero: 'top', // G54 Z zero: 'top' of the stock or 'bed' (the stock bottom)
    opTools: {}, // tool number chosen for an operation: { face, rough, rest, engrave }
    opsOff: {}, // operations switched off: { face, engrave, rest, finish, spot, drill }
    // Outside the part: 'cut' a slot round it (a profile; the rest of the stock is scrap), 'clear' all the stock, or
    // 'auto': cut when the stock margin is wider than the slot (otherwise the slot clears it all anyway, only slower).
    outside: 'auto',
    tabs: true, tabHeight: 2, tabWidth: 6, // holding tabs when the cut around goes through
    slopeStep: 0.5, // finishing contour spacing through sloped or curved walls, mm
    drillPast: 0, // how far a drill may go past the stock bottom into the spoilboard, mm (0: not at all)
    room: 0.1 // a tool needs this share of its diameter as free room (each side) to work in a pocket or hole
  };

  /** Settings the planner can work with: a missing or impossible value becomes the nearest possible one. */
  var LIMITS = { stockXY: [0, 500], stockTop: [0, 50], stockBottom: [0, 50], leave: [0, 2], skin: [-3, 50], safeZ: [1, 100], rampAngle: [0.5, 45],
    split: [0, 1000], frame: [1, 100], web: [0, 10], tabHeight: [0.2, 50], tabWidth: [0.5, 100], slopeStep: [0, 10], drillPast: [0, 15] };
  function sane(settings) {
    var s = Object.assign({}, DEFAULTS, settings || {});
    Object.keys(LIMITS).forEach(function (k) {
      var v = typeof s[k] === 'string' && s[k].trim() ? Number(s[k]) : s[k];
      s[k] = typeof v === 'number' && isFinite(v) ? Math.max(LIMITS[k][0], Math.min(LIMITS[k][1], v)) : DEFAULTS[k];
    });
    return s;
  }

  /** Width of the slot round the part for an end mill of diameter D: the cutter and the free room it needs to move in. */
  function slotWidth(D) { return Math.ceil(D * (1 + 2 * DEFAULTS.room) + 0.3 - 1e-9); }

  // Where G54 zero sits on the stock, as a point on a 3 x 3 grid: [x share, y share] from the front-left corner.
  var ORIGINS = {
    'front-left': [0, 0], 'front': [0.5, 0], 'front-right': [1, 0], 'left': [0, 0.5], 'center': [0.5, 0.5], 'right': [1, 0.5],
    'back-left': [0, 1], 'back': [0.5, 1], 'back-right': [1, 1]
  };

  /** Plain words for a zero point: "front-left corner", "centre", "back edge, middle". */
  function originText(name, zZero) {
    var xy = name === 'center' ? 'centre' : /-/.test(name) ? name + ' corner' : ORIGINS[name] ? name + ' edge, middle' : 'front-left corner';
    return (zZero === 'bed' ? 'stock bottom (bed), ' : 'stock top, ') + xy;
  }

  /** Depth from the part top where setup 1 hands over to setup 2 (0 in settings = automatic). */
  function autoSplit(partH, flute) {
    return Math.round(Math.min(flute, Math.max(partH / 2, partH - flute)) * 10) / 10;
  }

  /**
   * Plan every operation automatically.
   * tools: from buildTools(); machine: {maxRpm, minRpm, maxFeed, rapidRate, toolChangeS}; settings: see DEFAULTS.
   */
  function plan(model, tools, machine, settings) {
    var s = sane(settings);
    var bb = model.bbox, zmin = bb[2], zmax = bb[5], partH = zmax - zmin;
    var two = s.setup === 1 || s.setup === 2;
    var ops = [], warnings = [], problems = [], off = s.opsOff || {}, chosen = s.opTools || {};
    function byNumber(n, list) { return n ? list.filter(function (t) { return t.number === Number(n); })[0] : null; }
    var mills = tools.filter(function (t) { return t.kind === 'flat'; }).sort(function (a, b) { return b.diameter - a.diameter; });
    if (!mills.length) throw new Error('No flat end mill is loaded in ncSender. Add at least one to the tool table.');
    model.filledHoles = [];
    var longest = mills.reduce(function (a, t) { return t.fluteLength > a.fluteLength ? t : a; });

    // Two setups: roughing clears only a moat around the part and leaves a full-height frame of stock,
    // which the vise holds in both setups and setup 2 zeroes on.
    var footprint = Region.outers(model.materialAbove(zmin - 1));
    // Cut around: rough only a slot round the part, like a profile cut; two setups always do, leaving the frame.
    var slot = slotWidth(mills[0].diameter);
    var around = two || s.outside === 'cut' || (s.outside === 'auto' && s.stockXY > slot);
    var moat = around ? slot : 0;
    var stockXY = two ? Math.max(s.stockXY, moat + s.frame) : s.stockXY;
    if (two && stockXY > s.stockXY) {
      warnings.push('Two setups keep a ' + s.frame + ' mm frame outside a ' + moat + ' mm moat, so the stock margin is ' +
        stockXY + ' mm per side.');
    }
    var sr = [bb[0] - stockXY, bb[1] - stockXY, bb[3] + stockXY, bb[4] + stockXY];
    var stock = Region.rect(sr[0], sr[1], sr[2], sr[3]);
    var clearArea = around ? Region.inter(stock, Region.offset(footprint, moat)) : stock;
    var faceAllow = s.setup === 2 ? s.stockBottom : s.stockTop;
    var stockTop = zmax + faceAllow, safe = stockTop + s.safeZ;
    // Cutting starts at the faced top, or at the stock top when it is not faced.
    var zStart = faceAllow > 0.01 && off.face ? stockTop : zmax;
    // The bottom of the block on the table. Turned over, it lies on the top that setup 1 made: faced, or still with its stock on.
    var stockZ0 = !two ? zmin : s.setup === 1 ? zmin - s.stockBottom : zmin - (off.face || s.stockTop <= 0.01 ? s.stockTop : 0);
    if (!two && s.skin > partH / 2) {
      warnings.push('The part is only ' + num(partH) + ' mm high, so ' + num(partH / 2) + ' mm is left at the bottom instead of ' + num(s.skin) + ' mm.');
      s.skin = partH / 2;
    }
    // The lowest the point of a V-bit or a drill may go. Into the table only as far as the settings say.
    var pointFloor = two ? stockZ0 + 0.3 : zmin + s.skin;
    var drillFloor = !two && s.drillPast > 0 ? zmin - Math.max(s.drillPast, -s.skin) : pointFloor;
    function tipLimit(h, tool, floor) {
      var tan = Math.tan(tool.pointAngle / 2 * Math.PI / 180);
      return (h.under || []).reduce(function (low, u) { return Math.max(low, u[1] - u[0] / tan); }, floor);
    }
    // Where a tool meets the material over a hole: the stock top when the hole opens on a top that is not faced.
    function topOf(h) { return h.zTop >= zmax - EPS ? zStart : h.zTop; }

    // Depth: one setup stops at the bottom skin; setup 1 at the split; setup 2 just past it inside the part
    // outline, and a web short of it in the moat so the part stays on the frame. Never deeper than the flutes.
    // A hole can be machined from the top only if nothing covers it.
    model.holes.forEach(function (h) {
      var above = Region.inter(model.materialAbove(h.zTop), Region.circle(h.x, h.y, h.diameter / 2 * 0.9));
      h.openTop = Region.area(above) < 0.01;
    });
    var split = 0;
    if (two && s.split > 0) {
      split = Math.min(s.split, partH);
    } else if (two) {
      // Automatic: about half way, but where every hole can be finished from the side it opens to.
      split = autoSplit(partH, longest.fluteLength);
      if (s.setup === 1) {
        var lo = 0, hi = partH;
        model.holes.forEach(function (h) {
          if (h.openTop && !h.through) lo = Math.max(lo, zmax - h.zBottom); // setup 1 must reach its bottom
          if (!h.openTop) hi = Math.min(hi, zmax - h.zTop); // setup 2 must reach its top end
        });
        lo = Math.min(lo, longest.fluteLength);
        hi = Math.max(hi, partH - longest.fluteLength);
        if (lo <= hi) split = Math.round(Math.max(lo, Math.min(hi, split)) * 10) / 10;
      }
    }
    var zLimit, zMoat;
    if (s.setup === 1) {
      zLimit = zMoat = zmax - split;
    } else if (s.setup === 2) {
      var meet = zmax - (partH - split);
      zLimit = meet - s.overlap;
      zMoat = meet + s.web;
    } else {
      zLimit = zMoat = zmin + s.skin;
      if (s.skin > 0) {
        warnings.push('Milling stops ' + s.skin + ' mm above the part bottom (Leave at bottom), so through holes, slots and the ' +
          'outline are not cut through. Set it to 0, or a little below to cut into the spoilboard, to cut through; the part then ' +
          'needs holding down (screws, vacuum or tabs).');
      } else {
        warnings.push('This program cuts through the bottom' + (s.skin < 0 ? ' and ' + (-s.skin) + ' mm into the spoilboard' : '') +
          ': the part comes free at the end' + (around && s.tabs ? ' unless tabs hold it' : '') + '. Hold it down with screws, vacuum or tape.');
      }
    }

    if (s.setup === 2 && zStart - zLimit > longest.fluteLength + EPS && zStart - (zLimit + s.overlap) <= longest.fluteLength + EPS) {
      zLimit = zStart - longest.fluteLength; // only the break-through overshoot is out of reach: just trim it
    } else if (zStart - zLimit > longest.fluteLength + EPS) {
      var short = zStart - zLimit - longest.fluteLength;
      zLimit = zStart - longest.fluteLength;
      zMoat = Math.max(zMoat, zLimit);
      warnings.push(two
        ? 'Setup ' + s.setup + ' needs ' + (longest.fluteLength + short).toFixed(1) + ' mm of depth but the longest end mill (' +
          longest.label + ') has ' + longest.fluteLength + ' mm of flute: ' + short.toFixed(1) + ' mm ' +
          'where the setups meet stays uncut. Load a longer tool' + (s.setup === 1 ? '.' : ', or change the split depth.')
        : 'The longest end mill (' + longest.label + ') has ' + longest.fluteLength + ' mm of flute, so milling stops ' +
          longest.fluteLength + ' mm deep, ' + (zLimit - zmin).toFixed(1) + ' mm above the part bottom. Use Two setups ' +
          'to machine the rest from the other side, or load a longer tool.');
    }

    var skinLimited = !two && Math.abs(zLimit - (zmin + s.skin)) < EPS;

    // Step-down levels stop on every floor, and on the web depth in setup 2.
    var stops = model.floors.concat(two && zMoat > zLimit + EPS ? [zMoat] : []).sort(function (a, b) { return b - a; });

    var outerCache = {}, centreCache = {};
    // Tool-centre region at height z. Coarse (0.05 mm arcs) is fine whenever at least 0.1 mm of stock is left
    // on the walls, or when only measuring; finishing (leave 0) uses the fine default.
    function centresAt(z, r, leave, coarse) {
      z = Math.min(z, zmax - 0.02); // in stock left above the part: open only where the part's top is open
      var part = model.materialAbove(z);
      var side = two && z < zMoat - EPS ? 'in' : 'out';
      var tol = coarse || leave >= 0.1 ? 0.05 : 0.005;
      var key = part.key + '|' + r + '|' + leave + '|' + side + '|' + tol;
      if (centreCache[key]) return centreCache[key];
      if (!outerCache[r + side]) {
        outerCache[r + side] = !around ? Region.offset(stock, r + 1)
          : side === 'in' ? Region.offset(footprint, -r) // under the web: only inside the part outline
          : two ? Region.offset(footprint, moat - r)
          : Region.inter(Region.offset(stock, r + 1), Region.offset(footprint, moat - r));
      }
      return (centreCache[key] = { region: Region.diff(outerCache[r + side], Region.offset(part, r + leave, tol)), part: part });
    }
    // What there is to cut at z: under the web only the inside of the part outline.
    function cutArea(z) { return two && z < zMoat - EPS ? footprint : clearArea; }
    // Drop the parts of a tool-centre region too narrow to move in: an end mill that only just fits a hole
    // would have to plunge straight down like a drill.
    function roomy(region, r, tol) {
      var c = 2 * r * s.room;
      return c > 0 ? Region.offset(Region.offset(region, -c, tol), c, tol) : region;
    }
    // Where a roughing tool may go at z: judged for room against the true wall (no allowance), then kept the
    // allowance away from it. Judging with the allowance would skip holes the finishing pass then plunges into.
    function cutRegion(z, tool, leave) {
      var withRoom = roomy(centresAt(z, tool.radius, 0, true).region, tool.radius, 0.05);
      return Region.inter(centresAt(z, tool.radius, leave).region, withRoom);
    }
    function residual(z, r) {
      var c = centresAt(z, r, 0, true);
      return Region.area(Region.diff(Region.diff(cutArea(z), c.part), Region.offset(roomy(c.region, r, 0.05), r)));
    }

    function newOp(name, tool, key) {
      var op = { name: name, key: key, tool: tool, cutting: cuttingData(tool, machine), moves: [] };
      if (op.cutting.clampedRpm && ops.every(function (o) { return o.tool !== tool; })) {
        warnings.push(tool.label + ' wants ' + op.cutting.clampedRpm + ' RPM; the spindle range limits it to ' +
          op.cutting.rpm + ' RPM (chip load kept).');
      }
      ops.push(op);
      return { op: op, path: new Path(op, safe) };
    }

    // Holes finished in setup 1 are left alone in setup 2.
    var done = model.holes.filter(function (h) {
      return (s.skipHoles || []).some(function (k) {
        return Math.abs(k.x - h.x) < 0.05 && Math.abs(k.y - h.y) < 0.05 && Math.abs(k.diameter - h.diameter) < 0.02;
      });
    });

    // Holes with a matching drill are drilled; milling treats them as solid. A drill's point reaches past the full
    // width of the hole, so it can only finish a through hole by going into the table, and a flat bottom by cutting into
    // the part. It does neither: such a hole is milled when an end mill fits, else drilled as far as the point may go.
    var drilled = [], avoided = [];
    function up1(v) { return Math.ceil(v * 10 - 1e-6) / 10; }
    function sameHole(k, h) { return Math.abs(k.x - h.x) < 0.05 && Math.abs(k.y - h.y) < 0.05 && Math.abs(k.diameter - h.diameter) < 0.02; }
    model.holes.forEach(function (h) {
      if (off.drill || !h.openTop || done.indexOf(h) >= 0) return; // drilling off: holes are milled instead
      var d = tools.filter(function (t) {
        return t.kind === 'drill' && Math.abs(t.diameter - h.diameter) <= 0.02 && t.fluteLength >= topOf(h) - h.zBottom + t.tipLength;
      }).sort(function (a, b) { return a.fluteLength - b.fluteLength; })[0];
      if (!d) return;
      // Setup 1 drilled it as far as it could: only the rest, down to where it is already full width.
      var half = (s.halfDrilled || []).filter(function (k) { return sameHole(k, h); })[0];
      var full = h.zBottom - d.tipLength, want = half ? Math.max(full - 1, half.full - d.tipLength - 0.5) : full - (h.through ? 1 : 0);
      var bottom = Math.max(want, tipLimit(h, d, half ? zmin : drillFloor)), complete = bottom <= (half ? want : full) + 0.05;
      if (!complete && !(two && h.through) && !(s.forceDrill || []).some(function (k) { return sameHole(k, h); }) &&
          h.zBottom >= (h.through ? zmin + s.skin < zLimit - EPS ? Infinity : -Infinity : zLimit - EPS) &&
          mills.some(function (t) { return t.diameter * (1 + 2 * s.room) <= h.diameter + 1e-6 && t.fluteLength >= zStart - Math.max(h.zBottom, zLimit) - EPS; })) {
        avoided.push({ hole: h, past: zmin - full });
        return;
      }
      drilled.push({ hole: h, tool: d, bottom: bottom, complete: complete, full: bottom + d.tipLength });
      if (complete || (s.setup === 1 && h.through)) return; // setup 2 drills the rest from the other side
      warnings.push('Hole Ø' + h.diameter + ' at (' + h.x.toFixed(1) + ', ' + h.y.toFixed(1) + '): ' + (h.through
        ? d.label + ' may not go deeper without cutting into the table, so the last ' + num(up1(bottom + d.tipLength - h.zBottom)) + ' mm stays cone-shaped. Finish it by hand' +
          (two ? '.' : ', or let drills go at least ' + num(up1(zmin - full)) + ' mm into the spoilboard (Drill past the bottom).')
        : 'its bottom is flat and ' + d.label + ' has a point, so the last ' + num(up1(bottom + d.tipLength - h.zBottom)) + ' mm stays cone-shaped.'));
    });
    model.filledHoles = drilled.map(function (d) { return d.hole; }).concat(done);

    // 1. Facing
    if (faceAllow > 0.01 && !off.face) {
      var faceTool = byNumber(chosen.face, tools.filter(function (t) { return t.kind === 'face' || t.kind === 'flat'; })) ||
        tools.filter(function (t) { return t.kind === 'face'; }).sort(function (a, b) { return b.diameter - a.diameter; })[0] || mills[0];
      // Facing takes a light cut, so an end mill can step over 60% of its diameter instead of its clearing step.
      var faceStep = faceTool.kind === 'face' ? faceTool.stepover : Math.max(faceTool.stepover, faceTool.diameter * 0.6);
      var f = newOp('Face the top', faceTool, 'face'), r = faceTool.radius, ys = [], y = sr[1] + r - 1;
      for (;;) {
        ys.push(Math.min(y, sr[3] - r + 1));
        if (ys[ys.length - 1] + r >= sr[3]) break;
        y += faceStep;
      }
      var xa = sr[0] - r - 2, xb = sr[2] + r + 2;
      levelsBetween(stockTop, [], zmax, faceTool.maxDoc).forEach(function (z) {
        f.path.goSafe(xa, ys[0]);
        f.path.rapid(xa, ys[0], z);
        ys.forEach(function (yy, i) {
          var x0 = i % 2 ? xb : xa, x1 = i % 2 ? xa : xb;
          f.path.feed(x0, yy, z, f.op.cutting.feed);
          f.path.feed(x1, yy, z, f.op.cutting.feed);
        });
      });
      f.path.retract();
    }

    // 2. Engrave: grooves and lettering too narrow for every end mill are V-carved with a V-bit. Each pass follows the
    // groove's outline moved in by e, at the depth where the cone is exactly e wide at the top, so the bit touches
    // both walls; passes go deeper towards the middle until the groove's own floor stops them.
    var vbits = tools.filter(function (t) { return t.kind === 'spot'; });
    // The sharpest V-bit by default: it goes deepest in a narrow groove and is never wider than a V the model has.
    var vbit = byNumber(chosen.engrave, vbits) || vbits.slice().sort(function (a, b) { return a.pointAngle - b.pointAngle || a.number - b.number; })[0];
    if (vbit && !off.engrave) {
      var smallest = mills[mills.length - 1], zE = zmax - 0.05;
      var openTop = Region.diff(cutArea(zE), model.materialAbove(zE));
      var reached = Region.offset(roomy(centresAt(zE, smallest.radius, 0, true).region, smallest.radius, 0.05), smallest.radius);
      // Grooves no end mill gets into; corner slivers the end mills leave against a wall are not engraving.
      var narrow = [];
      Region.pieces(Region.diff(openTop, reached)).forEach(function (piece) {
        var a = Region.area(piece), touches = Region.area(Region.inter(Region.offset(piece, 0.05), reached)) > 0.01;
        if (a > 0.05 && (!touches || a > smallest.radius * smallest.radius)) narrow.push.apply(narrow, piece);
      });
      if (Region.area(narrow) > 0.2) {
        var eo = newOp('Engrave', vbit, 'engrave'), tanH = Math.tan(vbit.pointAngle / 2 * Math.PI / 180);
        var hop = (faceAllow > 0.01 && !off.face ? zmax : stockTop) + 1, stepE = 0.08;
        for (var e = 0.02; ; e += stepE) {
          var zc = zmax - e / tanH;
          if (zStart - zc > vbit.fluteLength || zc < pointFloor - EPS) break; // never through the stock into the table
          var inset = Region.offset(narrow, -e);
          if (!inset.length) break;
          var solid = model.materialAbove(zc);
          inset.forEach(function (pth) {
            stretches(closed(pth), solid, 0).forEach(function (run) {
              if (loopLength(run) < 0.05) return;
              if (eo.path.pos) { eo.path.rapid(eo.path.pos.x, eo.path.pos.y, hop); eo.path.rapid(run[0].x, run[0].y, hop); }
              else { eo.path.goSafe(run[0].x, run[0].y); eo.path.rapid(run[0].x, run[0].y, hop); }
              eo.path.feed(run[0].x, run[0].y, zc, eo.op.cutting.plunge);
              run.forEach(function (q) { eo.path.feed(q.x, q.y, zc, eo.op.cutting.feed); });
            });
          });
        }
        if (eo.op.moves.length) {
          eo.path.retract();
          warnings.push('Engraving: grooves too narrow for the end mills are V-carved with ' + vbit.label + ' (' + vbit.pointAngle +
            '°). A V-bit leaves the bottom corners of a square groove V-shaped.');
        } else ops.splice(ops.indexOf(eo.op), 1);
      }
    }

    // Tool choice: roughing tool by reach and coverage, rest tool for what it misses.
    // Sample the bottom of every Z slab in reach, so features between floors (holes, slots) count too.
    var sample = [zLimit];
    model.slabs.forEach(function (sl) {
      var z = Math.max(sl.zLo + 0.01, zLimit);
      if (sl.zHi > zLimit + EPS && sample.every(function (q) { return Math.abs(q - z) > EPS; })) sample.push(z);
    });
    var reach = zStart - zLimit;
    var longMills = mills.filter(function (t) { return t.fluteLength >= reach; });
    if (!longMills.length) {
      longMills = [mills.slice().sort(function (a, b) { return b.fluteLength - a.fluteLength; })[0]];
      warnings.push('No end mill has ' + reach.toFixed(1) + ' mm of flute; using the longest one. Check holder clearance.');
    }
    var res = {};
    mills.forEach(function (t) {
      res[t.number] = {};
      sample.forEach(function (z) { res[t.number][z] = residual(z, t.radius); });
    });
    var total = sample.reduce(function (acc, z) { return acc + Region.area(Region.diff(cutArea(z), model.materialAbove(z))); }, 0) || 1;
    function sum(t) { return sample.reduce(function (acc, z) { return acc + res[t.number][z]; }, 0); }
    var rough = byNumber(chosen.rough, mills) ||
      longMills.filter(function (t) { return 1 - sum(t) / total >= s.coverage; })[0] || longMills[longMills.length - 1];
    if (rough.fluteLength < reach - EPS && longMills.indexOf(rough) < 0) {
      warnings.push('You chose ' + rough.label + ' for clearing; its ' + rough.fluteLength + ' mm flute is shorter than the ' +
        reach.toFixed(1) + ' mm depth, so the deepest areas stay uncut.');
    }
    // No clearing or finishing deeper than the clearing tool's flutes.
    var zRough = Math.max(zLimit, zStart - rough.fluteLength);
    function leftAfter(t) {
      return sample.reduce(function (acc, z) {
        return acc + (z >= zStart - t.fluteLength * 0.95 ? res[t.number][z] : res[rough.number][z]);
      }, 0);
    }
    var smaller = mills.filter(function (t) { return t.diameter < rough.diameter; }), rest = null;
    if (off.rest) smaller = [];
    else if (byNumber(chosen.rest, smaller)) { smaller = [byNumber(chosen.rest, smaller)]; }
    if (smaller.length) {
      var best = Math.min.apply(null, smaller.map(leftAfter));
      if (leftAfter(rough) - best > 1 || (chosen.rest && smaller.length === 1)) {
        var slack = Math.max(2, 0.05 * leftAfter(rough));
        rest = smaller.filter(function (t) { return leftAfter(t) <= best + slack; })[0];
      }
    }
    var left = leftAfter(rest || rough);
    if (left > 5) warnings.push('About ' + Math.round(left) + ' mm² (summed over levels) is narrower than the smallest end mill and stays uncut.');

    // Cutting right through: the last millimetre round the outside is left until everything else is done (Cut free, at
    // the end), so no tool works on a part that is already loose.
    var outside = Region.area(Region.diff(Region.inter(clearArea, stock), footprint)) > 0.5;
    var zHold = !two && outside && zLimit <= zmin + EPS ? zmin + Math.min(1, partH / 4) : null;
    if (zHold !== null) stops = stops.concat([zHold]).sort(function (a, b) { return b - a; });
    function last(z) { return zHold !== null && z < zHold - EPS; }
    function split2(region) { // inside the part outline, and round the outside
      var out = { inner: [], outer: [] };
      Region.pieces(region).forEach(function (piece) {
        var list = Region.area(Region.diff(piece, footprint)) < 0.01 ? out.inner : out.outer;
        list.push.apply(list, piece);
      });
      return out;
    }

    // 3. Roughing, as two operations like in VCarve: closed pockets inside the part outline first, then the cut
    // around the outside (with everything open to it), so the part stays held in the stock as long as possible.
    var po = newOp('Pocket', rough, 'pocket'), pa = newOp(around ? 'Cut around' : 'Clear around', rough, 'profile'), zPrev = zStart, lowOuter = Infinity;
    levelsBetween(zStart, stops, zRough, rough.maxDoc).forEach(function (z) {
      var region = cutRegion(z, rough, s.leave);
      if (!region.length) return;
      var part = split2(region);
      if (part.inner.length) clearRegion(po.path, part.inner, z, zPrev, rough, po.op.cutting, sr, s);
      if (part.outer.length && !last(z)) { clearRegion(pa.path, part.outer, z, zPrev, rough, pa.op.cutting, sr, s); lowOuter = z; }
      zPrev = z;
    });
    [po, pa].forEach(function (o) { if (o.op.moves.length) o.path.retract(); else ops.splice(ops.indexOf(o.op), 1); });

    // 4. Rest roughing
    var leaveLast = off.finish ? s.leave : 0; // below zHold the outline gets no finishing pass of its own
    var restFloor = rest ? Math.max(zStart - rest.fluteLength * 0.95, zRough) : zmax;
    if (rest) {
      var rr = newOp('Clean up corners', rest, 'rest');
      zPrev = zStart;
      // where: only inside ('in') or outside ('out') the part outline, or both.
      var leftOver = function (z, leave, where) {
        var small = centresAt(z, rest.radius, leave).region;
        // What roughing really cleared: it skips spots too tight to move in (see roomy), so rest machining must not count them.
        var big = cutRegion(z, rough, leave);
        var remaining = Region.clean(Region.inter(Region.diff(Region.offset(small, rest.radius), Region.offset(big, rough.radius)), clearArea), 0.05);
        if (where) remaining = where === 'in' ? Region.inter(remaining, footprint) : Region.diff(remaining, footprint);
        // A fixed 0.5 mm² would skip what a 1 mm tool then plunges into while finishing: scale it to the tool.
        if (Region.area(remaining) < Math.min(0.5, 0.25 * rest.diameter * rest.diameter)) return [];
        return Region.inter(cutRegion(z, rest, leave), Region.offset(remaining, rest.radius));
      };
      levelsBetween(zStart, stops, Math.max(zLimit, restFloor), rest.maxDoc).forEach(function (z) {
        var regions = last(z) ? [leftOver(z, s.leave, 'in'), leftOver(z, leaveLast, 'out')] : [leftOver(z, s.leave)], did = false;
        regions.forEach(function (g) { if (g.length) { clearRegion(rr.path, g, z, zPrev, rest, rr.op.cutting, sr, s); did = true; } });
        if (did) zPrev = z;
      });
      if (!rr.op.moves.length) ops.splice(ops.indexOf(rr.op), 1); else rr.path.retract();
    }

    // 5. Wall finishing: climb, lead in from roughed-out area. Small tool where it reaches, rough tool below.
    var finStep = Math.min.apply(null, [rough, rest].filter(Boolean).map(function (t) { return t.fluteLength; })) * 0.8;
    var finLevels = levelsBetween(zmax, stops, zRough, finStep);
    // Sloped or curved walls: a contour every slopeStep mm, so the stairs roughing leaves stay small.
    model.slabs.forEach(function (sl) {
      if (!sl.sloped) return;
      var step = Math.max(0.1, s.slopeStep || 0);
      if (!(s.slopeStep > 0)) return; // 0 = no extra finishing on slopes
      for (var zz = Math.min(sl.zHi, zmax) - step; zz > Math.max(sl.zLo, zRough) + 0.05; zz -= step) finLevels.push(zz);
    });
    finLevels.sort(function (a, b) { return b - a; });
    finLevels = finLevels.filter(function (z, i) { return !i || finLevels[i - 1] - z > 0.05; });
    var restLevels = rest ? finLevels.filter(function (z) { return z >= restFloor; }) : [];
    // The clearing tool finishes every wall it reaches; the corner tool then finishes only what it can't reach.
    // At each level only the stretches of wall that change before the next level down are cut: the lower pass
    // runs along the same line and finishes the band above it over its flute length.
    function finishWalls(tool, lv, bigger, name) {
      var fo = newOp(name, tool, 'finish');
      var regions = lv.map(function (z) { return roomy(centresAt(z, tool.radius, 0).region, tool.radius, 0.005); });
      var zp = zmax;
      lv.forEach(function (z, i) {
        var c = centresAt(z, tool.radius, 0), region = regions[i];
        var approach = Region.offset(region, -(s.leave + 0.5));
        var inside = Region.offset(region, 0.01);
        var nearPart = Region.offset(c.part, tool.radius + 0.1);
        var covered = [], bigCovers = [];
        if (i + 1 < lv.length && z - lv[i + 1] < tool.fluteLength * 0.9) {
          covered = Region.diff(Region.offset(regions[i + 1], 0.015), Region.offset(regions[i + 1], -0.015));
        }
        if (bigger) {
          // Where the bigger tool's cutting circle already covers this one's, it has finished the wall.
          var big = roomy(centresAt(z, bigger.radius, 0).region, bigger.radius, 0.005);
          bigCovers = Region.offset(big, bigger.radius - tool.radius + 0.015);
          covered = Region.union(covered, bigCovers);
        }
        var roughed = null; // tool centres roughing came within the allowance of, at this level
        rings(region, sr, tool.radius - 0.01).filter(function (loop) { // walls only, not the moat's outer edge
          return [0, 1, 2].some(function (k) { var q = loop[Math.floor(k * (loop.length - 1) / 3)]; return Region.contains(nearPart, q.x, q.y); });
        }).forEach(function (loop) {
          // Round the outside, the last millimetre is for Cut free: no pass there, and the pass above it is not skipped.
          var outer = !Region.contains(footprint, loop[0].x, loop[0].y);
          if (outer && last(z)) return;
          stretches(loop, outer && i + 1 < lv.length && last(lv[i + 1]) ? bigCovers : covered, 0.5).forEach(function (run) {
            var entry = leadPoint(run[0]), exit = leadPoint(run[run.length - 1]);
            var pt = entry || run[0];
            fo.path.goSafe(pt.x, pt.y);
            fo.path.rapid(pt.x, pt.y, (entry ? z : zp) + 0.5);
            if (!entry && !wasRoughed(run[0])) {
              // A groove too narrow to rough with the allowance but wide enough to finish: ramp in, don't plunge.
              rampAlong(fo.path, run, zp + 0.5, z, fo.op.cutting, s.rampAngle);
            }
            fo.path.feed(pt.x, pt.y, z, fo.op.cutting.plunge);
            run.forEach(function (q) { fo.path.feed(q.x, q.y, z, fo.op.cutting.feed); });
            if (exit) fo.path.feed(exit.x, exit.y, z, fo.op.cutting.feed);
          });
        });
        function leadPoint(q) {
          if (!approach.length) return null;
          var p = nearestOnRegion(approach, q);
          return p && dist(p, q) < tool.diameter * 2 && segmentInside(inside, q, p) ? p : null;
        }
        function wasRoughed(q) {
          if (!roughed) {
            roughed = cutRegion(z, rough, s.leave);
            if (rest && z >= restFloor - EPS) roughed = Region.union(roughed, cutRegion(z, rest, s.leave));
            roughed = Region.offset(roughed, s.leave + 0.05);
          }
          return Region.contains(roughed, q.x, q.y);
        }
        zp = z;
      });
      fo.path.retract();
      if (!fo.op.moves.length) ops.splice(ops.indexOf(fo.op), 1);
      return fo.op;
    }
    if (!off.finish) {
      var wallOp = finishWalls(rough, finLevels, null, 'Finish walls');
      // Right after clearing, with the same tool: one tool change fewer.
      var restOp = rest ? ops.filter(function (o) { return o.key === 'rest'; })[0] : null;
      if (restOp && ops.indexOf(wallOp) >= 0) { ops.splice(ops.indexOf(wallOp), 1); ops.splice(ops.indexOf(restOp), 0, wallOp); }
      if (rest && restLevels.length) finishWalls(rest, restLevels, rough, 'Finish corners');
    }

    // 6. Spot + peck drilling
    if (drilled.length) {
      var spot = tools.filter(function (t) { return t.kind === 'spot'; }).sort(function (a, b) { return b.diameter - a.diameter; })[0];
      if (spot && !off.spot) {
        var so = newOp('Spot drill', spot, 'spot');
        nearestOrder(drilled.map(function (d) { return d.hole; })).forEach(function (h) {
          // A V-bit's library diameter is often its tip (e.g. 0.1 mm); its cone is about a 1/4" shank wide.
          var d = Math.min(h.diameter, spot.diameter >= 1 ? spot.diameter * 0.9 : 6), top = topOf(h);
          // A mark is all the drill needs: at most 3 mm deep, whatever the angle of the bit.
          var deep = Math.min(3, (d / 2) / Math.tan(spot.pointAngle / 2 * Math.PI / 180), spot.fluteLength);
          var bottom = Math.max(top - deep, tipLimit(h, spot, pointFloor));
          if (bottom > top - 0.1) return;
          so.path.goSafe(h.x, h.y);
          so.path.rapid(h.x, h.y, top + 2);
          so.path.feed(h.x, h.y, bottom, so.op.cutting.plunge);
          so.path.rapid(h.x, h.y, top + 2);
        });
        so.path.retract();
        so.op.cutting.feed = so.op.cutting.plunge; // it only goes down
        if (!so.op.moves.length) ops.splice(ops.indexOf(so.op), 1);
      }
      var byTool = {};
      drilled.forEach(function (d) { (byTool[d.tool.number] = byTool[d.tool.number] || { tool: d.tool, holes: [] }).holes.push(Object.assign({ bottom: d.bottom, top: topOf(d.hole) }, { x: d.hole.x, y: d.hole.y })); });
      Object.keys(byTool).map(function (k) { return byTool[k]; })
        .sort(function (a, b) { return a.tool.diameter - b.tool.diameter; })
        .forEach(function (g) {
          var dop = newOp('Drill ' + g.holes.length + ' × Ø' + g.tool.diameter, g.tool, 'drill'), drill = g.tool;
          nearestOrder(g.holes).forEach(function (h) {
            var rPlane = h.top + 2, bottom = h.bottom;
            var peck = h.top - bottom > 3 * drill.diameter ? drill.diameter : h.top - bottom + 2;
            dop.path.goSafe(h.x, h.y);
            dop.path.rapid(h.x, h.y, rPlane);
            var z = h.top;
            while (z > bottom + 1e-6) {
              z = Math.max(bottom, z - peck);
              dop.path.feed(h.x, h.y, z, dop.op.cutting.plunge);
              dop.path.rapid(h.x, h.y, rPlane);
              if (z > bottom + 1e-6) dop.path.rapid(h.x, h.y, z + 0.5);
            }
          });
          dop.path.retract();
        });
    }

    function listed(list, h) {
      return (list || []).some(function (k) {
        return Math.abs(k.x - h.x) < 0.05 && Math.abs(k.y - h.y) < 0.05 && Math.abs(k.diameter - h.diameter) < 0.02;
      });
    }
    var milledHoles = [], unreached = [], notMilled = [];
    model.holes.forEach(function (h) {
      if (model.filledHoles.indexOf(h) >= 0 || listed(s.doneInSetup1, h)) return;
      var where = 'Hole Ø' + h.diameter + ' at (' + h.x.toFixed(1) + ', ' + h.y.toFixed(1) + ')';
      if (!h.openTop) {
        if (listed(s.otherSide, h)) return; // machined (or reported) in setup 1
        warnings.push(where + (s.setup === 1 ? ' opens from the other side: it is machined in setup 2.'
          : s.setup === 2 ? ' is covered from both sides: NOT machined.'
          : ' is covered from above (it opens from below): use Two setups to machine it from the other side.'));
        return;
      }
      var fitsIn = function (t) { return t.diameter * (1 + 2 * s.room) <= h.diameter + 1e-6; };
      var mill = rest && fitsIn(rest) && h.zBottom >= restFloor - EPS ? rest : fitsIn(rough) ? rough : null;
      var instead = avoided.filter(function (a) { return a.hole === h; })[0];
      if (!mill && instead) { notMilled.push(h); return; }
      if (!mill) {
        if (vbits.length && !off.spot) { unreached.push({ hole: h, where: where }); return; } // countersunk / marked below
        var fits = mills.filter(fitsIn);
        var depth = zmax - h.zBottom;
        warnings.push(where + ': no Ø' + h.diameter + ' drill is loaded, and ' + (fits.length
          ? 'the end mills small enough for it (' + fits.map(function (t) { return 'T' + t.number; }).join(', ') +
            ') are too short for its ' + depth.toFixed(1) + ' mm depth'
          : 'every end mill is too big for it') + ': NOT machined.');
      } else if (h.zBottom < zLimit - EPS && skinLimited) {
        milledHoles.push(h); // stops at the bottom skin, as warned above
        if (instead) warnings.push(where + ' is milled by ' + mill.label + ' and stops at the bottom skin like the rest: a drill would go ' + num(up1(instead.past)) + ' mm into the table to finish it.');
      } else if (h.zBottom < zLimit - EPS) {
        warnings.push(where + ' is ' + (zmax - h.zBottom).toFixed(1) + ' mm deep from this side but milling reaches ' +
          (zmax - zLimit).toFixed(1) + ' mm: ' + mill.label + ' leaves its last ' + (zLimit - h.zBottom).toFixed(1) +
          ' mm uncut. A longer end mill would finish it.');
      } else {
        milledHoles.push(h);
        warnings.push(where + (!instead ? ' has no matching drill: milled by ' + mill.label + '.'
          : h.through ? ' is milled by ' + mill.label + ': a drill would go ' + num(up1(instead.past)) + ' mm into the table to finish it (Drill past the bottom allows that).'
          : ' has a flat bottom: milled by ' + mill.label + ', because a drill would leave a cone.'));
      }
    });
    // The end mills chosen for the job don't get into these after all: drill them, as far as the point may go.
    if (notMilled.length) return plan(model, tools, machine, Object.assign({}, settings, { forceDrill: (s.forceDrill || []).concat(notMilled) }));

    // Holes no drill or end mill fits: a V-bit cuts the countersink (a 90° V-bit is a countersink cutter) and marks
    // the centre, so the hole only needs drilling by hand. The cone is kept inside the countersink and the hole.
    if (unreached.length) {
      var co = newOp('Countersink and mark holes', vbits[0], 'spot'), cs = [];
      nearestOrder(unreached.map(function (u) { return u.hole; })).forEach(function (h) {
        var where = unreached.filter(function (u) { return u.hole === h; })[0].where, rh = h.diameter / 2;
        // The face the hole opens on, and how wide it opens there (and 0.5 mm lower: the countersink angle).
        var surf = Math.min.apply(null, model.floors.concat([zmax]).filter(function (f) { return f > h.zTop - EPS; }));
        function opening(z) {
          var open = Region.diff(cutArea(z), model.materialAbove(z)), r = rh;
          while (r < rh * 4 && Region.area(Region.diff(Region.circle(h.x, h.y, r + 0.05), open)) < 0.02) r += 0.05;
          return r;
        }
        var r1 = opening(surf - 0.05), r2 = opening(surf - 0.55);
        var sunk = r1 > rh + 0.2, hc = sunk ? Math.atan2(Math.max(0.001, r1 - r2), 0.5) : Math.PI / 2;
        // The narrowest V-bit at least as wide as the countersink never cuts its wall; else the widest one, less deep.
        var fit = vbits.filter(function (t) { return t.pointAngle / 2 * Math.PI / 180 >= hc - 0.02; }).sort(function (a, b) { return a.pointAngle - b.pointAngle; })[0] ||
          vbits.slice().sort(function (a, b) { return b.pointAngle - a.pointAngle; })[0];
        var hb = fit.pointAngle / 2 * Math.PI / 180, tb = Math.tan(hb);
        var depth = sunk ? Math.min(r1 / tb, (r1 - rh) / Math.tan(hc) + rh / tb) : Math.min(rh * 0.8, 1.5) / tb;
        depth = Math.min(depth, fit.fluteLength - (surf >= zmax - EPS ? zStart - zmax : 0), surf - Math.max(zLimit, h.zBottom - 0.5));
        cs.push({ h: h, tool: fit, bottom: Math.max(surf - depth, tipLimit(h, fit, pointFloor)), top: surf, where: where, sunk: sunk });
      });
      // One tool per operation: the bit the most holes need.
      var count = {};
      cs.forEach(function (c) { count[c.tool.number] = (count[c.tool.number] || 0) + 1; });
      var best = cs.slice().sort(function (a, b) { return count[b.tool.number] - count[a.tool.number]; })[0].tool;
      co.op.tool = best; co.op.cutting = cuttingData(best, machine);
      co.op.cutting.feed = co.op.cutting.plunge = Math.max(1, Math.round(co.op.cutting.plunge * 0.5));
      cs.forEach(function (c) {
        if (c.tool !== best) {
          var tb2 = Math.tan(best.pointAngle / 2 * Math.PI / 180), tc = Math.tan(c.tool.pointAngle / 2 * Math.PI / 180);
          c.bottom = c.top - (c.top - c.bottom) * Math.min(1, tc / tb2); // a sharper bit than planned: go less deep
          c.bottom = Math.max(c.bottom, tipLimit(c.h, best, pointFloor));
        }
        co.path.goSafe(c.h.x, c.h.y);
        var over = (c.top >= zmax - EPS ? zStart : c.top) + 1;
        co.path.rapid(c.h.x, c.h.y, over);
        co.path.feed(c.h.x, c.h.y, c.bottom, co.op.cutting.feed);
        co.path.rapid(c.h.x, c.h.y, over);
        warnings.push(c.where + ': no tool fits it, so ' + best.label + (c.sunk ? ' cuts the countersink and marks the centre' : ' marks the centre') +
          '. Drill it Ø' + c.h.diameter + ' by hand afterwards.');
      });
      co.path.retract();
      // Before the cut around: once the part is cut free it must not be worked on any more. After the pockets,
      // though: a hole can open on a pocket floor, which must be cleared before the V-bit goes down to it.
      var cutFree = ops.filter(function (o) { return o.key === 'profile'; })[0];
      if (cutFree) { ops.splice(ops.indexOf(co.op), 1); ops.splice(ops.indexOf(cutFree), 0, co.op); }
    }

    // 7. Cut free: the last millimetre round the outside, after everything else, along the finished outline.
    if (zHold !== null && lowOuter <= zHold + EPS) {
      var fr = newOp('Cut free', rough, 'free');
      zPrev = zHold;
      levelsBetween(zHold, [], zRough, rough.maxDoc).forEach(function (z) {
        var ring = split2(cutRegion(z, rough, leaveLast)).outer;
        if (!ring.length) return;
        clearRegion(fr.path, ring, z, zPrev, rough, fr.op.cutting, sr, s);
        zPrev = lowOuter = z;
      });
      if (fr.op.moves.length) fr.path.retract(); else ops.splice(ops.indexOf(fr.op), 1);
    }
    // The one thing a job must do: cut the part out, all the way down.
    var zOut = two ? Math.max(zMoat, zLimit) : zmin + s.skin;
    if (outside && lowOuter > zOut + 0.05) {
      problems.push(lowOuter === Infinity ? 'The part is not cut out: no end mill fits round the outside. Use a smaller end mill or a wider stock margin.'
        : 'The part is not cut out: the cut round the outside stops ' + num(lowOuter - zOut) + ' mm too high, because ' + rough.label + ' has only ' +
          num(rough.fluteLength) + ' mm of flute. Choose a longer end mill for clearing.');
    }

    // Holding tabs: when the cut around goes through, short bridges keep the part in the stock. Every end mill pass
    // outside the part outline lifts over them, ramping 45° up and down.
    var tabs = [], tabTop = zmin + Math.min(s.tabHeight, partH / 2);
    if (around && !two && s.tabs && zLimit <= zmin + EPS) { // only when the cut around goes through
      footprint.forEach(function (outline) {
        var loop = closed(outline), len = loopLength(loop);
        if (Region.area([outline]) <= 0 || len < 10) return;
        var n = len < 80 ? 2 : Math.min(10, Math.max(3, Math.round(len / 100)));
        // A tab only holds where there is stock on the other side of the slot: at least 2 mm of it.
        var spots = [], run = 0;
        for (var i = 1; i < loop.length; i++) {
          var u = loop[i - 1], v = loop[i], sl = dist(u, v);
          for (var at = Math.ceil(run) - run; sl > 1e-6 && at < sl; at += 1) {
            var x = u.x + (v.x - u.x) * at / sl, y = u.y + (v.y - u.y) * at / sl, ox = x + (v.y - u.y) / sl * (moat + 1.95), oy = y - (v.x - u.x) / sl * (moat + 1.95);
            if (ox >= sr[0] && ox <= sr[2] && oy >= sr[1] && oy <= sr[3] && !Region.contains(clearArea, ox, oy)) spots.push({ x: x, y: y, at: run + at });
          }
          run += sl;
        }
        var apart = s.tabWidth + rough.diameter + 2, mine = [];
        for (var k = 0; k < n; k++) {
          var target = (k + 0.5) * len / n, best = null;
          spots.forEach(function (p) {
            var off2 = Math.abs(p.at - target);
            if (mine.every(function (q) { return dist(p, q) >= apart; }) && (!best || off2 < best.off)) best = { off: off2, spot: p };
          });
          if (best) mine.push(best.spot);
        }
        mine.forEach(function (p) { tabs.push({ x: p.x, y: p.y }); });
      });
      if (tabs.length < 2) {
        warnings.push((tabs.length ? 'Only one holding tab fits' : 'No holding tabs') + ': with a stock margin of ' + num(stockXY) + ' mm and a ' + moat + ' mm slot there is not enough stock left for tabs to hold on to. ' +
          'The part comes free at the end: hold it down, or use a margin of at least ' + (moat + 2) + ' mm.');
      }
      ops.forEach(function (op) {
        if (op.tool.kind !== 'flat') return;
        var R = s.tabWidth / 2 + op.tool.radius, reach = R + tabTop - zLimit;
        function lift(x, y, z) {
          if (z >= tabTop) return z;
          var out = z;
          tabs.forEach(function (tb) {
            var d = Math.hypot(x - tb.x, y - tb.y) - R;
            if (d < tabTop - z && !Region.contains(footprint, x, y)) out = Math.max(out, tabTop - Math.max(0, d));
          });
          return out;
        }
        function near(a, b) { return tabs.some(function (tb) { return ptSeg(tb, a, b) < reach; }); }
        var moves = [], prev = null;
        op.moves.forEach(function (m) {
          if (prev && !m.r && Math.min(prev.z, m.z) < tabTop && near(prev, m)) {
            var n = Math.max(1, Math.ceil(dist(prev, m) / 0.5));
            for (var k = 1; k <= n; k++) {
              var x = prev.x + (m.x - prev.x) * k / n, y = prev.y + (m.y - prev.y) * k / n, z = prev.z + (m.z - prev.z) * k / n;
              moves.push({ r: 0, x: x, y: y, z: lift(x, y, z), f: m.f });
            }
          } else {
            moves.push(m.z < tabTop ? Object.assign({}, m, { z: lift(m.x, m.y, m.z) }) : m);
          }
          prev = m;
        });
        op.moves = moves;
      });
      if (tabs.length) warnings.push(tabs.length + ' holding tab' + (tabs.length > 1 ? 's' : '') + ' (' + s.tabWidth + ' mm wide, ' +
        (tabTop - zmin).toFixed(1) + ' mm high) keep the part in the stock: cut them and sand the stubs after the job.');
    }

    var at = ORIGINS[s.origin] || ORIGINS['front-left'];
    var origin = { x: sr[0] + (sr[2] - sr[0]) * at[0], y: sr[1] + (sr[3] - sr[1]) * at[1], z: s.zZero === 'bed' ? stockZ0 : stockTop };
    return {
      ops: ops, warnings: warnings, problems: problems, safeZ: safe, topZ: isFinite(machine.topZ) ? Number(machine.topZ) : -5,
      zTable: two ? stockZ0 : zmin + Math.min(0, s.skin), zTableDrill: two ? stockZ0 : Math.min(zmin + Math.min(0, s.skin), zmin - s.drillPast),
      zOut: zOut, slotClear: rough.diameter - 0.2, tabReach: s.tabWidth / 2 + rough.diameter + (tabTop - zLimit) + 0.5,
      doneHoles: done.map(function (h) { return { x: h.x, y: h.y, r: h.diameter / 2 + 0.2 }; }), cutAround: around, tabs: tabs, tabTop: tabTop, origin: origin, originName: s.origin, zZero: s.zZero,
      stock: { x0: sr[0], y0: sr[1], z0: stockZ0, x1: sr[2], y1: sr[3], z1: stockTop },
      tools: { rough: rough, rest: rest }, drilled: drilled, setup: s.setup, split: split, zFloor: zLimit,
      openHoles: model.holes.filter(function (h) { return h.openTop; }),
      finishedHoles: drilled.map(function (d) { return d.hole; }).concat(milledHoles),
      notes: !two ? [] : s.setup === 1
        ? ['Setup 1 of 2: from the top, down to ' + split.toFixed(1) + ' mm below the part top. A ' + stockXY +
           ' mm margin keeps a frame of stock for the vise.']
        : ['Setup 2 of 2: part turned over about the ' + (s.flip || 'X') + ' axis, clamped on the frame.',
           'Re-zero G54 on the turned-over block: ' + originText(s.origin, s.zZero) + '.',
           'A ' + s.web + ' mm web holds the part to the frame; cut it free afterwards.']
    };
  }

  function nearestOrder(holes) {
    var left = holes.slice(), out = [], cur = { x: 0, y: 0 };
    while (left.length) {
      var bi = 0, bd = Infinity;
      left.forEach(function (h, i) { var d = dist(h, cur); if (d < bd) { bd = d; bi = i; } });
      cur = left.splice(bi, 1)[0];
      out.push(cur);
    }
    return out;
  }

  function estimateSeconds(p, machine) {
    var t = 0, prevTool = null, pos = null;
    p.ops.forEach(function (op) {
      if (op.tool !== prevTool) { t += machine.toolChangeS; prevTool = op.tool; }
      op.moves.forEach(function (m) {
        if (pos) t += Math.hypot(m.x - pos.x, m.y - pos.y, m.z - pos.z) / (m.r ? machine.rapidRate : m.f) * 60;
        pos = m;
      });
    });
    return t;
  }

  // ------------------------------------------------------------------ post (grblHAL / ncSender)

  function num(v) {
    var s = v.toFixed(3).replace(/\.?0+$/, '');
    return s === '-0' || s === '' ? '0' : s;
  }

  // grblHAL ends a comment at the first ')', so brackets inside one (a file named "part (1).step") must go.
  // grblHAL comments: no nested brackets, plain ASCII only (file names and labels may hold − × Ø and the like).
  function comment(text) {
    var t = String(text).replace(/\(/g, '[').replace(/\)/g, ']').replace(/[\u2212\u2013\u2014]/g, '-').replace(/\u00d7/g, 'x').replace(/[\u00d8\u2300]/g, 'D');
    return '(' + t.replace(/[^\x20-\x7e]/g, '?') + ')';
  }

  function post(p, name) {
    var o = p.origin, st = p.stock;
    var out = [
      comment(name + ' - AutoCAM for ncSender'),
      '(Stock ' + num(st.x1 - st.x0) + ' x ' + num(st.y1 - st.y0) + ' x ' + num(st.z1 - st.z0) + ' mm)',
      comment('G54 zero: ' + originText(p.originName, p.zZero)),
      '(MODEL-ORIGIN X' + num(o.x) + ' Y' + num(o.y) + ' Z' + num(o.z) + ')'
    ].concat((p.placement || []).map(comment)).concat((p.notes || []).map(comment)).concat([
      'G21 G90 G94 G17',
      'G54'
    ]);
    // Straight up to the top of the machine, in machine coordinates, wherever the spindle is and whatever tool is in it.
    var up = 'G53 G0 Z' + num(p.topZ === undefined ? -5 : p.topZ);
    out.push(up);
    var tool = null;
    p.ops.forEach(function (op) {
      out.push(comment(op.name + ' - ' + op.tool.label + ' S' + op.cutting.rpm + ' F' + op.cutting.feed));
      var fresh = op.tool !== tool;
      if (fresh) {
        if (tool) out.push(up);
        out.push('M5', 'M6 T' + op.tool.number, 'S' + op.cutting.rpm + ' M3', 'G4 P3', up);
        tool = op.tool;
      } else {
        out.push('S' + op.cutting.rpm);
      }
      var last = { G: null, X: null, Y: null, Z: null, F: null };
      op.moves.forEach(function (m, i) {
        if (fresh && i === 0) { // first over the place, up at the top, then down
          last.X = num(m.x - o.x); last.Y = num(m.y - o.y); last.G = 'G0';
          out.push('G0 X' + last.X + ' Y' + last.Y);
        }
        var axes = [];
        [['X', m.x - o.x], ['Y', m.y - o.y], ['Z', m.z - o.z]].forEach(function (a) {
          var t = num(a[1]);
          if (t !== last[a[0]]) { axes.push(a[0] + t); last[a[0]] = t; }
        });
        if (!axes.length) return;
        var words = [], g = m.r ? 'G0' : 'G1';
        if (g !== last.G) { words.push(g); last.G = g; }
        words = words.concat(axes);
        if (!m.r && num(m.f) !== last.F) { last.F = num(m.f); words.push('F' + last.F); }
        out.push(words.join(' '));
      });
    });
    out.push(up, 'M5', 'G0 X0 Y0', 'M30');
    return out.join('\n') + '\n';
  }

  root.AutoCAM = {
    Region: Region, readMesh: readMesh, analyze: analyze, FLIP: FLIP, autoSplit: autoSplit, UP_MATRIX: UP_MATRIX,
    matrixOf: matrixOf, mulMat: mulMat, alignToZ: alignToZ, features: features, hiddenFraction: hiddenFraction, FACE: FACE, section: section, MATERIALS: MATERIALS, kindOf: kindOf,
    ORIGINS: ORIGINS, originText: originText, defaultCutting: defaultCutting, cuttingData: cuttingData, buildTools: buildTools, plan: plan, post: post,
    estimateSeconds: estimateSeconds, DEFAULTS: DEFAULTS, slotWidth: slotWidth, sane: sane
  };
})(typeof window !== 'undefined' ? window : globalThis);
