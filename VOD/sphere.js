const FRAME_INTERVAL = 1000 / 30;
const CACHE_BYTES_PER_PLANET = 8 * 1024 * 1024;
const BUILD_TIME_BUDGET = 6;
const MIN_CACHE_FRAMES = 90;
const MAX_CACHE_FRAMES = 240;
const AXIAL_TILT = 9 * Math.PI / 180;
const LIGHT_VECTOR = [-0.5, 0.5, 0.7];
const LIGHT_LENGTH = Math.hypot(...LIGHT_VECTOR);
const LIGHT_DIRECTION = LIGHT_VECTOR.map((component) => component / LIGHT_LENGTH);

const PLANET_OPTIONS = {
  Sun: { shade: 0.05, period: 120 },
  Moon: { shade: 0.25, gain: 1.15, bump: 2.5, flat: 0.8, period: 100 },
  Mercury: { shade: 0.2, gain: 1.15, bump: 4, period: 90 },
  Venus: { shade: 0.2, bump: 2.5, period: 140 },
  Mars: { shade: 0.25, gain: 1.05, bump: 3, period: 90 },
  Jupiter: { shade: 0.4, bump: 0.4, period: 50 },
  Saturn: { shade: 0.45, period: 55 },
  Uranus: { shade: 0.5, gain: 1.05, period: 80 },
  Neptune: { shade: 0.5, gain: 1.05, period: 75 }
};

const reduced_motion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const is_ios = /iP(hone|ad|od)/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const luma = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;

function create_canvas(width, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function flatten_texture(texture, width, height, amount) {
  const count = width * height;
  const luminance = new Float32Array(count);
  const row_blur = new Float32Array(count);
  const radius = Math.max(2, Math.round(width * 0.03));
  const window_size = radius * 2 + 1;
  const wrap_x = (x) => ((x % width) + width) % width;
  const clamp_y = (y) => clamp(y, 0, height - 1);
  let mean = 0;

  for (let i = 0; i < count; i++) {
    const offset = i * 4;
    luminance[i] = luma(texture[offset], texture[offset + 1], texture[offset + 2]);
    mean += luminance[i];
  }
  mean /= count;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += luminance[row + wrap_x(x)];
    for (let x = 0; x < width; x++) {
      row_blur[row + x] = sum / window_size;
      sum += luminance[row + wrap_x(x + radius + 1)] - luminance[row + wrap_x(x - radius)];
    }
  }

  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += row_blur[clamp_y(y) * width + x];
    for (let y = 0; y < height; y++) {
      const blurred = Math.fround(sum / window_size);
      const gain = clamp(Math.pow(mean / Math.max(blurred, 1), amount), 0.6, 1.8);
      const offset = (y * width + x) * 4;
      texture[offset] *= gain;
      texture[offset + 1] *= gain;
      texture[offset + 2] *= gain;
      sum += row_blur[clamp_y(y + radius + 1) * width + x] - row_blur[clamp_y(y - radius) * width + x];
    }
  }
}

function read_texture(image, flat) {
  const { naturalWidth: width, naturalHeight: height } = image;
  const context = create_canvas(width, height).getContext('2d');
  context.drawImage(image, 0, 0);
  const texture = context.getImageData(0, 0, width, height).data;
  if (flat) flatten_texture(texture, width, height, flat);
  return { texture, width, height };
}

function build_sphere_map(size, width, height, shade, gain, bump) {
  const count = size * size;
  const longitude = new Float32Array(count);
  const row_fraction = new Float32Array(count);
  const row_offset = new Int32Array(count);
  const light = new Float32Array(count);
  const bump_weight = bump ? new Float32Array(count) : null;
  const cos_tilt = Math.cos(AXIAL_TILT);
  const sin_tilt = Math.sin(AXIAL_TILT);
  const [light_x, light_y, light_z] = LIGHT_DIRECTION;
  let max_light = 0;

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const index = row * size + col;
      let x = (col + 0.5) / size * 2 - 1;
      let y = 1 - (row + 0.5) / size * 2;
      const radius = Math.hypot(x, y);
      if (radius > 1) {
        x /= radius;
        y /= radius;
      }
      const z = Math.sqrt(Math.max(0, 1 - radius ** 2));
      const tilted_x = x * cos_tilt - y * sin_tilt;
      const tilted_y = x * sin_tilt + y * cos_tilt;
      longitude[index] = (Math.atan2(tilted_x, z) / (2 * Math.PI) + 0.5) * width;

      const v = clamp((0.5 - Math.asin(clamp(tilted_y, -1, 1)) / Math.PI) * height - 0.5, 0, height - 1.001);
      const texture_row = Math.floor(v);
      row_offset[index] = texture_row * width * 4;
      row_fraction[index] = v - texture_row;

      const diffuse = Math.max(0, x * light_x + y * light_y + z * light_z);
      light[index] = (0.25 + 0.75 * diffuse) * (0.6 + 0.4 * z);
      max_light = Math.max(max_light, light[index]);
      if (bump_weight) bump_weight[index] = clamp((z - 0.25) / 0.5, 0, 1);
    }
  }

  for (let i = 0; i < count; i++) light[i] = (1 - shade * (1 - light[i] / max_light)) * gain;
  return { longitude, row_fraction, row_offset, light, bump_weight };
}

function create_renderer(image, { shade, gain = 1, bump = 0, flat = 0 }) {
  const { texture, width, height } = read_texture(image, flat);
  const size = Math.ceil(Math.max(width, 2 * height) / Math.PI);
  const canvas = create_canvas(size);
  const context = canvas.getContext('2d');
  const frame = context.createImageData(size, size);
  const pixels = frame.data;
  const count = size * size;
  const stride = width * 4;
  const { longitude, row_fraction, row_offset, light, bump_weight } = build_sphere_map(size, width, height, shade, gain, bump);
  const luminance = bump ? new Float32Array(count) : null;
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;

  function light_pixel(offset, factor) {
    pixels[offset] *= factor;
    pixels[offset + 1] *= factor;
    pixels[offset + 2] *= factor;
  }

  function render(turn) {
    const shift = turn * width;
    for (let i = 0; i < count; i++) {
      let u = longitude[i] + shift;
      if (u >= width) u -= width;
      const col = u | 0;
      const fx = u - col, fy = row_fraction[i];
      const left = row_offset[i] + col * 4;
      const right = row_offset[i] + (col + 1 === width ? 0 : (col + 1) * 4);
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy, w11 = fx * fy;
      const r = texture[left] * w00 + texture[right] * w10 + texture[left + stride] * w01 + texture[right + stride] * w11;
      const g = texture[left + 1] * w00 + texture[right + 1] * w10 + texture[left + stride + 1] * w01 + texture[right + stride + 1] * w11;
      const b = texture[left + 2] * w00 + texture[right + 2] * w10 + texture[left + stride + 2] * w01 + texture[right + stride + 2] * w11;
      const offset = i * 4;
      pixels[offset] = r;
      pixels[offset + 1] = g;
      pixels[offset + 2] = b;
      if (luminance) luminance[i] = luma(r, g, b) / 255;
      else light_pixel(offset, light[i]);
    }

    if (luminance) {
      for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
          const i = row * size + col;
          const dx = luminance[col + 1 < size ? i + 1 : i] - luminance[col > 0 ? i - 1 : i];
          const dy = luminance[row + 1 < size ? i + size : i] - luminance[row > 0 ? i - size : i];
          light_pixel(i * 4, Math.max(0, light[i] * (1 + bump * (dx + dy) * 0.5 * bump_weight[i])));
        }
      }
    }
    context.putImageData(frame, 0, 0);
  }

  return { canvas, render };
}

function cache_frame_count(size) {
  if (reduced_motion || is_ios) return 0;
  const wanted = Math.min(MAX_CACHE_FRAMES, size * 2);
  const count = Math.min(wanted, Math.floor(CACHE_BYTES_PER_PLANET / (size * size * 4)));
  return count >= Math.min(wanted, MIN_CACHE_FRAMES) ? count : 0;
}

function create_planet(canvas, context, image, options) {
  const renderer = create_renderer(image, options);
  const turn_at = (time) => (time / (options.period * 1000)) % 1;
  let size = 0;
  let frame_count = 0;
  let frames = [];
  let downscale = [];

  function draw_scaled(target) {
    let source = renderer.canvas;
    for (const { canvas: mip, context: mip_context } of downscale) {
      mip_context.drawImage(source, 0, 0, mip.width, mip.height);
      source = mip;
    }
    target.drawImage(source, 0, 0, size, size);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const next_size = Math.ceil(Math.max(rect.width, rect.height) * devicePixelRatio);
    if (!next_size || size === next_size) return;

    const first_draw = !size;
    size = canvas.width = canvas.height = next_size;
    context.imageSmoothingQuality = 'high';
    frames = [];
    frame_count = cache_frame_count(size);
    downscale = [];
    for (let width = renderer.canvas.width; width / 2 > size;) {
      width = Math.ceil(width / 2);
      const mip = create_canvas(width);
      const mip_context = mip.getContext('2d');
      mip_context.imageSmoothingQuality = 'high';
      downscale.push({ canvas: mip, context: mip_context });
    }
    if (!reduced_motion || first_draw) renderer.render(reduced_motion ? 0 : turn_at(performance.now()));
    draw_scaled(context);
  }

  function build_frame() {
    const frame = create_canvas(size);
    const frame_context = frame.getContext('2d');
    frame_context.imageSmoothingQuality = 'high';
    renderer.render(frames.length / frame_count);
    draw_scaled(frame_context);
    frames.push(frame);
  }

  function draw(time) {
    if (!size) return;
    const turn = turn_at(time);
    if (!frame_count) {
      renderer.render(turn);
      draw_scaled(context);
    } else if (frames.length === frame_count) {
      const position = turn * frame_count;
      const index = Math.floor(position);
      context.drawImage(frames[index], 0, 0);
      if (position - index > 0.02) {
        context.globalAlpha = position - index;
        context.drawImage(frames[(index + 1) % frame_count], 0, 0);
        context.globalAlpha = 1;
      }
    }
  }

  return { resize, draw, build_frame, needs_frames: () => frames.length < frame_count };
}

const planets = new Map();
const visible_planets = new Set();
let animation_frame = null;
let previous_time = null;

function schedule_animation() {
  const should_animate = !document.hidden && visible_planets.size > 0;
  if (should_animate && animation_frame === null) animation_frame = requestAnimationFrame(tick);
  if (!should_animate && animation_frame !== null) {
    cancelAnimationFrame(animation_frame);
    animation_frame = previous_time = null;
  }
}

function tick(time) {
  animation_frame = null;
  const elapsed = previous_time === null ? FRAME_INTERVAL : time - previous_time;
  if (elapsed >= FRAME_INTERVAL) {
    previous_time = time - elapsed % FRAME_INTERVAL;
    for (const planet of visible_planets) planet.draw(time);
  }

  const deadline = performance.now() + BUILD_TIME_BUDGET;
  for (const planet of visible_planets) {
    while (planet.needs_frames() && performance.now() < deadline) planet.build_frame();
    if (performance.now() >= deadline) break;
  }
  schedule_animation();
}

function observe_planet(canvas, planet) {
  if (!planets.size) {
    window.addEventListener('resize', () => {
      for (const registered_planet of planets.values()) registered_planet.resize();
    });
    if (!reduced_motion) document.addEventListener('visibilitychange', schedule_animation);
  }
  planets.set(canvas, planet);
  planet.resize();
  resize_observer.observe(canvas);
  if (!reduced_motion) visibility_observer.observe(canvas);
}

const resize_observer = new ResizeObserver((entries) => {
  for (const { target } of entries) planets.get(target).resize();
});
const visibility_observer = reduced_motion ? null : new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    const planet = planets.get(target);
    if (isIntersecting) visible_planets.add(planet);
    else visible_planets.delete(planet);
  }
  schedule_animation();
});

export function mount_planet_spheres(root) {
  for (const host of root.querySelectorAll('.planet-surface')) {
    if (host.firstChild) continue;
    const key = host.closest('[data-planet]').dataset.planet;
    const canvas = create_canvas(1);
    const context = canvas.getContext('2d');
    if (!context) continue;

    canvas.className = 'planet-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.append(canvas);
    const image = new Image();
    image.onload = () => observe_planet(canvas, create_planet(canvas, context, image, PLANET_OPTIONS[key]));
    image.src = new URL(`./resource/${key.toLowerCase()}.png`, import.meta.url).href;
  }
}
