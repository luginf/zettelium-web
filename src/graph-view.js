'use strict';
// Vue du graphe local des liens (dialogue modal) : graphe interactif sur
// <canvas> (glisser = deplacer, molette/pincement = zoom, clic/tap = ouvrir la
// note, appui long ou double-clic = recentrer) ou arbre indente. Logique pure
// dans graph.js ; port de zettelium-android/.../ui/GraphScreen.kt.
const GraphView = (() => {
  const el = id => document.getElementById(id);
  const UNIT = 120;        // px pour une unite de layout
  const NODE_R = 9;
  const LONG_PRESS_MS = 500;
  const TAP_SLOP = 6;

  let _repo = null;
  let _full = null;        // NoteGraph complet du depot
  let _center = null;
  let _depth = 2;
  let _mode = 'graph';
  let _onOpenNote = null;
  // Etat du dessin
  let _sub = null, _keys = [], _pos = null;
  let _scale = 1, _panX = 0, _panY = 0;

  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function open({ repo, centerPath, onOpenNote }) {
    _repo = repo; _center = centerPath; _onOpenNote = onOpenNote;
    _full = NoteGraph.build(Index.entries(repo.id));
    el('graph-dlg').showModal();
    render();
  }

  function close() { el('graph-dlg').close(); }

  function setMsg(key) {
    const m = el('graph-msg');
    m.hidden = !key;
    if (key) m.textContent = I18n.t(key);
  }

  function render() {
    for (const b of document.querySelectorAll('#graph-mode button')) b.classList.toggle('active', b.dataset.mode === _mode);
    for (const b of document.querySelectorAll('#graph-depth button')) b.classList.toggle('active', Number(b.dataset.depth) === _depth);
    el('graph-canvas').hidden = true;
    el('graph-tree').hidden = true;
    if (!_full.contains(_center)) { setMsg('graph.unindexed'); return; }
    _sub = _full.neighborhood(_center, _depth);
    if (_sub.nodes.size <= 1) { setMsg('graph.noLinks'); return; }
    setMsg(null);
    if (_mode === 'tree') renderTree(); else renderGraph();
  }

  function renderTree() {
    const box = el('graph-tree');
    box.hidden = false;
    box.innerHTML = '';
    for (const row of _sub.tree(_center, _depth)) {
      const n = row.node;
      const item = document.createElement('div');
      item.className = 'graph-tree-item' + (n.isGhost ? ' ghost' : '');
      item.style.paddingLeft = `${12 + row.depth * 20}px`;
      item.textContent = (row.depth > 0 ? '└ ' : '') + n.title;
      if (!n.isGhost) item.addEventListener('click', () => openNode(n.key));
      box.appendChild(item);
    }
  }

  function openNode(key) {
    const n = _full.nodes.get(key);
    if (!n || n.isGhost) return;
    close();
    _onOpenNote(key);
  }

  function recenter(key) {
    const n = _full.nodes.get(key);
    if (!n || n.isGhost || key === _center) return;
    _center = key;
    render();
  }

  // --- Graphe -----------------------------------------------------------------

  function renderGraph() {
    const canvas = el('graph-canvas');
    canvas.hidden = false;
    _keys = [_center, ...[..._sub.nodes.keys()].filter(k => k !== _center)];
    const index = new Map(_keys.map((k, i) => [k, i]));
    const edges = _sub.edges
      .map(e => [index.get(e.from), index.get(e.to)])
      .filter(([a, b]) => a !== undefined && b !== undefined);
    _pos = GraphLayout.layout(_keys.length, edges);
    fitToView();
    draw();
  }

  // Cadre l'ensemble des noeuds dans la zone visible (marge pour les etiquettes).
  function fitToView() {
    const canvas = el('graph-canvas');
    const w = canvas.clientWidth, h = canvas.clientHeight;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < _keys.length; i++) {
      minX = Math.min(minX, _pos[2 * i]); maxX = Math.max(maxX, _pos[2 * i]);
      minY = Math.min(minY, _pos[2 * i + 1]); maxY = Math.max(maxY, _pos[2 * i + 1]);
    }
    const bw = Math.max((maxX - minX) * UNIT, 1), bh = Math.max((maxY - minY) * UNIT, 1);
    _scale = Math.min(1.5, Math.max(0.3, Math.min((w - 140) / bw, (h - 100) / bh)));
    _panX = -((minX + maxX) / 2) * UNIT * _scale;
    _panY = -((minY + maxY) / 2) * UNIT * _scale;
  }

  function sizeCanvas() {
    const canvas = el('graph-canvas');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    return { dpr, w, h };
  }

  function screenPos(i, w, h) {
    return [w / 2 + _panX + _pos[2 * i] * UNIT * _scale, h / 2 + _panY + _pos[2 * i + 1] * UNIT * _scale];
  }

  function draw() {
    if (!_pos || el('graph-canvas').hidden) return;
    const canvas = el('graph-canvas');
    const { dpr, w, h } = sizeCanvas();
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const edgeColor = css('--fg-bar') || '#888';
    const fg = css('--fg') || '#ddd';
    const accent = css('--markup') || '#6aa9d4';
    const centerColor = css('--heading') || '#c8a060';
    const ghostColor = '#d46a6a';
    const index = new Map(_keys.map((k, i) => [k, i]));

    ctx.lineWidth = 1.2;
    ctx.strokeStyle = edgeColor;
    ctx.fillStyle = edgeColor;
    for (const e of _sub.edges) {
      const a = index.get(e.from), b = index.get(e.to);
      if (a === undefined || b === undefined) continue;
      const [ax, ay] = screenPos(a, w, h), [bx, by] = screenPos(b, w, h);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      // Pointe de fleche cote cible.
      const len = Math.max(Math.hypot(bx - ax, by - ay), 1);
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      const tx = bx - ux * NODE_R, ty = by - uy * NODE_R;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - ux * 9 + uy * 5, ty - uy * 9 - ux * 5);
      ctx.lineTo(tx - ux * 9 - uy * 5, ty - uy * 9 + ux * 5);
      ctx.closePath(); ctx.fill();
    }
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    _keys.forEach((k, i) => {
      const node = _sub.nodes.get(k);
      const [x, y] = screenPos(i, w, h);
      const r = i === 0 ? NODE_R * 1.5 : NODE_R;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      if (node.isGhost) {
        ctx.setLineDash([4, 4]); ctx.strokeStyle = ghostColor; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
      } else {
        ctx.fillStyle = i === 0 ? centerColor : accent; ctx.fill();
      }
      const label = node.title.length > 22 ? node.title.slice(0, 21) + '…' : node.title;
      ctx.fillStyle = fg;
      ctx.fillText(label, x, y + r + 14);
    });
  }

  function hit(px, py) {
    if (!_pos) return null;
    const canvas = el('graph-canvas');
    const w = canvas.clientWidth, h = canvas.clientHeight;
    let best = null, bestD = NODE_R * 2.2;
    _keys.forEach((k, i) => {
      const [x, y] = screenPos(i, w, h);
      const d = Math.hypot(x - px, y - py);
      if (d < bestD) { bestD = d; best = k; }
    });
    return best;
  }

  function zoomAt(factor, px, py) {
    const canvas = el('graph-canvas');
    const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
    const ns = Math.min(4, Math.max(0.3, _scale * factor));
    const f = ns / _scale;
    // Garde le point (px, py) fixe pendant le zoom.
    _panX = (px - cx) - ((px - cx) - _panX) * f;
    _panY = (py - cy) - ((py - cy) - _panY) * f;
    _scale = ns;
  }

  function wireCanvas() {
    const canvas = el('graph-canvas');
    const pointers = new Map();
    let moved = false, downAt = 0, pressTimer = null, pinchDist = 0;
    const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      moved = false; downAt = Date.now();
      clearTimeout(pressTimer);
      if (pointers.size === 1) {
        const [x, y] = local(e);
        pressTimer = setTimeout(() => {
          if (!moved && pointers.size === 1) { const k = hit(x, y); if (k) { moved = true; recenter(k); } }
        }, LONG_PRESS_MS);
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    });
    canvas.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      const cur = local(e);
      pointers.set(e.pointerId, cur);
      if (pointers.size === 1) {
        if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) > 0 && (moved || Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) > TAP_SLOP / 3)) {
          _panX += cur[0] - prev[0]; _panY += cur[1] - prev[1];
          if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) > 1) { moved = true; clearTimeout(pressTimer); }
          draw();
        }
      } else if (pointers.size === 2) {
        moved = true; clearTimeout(pressTimer);
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinchDist > 0) { zoomAt(d / pinchDist, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); draw(); }
        pinchDist = d;
      }
    });
    const end = e => {
      if (!pointers.has(e.pointerId)) return;
      const wasSingle = pointers.size === 1;
      const [x, y] = local(e);
      pointers.delete(e.pointerId);
      clearTimeout(pressTimer);
      if (wasSingle && !moved && Date.now() - downAt < LONG_PRESS_MS && e.type === 'pointerup') {
        const k = hit(x, y);
        if (k) openNode(k);
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('dblclick', e => { const [x, y] = local(e); const k = hit(x, y); if (k) recenter(k); });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const [x, y] = local(e);
      zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, x, y);
      draw();
    }, { passive: false });
    window.addEventListener('resize', () => { if (el('graph-dlg').open) draw(); });
  }

  function init() {
    el('graph-close').addEventListener('click', close);
    for (const b of document.querySelectorAll('#graph-mode button')) {
      b.addEventListener('click', () => { _mode = b.dataset.mode; render(); });
    }
    for (const b of document.querySelectorAll('#graph-depth button')) {
      b.addEventListener('click', () => { _depth = Number(b.dataset.depth); render(); });
    }
    wireCanvas();
  }

  return { init, open };
})();
