// sbck.cz: glyph fields, the lit word list, the typed diff, the retracting nav, copy-to-clipboard.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---------- glyph field: a brightness grid drawn as characters ---------- */
const GLYPH_TEXT = 'zabbix linux prometheus windows grafana docker kubernetes ssh podman kubectl systemctl azure devops pipeline git ';

function glyphField(canvas, levelAt, { flare = true, resolveMs = 1500, cell = 11 } = {}) {
  const ctx = canvas.getContext('2d');
  const colors = Array.from({ length: 8 }, (_, i) => css(`--glyph-${i}`));
  const accent = css('--color-accent');
  const font = css('--font-display');
  let cw, ch, cols, rows, grid, w, h, raf = 0, start = 0, visible = false;
  const flares = []; // {x, y, t}

  function layout() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    if (!w || !h) return false;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = w < 640 ? Math.round(cell * 0.8) : cell;
    ctx.font = `500 ${size}px ${font}`;
    cw = ctx.measureText('M').width; ch = cw * 1.85;
    cols = Math.ceil(w / cw); rows = Math.ceil(h / ch);
    grid = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) grid[r * cols + c] = levelAt((c + 0.5) / cols, (r + 0.5) / rows, c, r, cols, rows);
    return true;
  }

  function draw(now) {
    ctx.clearRect(0, 0, w, h);
    ctx.textBaseline = 'top';
    const t = now - start;
    let busy = t < resolveMs + 200;
    for (let i = flares.length - 1; i >= 0; i--) if (now - flares[i].t > 700) flares.splice(i, 1);
    if (flares.length) busy = true;
    let k = 0;
    for (let r = 0; r < rows; r++) {
      const rowT = (r / rows) * resolveMs; // rows resolve top to bottom
      if (t < rowT) { k += cols; continue; }
      const settling = t < rowT + 200;
      for (let c = 0; c < cols; c++, k++) {
        const lvl = grid[k];
        if (!lvl) continue;
        const x = c * cw, y = r * ch;
        let color = colors[lvl - 1], size = lvl < 3 ? 0.62 : 1;
        for (const f of flares) {
          const d = Math.hypot(x - f.x, y - f.y);
          if (d < 90 && now - f.t < 600 * (1 - d / 90)) { color = accent; size = 1; break; }
        }
        const chr = settling ? GLYPH_TEXT[(Math.random() * GLYPH_TEXT.length) | 0] : GLYPH_TEXT[k % GLYPH_TEXT.length];
        if (chr === ' ') continue;
        ctx.fillStyle = color;
        if (size < 1) { ctx.save(); ctx.translate(x + cw * 0.19, y + ch * 0.19); ctx.scale(size, size); ctx.fillText(chr, 0, 0); ctx.restore(); }
        else ctx.fillText(chr, x, y);
      }
    }
    raf = busy && visible ? requestAnimationFrame(draw) : 0;
  }

  const kick = () => { if (!raf && visible) raf = requestAnimationFrame(draw); };
  const render = () => { if (!layout()) return; if (reduce) { start = -1e9; draw(performance.now()); } else kick(); };

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !start) { start = performance.now(); render(); } else if (visible) kick();
  }).observe(canvas);
  new ResizeObserver(() => { if (start) { layout(); start = Math.min(start, performance.now() - resolveMs - 200); kick(); if (reduce) draw(performance.now()); } }).observe(canvas);

  if (flare && !reduce) {
    const host = canvas.parentElement;
    host.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      const b = canvas.getBoundingClientRect();
      flares.push({ x: e.clientX - b.left, y: e.clientY - b.top, t: performance.now() });
      if (flares.length > 24) flares.shift();
      kick();
    }, { passive: true });
  }
}

// cheap deterministic noise per cell
const hash = (c, r) => { let n = (c * 374761393 + r * 668265263) | 0; n = (n ^ (n >>> 13)) * 1274126177; return ((n ^ (n >>> 16)) >>> 0) / 4294967295; };

const sm = (e0, e1, v) => { const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/* ---------- hero: a glyph field driven by a small fluid simulation ----------
   One velocity and one "ink" value per character cell. A slow current wanders through it on its own,
   the pointer drags a current, a click splashes. Ink lights cells; strong ink turns them to the accent. */
function fluidField(canvas, toggle) {
  const ctx = canvas.getContext('2d');
  const font = css('--font-display');
  const palette = [...Array.from({ length: 8 }, (_, i) => css(`--glyph-${i}`)), css('--color-accent')];
  const chars = [...new Set(GLYPH_TEXT.replace(/ /g, ''))];
  const charIndex = Object.fromEntries(chars.map((c, i) => [c, i]));
  let w, h, cw, ch, W, H, dpr, atlas, base, calm, u, v, u0, v0, d, d0, p, div;
  let raf = 0, visible = false, covered = false, paused = false, last = 0, t0 = performance.now();
  const ptr = { x: 0, y: 0, has: false };

  function layout() {
    w = canvas.clientWidth; h = canvas.clientHeight;
    if (!w || !h) return false;
    dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = w < 640 ? 10 : 12;
    ctx.font = `500 ${size}px ${font}`;
    cw = ctx.measureText('M').width; ch = cw * 1.85;
    W = Math.ceil(w / cw); H = Math.ceil(h / ch);
    const n = W * H;
    [base, calm, u, v, u0, v0, d, d0, p, div] = Array.from({ length: 10 }, () => new Float32Array(n));
    const narrow = W < 80, aspect = w / h;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = (i + 0.5) / W, y = (j + 0.5) / H, k = j * W + i;
      // a bloom above the headline and a sparse dust everywhere
      const dx = (x - 0.5) * aspect, dy = y - (narrow ? 0.07 : 0.22);
      const bloom = Math.exp(-(dx * dx + dy * dy) / (narrow ? 0.014 : 0.05));
      base[k] = Math.max(bloom * 0.95, hash(i, j) < 0.16 ? 0.16 : 0);
      // keep the copy readable: everything is calmer behind the text column
      const band = sm(narrow ? 0.1 : 0.3, narrow ? 0.18 : 0.44, y) * (1 - sm(0.74, 0.84, y)) * (1 - sm(narrow ? 0.5 : 0.3, narrow ? 0.62 : 0.4, Math.abs(x - 0.5)));
      calm[k] = 1 - (narrow ? 0.92 : 0.8) * band;
    }
    // one row of pre-rendered glyphs per colour, so a frame is a few thousand drawImage calls
    const s = Math.ceil(cw * dpr), t = Math.ceil(ch * dpr);
    atlas = document.createElement('canvas'); atlas.width = s * chars.length; atlas.height = t * palette.length;
    const a = atlas.getContext('2d');
    a.font = `500 ${size * dpr}px ${font}`; a.textBaseline = 'top';
    palette.forEach((col, r) => { a.fillStyle = col; chars.forEach((c, i) => a.fillText(c, i * s, r * t + (t - size * dpr) / 2)); });
    atlas.s = s; atlas.t = t;
    return true;
  }

  const splat = (cx, cy, fx, fy, ink, R) => {
    const r = Math.ceil(R * 2);
    for (let j = Math.max(1, (cy | 0) - r); j < Math.min(H - 1, (cy | 0) + r); j++)
      for (let i = Math.max(1, (cx | 0) - r); i < Math.min(W - 1, (cx | 0) + r); i++) {
        const q = Math.exp(-(((i - cx) ** 2) + ((j - cy) * 1.85) ** 2) / (R * R)), k = j * W + i;
        u[k] += fx * q; v[k] += fy * q; d[k] = Math.min(1.6, d[k] + ink * q);
      }
  };

  const advect = (dst, src) => {
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      const k = j * W + i;
      let x = i - u0[k], y = j - v0[k];
      x = Math.min(W - 1.001, Math.max(0, x)); y = Math.min(H - 1.001, Math.max(0, y));
      const i0 = x | 0, j0 = y | 0, fx = x - i0, fy = y - j0, a = j0 * W + i0;
      dst[k] = (src[a] * (1 - fx) + src[a + 1] * fx) * (1 - fy) + (src[a + W] * (1 - fx) + src[a + W + 1] * fx) * fy;
    }
  };

  function step(t) {
    // the wandering current: two slow emitters, so the field moves with nobody touching it
    for (const [ax, ay, ph] of [[0.00021, 0.00034, 0], [0.00017, 0.00029, 2.1]]) {
      const ex = W * (0.5 + 0.42 * Math.sin(t * ax + ph)), ey = H * (0.42 + 0.36 * Math.sin(t * ay + ph * 1.7));
      const vx = 0.42 * W * ax * Math.cos(t * ax + ph) * 16, vy = 0.36 * H * ay * Math.cos(t * ay + ph * 1.7) * 16;
      splat(ex, ey, vx * 0.6, vy * 0.6, 0.035, 3.2);
    }
    // velocity: advect, damp, then make it swirl (a few pressure iterations remove divergence)
    u0.set(u); v0.set(v); advect(u, u0); advect(v, v0);
    for (let k = 0; k < u.length; k++) { u[k] *= 0.972; v[k] *= 0.972; }
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i; div[k] = -0.5 * (u[k + 1] - u[k - 1] + v[k + W] - v[k - W]); p[k] = 0; }
    for (let it = 0; it < 10; it++) for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i; p[k] = (div[k] + p[k - 1] + p[k + 1] + p[k - W] + p[k + W]) / 4; }
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const k = j * W + i; u[k] -= 0.5 * (p[k + 1] - p[k - 1]); v[k] -= 0.5 * (p[k + W] - p[k - W]); }
    // ink rides the current and fades
    u0.set(u); v0.set(v); d0.set(d); advect(d, d0);
    for (let k = 0; k < d.length; k++) d[k] *= 0.968;
  }

  function draw(t) {
    ctx.clearRect(0, 0, w, h);
    const s = atlas.s, tt = atlas.t, flick = (t / 90) | 0;
    for (let j = 0; j < H; j++) {
      const y = (j + 0.5) / H;
      for (let i = 0; i < W; i++) {
        const k = j * W + i, x = (i + 0.5) / W;
        // a slow swell along the bottom edge, and the bloom breathing
        const swellTop = 0.82 + 0.05 * Math.sin(x * 9 + t * 0.0004) + 0.025 * Math.sin(x * 23 - t * 0.0003);
        const swell = sm(swellTop - 0.04, swellTop + 0.12, y) * (0.3 + 0.15 * Math.sin(x * 13 - t * 0.0005 + y * 20));
        const breath = 0.86 + 0.14 * Math.sin(t * 0.0007 + i * 0.13 + j * 0.31);
        const ink = d[k];
        const val = (base[k] * breath + swell + ink * 0.9) * calm[k] + (hash(i, j) - 0.5) * 0.12;
        if (val < 0.12) continue;
        const hot = ink * calm[k] > 0.55;
        const row = hot ? 8 : Math.max(0, Math.min(7, Math.round(val * 7) - 1));
        const speed = Math.abs(u[k]) + Math.abs(v[k]);
        const c = GLYPH_TEXT[(k + (speed > 0.25 ? flick : 0)) % GLYPH_TEXT.length];
        if (c === ' ') continue;
        const scale = row < 2 ? 0.62 : 1;
        const ox = Math.max(-0.4, Math.min(0.4, u[k] * 0.6)) * cw, oy = Math.max(-0.4, Math.min(0.4, v[k] * 0.6)) * ch;
        const dw = cw * scale, dh = ch * scale;
        ctx.drawImage(atlas, charIndex[c] * s, row * tt, s, tt, i * cw + (cw - dw) / 2 + ox, j * ch + (ch - dh) / 2 + oy, dw, dh);
      }
    }
  }

  function frame(now) {
    raf = 0;
    const t = now - t0;
    if (now - last > 14) { step(t); last = now; } // the simulation keeps its speed on 120 Hz screens
    draw(t);
    if (visible && !covered && !paused) raf = requestAnimationFrame(frame);
  }
  const run = () => { if (!raf && visible && !covered && !paused && !reduce) raf = requestAnimationFrame(frame); };

  if (!layout()) return;
  if (reduce) { draw(0); return; } // a still field: the bloom, the dust and the swell, no current

  new IntersectionObserver(([e]) => { visible = e.isIntersecting; run(); }).observe(canvas);
  new ResizeObserver(() => { layout(); if (paused || !visible) draw(performance.now() - t0); }).observe(canvas);

  const host = canvas.parentElement;
  // the stack covers the hero completely: stop simulating what nobody can see
  host.addEventListener('stack:cover', (e) => { covered = e.detail; run(); });
  host.addEventListener('pointermove', (e) => {
    const b = canvas.getBoundingClientRect(), x = (e.clientX - b.left) / cw, y = (e.clientY - b.top) / ch;
    if (ptr.has && !paused) splat(x, y, (x - ptr.x) * 0.9, (y - ptr.y) * 0.9, 0.3, 3);
    ptr.x = x; ptr.y = y; ptr.has = true;
  }, { passive: true });
  host.addEventListener('pointerleave', () => { ptr.has = false; });
  host.addEventListener('pointerdown', (e) => {
    if (paused || e.target.closest('a, button')) return;
    const b = canvas.getBoundingClientRect(), cx = (e.clientX - b.left) / cw, cy = (e.clientY - b.top) / ch;
    for (let a = 0; a < 12; a++) { const ang = (a / 12) * Math.PI * 2; splat(cx + Math.cos(ang) * 2, cy + Math.sin(ang), Math.cos(ang) * 2.2, Math.sin(ang) * 1.2, 0.5, 2.6); }
  });

  if (toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      paused = !paused;
      toggle.setAttribute('aria-pressed', String(paused));
      toggle.setAttribute('aria-label', paused ? 'Spustit animaci' : 'Zastavit animaci');
      run();
    });
  }
}

async function boot() {
  try { await document.fonts.ready; } catch {}
  const hero = document.querySelector('[data-glyph="field"]');
  if (hero) fluidField(hero, document.querySelector('[data-field-toggle]'));

  const markCanvas = document.querySelector('[data-glyph="mark"]');
  if (markCanvas) {
    const mark = markCanvas.parentElement;
    const text = mark.querySelector('.mark__text').textContent;
    // sample the wordmark's own letterforms into the grid
    let mask = null, mw = 0, mh = 0;
    const sample = (cols, rows) => {
      if (mask && mw === cols && mh === rows) return;
      const S = 4, off = document.createElement('canvas'); off.width = cols * S; off.height = rows * S;
      const o = off.getContext('2d');
      o.font = `700 ${rows * S * 1.02}px ${css('--font-display')}`;
      o.textBaseline = 'alphabetic';
      const tw = o.measureText(text).width;
      o.setTransform((cols * S) / tw, 0, 0, 1, 0, 0); // stretch to the full width of the grid
      o.fillStyle = '#fff';
      o.fillText(text, 0, rows * S * 0.84);
      const big = o.getImageData(0, 0, cols * S, rows * S).data;
      mask = new Float32Array(cols * rows);
      for (let y = 0; y < rows * S; y++) for (let x = 0; x < cols * S; x++) mask[((y / S) | 0) * cols + ((x / S) | 0)] += big[(y * cols * S + x) * 4 + 3] / 255 / (S * S);
      mw = cols; mh = rows;
    };
    glyphField(markCanvas, (x, y, c, r, cols, rows) => {
      sample(cols, rows);
      const a = mask[r * cols + c];
      if (a < 0.4) return hash(c, r) < 0.015 ? 1 : 0;
      return Math.max(4, Math.min(7, Math.round(8 - y * 3 + (hash(c, r) - 0.5))));
    }, { resolveMs: 1100, cell: 7 });
    mark.classList.add('is-drawn');
  }
}
boot();

/* ---------- the tools list lights word by word with the scroll ---------- */
const words = document.querySelectorAll('[data-words] span');
if (words.length) {
  const host = document.querySelector('[data-words]');
  if (reduce) words.forEach((w) => w.classList.add('is-lit'));
  else {
    let ticking = false;
    const update = () => {
      ticking = false;
      const b = host.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, (innerHeight * 0.85 - b.top) / (b.height + innerHeight * 0.35)));
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.classList.toggle('is-lit', i < lit));
    };
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }
}

/* ---------- the diff types itself once, line by line ---------- */
document.querySelectorAll('[data-diff]').forEach((d) => {
  d.querySelectorAll('li').forEach((li, i) => li.style.setProperty('--n', i));
  const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { d.classList.add('is-typed'); io.disconnect(); } }, { rootMargin: '0px 0px -20% 0px' });
  io.observe(d);
});

/* ---------- nav retracts on scroll down, returns on scroll up ---------- */
const nav = document.querySelector('[data-nav]');
if (nav) {
  let last = scrollY, ticking = false;
  addEventListener('scroll', () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      const y = scrollY;
      nav.classList.toggle('is-hidden', y > last && y > 200 && !nav.contains(document.activeElement));
      last = y; ticking = false;
    });
  }, { passive: true });
  nav.addEventListener('focusin', () => nav.classList.remove('is-hidden'));
}

/* ---------- copy the address ---------- */
document.querySelectorAll('[data-copy]').forEach((box) => {
  const btn = box.querySelector('[data-copy-btn]'), status = box.querySelector('[data-copy-status]');
  let timer;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(box.querySelector('[data-copy-text]').textContent.trim());
      box.classList.add('is-copied'); status.textContent = 'Adresa zkopírována.';
      clearTimeout(timer); timer = setTimeout(() => { box.classList.remove('is-copied'); status.textContent = ''; }, 1400);
    } catch { status.textContent = 'Kopírování se nepovedlo. Adresu označte a zkopírujte ručně.'; }
  });
});

/* ---------- stacked sections: each one pins, the next slides over it like a tab ----------
   Every section in <main> is sticky. Its sticky top is set so a section taller than the screen
   first scrolls to its own end and only then pins. While the next one covers it, the pinned one
   shrinks back a little and darkens, scrubbed by the scroll. */
const stack = [...document.querySelectorAll('main > section')];
if (stack.length && !reduce) {
  document.documentElement.classList.add('is-stacked');
  const layers = stack.map((el, i) => {
    const veil = document.createElement('div');
    veil.className = 'veil'; veil.setAttribute('aria-hidden', 'true');
    el.appendChild(veil);
    return { el, veil, next: stack[i + 1] || null };
  });
  const pin = () => layers.forEach(({ el }) => el.style.setProperty('--stick', Math.min(0, innerHeight - el.offsetHeight) + 'px'));
  let ticking = false;
  const update = () => {
    ticking = false;
    const vh = innerHeight;
    for (const { el, veil, next } of layers) {
      if (!next) continue;
      const p = Math.min(1, Math.max(0, 1 - next.getBoundingClientRect().top / vh));
      el.style.transform = p ? `scale(${(1 - p * 0.06).toFixed(4)})` : '';
      veil.style.opacity = (p * 0.6).toFixed(3);
      const isCovered = p >= 1;
      if (isCovered !== el._covered) { el._covered = isCovered; el.dispatchEvent(new CustomEvent('stack:cover', { detail: isCovered })); }
    }
  };
  const ro = new ResizeObserver(() => { pin(); update(); });
  stack.forEach((el) => ro.observe(el));
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  pin(); update();
}

/* ---------- smooth scrolling (Lenis, as on the reference site); native scrolling under reduced motion ---------- */
if (!reduce && window.Lenis) {
  const lenis = new Lenis({ lerp: 0.1, wheelMultiplier: 1 });
  // in-page links glide there and stop under the tabs already stacked above the target
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target) return;
    e.preventDefault();
    // the hero is sticky, so its box never reports where it really starts: the top of the page is 0
    if (target.id === 'top') lenis.scrollTo(0);
    else lenis.scrollTo(target); // a zero-height marker before the section: sticky sections report their pinned box, the marker its real place
    // keep keyboard focus where the reader went, as a native jump would
    const focusAt = target.id === 'top' ? target : target.nextElementSibling || target;
    if (!focusAt.hasAttribute('tabindex')) focusAt.setAttribute('tabindex', '-1');
    focusAt.focus({ preventScroll: true });
    history.replaceState(null, '', a.getAttribute('href'));
  });
  const tick = (t) => { lenis.raf(t); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}
