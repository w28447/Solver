import { create_room_sync, bind_room_controls, ROOM_MEMBER_COLORS, get_member_color } from '../shared/room.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';
import { mount_planet_spheres } from './sphere.js';
import { show_toast } from '../shared/utils.js';

const MENU_PANEL_ID = 'menuPanel';
const AREA_TITLE_STORAGE_KEY = 'voyageOfDespairPlanetAreas';
const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const MAX_MINUTES = 60 - MINUTE_STEP;
const ASSIGN_LOCK_MS = 700;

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
  planet_assignments: {},
  members: {},
  member_id: null,
  color_members: {},
  state_loaded: false,
  assignment_color_slot: null,
  area_titles: map_area_titles(() => ''),
  element_times: map_times(() => '')
};

function normalize_assignment_slot(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return -1;
  if (value === '') return -1;
  const slot = Number(value);
  return Number.isInteger(slot) && slot >= 0 && slot < ROOM_MEMBER_COLORS.length ? slot : -1;
}

function normalize_assignment_slots(value) {
  const list = Array.isArray(value) ? value : [value];
  const slots = [];
  for (const item of list) {
    const slot = normalize_assignment_slot(item);
    if (slot >= 0 && !slots.includes(slot)) slots.push(slot);
  }
  return slots.sort((a, b) => a - b);
}

function sanitize_planet_assignments(raw) {
  const result = {};
  for (const key of state.planet_order) {
    const entry = raw && typeof raw === 'object' ? raw[key] : null;
    if (!entry || typeof entry !== 'object') continue;
    result[key] = {
      shooter: normalize_assignment_slots(entry.shooter),
      picker: normalize_assignment_slots(entry.picker)
    };
  }
  return result;
}

function get_member_display_name(member) {
  const name = String((member || {}).name || '').trim();
  return name || '名前未取得';
}

function sanitize_color_members(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object') return result;

  for (let slot = 0; slot < ROOM_MEMBER_COLORS.length; slot += 1) {
    const entry = raw[slot];
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id && !name) continue;
    result[slot] = { id, name: name || '名前未取得' };
  }
  return result;
}

function get_member_for_color(slot) {
  for (const member of Object.values(state.members || {})) {
    if (normalize_assignment_slot((member || {}).color) === slot) return member;
  }
  return null;
}

function get_color_display_name(slot, member = get_member_for_color(slot)) {
  if (member) return get_member_display_name(member);
  const history = state.color_members[slot];
  return history && history.name ? history.name : '不明';
}

function get_self_color_slot() {
  const member = state.member_id ? (state.members || {})[state.member_id] : null;
  return normalize_assignment_slot((member || {}).color);
}

function has_color_entry(slot) {
  return Boolean(get_member_color(slot) && (get_member_for_color(slot) || state.color_members[slot]));
}

function get_active_assignment_slot() {
  const self_slot = get_self_color_slot();
  const selected = state.assignment_color_slot;

  if (Number.isInteger(selected) && selected >= 0 && selected < ROOM_MEMBER_COLORS.length && has_color_entry(selected)) {
    if (selected === self_slot) {
      state.assignment_color_slot = null;
      return self_slot;
    }
    return selected;
  }

  if (selected != null) state.assignment_color_slot = null;
  return self_slot;
}

let request_assignment_lock = null;
let request_assignment_write = null;

function select_legend_color(slot, on_change) {
  const self_slot = get_self_color_slot();
  if (slot === self_slot || state.assignment_color_slot === slot) {
    state.assignment_color_slot = null;
  } else {
    state.assignment_color_slot = slot;
  }
  on_change();
}

async function toggle_assignment(planet_key, role, slot, on_change) {
  if (slot < 0) return;
  if (typeof request_assignment_lock !== 'function') return;

  const result = await request_assignment_lock(planet_key, role, ASSIGN_LOCK_MS);
  if (!result || !result.committed) return;
  if (!state.planet_order.includes(planet_key)) return;

  const entry = get_assignment_entry(planet_key);
  const assigned = entry[role];
  const index = assigned.indexOf(slot);
  if (index === -1) {
    assigned.push(slot);
    assigned.sort((a, b) => a - b);
  } else {
    assigned.splice(index, 1);
  }
  on_change(assigned);
}

function clear_color_assignments(slot) {
  let changed = false;
  for (const key of state.planet_order) {
    const entry = get_assignment_entry(key);
    for (const role of ['shooter', 'picker']) {
      const before = entry[role].length;
      entry[role] = entry[role].filter((value) => value !== slot);
      if (entry[role].length !== before) changed = true;
    }
  }
  return changed;
}

function reconcile_color_members(members = state.members) {
  const current_by_slot = new Map();
  for (const [id, member] of Object.entries(members || {})) {
    const slot = normalize_assignment_slot((member || {}).color);
    if (slot < 0) continue;
    current_by_slot.set(slot, { id, name: get_member_display_name(member) });
  }

  let changed = false;
  for (let slot = 0; slot < ROOM_MEMBER_COLORS.length; slot += 1) {
    const current = current_by_slot.get(slot);
    if (!current) continue;
    const previous = state.color_members[slot];
    if (previous && previous.id && previous.id !== current.id) {
      if (clear_color_assignments(slot)) changed = true;
      if (state.assignment_color_slot === slot) state.assignment_color_slot = null;
    }
    if (!previous || previous.id !== current.id || previous.name !== current.name) {
      state.color_members[slot] = current;
      changed = true;
    }
  }
  return changed;
}

function get_assignment_entry(planet_key) {
  const current = state.planet_assignments[planet_key] || {};
  const entry = {
    shooter: normalize_assignment_slots(current.shooter),
    picker: normalize_assignment_slots(current.picker)
  };
  state.planet_assignments[planet_key] = entry;
  return entry;
}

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

function fill_assign_slot(button, role, value, planet_label) {
  const slots = normalize_assignment_slots(value);
  const entries = [];
  for (const slot of slots) {
    const color = get_member_color(slot);
    if (!color) continue;
    const member = get_member_for_color(slot);
    entries.push({ color, member, name: get_color_display_name(slot, member) });
  }

  const single_color = entries.length === 1 ? entries[0].color.value : null;
  button.style.setProperty('--member-color', single_color || '#94a3b8');
  button.classList.toggle('is-set', entries.length > 0);
  button.textContent = '';

  const role_label = document.createElement('span');
  role_label.className = 'assign-slot-role';
  role_label.textContent = role === 'shooter' ? '撃' : '拾';
  role_label.title = role === 'shooter' ? '撃つ人' : '拾う人';

  const value_node = document.createElement('span');
  value_node.className = 'assign-slot-value';

  if (entries.length === 0) {
    value_node.textContent = '—';
  } else {
    for (const entry of entries) {
      const dot = document.createElement('span');
      dot.className = 'assign-slot-dot';
      dot.style.setProperty('--member-color', entry.color.value);
      dot.title = entry.name;
      if (!entry.member) dot.classList.add('is-absent');
      value_node.append(dot);
    }
  }

  button.append(role_label, value_node);

  const role_name = role === 'shooter' ? '撃つ人' : '拾う人';
  const state_label = entries.length
    ? entries.map((entry) => entry.name).join('、')
    : '未設定';
  button.setAttribute('aria-label', `${planet_label}の${role_name}: ${state_label}`);
  button.setAttribute('aria-pressed', 'false');
}

function render_color_legend(on_change) {
  const container = document.getElementById('orderColorLegend');
  if (!container) return;
  container.textContent = '';

  const self_slot = get_self_color_slot();
  const active_slot = get_active_assignment_slot();

  for (let slot = 0; slot < ROOM_MEMBER_COLORS.length; slot += 1) {
    const color = get_member_color(slot);
    if (!color) continue;
    const member = get_member_for_color(slot);
    const history = state.color_members[slot];
    if (!member && !history) continue;

    const name = get_color_display_name(slot, member);
    const is_self = self_slot >= 0 && slot === self_slot;
    const is_active = slot === active_slot;
    let action = '押すとこの色を設定する色に切り替える。';
    if (is_active) {
      action = is_self ? '自分の色。' : '設定する色に選択中。押すと自分に戻す。';
    } else if (is_self) {
      action = '押すと自分の色に戻す。';
    }

    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'order-legend-item';
    item.style.setProperty('--member-color', color.value);
    if (!member) item.classList.add('is-left');
    item.setAttribute('aria-pressed', String(is_active));
    item.setAttribute('aria-label', `${color.label} ${name}。${action}`);

    const dot = document.createElement('span');
    dot.className = 'order-legend-dot';
    dot.setAttribute('aria-hidden', 'true');

    const color_label = document.createElement('span');
    color_label.className = 'order-legend-color';
    color_label.textContent = color.label;

    const name_label = document.createElement('span');
    name_label.className = 'order-legend-name';
    name_label.textContent = name;

    const label = document.createElement('span');
    label.className = 'order-legend-label';
    label.append(color_label, name_label);

    item.append(dot, label);
    item.classList.toggle('is-active', is_active);
    item.addEventListener('click', () => {
      select_legend_color(slot, on_change);
    });
    container.append(item);
  }
}

function create_order_row(seq_number, on_toggle) {
  const row = document.createElement('li');
  row.className = 'order-item is-empty';

  const seq = document.createElement('span');
  seq.className = 'seq';
  seq.textContent = String(seq_number);

  const name = document.createElement('span');
  name.className = 'order-planet';
  name.textContent = '—';

  const area = document.createElement('span');
  area.className = 'order-area';
  area.hidden = true;

  const assigns = document.createElement('span');
  assigns.className = 'order-assign';
  assigns.hidden = true;

  const slots = {};
  for (const role of ['shooter', 'picker']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'assign-slot';
    button.dataset.role = role;
    button.addEventListener('click', () => {
      const planet_key = row.dataset.planet;
      if (!planet_key) return;
      on_toggle(planet_key, role);
    });
    assigns.append(button);
    slots[role] = button;
  }

  row.append(seq, name, area, assigns);
  return { row, name, area, assigns, slots };
}

function mount_planet_grid(grid, list, sync) {
  grid.innerHTML = PLANET_ENTRIES.map(build_planet_markup).join('');
  list.innerHTML = '';
  function assign_role(planet_key, role) {
    const slot = get_active_assignment_slot();
    if (slot < 0) {
      show_toast(
        state.member_id
          ? '色がまだ割り当てられていません'
          : 'ルームに参加すると色で設定できます',
        { type: 'info' }
      );
      return;
    }
    void toggle_assignment(planet_key, role, slot, (assigned) => {
      render_order();
      if (typeof request_assignment_write === 'function') {
        void request_assignment_write(planet_key, role, assigned);
      } else {
        sync(true);
      }
    });
  }

  const rows = Array.from(SELECTABLE_PLANETS, (_, index) => {
    const entry = create_order_row(index + 1, assign_role);
    list.append(entry.row);
    return entry;
  });

  const buttons = [...grid.querySelectorAll('button[data-planet]')].map((button) => {
    const key = button.dataset.planet;
    button.addEventListener('click', () => {
      const index = state.planet_order.indexOf(key);
      if (index === -1) {
        state.planet_order.push(key);
        if (!state.planet_assignments[key]) {
          state.planet_assignments[key] = { shooter: [], picker: [] };
        }
      } else {
        state.planet_order.splice(index, 1);
        delete state.planet_assignments[key];
      }
      render_order();
      sync();
    });
    return { key, button, badge: button.querySelector('.planet-order-badge') };
  });
  function set_text(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function render_order() {
    const active_slot = get_active_assignment_slot();
    const active_name = active_slot >= 0 ? get_color_display_name(active_slot) : '';
    const positions = new Map(state.planet_order.map((key, index) => [key, index + 1]));
    for (const { key, button, badge } of buttons) {
      const position = positions.get(key);
      button.classList.toggle('pressed', Boolean(position));
      button.setAttribute('aria-pressed', String(Boolean(position)));
      button.setAttribute('aria-label', `${PLANETS[key].label} ${position ? `${position}番目` : '未選択'}`);
      set_text(badge, position ? String(position) : '');
    }
    rows.forEach(({ row, name, area, assigns, slots }, index) => {
      const key = state.planet_order[index];
      row.classList.toggle('is-empty', !key);
      row.dataset.planet = key || '';
      area.hidden = !key;
      assigns.hidden = !key;
      set_text(name, key ? PLANETS[key].label : '—');
      set_text(area, key ? state.area_titles[key] : '');
      if (!key) return;

      const assignment = get_assignment_entry(key);
      for (const role of ['shooter', 'picker']) {
        fill_assign_slot(slots[role], role, assignment[role], PLANETS[key].label);
        const is_assigned = active_slot >= 0 && assignment[role].includes(active_slot);
        slots[role].setAttribute('aria-pressed', String(is_assigned));
        slots[role].setAttribute(
          'aria-label',
          `${slots[role].getAttribute('aria-label')}。${
            active_name ? `タップで${active_name}を追加または解除` : '設定できる色がありません'
          }`
        );
      }
    });
    render_color_legend(render_order);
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
    on_room_ready() {
      state.color_members = {};
      state.state_loaded = false;
      state.assignment_color_slot = null;
    },
    get_state_payload: () => ({
      planet_click_order: [...state.planet_order],
      planet_assignments: Object.fromEntries(
        state.planet_order.map((key) => {
          const entry = state.planet_assignments[key] || {};
          return [key, {
            shooter: normalize_assignment_slots(entry.shooter),
            picker: normalize_assignment_slots(entry.picker)
          }];
        })
      ),
      color_members: Object.fromEntries(
        Object.entries(state.color_members).map(([slot, entry]) => [
          slot,
          { id: String(entry?.id || ''), name: String(entry?.name || '') }
        ])
      ),
      element_times: { ...state.element_times }
    }),
    apply_remote_state(payload) {
      const order = Array.isArray(payload?.planet_click_order) ? payload.planet_click_order : [];
      state.planet_order = [...new Set(order)].filter((key) => SELECTABLE_PLANETS.has(key));
      state.planet_assignments = sanitize_planet_assignments(payload?.planet_assignments);
      state.color_members = payload && Object.prototype.hasOwnProperty.call(payload, 'color_members')
        ? sanitize_color_members(payload.color_members)
        : state.color_members;
      state.element_times = map_times((key) => normalize_time(get_time_digits(payload?.element_times?.[key])));
      state.state_loaded = true;
      const changed = reconcile_color_members();
      render_order();
      render_times();
      if (changed) queueMicrotask(() => sync_current_state());
    },
    on_members_change(members, member_id) {
      state.members = members || {};
      state.member_id = member_id || null;
      const changed = state.state_loaded ? reconcile_color_members(state.members) : false;
      render_order();
      if (changed) sync_current_state();
    }
  });

  const { sync_current_state } = room_sync;
  request_assignment_lock = room_sync.acquire_assignment_lock;
  request_assignment_write = room_sync.update_assignment;
  const render_times = mount_time_grid(document.getElementById('timeGrid'), sync_current_state);
  const render_order = mount_planet_grid(
    document.getElementById('planetGrid'), document.getElementById('orderList'), sync_current_state
  );
  mount_area_editor(render_order);
  document.getElementById('resetPlanetBtn').addEventListener('click', () => {
    state.planet_order = [];
    state.planet_assignments = {};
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