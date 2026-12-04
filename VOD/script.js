import { create_room_sync, bind_room_controls } from '../shared/room.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';
import { mount_planet_spheres } from './sphere.js';

const MENU_PANEL_ID = 'menuPanel';
const AREA_TITLE_STORAGE_KEY = 'voyageOfDespairPlanetAreas';
const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const MAX_MINUTES = 60 - MINUTE_STEP;

const PLANETS = {
  Sun: { label: '太陽', default_area: '太陽' },
  Moon: { label: '月', default_area: '下層大階段' },
  Mercury: { label: '水星', default_area: '郵便室' },
  Venus: { label: '金星', default_area: 'スウィートルーム' },
  Mars: { label: '火星', default_area: 'ボイラー室' },
  Jupiter: { label: '木星', default_area: '機関室' },
  Saturn: { label: '土星', default_area: 'ブリッジ' },
  Uranus: { label: '天王星', default_area: '特等室' },
  Neptune: { label: '海王星', default_area: '後部甲板' }
};
const PLANET_ENTRIES = Object.entries(PLANETS);
const SELECTABLE_PLANETS = new Set(Object.keys(PLANETS).filter((key) => key !== 'Sun'));
const ELEMENTS = [['Air', '🜁'], ['Fire', '🜂'], ['Earth', '🜃'], ['Water', '🜄']];

function map_times(value_for) {
  return Object.fromEntries(ELEMENTS.map(([key]) => [key, value_for(key)]));
}

function map_area_titles(value_for) {
  return Object.fromEntries(PLANET_ENTRIES.map(([key, { default_area }]) => {
    const value = value_for(key);
    return [key, (typeof value === 'string' && value.trim()) || default_area];
  }));
}

const state = {
  planet_order: [],
  area_titles: map_area_titles(() => ''),
  element_times: map_times(() => '')
};

function get_time_digits(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10))
    .replace(/\D/g, '').slice(0, 4);
}

function normalize_time(digits) {
  if (!digits) return '';

  const hours = Math.min(Number(digits.slice(0, -2)), MAX_HOURS);
  const minutes = Math.min(Math.round(Number(digits.slice(-2)) / MINUTE_STEP) * MINUTE_STEP, MAX_MINUTES);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function set_input_value(input, value) {
  if (input.value !== value) input.value = value;
}

function mount_time_grid(grid, sync) {
  grid.innerHTML = ELEMENTS.map(([key, symbol]) => `
    <div class="time-card" data-element="${key}">
      <span class="time-symbol">${symbol}</span>
      <input class="time-input" type="text" inputmode="numeric" placeholder="HH:MM" data-element="${key}" aria-label="${key}に対応する時刻" />
    </div>
  `).join('');

  const inputs = grid.querySelectorAll('.time-input');
  const edited_inputs = new Set();
  for (const input of inputs) {
    const key = input.dataset.element;

    function share_time(digits) {
      const time = normalize_time(digits);
      if (state.element_times[key] !== time) {
        state.element_times[key] = time;
        sync();
      }
      return time;
    }

    input.addEventListener('click', () => input.select());
    input.addEventListener('input', (event) => {
      edited_inputs.add(input);
      if (event.isComposing) return;
      const digits = get_time_digits(input.value);
      set_input_value(input, digits.length === 4 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits);
      if (digits.length >= 3) share_time(digits);
    });
    input.addEventListener('blur', () => {
      if (edited_inputs.delete(input)) set_input_value(input, share_time(get_time_digits(input.value)));
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      input.blur();
    });
  }

  return (force = false) => {
    if (force) edited_inputs.clear();
    for (const input of inputs) {
      if (!edited_inputs.has(input)) set_input_value(input, state.element_times[input.dataset.element]);
    }
  };
}

function build_planet_markup([key, { label }]) {
  const body = `<span class="planet-symbol"><span class="planet-surface"></span></span>
    <span class="planet-label">${label}</span>`;
  if (key === 'Sun') return `<div class="planet-btn planet-sun" data-planet="${key}" aria-hidden="true">${body}</div>`;
  return `<button type="button" class="planet-btn" data-planet="${key}">
    <span class="planet-order-badge" aria-hidden="true"></span>${body}
  </button>`;
}

function mount_planet_grid(grid, list, sync) {
  grid.innerHTML = PLANET_ENTRIES.map(build_planet_markup).join('');
  list.innerHTML = Array.from(SELECTABLE_PLANETS, (_, index) => `
    <li class="order-item is-empty"><span class="seq">${index + 1}</span><span class="order-planet">—</span><span class="order-area" hidden></span></li>
  `).join('');

  const buttons = [...grid.querySelectorAll('button[data-planet]')].map((button) => {
    const key = button.dataset.planet;
    button.addEventListener('click', () => {
      const index = state.planet_order.indexOf(key);
      if (index === -1) state.planet_order.push(key);
      else state.planet_order.splice(index, 1);
      render_order();
      sync();
    });
    return { key, button, badge: button.querySelector('.planet-order-badge') };
  });
  const rows = [...list.children].map((row) => {
    const [, name, area] = row.children;
    return { row, name, area };
  });

  function set_text(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function render_order() {
    const positions = new Map(state.planet_order.map((key, index) => [key, index + 1]));
    for (const { key, button, badge } of buttons) {
      const position = positions.get(key);
      button.classList.toggle('pressed', Boolean(position));
      button.setAttribute('aria-pressed', String(Boolean(position)));
      button.setAttribute('aria-label', `${PLANETS[key].label} ${position ? `${position}番目` : '未選択'}`);
      set_text(badge, position ? String(position) : '');
    }
    rows.forEach(({ row, name, area }, index) => {
      const key = state.planet_order[index];
      row.classList.toggle('is-empty', !key);
      area.hidden = !key;
      set_text(name, key ? PLANETS[key].label : '—');
      set_text(area, key ? state.area_titles[key] : '');
    });
  }

  render_order();
  mount_planet_spheres(grid);
  return render_order;
}

function mount_area_editor(render_order) {
  const editor = document.getElementById('areaTitleEditor');
  const actions = document.getElementById('areaTitleActions');
  const trigger = document.getElementById('showAreaTitleEditorBtn');
  editor.innerHTML = PLANET_ENTRIES.map(([key, { label, default_area }]) => `
    <div>
      <label class="menu-label" for="title_${key}">${label}</label>
      <input id="title_${key}" class="menu-title-input" type="text" maxlength="20" placeholder="${default_area}" />
    </div>
  `).join('');

  function toggle_editor(is_open) {
    editor.classList.toggle('hidden', !is_open);
    actions.classList.toggle('hidden', !is_open);
    trigger.hidden = is_open;
  }

  function save_area_titles(reset = false) {
    state.area_titles = map_area_titles((key) => reset ? '' : document.getElementById(`title_${key}`).value);
    try {
      if (reset) localStorage.removeItem(AREA_TITLE_STORAGE_KEY);
      else localStorage.setItem(AREA_TITLE_STORAGE_KEY, JSON.stringify(state.area_titles));
    } catch { }
    set_menu_open(MENU_PANEL_ID, false);
    toggle_editor(false);
    render_order();
  }

  trigger.addEventListener('click', () => {
    for (const [key, { default_area }] of PLANET_ENTRIES) {
      const title = state.area_titles[key];
      document.getElementById(`title_${key}`).value = title === default_area ? '' : title;
    }
    toggle_editor(true);
  });
  document.getElementById('saveAreaTitleBtn').addEventListener('click', () => save_area_titles());
  document.getElementById('resetAreaTitleBtn').addEventListener('click', () => save_area_titles(true));
  const menu_toggle = document.getElementById('menuToggleBtn');
  bind_menu_toggle(menu_toggle, document.getElementById('menuCloseBtn'), MENU_PANEL_ID);
  menu_toggle.addEventListener('click', () => {
    if (menu_toggle.getAttribute('aria-expanded') === 'true') toggle_editor(false);
  });
}

function init_app() {
  try {
    const stored = JSON.parse(localStorage.getItem(AREA_TITLE_STORAGE_KEY));
    state.area_titles = map_area_titles((key) => stored?.[key]);
  } catch { }

  const room_sync = create_room_sync({
    room_path_prefix: 'voyageOfDespairRooms',
    url_param: 'room',
    get_state_payload: () => ({
      planet_click_order: [...state.planet_order],
      element_times: { ...state.element_times }
    }),
    apply_remote_state(payload) {
      const order = Array.isArray(payload?.planet_click_order) ? payload.planet_click_order : [];
      state.planet_order = [...new Set(order)].filter((key) => SELECTABLE_PLANETS.has(key));
      state.element_times = map_times((key) => normalize_time(get_time_digits(payload?.element_times?.[key])));
      render_order();
      render_times();
    }
  });

  const { sync_current_state } = room_sync;
  const render_times = mount_time_grid(document.getElementById('timeGrid'), sync_current_state);
  const render_order = mount_planet_grid(
    document.getElementById('planetGrid'), document.getElementById('orderList'), sync_current_state
  );
  mount_area_editor(render_order);
  document.getElementById('resetPlanetBtn').addEventListener('click', () => {
    state.planet_order = [];
    render_order();
    sync_current_state();
  });
  document.getElementById('resetTimeBtn').addEventListener('click', () => {
    state.element_times = map_times(() => '');
    render_times(true);
    sync_current_state();
  });

  bind_room_controls({
    room_input: document.getElementById('roomIdInput'),
    join_room_btn: document.getElementById('joinRoomBtn'),
    copy_room_btn: document.getElementById('copyRoomBtn'),
    leave_room_btn: document.getElementById('leaveRoomBtn')
  }, room_sync);
  bind_show_home_button(document.getElementById('showHomeBtn'));
  bind_modal_toggle(document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');
  room_sync.init();
}

document.addEventListener('DOMContentLoaded', init_app);