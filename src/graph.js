'use strict';
// Graphe local des liens `[[cible|zkId]]` - port de
// zettelium-android/.../graph/NoteGraph.kt. Logique pure (aucun DOM) : testable
// avec node (test/run.js). Un noeud = une note du depot (cle = chemin relatif),
// ou un noeud "fantome" (`ghost:<zkId>`) pour un lien casse (ID sans note).
// Les liens sont orientes, mais voisinage et arbre les traitent comme non
// orientes : on veut voir aussi les notes qui pointent vers soi.
const NoteGraph = (() => {
  const GHOST_PREFIX = 'ghost:';

  function create(nodes, edges) {
    // Voisins tries par titre (ordre stable pour l'arbre).
    const adj = new Map();
    const add = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
    for (const e of edges) { add(e.from, e.to); add(e.to, e.from); }
    const sortedNeighbors = key => [...(adj.get(key) || [])]
      .sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    const titleOf = k => (nodes.get(k) ? nodes.get(k).title.toLowerCase() : k);

    function distances(center, depth) {
      const dist = new Map();
      if (!nodes.has(center)) return dist;
      dist.set(center, 0);
      const queue = [center];
      while (queue.length) {
        const cur = queue.shift();
        const d = dist.get(cur);
        if (d >= depth) continue;
        for (const n of sortedNeighbors(cur)) {
          if (!dist.has(n)) { dist.set(n, d + 1); queue.push(n); }
        }
      }
      return dist;
    }

    return {
      nodes, edges,
      contains: key => nodes.has(key),

      // Sous-graphe des noeuds a au plus `depth` liens de `center`.
      neighborhood(center, depth) {
        const keep = new Set(distances(center, depth).keys());
        const sub = new Map([...nodes].filter(([k]) => keep.has(k)));
        return create(sub, edges.filter(e => keep.has(e.from) && keep.has(e.to)));
      },

      // Arbre couvrant en largeur, emis en ordre prefixe (parent avant enfants,
      // enfants tries par titre) : chaque note une seule fois, a sa profondeur
      // minimale, ce qui coupe les cycles. -> [{ node, depth }]
      tree(center, maxDepth) {
        const dist = distances(center, maxDepth);
        if (!dist.size) return [];
        const children = new Map();
        for (const [k, d] of dist) {
          if (d === 0) continue;
          const parent = sortedNeighbors(k).find(n => dist.get(n) === d - 1);
          if (parent === undefined) continue;
          if (!children.has(parent)) children.set(parent, []);
          children.get(parent).push(k);
        }
        const rows = [];
        const walk = (k, d) => {
          rows.push({ node: nodes.get(k), depth: d });
          (children.get(k) || []).sort((a, b) => titleOf(a).localeCompare(titleOf(b))).forEach(c => walk(c, d + 1));
        };
        walk(center, 0);
        return rows;
      },
    };
  }

  // entries : [{ path, name, title, zkId, links: [{ zkId }] }] (voir index.js)
  function build(entries) {
    const byPath = new Map(entries.map(e => [e.path, e]));
    const byZkId = new Map();
    for (const e of entries) if (e.zkId && !byZkId.has(e.zkId)) byZkId.set(e.zkId, e);
    const nodes = new Map();
    for (const e of entries) nodes.set(e.path, { key: e.path, title: e.title || e.name, fileName: e.name, isGhost: false });
    const seen = new Set();
    const edges = [];
    for (const e of entries) {
      for (const l of e.links || []) {
        const target = byZkId.has(l.zkId) ? byZkId.get(l.zkId).path : GHOST_PREFIX + l.zkId;
        if (!byPath.has(e.path)) continue;
        if (target === e.path) continue;
        if (target.startsWith(GHOST_PREFIX) && !nodes.has(target)) {
          nodes.set(target, { key: target, title: l.zkId, fileName: null, isGhost: true });
        }
        const id = e.path + '\u0000' + target;
        if (!seen.has(id)) { seen.add(id); edges.push({ from: e.path, to: target }); }
      }
    }
    return create(nodes, edges);
  }

  return { build, GHOST_PREFIX };
})();

// Placement par forces (Fruchterman-Reingold), deterministe. Le noeud 0 reste
// fixe a l'origine. Retourne [x0, y0, x1, y1, ...] en unites abstraites
// (longueur d'arete ideale = 1).
const GraphLayout = (() => {
  function mulberry32(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function layout(count, edges, iterations = 250) {
    const pos = new Float32Array(count * 2);
    if (count <= 1) return pos;
    const rnd = mulberry32(42);
    const radius = Math.sqrt(count);
    for (let i = 1; i < count; i++) {
      const a = 2 * Math.PI * i / (count - 1) + rnd() * 0.3;
      const r = radius * (0.5 + rnd() * 0.5);
      pos[2 * i] = Math.cos(a) * r;
      pos[2 * i + 1] = Math.sin(a) * r;
    }
    const disp = new Float32Array(count * 2);
    let temp = radius * 0.5;
    const cool = temp / (iterations + 1);
    for (let it = 0; it < iterations; it++) {
      disp.fill(0);
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          let dx = pos[2 * i] - pos[2 * j];
          let dy = pos[2 * i + 1] - pos[2 * j + 1];
          let d2 = dx * dx + dy * dy;
          if (d2 < 1e-4) { dx = rnd() - 0.5; dy = rnd() - 0.5; d2 = dx * dx + dy * dy + 1e-4; }
          const f = 1 / d2; // k^2 / d, projete sur le vecteur unitaire
          disp[2 * i] += dx * f; disp[2 * i + 1] += dy * f;
          disp[2 * j] -= dx * f; disp[2 * j + 1] -= dy * f;
        }
      }
      for (const [a, b] of edges) {
        const dx = pos[2 * a] - pos[2 * b];
        const dy = pos[2 * a + 1] - pos[2 * b + 1];
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1e-3);
        const f = d; // d^2 / k, projete sur le vecteur unitaire
        disp[2 * a] -= dx / d * f; disp[2 * a + 1] -= dy / d * f;
        disp[2 * b] += dx / d * f; disp[2 * b + 1] += dy / d * f;
      }
      for (let i = 1; i < count; i++) {
        const dx = disp[2 * i], dy = disp[2 * i + 1];
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1e-6);
        const step = Math.min(d, temp);
        pos[2 * i] += dx / d * step;
        pos[2 * i + 1] += dy / d * step;
      }
      temp -= cool;
    }
    return pos;
  }

  return { layout };
})();
