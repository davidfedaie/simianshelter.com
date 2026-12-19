// The monkey and the wordmark are glass vessels seen from the side, like a pitcher.
// The ink inside is a small wave simulation: the surface sloshes, runs up the walls and
// throws droplets that arc, cling to the glass and splash back in. The cursor never moves
// the vessels: it tears through the ink, piling it up ahead, opening a gap behind and
// trailing bubbles. Everything stays inside the drawn outline.
(() => {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Lengths and speeds are in screen pixels so both vessels feel like the same ink.
  const TUNING = {
    monkey: {
      kind: 0, level: 0.53, cells: 96,
      waveSpeed: 340,      // px/s
      damping: 0.3,        // 1/s
      smooth: 0.012,       // per substep, softens the shortest ripples
      tiltScale: 1.0,      // how much rocking and sway tilt the surface
      ambient: 0.02,       // slope of the gentle self-slosh
      reach: 30,           // px, how wide the cursor's drag is
      dragDepth: 24,       // px, how much ink the cursor carries along
      splash: false,       // no droplets, bubbles or torn gap: just the surface
      drop: [2.5, 7],      // px droplet radius
      bubble: [2, 6],
      cut: 20,             // px, widest gap the cursor tears open
      stirK: 8.0,
    },
    word: {
      kind: 1, level: 0.50, cells: 256,
      waveSpeed: 300, damping: 0.3, smooth: 0.02, tiltScale: 0.14, ambient: 0.012,
      reach: 22, dragDepth: 24, splash: true, drop: [1.3, 3], bubble: [1, 2.2], cut: 7, stirK: 1.5,
    },
  };
  const GRAVITY = 2200;    // px/s^2
  const BUOYANCY = 1100;   // px/s^2
  const MAX_DROPS = 20;    // must match the shader

  const VERT = `
    attribute vec2 aPos;
    void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
  `;

  const FRAG = `
    precision highp float;
    #define MAX_DROPS ${MAX_DROPS}
    uniform sampler2D uTex;
    uniform sampler2D uHeight;  // surface height per cell, 16 bits over two channels
    uniform vec2 uUvScale;      // image size / texture size (textures are padded to powers of two)
    uniform vec2 uRes;
    uniform float uAspect;      // image width / height
    uniform float uTime;
    uniform float uLevel;
    uniform vec3 uSpan;         // x0, x1, cells
    uniform float uSwirl;
    uniform float uKind;        // 0 monkey, 1 wordmark
    uniform vec2 uStirPos;
    uniform float uStir;
    uniform float uStirK;
    uniform vec4 uDrops[MAX_DROPS];  // x, y, radius (negative: a bubble), 0
    uniform vec4 uTails[MAX_DROPS];  // where the droplet was a moment ago: x, y
    uniform vec4 uCut;               // the gap the cursor tears: head x, y, tail x, y
    uniform float uCutR;
    uniform float uMerge;            // how far droplets reach to merge with the surface

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                 mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
      for (int i = 0; i < 4; i++) { v += a * noise(p); p = m * p; a *= 0.45; }
      return v;
    }
    mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
    float current(vec2 p, float t, out vec2 q) {
      q = vec2(fbm(p + vec2(0.0, t * 0.07)), fbm(p + vec2(5.2, 1.3) - vec2(t * 0.06, 0.0)));
      return fbm(p + 2.8 * q + vec2(t * 0.04, -t * 0.03));
    }
    // x: the surface (16 bits over red and green); y, z: the two back waves (blue, alpha).
    vec3 decodeH(float i) {
      vec4 c = texture2D(uHeight, vec2((clamp(i, 0.0, uSpan.z - 1.0) + 0.5) / uSpan.z, 0.5));
      return vec3((c.r * 255.0 * 256.0 + c.g * 255.0) / 65535.0 - 0.5, (c.ba - 0.5) * 0.5);
    }
    vec3 heightsAt(float x) {
      float s = (x - uSpan.x) / (uSpan.y - uSpan.x) * uSpan.z - 0.5;
      float i = floor(s);
      return mix(decodeH(i), decodeH(i + 1.0), s - i);
    }
    float seg(vec2 p, vec2 a, vec2 b) {
      vec2 pa = p - a, ba = b - a;
      float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
      return length(pa - ba * h);
    }
    float smin(float a, float b, float k) {
      float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
      return mix(b, a, h) - k * h * (1.0 - h);
    }
    float smax(float a, float b, float k) { return -smin(-a, -b, k); }

    void main() {
      vec2 uv = gl_FragCoord.xy / uRes;                    // 0..1, y up
      vec4 tex = texture2D(uTex, vec2(uv.x, 1.0 - uv.y) * uUvScale);
      float line = tex.r, vessel = tex.g, wall = tex.b;

      vec3 ink = vec3(0.04);
      vec3 paper = vec3(1.0);
      if (uKind < 0.5) {
        // Where the shoulder and neck run off the drawing, the ink thins out into
        // pen hatching instead of a grey fade, so the page stays black and white.
        float fade = smoothstep(0.05, 0.28, uv.y) * smoothstep(0.95, 0.72, uv.x);
        float hs = 0.016;
        float hp = abs(fract(((uv.x - 0.5) * uAspect * 0.7 + uv.y) / hs) - 0.5) * 2.0;
        float aaH = 1.5 / (uRes.y * hs);
        float edge = fade * (1.0 + 3.0 * aaH);
        vessel *= 1.0 - smoothstep(edge - aaH, edge + aaH, hp);
      }
      if (vessel < 0.004) {
        gl_FragColor = vec4(ink * line, line);
        return;
      }

      float t = uTime;
      vec2 p = vec2((uv.x - 0.5) * uAspect, uv.y);         // image-height units
      vec3 hs3 = heightsAt(p.x);
      float surf = uLevel + hs3.x + 0.0015 * sin(p.x * 23.0 - t * 2.3);
      // Signed distance-ish: negative inside the ink.
      float d = p.y - surf;
      for (int i = 0; i < MAX_DROPS; i++) {
        vec4 dr = uDrops[i];
        if (dr.z > 0.0) {
          d = smin(d, seg(p, dr.xy, uTails[i].xy) - dr.z, uMerge);
        } else if (dr.z < 0.0) {
          d = smax(d, -(length(p - dr.xy) + dr.z), uMerge * 0.35);
        }
      }
      if (uCutR > 0.0) {
        // The gap is widest at the cursor and closes up behind it.
        vec2 pa = p - uCut.xy, ba = uCut.zw - uCut.xy;
        float hh = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
        float rr = uCutR * mix(1.0, 0.2, hh) * (1.0 + 0.18 * sin(hh * 9.0 - uTime * 14.0));
        d = smax(d, rr - length(pa - ba * hh), uMerge * 0.6);
      }
      float px = 1.0 / uRes.y;
      float wet = 1.0 - smoothstep(-px, px, d);

      vec3 rgb;
      float a;
      if (uKind < 0.5) {
        // Ink, with faint charcoal currents turning in it; the cursor twists them.
        vec2 c = vec2(0.0, uLevel * 0.5);
        vec2 sd = p - uStirPos;
        vec2 ps = uStirPos + rot(uStir * exp(-dot(sd, sd) * uStirK)) * sd;
        vec2 lp = rot(uSwirl + 0.6 * sin(t * 0.13)) * (ps - c) * 3.0;
        vec2 q;
        float h = current(lp, t, q);
        float vein = 1.0 - smoothstep(0.0, 0.05, abs(fract(h * 4.0 + q.y) - 0.5));
        vec3 liquid = ink + 0.06 * smoothstep(0.5, 0.85, h) + 0.05 * vein * smoothstep(0.35, 0.75, q.y);

        // Under the ink the drawing's lines turn white; above it they stay black.
        // Two fainter layers of ink sit behind the surface, a little higher and lagging
        // behind it, like the far rows of waves in a painted sea.
        float s1 = uLevel + hs3.y + 0.016 + 0.004 * sin(p.x * 13.0 + t * 0.7);
        float s2 = uLevel + hs3.z + 0.032 + 0.005 * sin(p.x * 9.0 - t * 0.5 + 1.3);
        float b1 = 1.0 - smoothstep(-px, px, p.y - s1);
        float b2 = 1.0 - smoothstep(-px, px, p.y - s2);
        float back = 1.0 - (1.0 - 0.3 * b1) * (1.0 - 0.14 * b2);
        float under = wet * vessel;
        float shade = max(under, back * vessel);
        vec3 lineCol = mix(ink, paper, under);
        rgb = liquid * shade * (1.0 - line) + lineCol * line;
        a = shade * (1.0 - line) + line;
      } else {
        // Letters are hollow tubes: black rims above the waterline, solid ink below.
        float rim = 1.0 - smoothstep(0.08, 0.3, wall);
        a = vessel * mix(rim, 1.0, wet);
        rgb = ink * a;
      }
      gl_FragColor = vec4(rgb, a);
    }
  `;

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  function makeVessel(el) {
    const tune = TUNING[el.dataset.vessel];
    const [imgW, imgH] = el.dataset.size.split(' ').map(Number);
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) return null;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const U = {};
    for (const name of ['uTex', 'uHeight', 'uUvScale', 'uRes', 'uAspect', 'uTime', 'uLevel', 'uSpan', 'uSwirl',
      'uKind', 'uStirPos', 'uStir', 'uStirK', 'uDrops', 'uTails', 'uCut', 'uCutR', 'uMerge']) {
      U[name] = gl.getUniformLocation(prog, name);
    }
    gl.uniform1i(U.uTex, 0);
    gl.uniform1i(U.uHeight, 1);
    gl.uniform1f(U.uAspect, imgW / imgH);
    gl.uniform1f(U.uKind, tune.kind);
    gl.uniform1f(U.uStirK, tune.stirK);
    gl.uniform1f(U.uLevel, tune.level);

    const N = tune.cells;
    const aspect = imgW / imgH;
    const v = {
      el, canvas, gl, U, tune, ready: false, aspect, imgW, imgH,
      // Vessel motion: drift x (px), rock (rad, screen clockwise).
      x: 0, vx: 0, rock: 0, rockV: 0, phase: Math.random() * 6.28,
      // Surface: heights h at cell centres and flux u at cell faces, in image heights.
      N, x0: -aspect / 2, x1: aspect / 2, h: new Float32Array(N), hPrev: new Float32Array(N), u: new Float32Array(N + 1),
      back1: new Float32Array(N), back2: new Float32Array(N),
      hBytes: new Uint8Array(N * 4), heightTex: null,
      drops: [], dropData: new Float32Array(MAX_DROPS * 4), tailData: new Float32Array(MAX_DROPS * 4),
      swirl: 0, stir: 0, stirX: 0, stirY: -5,
      cut: { hx: 0, hy: -5, tx: 0, ty: -5, r: 0 },
      mask: null, maskW: 0,
      elH: 1, spray: 0, froth: 0,
    };

    // The surface heights live in a small texture on unit 1.
    gl.activeTexture(gl.TEXTURE1);
    v.heightTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, v.heightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    uploadHeights(v, true);

    const img = new Image();
    img.onload = () => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform2f(U.uUvScale, imgW / img.width, imgH / img.height);
      readMask(v, img);
      v.ready = true;
      resize(v);
      draw(v, 0);
      el.appendChild(canvas);
      el.classList.add('live');
    };
    img.src = el.dataset.tex;
    return v;
  }

  // Keep the fill mask and wall distance on the CPU so droplets and the cursor stay
  // inside the drawing, and so the surface spans the vessel's real width at the waterline.
  function readMask(v, img) {
    try {
      const c = document.createElement('canvas');
      c.width = v.imgW;
      c.height = v.imgH;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, v.imgW, v.imgH).data;
      const n = v.imgW * v.imgH;
      v.mask = new Uint8Array(n);
      v.wall = new Uint8Array(n);
      for (let i = 0; i < n; i++) { v.mask[i] = px[i * 4 + 1]; v.wall[i] = px[i * 4 + 2]; }
      v.maskW = v.imgW;
      if (v.tune.kind === 0) {
        // The run of fill through the middle of the waterline row bounds the sloshing.
        const row = Math.round((1 - v.tune.level) * v.imgH) * v.imgW;
        let a = Math.round(v.imgW / 2), b = a;
        while (a > 0 && v.mask[row + a - 1] > 128) a--;
        while (b < v.imgW - 1 && v.mask[row + b + 1] > 128) b++;
        v.x0 = (a / v.imgW - 0.5) * v.aspect;
        v.x1 = ((b + 1) / v.imgW - 0.5) * v.aspect;
      }
    } catch (err) {
      v.mask = null; // a file:// page cannot read pixels back; droplets then just fade out
    }
  }

  function sampleMask(v, arr, x, y) {
    if (!v.mask) return 255;
    const ix = Math.round((x / v.aspect + 0.5) * v.imgW);
    const iy = Math.round((1 - y) * v.imgH);
    if (ix < 0 || iy < 0 || ix >= v.imgW || iy >= v.imgH) return 0;
    return arr[iy * v.maskW + ix];
  }
  const inside = (v, x, y) => sampleMask(v, v.mask, x, y) > 128;

  // Inward normal from the wall-distance channel.
  function wallNormal(v, x, y) {
    const e = 3 / v.imgH;
    let nx = sampleMask(v, v.wall, x + e, y) - sampleMask(v, v.wall, x - e, y);
    let ny = sampleMask(v, v.wall, x, y + e) - sampleMask(v, v.wall, x, y - e);
    let l = Math.hypot(nx, ny);
    if (l < 1e-3) { nx = -x; ny = 0.5 - y; l = Math.hypot(nx, ny) || 1; }
    return [nx / l, ny / l];
  }

  function cellOf(v, x) { return (x - v.x0) / (v.x1 - v.x0) * v.N - 0.5; }
  function heightAt(v, x) {
    const s = clamp(cellOf(v, x), 0, v.N - 1);
    const i = Math.floor(s), j = Math.min(v.N - 1, i + 1);
    return v.h[i] + (v.h[j] - v.h[i]) * (s - i);
  }
  const surfaceAt = (v, x) => v.tune.level + heightAt(v, x);

  // Adds a bump of ink around x without changing the total amount.
  function bump(v, x, amount, width) {
    const dx = (v.x1 - v.x0) / v.N;
    let sum = 0;
    const w = new Float32Array(v.N);
    for (let i = 0; i < v.N; i++) {
      const xi = v.x0 + (i + 0.5) * dx;
      w[i] = Math.exp(-(((xi - x) / width) ** 2));
      sum += w[i];
    }
    if (sum < 1e-6) return;
    // Peak height is about amount; the mean is taken back out so no ink is made or lost.
    for (let i = 0; i < v.N; i++) v.h[i] += amount * (w[i] - sum / v.N);
  }

  function spawn(v, d) {
    if (v.drops.length >= MAX_DROPS) {
      // Recycle the oldest so fresh splashes always show.
      v.drops.shift();
    }
    v.drops.push(d);
  }

  function uploadHeights(v, first) {
    const { gl, h, hBytes, N } = v;
    for (let i = 0; i < N; i++) {
      const q = Math.round(clamp(h[i] + 0.5, 0, 1) * 65535);
      hBytes[i * 4] = q >> 8;
      hBytes[i * 4 + 1] = q & 255;
      hBytes[i * 4 + 2] = Math.round(clamp(v.back1[i] * 2 + 0.5, 0, 1) * 255);
      hBytes[i * 4 + 3] = Math.round(clamp(v.back2[i] * 2 + 0.5, 0, 1) * 255);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, v.heightTex);
    if (first) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, hBytes);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, 1, gl.RGBA, gl.UNSIGNED_BYTE, hBytes);
  }

  function resize(v) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // offsetWidth ignores the sway transform.
    v.canvas.width = Math.max(1, Math.round(v.el.offsetWidth * dpr));
    v.canvas.height = Math.max(1, Math.round(v.el.offsetHeight * dpr));
    v.elH = Math.max(1, v.el.offsetHeight);
    v.gl.viewport(0, 0, v.canvas.width, v.canvas.height);
    v.gl.uniform2f(v.U.uRes, v.canvas.width, v.canvas.height);
  }

  function draw(v, time) {
    const { gl, U } = v;
    uploadHeights(v, false);
    gl.uniform1f(U.uTime, time);
    gl.uniform3f(U.uSpan, v.x0, v.x1, v.N);
    gl.uniform1f(U.uSwirl, v.swirl);
    gl.uniform2f(U.uStirPos, v.stirX, v.stirY);
    gl.uniform1f(U.uStir, v.stir);
    v.dropData.fill(0);
    v.tailData.fill(0);
    v.drops.forEach((d, i) => {
      // Droplets stretch along their path; bubbles stay round.
      const s = d.bubble ? 0 : 0.014;
      v.dropData.set([d.x, d.y, d.bubble ? -d.r : d.r, 0], i * 4);
      v.tailData.set([d.x - d.vx * s, d.y - d.vy * s, 0, 0], i * 4);
    });
    gl.uniform4fv(U.uDrops, v.dropData);
    gl.uniform4fv(U.uTails, v.tailData);
    gl.uniform4f(U.uCut, v.cut.hx, v.cut.hy, v.cut.tx, v.cut.ty);
    gl.uniform1f(U.uCutR, v.cut.r);
    gl.uniform1f(U.uMerge, 7 / v.elH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // One frame of physics for a vessel.
  const G = 900; // px/s^2: how hard the vessel's sway pushes the surface over
  function step(v, t, dt, pointer) {
    const tune = v.tune;
    const k = 1 / v.elH; // px -> image heights

    // The vessel's own gentle carrying sway, which the ink feels.
    const carry = 4 * (Math.sin(t * 0.26 + v.phase) + 0.45 * Math.sin(t * 0.47 + v.phase * 2.0));
    const w = 4.5;
    const ax = w * w * (carry - v.x) - 2 * w * v.vx;
    v.vx += ax * dt;
    v.x += v.vx * dt;
    const rockTarget = (0.011 * Math.sin(t * 0.18 + v.phase) + v.vx * 0.0009 * 2) * (tune.kind ? 0.25 : 1);
    const wr = 3.0;
    v.rockV += (wr * wr * (rockTarget - v.rock) - 2 * wr * v.rockV) * dt;
    v.rock += v.rockV * dt;

    // Where the cursor is, in the vessel's own frame (image heights, y up).
    const r = v.el.getBoundingClientRect();
    const cx0 = r.left + r.width / 2, cy0 = r.top + r.height / 2;
    const ddx = pointer.x - cx0, ddy = pointer.y - cy0;
    const cs = Math.cos(v.rock), sn = Math.sin(v.rock);
    const lx = ddx * cs + ddy * sn, ly = -ddx * sn + ddy * cs;
    const cx = lx * k, cy = 0.5 - ly * k;
    const pvx = pointer.vx * k, pvy = -pointer.vy * k;
    const speed = Math.hypot(pointer.vx, pointer.vy); // px/s
    const inVessel = pointer.active && inside(v, cx, cy);
    const depth = inVessel ? surfaceAt(v, cx) - cy : -1; // >0 below the surface
    // How much the cursor is in the ink: fully below the surface, fading out just above it.
    const engage = inVessel ? clamp((depth + 10 * k) / (14 * k), 0, 1) : 0;

    // Ambient slosh, as if the ink never quite settles.
    const amb = tune.ambient * (Math.sin(t * 1.1 + v.phase) + 0.6 * Math.sin(t * 1.93 + v.phase * 3.1));
    const slope = (ax / G - v.rock) * tune.tiltScale + amb;

    // Shallow-water surface: flux u at faces, height h at cells, walls at both ends.
    const N = v.N, h = v.h, u = v.u;
    const dx = (v.x1 - v.x0) / N;
    const c = tune.waveSpeed * k;
    const subs = Math.max(1, Math.ceil(dt * c / (0.45 * dx)));
    const sdt = dt / subs;
    const reach = tune.reach * k;
    const flux = pvx * tune.dragDepth * k;
    const grab = engage * Math.min(1, 30 * sdt);
    const lift = engage * clamp(1 - Math.abs(depth) / (24 * k), 0, 1);
    v.hPrev.set(h);
    for (let s = 0; s < subs; s++) {
      for (let j = 1; j < N; j++) {
        let uj = u[j] - sdt * c * c * ((h[j] - h[j - 1]) / dx + slope);
        uj *= 1 - tune.damping * sdt;
        if (grab > 0) {
          // The cursor carries the ink near it along at its own speed.
          const xj = v.x0 + j * dx;
          const g = Math.exp(-(((xj - cx) / reach) ** 2));
          uj += (flux - uj) * grab * g;
        }
        u[j] = uj;
      }
      for (let i = 0; i < N; i++) h[i] -= sdt * (u[i + 1] - u[i]) / dx;
      // Soften grid-scale ripples (keeps the total).
      const sm = tune.smooth;
      let prev = h[0];
      for (let i = 0; i < N; i++) {
        const cur = h[i];
        const l = i > 0 ? prev : cur, rr = i < N - 1 ? h[i + 1] : cur;
        h[i] = cur + sm * (l - 2 * cur + rr);
        prev = cur;
      }
    }
    // Moving the cursor up or down through the surface drags it along.
    if (lift > 0 && Math.abs(pvy) > 0) bump(v, cx, pvy * lift * dt * 0.5, reach);
    const lo = -tune.level + 0.04, hi = 1 - tune.level - 0.02;
    for (let i = 0; i < N; i++) h[i] = clamp(h[i], lo, hi);
    // The back waves trail the surface, flatter the farther back they are.
    const f1 = Math.min(1, dt * 2.2), f2 = Math.min(1, dt * 1.1);
    for (let i = 0; i < N; i++) {
      v.back1[i] += (h[i] * 0.75 - v.back1[i]) * f1;
      v.back2[i] += (h[i] * 0.5 - v.back2[i]) * f2;
    }

    // Fast-rising crests throw droplets.
    const dropR = () => rand(tune.drop[0], tune.drop[1]) * k;
    for (let i = 1; tune.splash && i < N - 1; i++) {
      const rise = (h[i] - v.hPrev[i]) / dt / k; // px/s
      if (rise < 240 || h[i] < 4 * k) continue;
      if (Math.random() > (rise - 240) * dt * 0.06) continue;
      const x = v.x0 + (i + 0.5) * dx;
      const y = tune.level + h[i];
      if (!inside(v, x, y + 4 * k)) continue;
      const uu = (u[i] + u[i + 1]) / 2 / Math.max(0.05, tune.dragDepth * k);
      spawn(v, { x, y, vx: clamp(uu, -1, 1) * 0.4 + rand(-60, 60) * k, vy: rise * k * rand(0.9, 1.5), r: dropR(), age: 0 });
    }

    // Tearing through the ink: spray from the surface, a gap behind, bubbles in the wake.
    if (tune.splash && engage > 0.2 && speed > 260) {
      const nearTop = 0.35 + 0.65 * clamp(1 - Math.abs(depth) / (60 * k), 0, 1);
      v.spray += (speed - 260) * dt * 0.035 * nearTop;
      while (v.spray > 1) {
        v.spray -= 1;
        const x = cx + rand(-1, 1) * reach * 0.6;
        const y = surfaceAt(v, x);
        if (inside(v, x, y + 3 * k)) {
          spawn(v, { x, y, vx: pvx * rand(0.4, 0.8), vy: Math.abs(pvy) * 0.3 + speed * k * rand(0.25, 0.5), r: dropR(), age: 0 });
        }
      }
      if (depth > 6 * k) {
        v.froth += (speed - 260) * dt * 0.02;
        while (v.froth > 1) {
          v.froth -= 1;
          spawn(v, { x: v.cut.tx + rand(-4, 4) * k, y: v.cut.ty + rand(-4, 4) * k, vx: pvx * 0.2, vy: pvy * 0.2,
            r: rand(tune.bubble[0], tune.bubble[1]) * k, bubble: true, age: 0 });
        }
      }
    }
    const cutTarget = tune.splash ? engage * clamp((speed - 150) / 900, 0, 1) * tune.cut * k : 0;
    v.cut.r += (cutTarget - v.cut.r) * Math.min(1, dt * (cutTarget > v.cut.r ? 20 : 7));
    v.cut.hx = cx;
    v.cut.hy = cy;
    const lag = Math.min(1, dt * 9);
    v.cut.tx += (cx - v.cut.tx) * lag;
    v.cut.ty += (cy - v.cut.ty) * lag;
    if (Math.hypot(v.cut.tx - cx, v.cut.ty - cy) > 0.25) { v.cut.tx = cx; v.cut.ty = cy; }

    stepDrops(v, dt, k);

    // The currents inside turn with the flow and twist around the cursor.
    let flow = 0;
    for (let j = 0; j < N + 1; j++) flow += u[j];
    v.swirl += (flow / N) * dt * 4 + dt * 0.02;
    v.stir += (-pvx * engage * 0.6) * dt;
    v.stir *= Math.exp(-dt * 0.5);
    v.stirX = cx;
    v.stirY = cy;

    const bob = 2 * Math.sin(t * 0.4 + v.phase);
    v.el.style.transform = `translate(${v.x.toFixed(2)}px, ${bob.toFixed(2)}px) rotate(${v.rock.toFixed(4)}rad)`;
  }

  function stepDrops(v, dt, k) {
    const tune = v.tune;
    const dx = (v.x1 - v.x0) / v.N;
    const keep = [];
    for (const d of v.drops) {
      d.age += dt;
      const surf = surfaceAt(v, d.x);
      if (d.bubble) {
        // Bubbles rise, wobble and pop at the surface.
        d.vy += BUOYANCY * k * dt;
        d.vx += Math.sin(d.age * 9 + d.r * 1e3) * 300 * k * dt;
        d.vx *= Math.exp(-dt * 5);
        d.vy *= Math.exp(-dt * 5);
      } else {
        d.vy -= GRAVITY * k * dt;
        d.vx *= Math.exp(-dt * 0.4);
      }
      const nx = d.x + d.vx * dt, ny = d.y + d.vy * dt;
      if (!inside(v, nx, ny)) {
        // Hit the glass: bounce weakly and slide, so droplets cling and run down.
        const [mx, my] = wallNormal(v, d.x, d.y);
        const vn = d.vx * mx + d.vy * my;
        if (vn < 0) { d.vx -= 1.25 * vn * mx; d.vy -= 1.25 * vn * my; }
        d.vx *= 0.7;
        d.vy *= 0.7;
        d.hits = (d.hits || 0) + 1;
      } else {
        d.x = nx;
        d.y = ny;
      }
      if (d.bubble) {
        if (d.y + d.r > surf || d.age > 5 || d.hits > 60) continue;
      } else if (d.y < surf - d.r * 0.5 && d.vy < 0) {
        // Splash back in: a dent that rings outward, and a bubble or two if it fell hard.
        const fall = -d.vy / k;
        bump(v, d.x, -Math.min(fall * 0.00002, 0.004) * (d.r / k), dx * 3);
        if (fall > 500 && d.y < surf - 3 * k && Math.random() < 0.5) {
          keep.push({ x: d.x, y: d.y - d.r, vx: 0, vy: 0, r: rand(tune.bubble[0], tune.bubble[1]) * k * 0.7, bubble: true, age: 0 });
        }
        continue;
      } else if (d.age > 6 || d.hits > 90) {
        continue;
      }
      keep.push(d);
    }
    v.drops = keep.slice(-MAX_DROPS);
  }

  const vessels = [];
  for (const el of document.querySelectorAll('[data-vessel]')) {
    try {
      const v = makeVessel(el);
      if (v) vessels.push(v);
    } catch (err) {
      console.warn('Vessel shader unavailable; showing the plain drawing.', err);
    }
  }
  if (!vessels.length) return;

  addEventListener('resize', () => vessels.forEach((v) => v.ready && resize(v)));

  const pointer = { x: -1e4, y: -1e4, lastX: null, lastY: null, vx: 0, vy: 0, active: false };
  addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.active = true; });
  document.documentElement.addEventListener('pointerleave', () => { pointer.active = false; });

  // Clicking a vessel splashes the ink at that spot.
  for (const v of vessels) {
    v.el.addEventListener('pointerdown', (e) => {
      if (!v.ready) return;
      const r = v.el.getBoundingClientRect();
      const k = 1 / v.elH;
      const cx = (e.clientX - (r.left + r.width / 2)) * k;
      const x = clamp(cx, v.x0 + 0.01, v.x1 - 0.01);
      const y = surfaceAt(v, x);
      bump(v, x, -0.02 * (v.tune.kind ? 0.5 : 1), v.tune.reach * k);
      for (let i = 0; v.tune.splash && i < 9; i++) {
        const a = rand(-0.9, 0.9);
        const sp = rand(350, 800) * k;
        const px = x + rand(-1, 1) * v.tune.reach * k * 0.5;
        if (inside(v, px, y + 3 * k)) {
          spawn(v, { x: px, y, vx: Math.sin(a) * sp, vy: Math.cos(a) * sp, r: rand(v.tune.drop[0], v.tune.drop[1]) * k, age: 0 });
        }
      }
    });
  }

  if (reduceMotion) {
    const paint = () => vessels.forEach((v) => v.ready && draw(v, 30));
    setTimeout(paint, 300);
    return;
  }

  const start = performance.now();
  let prev = start;
  function frame(now) {
    const dt = Math.min(1 / 30, (now - prev) / 1000);
    prev = now;
    const t = (now - start) / 1000 + 20;
    if (dt > 0) {
      const pvx = pointer.lastX === null ? 0 : (pointer.x - pointer.lastX) / dt;
      const pvy = pointer.lastY === null ? 0 : (pointer.y - pointer.lastY) / dt;
      pointer.lastX = pointer.x;
      pointer.lastY = pointer.y;
      const a = Math.min(1, dt * 14);
      pointer.vx += (clamp(pvx, -5000, 5000) - pointer.vx) * a;
      pointer.vy += (clamp(pvy, -5000, 5000) - pointer.vy) * a;
      for (const v of vessels) {
        if (!v.ready) continue;
        step(v, t, dt, pointer);
        draw(v, t);
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
