const FPS = 30;
const FRAME_INTERVAL = 1000 / FPS;
const MEMORY_BUDGET_PER_SPHERE = 8 * 1024 * 1024;
const MIN_CACHE_FRAMES = 90;
const MAX_CACHE_FRAMES = 240;
const CACHE_UPDATE_INTERVAL = 33;
const BUILD_TIME_BUDGET = 10;
const TEXTURE_DIR = 'resource';
const LIGHT_DIRECTION = (() => {
  const vector = [-0.5, 0.5, 0.7];
  const length = Math.hypot(...vector);
  return vector.map((component) => component / length);
})();

const PLANET_SPHERE_OPTIONS = {
  Sun: { shade: 0.05, gain: 1.0, bump: 0, period: 120 },
  Moon: { shade: 0.25, gain: 1.15, bump: 2.5, flat: 0.8, period: 100 },
  Mercury: { shade: 0.2, gain: 1.15, bump: 4, period: 90 },
  Venus: { shade: 0.2, gain: 1.0, bump: 2.5, period: 140 },
  Mars: { shade: 0.25, gain: 1.05, bump: 3, period: 90 },
  Jupiter: { shade: 0.4, gain: 1.0, bump: 0.4, period: 50 },
  Saturn: { shade: 0.45, gain: 1.0, bump: 0, period: 55 },
  Uranus: { shade: 0.5, gain: 1.05, bump: 0, period: 80 },
  Neptune: { shade: 0.5, gain: 1.05, bump: 0, period: 75 }
};

const reduce_motion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const is_ios = /iP(hone|ad|od)/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const spheres = [];
const build_queue = [];
const planet_canvases = new Map();
let is_running = false;
let last_frame_time = 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const luma = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;

function flatten_texture(texture, width, height, radius, amount) {
  const pixel_count = width * height;
  const luminance = new Float32Array(pixel_count);
  const row_blur = new Float32Array(pixel_count);
  const blurred = new Float32Array(pixel_count);
  let mean = 0;

  for (let i = 0; i < pixel_count; i++) {
    const o = i * 4;
    luminance[i] = luma(texture[o], texture[o + 1], texture[o + 2]);
    mean += luminance[i];
  }
  mean /= pixel_count;

  const window_size = radius * 2 + 1;
  const wrap_x = (x) => ((x % width) + width) % width;
  const clamp_y = (y) => clamp(y, 0, height - 1);

  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += luminance[y * width + wrap_x(k)];
    for (let x = 0; x < width; x++) {
      row_blur[y * width + x] = sum / window_size;
      sum += luminance[y * width + wrap_x(x + radius + 1)] - luminance[y * width + wrap_x(x - radius)];
    }
  }

  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += row_blur[clamp_y(k) * width + x];
    for (let y = 0; y < height; y++) {
      blurred[y * width + x] = sum / window_size;
      sum += row_blur[clamp_y(y + radius + 1) * width + x] - row_blur[clamp_y(y - radius) * width + x];
    }
  }

  for (let i = 0; i < pixel_count; i++) {
    const gain = clamp(Math.pow(mean / Math.max(blurred[i], 1), amount), 0.6, 1.8);
    const o = i * 4;
    texture[o] *= gain;
    texture[o + 1] *= gain;
    texture[o + 2] *= gain;
  }
}

function build_sphere_map(size, width, height, tilt, shade, gain) {
  const pixel_count = size * size;
  const map = {
    u0: new Float32Array(pixel_count),
    fy: new Float32Array(pixel_count),
    row_offset: new Int32Array(pixel_count),
    light: new Float32Array(pixel_count),
    weight: new Float32Array(pixel_count)
  };
  const cos_tilt = Math.cos(tilt);
  const sin_tilt = Math.sin(tilt);
  let max_light = 0;

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      let x = ((i + 0.5) / size) * 2 - 1;
      let y = -(((j + 0.5) / size) * 2 - 1);
      const distance = Math.hypot(x, y);
      if (distance > 1) {
        x /= distance;
        y /= distance;
      }
      const z = Math.sqrt(Math.max(0, 1 - Math.min(distance, 1) ** 2));

      const x_tilted = x * cos_tilt - y * sin_tilt;
      const y_tilted = x * sin_tilt + y * cos_tilt;
      const longitude = Math.atan2(x_tilted, z);
      const latitude = Math.asin(clamp(y_tilted, -1, 1));
      map.u0[k] = (longitude / (2 * Math.PI) + 0.5) * width;

      const v = clamp((0.5 - latitude / Math.PI) * height - 0.5, 0, height - 1.001);
      const row = v | 0;
      map.row_offset[k] = row * width * 4;
      map.fy[k] = v - row;

      const diffuse = Math.max(0, x * LIGHT_DIRECTION[0] + y * LIGHT_DIRECTION[1] + z * LIGHT_DIRECTION[2]);
      map.weight[k] = clamp((z - 0.25) / 0.5, 0, 1);
      map.light[k] = (0.25 + 0.75 * diffuse) * (0.6 + 0.4 * z);
      max_light = Math.max(max_light, map.light[k]);
    }
  }

  for (let k = 0; k < pixel_count; k++) {
    map.light[k] = (1 - shade * (1 - map.light[k] / max_light)) * gain;
  }
  return map;
}

function create_presenter(canvas, base_canvas, base_size, on_resize) {
  const context = canvas.getContext('2d');
  let target_size = 0;
  let mips = [];
  let is_rebuild_queued = false;

  function draw_scaled(target_context) {
    let source = base_canvas;
    for (const mip of mips) {
      mip.context.clearRect(0, 0, mip.size, mip.size);
      mip.context.drawImage(source, 0, 0, mip.size, mip.size);
      source = mip.canvas;
    }
    target_context.drawImage(source, 0, 0, target_size, target_size);
  }

  function present() {
    if (!target_size) return;

    context.clearRect(0, 0, target_size, target_size);
    draw_scaled(context);
  }

  function rebuild() {
    const rect = canvas.getBoundingClientRect();
    const next_size = Math.ceil(Math.max(rect.width, rect.height) * (window.devicePixelRatio || 1));
    if (next_size < 1 || next_size === target_size) return;

    target_size = next_size;
    canvas.width = canvas.height = target_size;
    mips = [];
    for (let size = base_size; size / 2 >= target_size;) {
      size = Math.ceil(size / 2);
      const mip_canvas = document.createElement('canvas');
      mip_canvas.width = mip_canvas.height = size;
      const mip_context = mip_canvas.getContext('2d');
      mip_context.imageSmoothingQuality = 'high';
      mips.push({ canvas: mip_canvas, context: mip_context, size });
    }
    context.imageSmoothingQuality = 'high';
    present();
    on_resize();
  }

  function schedule_rebuild() {
    if (is_rebuild_queued) return;

    is_rebuild_queued = true;
    requestAnimationFrame(() => {
      is_rebuild_queued = false;
      rebuild();
    });
  }

  new ResizeObserver(schedule_rebuild).observe(canvas);
  window.addEventListener('resize', schedule_rebuild);
  schedule_rebuild();

  return { present, draw_scaled, get_target_size: () => target_size };
}

function draw_fallback_sphere(canvas) {
  const size = 64;
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(size * 0.35, size * 0.35, size * 0.05, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, '#9aa0a8');
  gradient.addColorStop(1, '#2a2d33');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
}

export function create_sphere(canvas, url, options = {}) {
  const {
    period = 90, shade = 0.25, gain = 1, bump = 2, flat = 0,
    tilt = (9 * Math.PI) / 180,
    inner = 1
  } = options;

  const img = new Image();
  img.onload = () => {
    const { width, height } = img;
    const texture_canvas = document.createElement('canvas');
    texture_canvas.width = width;
    texture_canvas.height = height;
    const texture_context = texture_canvas.getContext('2d');
    texture_context.drawImage(img, 0, 0);
    const texture = texture_context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < texture.length; i += 4) {
      if (texture[i] === 0) texture[i - 3] = texture[i - 2] = texture[i - 1] = 0;
    }
    if (flat > 0) flatten_texture(texture, width, height, Math.max(2, Math.round(width * 0.03)), flat);

    const size = Math.ceil((Math.max(width, 2 * height) / Math.PI) * inner);
    const pixel_count = size * size;
    const base_canvas = document.createElement('canvas');
    base_canvas.width = base_canvas.height = size;
    const base_context = base_canvas.getContext('2d');
    const frame = base_context.createImageData(size, size);
    const pixels = frame.data;
    for (let k = 0; k < pixel_count; k++) pixels[k * 4 + 3] = 255;

    const canvas_context = canvas.getContext('2d');
    const presenter = create_presenter(canvas, base_canvas, size, restart_cache);
    const map = build_sphere_map(size, width, height, tilt, shade, gain);
    const luminance = new Float32Array(pixel_count);
    const row_stride = width * 4;
    const has_bump = bump !== 0;

    function sample_texture(shift) {
      for (let k = 0; k < pixel_count; k++) {
        let u = map.u0[k] + shift;
        if (u >= width) u -= width;
        const x0 = u | 0, fx = u - x0;
        const x1 = x0 + 1 < width ? x0 + 1 : 0;
        const fy = map.fy[k];
        const p0 = map.row_offset[k] + x0 * 4, p1 = map.row_offset[k] + x1 * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy, w11 = fx * fy;
        const r = texture[p0] * w00 + texture[p1] * w10 + texture[p0 + row_stride] * w01 + texture[p1 + row_stride] * w11;
        const g = texture[p0 + 1] * w00 + texture[p1 + 1] * w10 + texture[p0 + row_stride + 1] * w01 + texture[p1 + row_stride + 1] * w11;
        const b = texture[p0 + 2] * w00 + texture[p1 + 2] * w10 + texture[p0 + row_stride + 2] * w01 + texture[p1 + row_stride + 2] * w11;
        const o = k * 4;
        pixels[o] = r;
        pixels[o + 1] = g;
        pixels[o + 2] = b;
        if (has_bump) luminance[k] = luma(r, g, b) / 255;
      }
    }

    function apply_lighting() {
      for (let j = 0; j < size; j++) {
        for (let i = 0; i < size; i++) {
          const k = j * size + i;
          let factor = map.light[k];
          if (has_bump) {
            const right = i < size - 1 ? k + 1 : k, left = i > 0 ? k - 1 : k;
            const down = j < size - 1 ? k + size : k, up = j > 0 ? k - size : k;
            const slope = (luminance[right] - luminance[left] + luminance[down] - luminance[up]) * 0.5;
            factor = Math.max(0, factor * (1 + bump * slope * map.weight[k]));
          }
          const o = k * 4;
          pixels[o] *= factor;
          pixels[o + 1] *= factor;
          pixels[o + 2] *= factor;
        }
      }
    }

    const cache = { frames: [], count: 0, is_ready: false, last_key: -1 };

    function render_base(shift) {
      sample_texture(shift);
      apply_lighting();
      base_context.putImageData(frame, 0, 0);
    }

    function restart_cache() {
      const target_size = presenter.get_target_size();
      const wanted = Math.min(MAX_CACHE_FRAMES, target_size * 2);
      const count = Math.min(wanted, Math.floor(MEMORY_BUDGET_PER_SPHERE / (target_size * target_size * 4)));

      cache.frames = [];
      cache.is_ready = false;
      cache.last_key = -1;
      cache.count = !is_ios && count >= Math.min(wanted, MIN_CACHE_FRAMES) ? count : 0;
      if (cache.count > 0 && !build_queue.includes(sphere)) build_queue.push(sphere);
    }

    function build_next_frame() {
      if (cache.frames.length >= cache.count) return true;

      const target_size = presenter.get_target_size();
      const frame_canvas = document.createElement('canvas');
      frame_canvas.width = frame_canvas.height = target_size;
      const frame_context = frame_canvas.getContext('2d');
      frame_context.imageSmoothingQuality = 'high';

      render_base((cache.frames.length / cache.count) * width);
      presenter.draw_scaled(frame_context);
      cache.frames.push(frame_canvas);
      cache.is_ready = cache.frames.length >= cache.count;
      return cache.is_ready;
    }

    function draw_cached(time) {
      const steady_time = Math.floor(time / CACHE_UPDATE_INTERVAL) * CACHE_UPDATE_INTERVAL;
      if (steady_time === cache.last_key) return;

      cache.last_key = steady_time;
      const position = (((steady_time / 1000) / period) % 1) * cache.count;
      const index = Math.floor(position);
      const blend = position - index;
      canvas_context.drawImage(cache.frames[index], 0, 0);
      if (blend > 0.02) {
        canvas_context.globalAlpha = blend;
        canvas_context.drawImage(cache.frames[(index + 1) % cache.count], 0, 0);
        canvas_context.globalAlpha = 1;
      }
    }

    function draw_live(time) {
      render_base(((time / 1000) / period * width) % width);
      presenter.present();
    }

    const sphere = {
      is_visible: true,
      build_next_frame,
      draw(time) {
        if (cache.is_ready) draw_cached(time);
        else if (cache.count === 0) draw_live(time);
      }
    };

    sphere.draw(0);
    if (!reduce_motion) {
      new IntersectionObserver(([entry]) => {
        sphere.is_visible = entry.isIntersecting;
      }).observe(canvas);
      spheres.push(sphere);
      start_loop();
    }
  };
  img.onerror = () => draw_fallback_sphere(canvas);
  img.src = url;
}

export function mount_planet_spheres(root) {
  root.querySelectorAll('.planet-btn[data-planet]').forEach((button) => {
    const host = button.querySelector('.planet-surface');
    if (!host) return;

    const planet_key = button.dataset.planet;
    let canvas = planet_canvases.get(planet_key);
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'planet-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      planet_canvases.set(planet_key, canvas);
      create_sphere(canvas, `${TEXTURE_DIR}/${planet_key.toLowerCase()}.png`, PLANET_SPHERE_OPTIONS[planet_key]);
    }
    host.appendChild(canvas);
  });
}

function start_loop() {
  if (is_running) return;

  is_running = true;
  requestAnimationFrame(tick);
}

function run_build_queue() {
  const deadline = performance.now() + BUILD_TIME_BUDGET;
  while (build_queue.length && performance.now() < deadline) {
    if (build_queue[0].build_next_frame()) build_queue.shift();
  }
}

function tick(time) {
  if (document.hidden) {
    is_running = false;
    return;
  }
  run_build_queue();
  if (time - last_frame_time >= FRAME_INTERVAL - 1) {
    last_frame_time = time;
    for (const sphere of spheres) if (sphere.is_visible) sphere.draw(time);
  }
  requestAnimationFrame(tick);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && spheres.length) start_loop();
});