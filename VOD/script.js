import { create_room_sync, bind_room_controls } from '../shared/room.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';
import { escape_html } from '../shared/utils.js';

const MENU_PANEL_ID = 'menuPanel';
const AREA_TITLE_STORAGE_KEY = 'voyageOfDespairPlanetAreas';

const PLANETS = [
  { key: 'Sun',     label: '太陽',   default_area: '太陽',             selectable: false },
  { key: 'Moon',    label: '月',     default_area: '下層大階段',       selectable: true },
  { key: 'Mercury', label: '水星',   default_area: '郵便室',           selectable: true },
  { key: 'Venus',   label: '金星',   default_area: 'スウィートルーム', selectable: true },
  { key: 'Mars',    label: '火星',   default_area: 'ボイラー室',       selectable: true },
  { key: 'Jupiter', label: '木星',   default_area: '機関室',           selectable: true },
  { key: 'Saturn',  label: '土星',   default_area: 'ブリッジ',         selectable: true },
  { key: 'Uranus',  label: '天王星', default_area: '特等室',           selectable: true },
  { key: 'Neptune', label: '海王星', default_area: '後部甲板',         selectable: true }
];

const ELEMENTS = [
  { key: 'Air',   symbol: '🜁' },
  { key: 'Fire',  symbol: '🜂' },
  { key: 'Earth', symbol: '🜃' },
  { key: 'Water', symbol: '🜄' }
];

const SELECTABLE_PLANETS = PLANETS.filter((planet) => planet.selectable);
const PLANET_ORDER_LIMIT = SELECTABLE_PLANETS.length;
const SELECTABLE_PLANET_KEYS = new Set(SELECTABLE_PLANETS.map((planet) => planet.key));
const ELEMENT_KEYS = ELEMENTS.map((element) => element.key);
const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const MAX_MINUTES = 55;

const DEFAULT_AREA_TITLES = Object.fromEntries(
  PLANETS.map((planet) => [planet.key, planet.default_area])
);

function create_empty_times() {
  return Object.fromEntries(ELEMENT_KEYS.map((element_key) => [element_key, '']));
}

const state = {
  planet_click_order: [],
  area_titles: { ...DEFAULT_AREA_TITLES },
  element_times: create_empty_times()
};

function find_planet(planet_key) {
  return PLANETS.find((planet) => planet.key === planet_key) || null;
}

function get_area_input(planet_key) {
  return document.getElementById(`title_${planet_key}`);
}

function get_time_input(element_key) {
  return document.getElementById(`time_${element_key}`);
}

function get_area_title(planet_key) {
  return String(state.area_titles[planet_key] || '').trim();
}

function get_selection_state(planet_key) {
  const order_index = state.planet_click_order.indexOf(planet_key);
  const is_pressed = order_index >= 0;
  const planet = find_planet(planet_key);
  const planet_label = planet ? planet.label : planet_key;
  const aria_label = planet_label + (is_pressed ? ` ${order_index + 1}番目` : ' 未選択');
  return { order_index, is_pressed, aria_label };
}

function extract_time_digits(raw_value) {
  return String(raw_value || '').replace(/\D/g, '').slice(0, 4);
}

function format_time_text(raw_value) {
  const digits = extract_time_digits(raw_value);
  if (digits.length < 4) return digits;

  return digits.slice(0, 2) + ':' + digits.slice(2);
}

function snap_minutes(raw_minutes) {
  const snapped = Math.round(raw_minutes / MINUTE_STEP) * MINUTE_STEP;
  return Math.min(snapped, MAX_MINUTES);
}

function normalize_time_value(raw_value) {
  const digits = extract_time_digits(raw_value);
  if (!digits) return '';

  const hours = Math.min(Number(digits.slice(0, -2) || 0), MAX_HOURS);
  const minutes = snap_minutes(Number(digits.slice(-2)));
  return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
}

function set_time_input_value(input, value) {
  if (!input || input.value === value) return;

  const is_focused = document.activeElement === input;
  input.value = value;
  if (!is_focused) return;

  try {
    input.setSelectionRange(value.length, value.length);
  } catch (e) {}
}

function handle_time_keydown(event, input) {
  if (event.key !== 'Enter') return;

  event.preventDefault();
  input.blur();
}

function select_time_input_text(input) {
  try {
    input.select();
  } catch (e) {}
}

function write_time_inputs_from_state() {
  ELEMENTS.forEach((element) => {
    const input = get_time_input(element.key);
    if (!input || document.activeElement === input) return;

    set_time_input_value(input, state.element_times[element.key] || '');
  });
}

function handle_time_input(element_key, raw_value) {
  const digits = extract_time_digits(raw_value);

  set_time_input_value(get_time_input(element_key), format_time_text(raw_value));
  if (digits.length < 3) return;

  const normalized = normalize_time_value(digits);
  if (state.element_times[element_key] === normalized) return;

  state.element_times[element_key] = normalized;
  room_sync.sync_current_state();
}

function commit_time_input(element_key) {
  const input = get_time_input(element_key);
  const normalized = normalize_time_value(input ? input.value : state.element_times[element_key]);
  const is_changed = state.element_times[element_key] !== normalized;

  state.element_times[element_key] = normalized;
  set_time_input_value(input, normalized);
  if (!is_changed) return;

  room_sync.sync_current_state();
}

function render_time_grid() {
  const grid = document.getElementById('timeGrid');
  if (!grid) return;

  grid.innerHTML = ELEMENTS.map((element) => `
    <div class="time-card" data-element="${element.key}">
      <span class="time-symbol">${element.symbol}</span>
      <div class="time-info">
        <input id="time_${element.key}" class="time-input" type="text" inputmode="numeric" placeholder="HH:MM" value="${state.element_times[element.key] || ''}" aria-label="${element.key}に対応する時刻" />
      </div>
    </div>
  `).join('');

  ELEMENTS.forEach((element) => {
    const input = get_time_input(element.key);
    if (!input) return;
    input.addEventListener('input', () => handle_time_input(element.key, input.value));
    input.addEventListener('click', () => select_time_input_text(input));
    input.addEventListener('keydown', (event) => handle_time_keydown(event, input));
    input.addEventListener('blur', () => commit_time_input(element.key));
  });
}

function build_sun_markup(planet) {
  return `<div class="planet-btn planet-sun" data-planet="${planet.key}" aria-hidden="true">
      <span class="planet-symbol"><span class="planet-surface"><span class="planet-texture"></span></span></span>
      <span class="planet-label">${planet.label}</span>
    </div>`;
}

function build_planet_button(planet) {
  const { order_index, is_pressed, aria_label } = get_selection_state(planet.key);

  return `
    <button type="button" class="planet-btn${is_pressed ? ' pressed' : ''}" data-planet="${planet.key}" aria-label="${aria_label}" aria-pressed="${is_pressed}">
      <span class="planet-order-badge">${is_pressed ? order_index + 1 : ''}</span>
      <span class="planet-symbol"><span class="planet-surface"><span class="planet-texture"></span></span></span>
      <span class="planet-label">${planet.label}</span>
    </button>
  `;
}

function render_planet_grid() {
  const grid = document.getElementById('planetGrid');
  if (!grid) return;

  grid.innerHTML = PLANETS
    .map((planet) => (planet.selectable ? build_planet_button(planet) : build_sun_markup(planet)))
    .join('');

  grid.querySelectorAll('button.planet-btn[data-planet]').forEach((button) => {
    button.addEventListener('click', () => handle_planet_click(button.dataset.planet));
  });
}

function update_planet_selection_ui() {
  const grid = document.getElementById('planetGrid');
  if (!grid) return;

  grid.querySelectorAll('button.planet-btn[data-planet]').forEach((button) => {
    const { order_index, is_pressed, aria_label } = get_selection_state(button.dataset.planet);
    button.classList.toggle('pressed', is_pressed);
    button.setAttribute('aria-pressed', String(is_pressed));
    button.setAttribute('aria-label', aria_label);

    const badge = button.querySelector('.planet-order-badge');
    if (badge) badge.textContent = is_pressed ? String(order_index + 1) : '';
  });
}

function handle_planet_click(planet_key) {
  const selected_index = state.planet_click_order.indexOf(planet_key);

  if (selected_index >= 0) {
    state.planet_click_order.splice(selected_index, 1);
  } else if (state.planet_click_order.length < PLANET_ORDER_LIMIT) {
    state.planet_click_order.push(planet_key);
  } else {
    return;
  }

  render_planet_views();
  room_sync.sync_current_state();
}

function build_order_item(index) {
  const planet_key = state.planet_click_order[index];
  const planet = planet_key ? find_planet(planet_key) : null;
  const sequence = index + 1;

  if (!planet) {
    return `<li class="order-item is-empty"><span class="seq">${sequence}</span><span class="order-planet">—</span></li>`;
  }

  const area_title = get_area_title(planet_key);

  return `<li class="order-item">
      <span class="seq">${sequence}</span>
      <span class="order-planet">${escape_html(planet.label)}</span>
      <span class="order-area ${area_title ? '' : 'empty'}">${escape_html(area_title)}</span>
    </li>`;
}

function render_order_display() {
  const list = document.getElementById('orderList');
  if (!list) return;

  list.innerHTML = SELECTABLE_PLANETS.map((_, index) => build_order_item(index)).join('');
}

function render_planet_views() {
  update_planet_selection_ui();
  render_order_display();
}

function load_area_titles() {
  try {
    const raw_value = localStorage.getItem(AREA_TITLE_STORAGE_KEY);
    const stored = raw_value ? JSON.parse(raw_value) : null;
    if (!stored) return { ...DEFAULT_AREA_TITLES };

    const titles = { ...DEFAULT_AREA_TITLES };
    PLANETS.forEach((planet) => {
      const area_title = String(stored[planet.key] || '').trim();
      if (area_title && area_title !== planet.label) titles[planet.key] = area_title;
    });
    return titles;
  } catch (e) {
    return { ...DEFAULT_AREA_TITLES };
  }
}

function save_area_titles(titles) {
  state.area_titles = titles;
  try {
    localStorage.setItem(AREA_TITLE_STORAGE_KEY, JSON.stringify(titles));
  } catch (e) {}
}

function reset_area_titles() {
  state.area_titles = { ...DEFAULT_AREA_TITLES };
  try {
    localStorage.removeItem(AREA_TITLE_STORAGE_KEY);
  } catch (e) {}
}

function render_area_title_fields() {
  const container = document.getElementById('areaTitleEditor');
  if (!container) return;

  container.innerHTML = PLANETS.map((planet) => `
    <div>
      <label class="menu-label" for="title_${planet.key}">${planet.label}</label>
      <input id="title_${planet.key}" class="menu-title-input" type="text" maxlength="20" placeholder="${planet.default_area}" />
    </div>
  `).join('');
}

function read_area_title_inputs() {
  return Object.fromEntries(PLANETS.map((planet) => {
    const input = get_area_input(planet.key);
    const area_title = input ? input.value.trim() : '';
    return [planet.key, area_title || planet.default_area];
  }));
}

function write_area_title_inputs() {
  PLANETS.forEach((planet) => {
    const input = get_area_input(planet.key);
    if (!input) return;

    const area_title = get_area_title(planet.key);
    input.value = area_title === planet.default_area ? '' : area_title;
    input.placeholder = planet.default_area;
  });
}

function set_area_title_editor_visible(is_visible) {
  document.getElementById('areaTitleEditor')?.classList.toggle('hidden', !is_visible);
  document.getElementById('areaTitleActions')?.classList.toggle('hidden', !is_visible);

  const trigger = document.getElementById('showAreaTitleEditorBtn');
  if (trigger) trigger.hidden = is_visible;
}

function apply_area_title_change() {
  set_area_title_editor_visible(false);
  set_menu_open(MENU_PANEL_ID, false);
  write_area_title_inputs();
  render_planet_views();
}

function bind_area_title_editor() {
  const show_btn = document.getElementById('showAreaTitleEditorBtn');
  const save_btn = document.getElementById('saveAreaTitleBtn');
  const reset_btn = document.getElementById('resetAreaTitleBtn');

  show_btn?.addEventListener('click', () => {
    write_area_title_inputs();
    set_area_title_editor_visible(true);
  });

  save_btn?.addEventListener('click', () => {
    save_area_titles(read_area_title_inputs());
    apply_area_title_change();
  });

  reset_btn?.addEventListener('click', () => {
    reset_area_titles();
    apply_area_title_change();
  });
}

function reset_planet_order({ sync = true } = {}) {
  state.planet_click_order = [];
  render_planet_views();
  if (sync) room_sync.sync_current_state();
}

function reset_element_times({ sync = true } = {}) {
  state.element_times = create_empty_times();
  write_time_inputs_from_state();
  if (sync) room_sync.sync_current_state();
}

function reset_state({ sync = true } = {}) {
  reset_planet_order({ sync: false });
  reset_element_times({ sync });
}

function has_any_value(values) {
  return Boolean(values) && Object.values(values).some((value) => Boolean(value));
}

function apply_remote_state(payload) {
  const incoming_order = Array.isArray(payload?.planet_click_order) ? payload.planet_click_order : [];
  const incoming_times = payload?.element_times || {};

  const is_empty_payload = !payload
    || (incoming_order.length === 0 && !has_any_value(incoming_times));

  if (is_empty_payload) {
    reset_state({ sync: false });
    return;
  }

  state.planet_click_order = incoming_order
    .filter((planet_key) => SELECTABLE_PLANET_KEYS.has(planet_key))
    .slice(0, PLANET_ORDER_LIMIT);

  state.element_times = Object.fromEntries(
    ELEMENTS.map((element) => [element.key, normalize_time_value(incoming_times[element.key])])
  );

  write_time_inputs_from_state();
  render_planet_views();
}

const room_sync = create_room_sync({
  room_path_prefix: 'voyageOfDespairRooms',
  url_param: 'room',
  get_state_payload: () => ({
    planet_click_order: [...state.planet_click_order],
    element_times: { ...state.element_times }
  }),
  apply_remote_state
});

function init_app() {
  state.area_titles = load_area_titles();

  render_area_title_fields();
  render_time_grid();
  render_planet_grid();
  render_order_display();
  write_area_title_inputs();
  set_area_title_editor_visible(false);

  bind_room_controls(
    {
      room_input: document.getElementById('roomIdInput'),
      join_room_btn: document.getElementById('joinRoomBtn'),
      copy_room_btn: document.getElementById('copyRoomBtn'),
      leave_room_btn: document.getElementById('leaveRoomBtn')
    },
    room_sync
  );

  bind_menu_toggle(
    document.getElementById('menuToggleBtn'),
    document.getElementById('menuCloseBtn'),
    MENU_PANEL_ID,
    () => set_area_title_editor_visible(false)
  );
  bind_show_home_button(document.getElementById('showHomeBtn'));
  bind_modal_toggle(document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');

  bind_area_title_editor();

  document.getElementById('resetPlanetBtn')?.addEventListener('click', () => reset_planet_order());
  document.getElementById('resetTimeBtn')?.addEventListener('click', () => reset_element_times());

  room_sync.init();
}

document.addEventListener('DOMContentLoaded', init_app);
