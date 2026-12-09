// Visual effects of the start screen. No libraries: plain canvas + SVG clip-path.
//
//   AshEffect  - drifting ash and a few sparks on the start screen.
//   BurnEffect - the screen burns away from the button outwards.
//
// How the burn works: the screen is split into a coarse grid. Every cell gets a
// "burn time" = distance from the button + noise, so the front is ragged. Each
// frame the grid is turned into
//   1) a clip-path for the splash element (an SVG path of the cells that have
//      not burnt yet - geometry only, nothing to decode, so it behaves the same
//      on every phone), and
//   2) a glowing edge (ember / scorch / smoke) drawn on a canvas above the splash.
// The glow is opaque right where the clip edge runs, so the stepped edge of the
// clip is never seen. The grid is small (~240 cells wide), so a frame is cheap.

const TAU = Math.PI * 2;

function rand(min, max) {
    return min + Math.random() * (max - min);
}

function smooth(t) {
    return t * t * (3 - 2 * t);
}

// Deterministic value noise on a lattice, bilinear with smoothstep
function makeNoise(seed = 1) {
    const size = 256;
    const table = new Float32Array(size * size);
    let state = seed >>> 0 || 1;
    for (let i = 0; i < table.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        table[i] = state / 4294967296;
    }
    const at = (x, y) => table[((y & 255) << 8) | (x & 255)];
    return (x, y) => {
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const fx = smooth(x - x0);
        const fy = smooth(y - y0);
        const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
        const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
        return top + (bottom - top) * fy;
    };
}

export function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

// ---------------------------------------------------------------------------
// Falling ash
// ---------------------------------------------------------------------------

export class AshEffect {
    // `host` is the element the canvas is placed into (the splash itself, so the
    // ash burns together with it)
    constructor(host) {
        this.host = host;
        this.canvas = null;
        this.ctx = null;
        this.flakes = [];
        this.width = 0;
        this.height = 0;
        this.dpr = 1;
        this.frame = 0;
        this.last = 0;
        this.running = false;
        this.tick = this.tick.bind(this);
        this.onResize = this.onResize.bind(this);
    }

    start() {
        if (this.running) return;
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'splash-ash';
        this.canvas.setAttribute('aria-hidden', 'true');
        this.host.insertBefore(this.canvas, this.host.firstChild);
        this.ctx = this.canvas.getContext('2d');
        if (!this.ctx) return;

        this.running = true;
        this.resize();
        window.addEventListener('resize', this.onResize);
        this.last = performance.now();
        this.frame = requestAnimationFrame(this.tick);
    }

    stop() {
        this.running = false;
        cancelAnimationFrame(this.frame);
        window.removeEventListener('resize', this.onResize);
    }

    destroy() {
        this.stop();
        if (this.canvas) this.canvas.remove();
        this.canvas = null;
        this.flakes = [];
    }

    onResize() {
        this.resize();
    }

    resize() {
        this.dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.canvas.width = Math.round(this.width * this.dpr);
        this.canvas.height = Math.round(this.height * this.dpr);

        // Amount of ash follows the screen area (fewer on phones)
        const target = Math.max(40, Math.min(150, Math.round(this.width * this.height / 9000)));
        while (this.flakes.length < target) this.flakes.push(this.makeFlake(true));
        this.flakes.length = target;
    }

    makeFlake(anywhere) {
        const depth = Math.random();              // 0 = far, 1 = near
        return {
            x: rand(-40, this.width + 40),
            y: anywhere ? rand(-20, this.height) : rand(-40, -5),
            depth,
            size: 0.8 + depth * 2.6,
            speed: 18 + depth * 46,
            sway: rand(10, 36),
            swaySpeed: rand(0.4, 1.2),
            phase: rand(0, TAU),
            angle: rand(0, TAU),
            spin: rand(-1.5, 1.5),
            stretch: rand(0.45, 1),
            alpha: 0.18 + depth * 0.5,
            ember: Math.random() < 0.08,          // a few glowing sparks among the ash
            tone: Math.round(rand(120, 200))
        };
    }

    tick(now) {
        if (!this.running) return;
        const dt = Math.min((now - this.last) / 1000, 0.05);
        this.last = now;
        const t = now / 1000;
        const ctx = this.ctx;

        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, this.width, this.height);

        for (let i = 0; i < this.flakes.length; i++) {
            const f = this.flakes[i];
            f.y += f.speed * dt;
            f.x += (Math.sin(t * f.swaySpeed + f.phase) * f.sway + 8 + f.depth * 14) * dt;
            f.angle += f.spin * dt;

            if (f.y > this.height + 20 || f.x > this.width + 60) {
                this.flakes[i] = this.makeFlake(false);
                continue;
            }

            // Fade in at the top and out at the bottom
            const edge = Math.min(1, f.y / 60, (this.height - f.y) / 80);
            const alpha = f.alpha * Math.max(0, edge);

            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.angle);
            if (f.ember) {
                const flicker = 0.65 + 0.35 * Math.sin(t * 6 + f.phase);
                ctx.fillStyle = `rgba(255, ${Math.round(140 + 60 * flicker)}, 60, ${alpha * flicker * 1.4})`;
                ctx.shadowColor = 'rgba(255, 120, 30, 0.9)';
                ctx.shadowBlur = 6 + f.size * 2;
            } else {
                ctx.fillStyle = `rgba(${f.tone}, ${f.tone}, ${f.tone}, ${alpha})`;
            }
            ctx.beginPath();
            ctx.ellipse(0, 0, f.size, f.size * f.stretch, 0, 0, TAU);
            ctx.fill();
            ctx.restore();
        }

        this.frame = requestAnimationFrame(this.tick);
    }
}

// ---------------------------------------------------------------------------
// Burning away
// ---------------------------------------------------------------------------

const GRID_COLUMNS = 240;     // resolution of the fire (glow); the clip uses every 2nd cell
const EDGE_WIDTH = 0.085;     // width of the glowing band, in units of progress
const SCORCH_WIDTH = 0.05;    // darkening just in front of the fire
const MAX_SPARKS = 160;

export class BurnEffect {
    // element: the splash to burn. origin: {x, y} in px (the button centre).
    constructor(element, origin, onDone) {
        this.element = element;
        this.onDone = onDone;
        this.sparks = [];
        this.frame = 0;
        this.cancelled = false;
        this.startTime = 0;
        this.duration = 2600;
        this.noise = makeNoise(Math.floor(Math.random() * 1e9));

        this.width = window.innerWidth;
        this.height = window.innerHeight;
        this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        this.cols = GRID_COLUMNS;
        this.rows = Math.max(2, Math.round(GRID_COLUMNS * this.height / this.width));
        this.clipStep = 2;
        this.clipCols = Math.ceil(this.cols / this.clipStep);
        this.clipRows = Math.ceil(this.rows / this.clipStep);

        this.buildBurnTimes(origin);
        this.createCanvases();
        this.tick = this.tick.bind(this);
    }

    // Burn time of every cell, 0..1. The fire spreads from the origin, roughly
    // as a circle, but the noise makes the front ragged and uneven.
    buildBurnTimes(origin) {
        const { cols, rows } = this;
        const ox = (origin.x / this.width) * cols;
        const oy = (origin.y / this.height) * rows;
        const cellW = this.width / cols;
        const cellH = this.height / rows;
        const times = new Float32Array(cols * rows);

        let maxDist = 0;
        const dist = new Float32Array(cols * rows);
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const d = Math.hypot((x - ox) * cellW, (y - oy) * cellH);
                dist[y * cols + x] = d;
                if (d > maxDist) maxDist = d;
            }
        }

        let min = Infinity;
        let max = -Infinity;
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const i = y * cols + x;
                const nx = x / cols * 7;
                const ny = y / rows * 7 * (this.height / this.width);
                const n = this.noise(nx, ny) * 0.6 + this.noise(nx * 2.3 + 11, ny * 2.3 + 5) * 0.3
                    + this.noise(nx * 5.1 + 3, ny * 5.1 + 17) * 0.1;
                const v = (dist[i] / maxDist) * 0.78 + n * 0.32;
                times[i] = v;
                if (v < min) min = v;
                if (v > max) max = v;
            }
        }
        // Normalise to exactly 0..1 so the whole screen is burnt at the end
        const span = max - min || 1;
        for (let i = 0; i < times.length; i++) times[i] = (times[i] - min) / span;
        this.times = times;
    }

    createCanvases() {
        // Low-resolution canvas for the glow
        this.glowCanvas = document.createElement('canvas');
        this.glowCanvas.width = this.cols;
        this.glowCanvas.height = this.rows;
        this.glowCtx = this.glowCanvas.getContext('2d');
        this.glowImage = this.glowCtx.createImageData(this.cols, this.rows);

        // Full-resolution canvas above the splash: the glow scaled up + sparks
        this.fxCanvas = document.createElement('canvas');
        this.fxCanvas.className = 'splash-burn-fx';
        this.fxCanvas.setAttribute('aria-hidden', 'true');
        this.fxCanvas.width = Math.round(this.width * this.dpr);
        this.fxCanvas.height = Math.round(this.height * this.dpr);
        this.fxCtx = this.fxCanvas.getContext('2d');
        document.body.appendChild(this.fxCanvas);

        // The clip-path of the splash: an SVG path in grid units, scaled to the
        // element's box (objectBoundingBox) by the transform
        const ns = 'http://www.w3.org/2000/svg';
        this.clipSvg = document.createElementNS(ns, 'svg');
        this.clipSvg.setAttribute('width', '0');
        this.clipSvg.setAttribute('height', '0');
        this.clipSvg.setAttribute('aria-hidden', 'true');
        this.clipSvg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
        const clip = document.createElementNS(ns, 'clipPath');
        clip.setAttribute('id', 'splash-burn-clip');
        clip.setAttribute('clipPathUnits', 'objectBoundingBox');
        this.clipPath = document.createElementNS(ns, 'path');
        this.clipPath.setAttribute('transform', `scale(${1 / this.clipCols} ${1 / this.clipRows})`);
        clip.appendChild(this.clipPath);
        this.clipSvg.appendChild(clip);
        document.body.appendChild(this.clipSvg);
    }

    // Returns true when the fire has started, false if it cannot run here (the
    // caller then fades the screen out instead).
    start() {
        this.element.classList.add('splash-burning');
        this.render(0);

        // Make sure the browser really applies the clip-path (else the screen
        // would stay whole under the fire)
        const applied = getComputedStyle(this.element).clipPath;
        if (!applied || applied === 'none') {
            this.cancel();
            return false;
        }

        this.startTime = performance.now();
        this.frame = requestAnimationFrame(this.tick);
        return true;
    }

    cancel() {
        this.cancelled = true;
        cancelAnimationFrame(this.frame);
        this.element.classList.remove('splash-burning');
        this.cleanup();
    }

    cleanup() {
        if (this.fxCanvas) this.fxCanvas.remove();
        if (this.clipSvg) this.clipSvg.remove();
        this.fxCanvas = null;
        this.clipSvg = null;
        this.element.style.clipPath = '';
        this.element.style.webkitClipPath = '';
    }

    tick(now) {
        const linear = Math.min((now - this.startTime) / this.duration, 1);
        // Slow start (the paper catches fire), then it speeds up
        const eased = linear * linear * (3 - 2 * linear) * 0.6 + linear * linear * 0.4;
        const progress = eased * (1 + EDGE_WIDTH);

        this.render(progress);
        this.moveSparks(now);

        if (linear >= 1) {
            this.cleanup();
            this.onDone();
            return;
        }
        this.frame = requestAnimationFrame(this.tick);
    }

    render(progress) {
        const { times, cols } = this;
        const glow = this.glowImage.data;

        for (let i = 0; i < times.length; i++) {
            const d = progress - times[i];       // > 0: the fire has passed here
            const p = i * 4;

            let r = 0, g = 0, b = 0, a = 0;
            if (d > 0 && d < EDGE_WIDTH) {
                const k = d / EDGE_WIDTH;            // 0 at the front, 1 at the far edge of the glow
                if (k < 0.15) {                      // white-yellow hot core
                    r = 255; g = 235 - k * 300; b = 160 - k * 700; a = 255;
                } else if (k < 0.55) {               // orange
                    const m = (k - 0.15) / 0.4;
                    r = 255 - m * 55; g = 190 - m * 120; b = 55 - m * 40; a = 255;
                } else {                             // dark red, fading into the map
                    const m = (k - 0.55) / 0.45;
                    r = 200 - m * 150; g = 70 - m * 55; b = 15 - m * 10; a = 235 * (1 - m * m);
                }
                // Embers flicker inside the band
                const flicker = 0.85 + 0.15 * this.noise(i * 0.37, progress * 40);
                r *= flicker; g *= flicker;
            } else if (d <= 0 && d > -SCORCH_WIDTH) {
                // Scorched edge in front of the fire
                const k = 1 + d / SCORCH_WIDTH;      // 0 far .. 1 at the fire
                r = 40; g = 18; b = 6; a = 210 * k * k;
            }
            glow[p] = r; glow[p + 1] = g; glow[p + 2] = b; glow[p + 3] = a;

            if (d > 0 && d < EDGE_WIDTH * 0.5 && this.sparks.length < MAX_SPARKS
                && Math.random() < 0.012) {
                this.addSpark(i % cols, Math.floor(i / cols));
            }
        }

        this.glowCtx.putImageData(this.glowImage, 0, 0);
        this.updateClip(progress);

        const ctx = this.fxCtx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.fxCanvas.width, this.fxCanvas.height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // The blur hides the grid steps (ignored by browsers without ctx.filter)
        ctx.filter = 'blur(3px)';
        ctx.drawImage(this.glowCanvas, 0, 0, this.fxCanvas.width, this.fxCanvas.height);
        ctx.filter = 'none';
    }

    // The splash is visible where the fire has not arrived yet: one rectangle
    // per run of unburnt cells in every row of the (coarser) clip grid.
    updateClip(progress) {
        const { times, cols, rows, clipStep: step } = this;
        let path = '';
        for (let cy = 0; cy < this.clipRows; cy++) {
            const row = Math.min(rows - 1, cy * step) * cols;
            let runStart = -1;
            for (let cx = 0; cx <= this.clipCols; cx++) {
                const visible = cx < this.clipCols
                    && progress - times[row + Math.min(cols - 1, cx * step)] <= 0;
                if (visible && runStart < 0) {
                    runStart = cx;
                } else if (!visible && runStart >= 0) {
                    path += `M${runStart} ${cy}h${cx - runStart}v1h${runStart - cx}z`;
                    runStart = -1;
                }
            }
        }
        // "M0 0" is an empty shape: everything is clipped away
        this.clipPath.setAttribute('d', path || 'M0 0');

        const style = this.element.style;
        style.clipPath = 'url(#splash-burn-clip)';
        style.webkitClipPath = 'url(#splash-burn-clip)';
    }

    addSpark(cx, cy) {
        this.sparks.push({
            x: (cx + Math.random()) / this.cols * this.width,
            y: (cy + Math.random()) / this.rows * this.height,
            vx: rand(-25, 25),
            vy: rand(-90, -30),
            life: 0,
            ttl: rand(0.6, 1.6),
            size: rand(0.8, 2.4),
            last: 0
        });
    }

    moveSparks(now) {
        const ctx = this.fxCtx;
        const scale = this.fxCanvas.width / this.width;
        const dt = 1 / 60;
        ctx.setTransform(scale, 0, 0, scale, 0, 0);

        for (let i = this.sparks.length - 1; i >= 0; i--) {
            const s = this.sparks[i];
            s.life += dt;
            if (s.life >= s.ttl) {
                this.sparks.splice(i, 1);
                continue;
            }
            s.x += (s.vx + Math.sin(now / 200 + i) * 12) * dt;
            s.y += s.vy * dt;
            const k = 1 - s.life / s.ttl;
            ctx.fillStyle = `rgba(255, ${Math.round(120 + 100 * k)}, 40, ${k})`;
            ctx.shadowColor = 'rgba(255, 130, 30, 0.9)';
            ctx.shadowBlur = 8;
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.size * (0.5 + k * 0.5), 0, TAU);
            ctx.fill();
        }
        ctx.shadowBlur = 0;
    }
}
