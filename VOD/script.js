import { create_room_sync, bind_room_controls } from '../shared/room.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';
import { escape_html } from '../shared/utils.js';
import { mount_planet_spheres } from './sphere.js';

const MENU_PANEL_ID = 'menuPanel';
const AREA_TITLE_STORAGE_KEY = 'voyageOfDespairPlanetAreas';
const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const MAX_MINUTES = 60 - MINUTE_STEP;

const PLANETS = [
  { key: 'Sun', label: '太陽', default_area: '太陽', selectable: false },
  { key: 'Moon', label: '月', default_area: '下層大階段', selectable: true },
  { key: 'Mercury', label: '水星', default_area: '郵便室', selectable: true },
  { key: 'Venus', label: '金星', default_area: 'スウィートルーム', selectable: true },
  { key: 'Mars', label: '火星', default_area: 'ボイラー室', selectable: true },
  { key: 'Jupiter', label: '木星', default_area: '機関室', selectable: true },
  { key: 'Saturn', label: '土星', default_area: 'ブリッジ', selectable: true },
  { key: 'Uranus', label: '天王星', default_area: '特等室', selectable: true },
  { key: 'Neptune', label: '海王星', default_area: '後部甲板', selectable: true }
];

const ELEMENTS = [
  { key: 'Air', symbol: '🜁' },
  { key: 'Fire', symbol: '🜂' },
  { key: 'Earth', symbol: '🜃' },
  { key: 'Water', symbol: '🜄' }
];

const PLANET_BY_KEY = new Map(PLANETS.map((planet) => [planet.key, planet]));
const SELECTABLE_PLANET_KEYS = new Set(PLANETS.filter((planet) => planet.selectable).map((planet) => planet.key));
const PLANET_ORDER_LIMIT = SELECTABLE_PLANET_KEYS.size;
const ELEMENT_KEYS = ELEMENTS.map((element) => element.key);
const DEFAULT_AREA_TITLES = Object.fromEntries(PLANETS.map((planet) => [planet.key, planet.default_area]));

const state = {
  planet_click_order: [],
  area_titles: { ...DEFAULT_AREA_TITLES },
  element_times: create_empty_times()
};

const planet_buttons = new Map();
let order_display_html = '';

function create_empty_times() {
  return Object.fromEntries(ELEMENT_KEYS.map((element_key) => [element_key, '']));
}

function bind_delegated_event(root, event_type, selector, handler) {
  root?.addEventListener(event_type, (event) => {
    const target = event.target.closest?.(selector);
    if (target) handler(target, event);
  });
}

function extract_time_digits(raw_value) {
  return String(raw_value || '').replace(/\D/g, '').slice(0, 4);
}

function normalize_time_value(raw_value) {
  const digits = extract_time_digits(raw_value);
  if (!digits) return '';

  const hours = Math.min(Number(digits.slice(0, -2) || 0), MAX_HOURS);
  const minutes = Math.min(Math.round(Number(digits.slice(-2)) / MINUTE_STEP) * MINUTE_STEP, MAX_MINUTES);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function set_time_input_value(input, value) {
  if (input.value !== value) input.value = value;
}

function update_element_time(element_key, value) {
  if (state.element_times[element_key] === value) return;

  state.element_times[element_key] = value;
  room_sync.sync_current_state();
}

function handle_time_input(input) {
  const digits = extract_time_digits(input.value);

  set_time_input_value(input, digits.length < 4 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`);
  if (digits.length >= 3) update_element_time(input.dataset.element, normalize_time_value(digits));
}

function commit_time_input(input) {
  const normalized = normalize_time_value(input.value);

  set_time_input_value(input, normalized);
  update_element_time(input.dataset.element, normalized);
}

function write_time_inputs_from_state() {
  document.getElementById('timeGrid')?.querySelectorAll('.time-input').forEach((input) => {
    if (document.activeElement !== input) set_time_input_value(input, state.element_times[input.dataset.element]);
  });
}

function render_time_grid() {
  const grid = document.getElementById('timeGrid');
  if (!grid) return;

  grid.innerHTML = ELEMENTS.map((element) => `
    <div class="time-card" data-element="${element.key}">
      <span class="time-symbol">${element.symbol}</span>
      <div class="time-info">
        <input class="time-input" type="text" inputmode="numeric" placeholder="HH:MM" data-element="${element.key}" value="${state.element_times[element.key]}" aria-label="${element.key}に対応する時刻" />
      </div>
    </div>
  `).join('');
}

function bind_time_grid_events() {
  const grid = document.getElementById('timeGrid');

  bind_delegated_event(grid, 'input', '.time-input', handle_time_input);
  bind_delegated_event(grid, 'click', '.time-input', (input) => input.select());
  bind_delegated_event(grid, 'focusout', '.time-input', commit_time_input);
  bind_delegated_event(grid, 'keydown', '.time-input', (input, event) => {
    if (event.key !== 'Enter') return;

    event.preventDefault();
    input.blur();
  });
}

function build_planet_markup(planet) {
  const body = `
      <span class="planet-symbol"><span class="planet-surface"></span></span>
      <span class="planet-label">${planet.label}</span>`;

  if (!planet.selectable) {
    return `<div class="planet-btn planet-sun" data-planet="${planet.key}" aria-hidden="true">${body}
    </div>`;
  }

  return `
    <button type="button" class="planet-btn" data-planet="${planet.key}">
      <span class="planet-order-badge"></span>${body}
    </button>
  `;
}

function apply_planet_button_state(button) {
  const planet_key = button.dataset.planet;
  const order_index = state.planet_click_order.indexOf(planet_key);
  const is_pressed = order_index >= 0;
  const position = is_pressed ? `${order_index + 1}番目` : '未選択';

  button.classList.toggle('pressed', is_pressed);
  button.setAttribute('aria-pressed', String(is_pressed));
  button.setAttribute('aria-label', `${PLANET_BY_KEY.get(planet_key).label} ${position}`);
  button.querySelector('.planet-order-badge').textContent = is_pressed ? String(order_index + 1) : '';
}

function render_planet_grid() {
  const grid = document.getElementById('planetGrid');
  if (!grid) return;

  grid.innerHTML = PLANETS.map(build_planet_markup).join('');

  planet_buttons.clear();
  grid.querySelectorAll('button.planet-btn[data-planet]').forEach((button) => {
    planet_buttons.set(button.dataset.planet, button);
  });
  planet_buttons.forEach(apply_planet_button_state);

  mount_planet_spheres(grid);
}

function handle_planet_click(planet_key) {
  const order = state.planet_click_order;
  const selected_index = order.indexOf(planet_key);

  if (selected_index >= 0) order.splice(selected_index, 1);
  else if (order.length < PLANET_ORDER_LIMIT) order.push(planet_key);
  else return;

  render_planet_views();
  room_sync.sync_current_state();
}

function build_order_item(index) {
  const sequence = index + 1;
  const planet_key = state.planet_click_order[index];
  const planet = PLANET_BY_KEY.get(planet_key);

  if (!planet) {
    return `<li class="order-item is-empty"><span class="seq">${sequence}</span><span class="order-planet">—</span></li>`;
  }

  const area_title = String(state.area_titles[planet_key] || '').trim();

  return `<li class="order-item">
      <span class="seq">${sequence}</span>
      <span class="order-planet">${escape_html(planet.label)}</span>
      <span class="order-area ${area_title ? '' : 'empty'}">${escape_html(area_title)}</span>
    </li>`;
}

function render_order_display() {
  const list = document.getElementById('orderList');
  if (!list) return;

  const html = Array.from({ length: PLANET_ORDER_LIMIT }, (_, index) => build_order_item(index)).join('');
  if (html === order_display_html) return;

  order_display_html = html;
  list.innerHTML = html;
}

function render_planet_views() {
  planet_buttons.forEach(apply_planet_button_state);
  render_order_display();
}

function load_area_titles() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(AREA_TITLE_STORAGE_KEY));
  } catch { }
  stored ??= {};

  return Object.fromEntries(PLANETS.map((planet) => {
    const area_title = String(stored[planet.key] || '').trim();
    return [planet.key, area_title || planet.default_area];
  }));
}

function save_area_titles(titles = null) {
  state.area_titles = titles ?? { ...DEFAULT_AREA_TITLES };
  try {
    if (titles) localStorage.setItem(AREA_TITLE_STORAGE_KEY, JSON.stringify(titles));
    else localStorage.removeItem(AREA_TITLE_STORAGE_KEY);
  } catch { }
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
    const area_title = document.getElementById(`title_${planet.key}`)?.value.trim();
    return [planet.key, area_title || planet.default_area];
  }));
}

function write_area_title_inputs() {
  PLANETS.forEach((planet) => {
    const input = document.getElementById(`title_${planet.key}`);
    if (!input) return;

    const area_title = state.area_titles[planet.key];
    input.value = area_title === planet.default_area ? '' : area_title;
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
  document.getElementById('showAreaTitleEditorBtn')?.addEventListener('click', () => {
    write_area_title_inputs();
    set_area_title_editor_visible(true);
  });

  document.getElementById('saveAreaTitleBtn')?.addEventListener('click', () => {
    save_area_titles(read_area_title_inputs());
    apply_area_title_change();
  });

  document.getElementById('resetAreaTitleBtn')?.addEventListener('click', () => {
    save_area_titles();
    apply_area_title_change();
  });
}

function reset_planet_order() {
  state.planet_click_order = [];
  render_planet_views();
}

function reset_element_times() {
  state.element_times = create_empty_times();
  write_time_inputs_from_state();
}

function bind_reset_buttons() {
  const bind_reset = (id, reset) => document.getElementById(id)?.addEventListener('click', () => {
    reset();
    room_sync.sync_current_state();
  });

  bind_reset('resetPlanetBtn', reset_planet_order);
  bind_reset('resetTimeBtn', reset_element_times);
}

function apply_remote_state(payload) {
  const incoming_order = Array.isArray(payload?.planet_click_order) ? payload.planet_click_order : [];
  const incoming_times = payload?.element_times || {};

  if (incoming_order.length === 0 && !Object.values(incoming_times).some(Boolean)) {
    reset_planet_order();
    reset_element_times();
    return;
  }

  state.planet_click_order = [...new Set(incoming_order)]
    .filter((planet_key) => SELECTABLE_PLANET_KEYS.has(planet_key))
    .slice(0, PLANET_ORDER_LIMIT);
  state.element_times = Object.fromEntries(
    ELEMENT_KEYS.map((element_key) => [element_key, normalize_time_value(incoming_times[element_key])])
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

  bind_time_grid_events();
  bind_delegated_event(
    document.getElementById('planetGrid'),
    'click',
    'button.planet-btn[data-planet]',
    (button) => handle_planet_click(button.dataset.planet)
  );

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
  bind_reset_buttons();

  room_sync.init();
}

document.addEventListener('DOMContentLoaded', init_app);