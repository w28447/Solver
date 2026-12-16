import { create_room_sync, bind_room_controls } from '../shared/room.js';
import { ROOM_MEMBER_COLORS, normalize_color_slot } from '../shared/room-members.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';
import { mount_planet_spheres } from './sphere.js';
import { show_toast, read_json_cache, write_json_cache } from '../shared/utils.js';

const MENU_PANEL_ID = 'menuPanel';
const AREA_TITLE_STORAGE_KEY = 'voyageOfDespairPlanetAreas';
const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const EMPTY_SLOTS = Object.freeze([]);

const PLANETS = {
  Sun: { label: '太陽', default_area: '太陽' },
  Moon: { label: '月', default_area: '下層大階段' },
  Mercury: { label: '水星', default_area: '郵便室' },
  Venus: { label: '金星', default_area: 'スウィートルーム' },
  Mars: { label: '火星', default_area: 'ボイラー室' },
  Jupiter: { label: '木星', default_area: '機関室' },
  Saturn: { label: '土星', default_area: 'ブリッジ' },
  Uranus: { label: '天王星', default_area: '特等室' },
  Neptune: { label: '海王星', default_area: '後部甲板' },
};
const PLANET_ENTRIES = Object.entries(PLANETS);
const SELECTABLE_PLANETS = new Set(Object.keys(PLANETS));
SELECTABLE_PLANETS.delete('Sun');
const ELEMENTS = [['Air', '🜁'], ['Fire', '🜂'], ['Earth', '🜃'], ['Water', '🜄']];
const ASSIGNMENT_ROLES = {
  shooter: '撃つ人',
  picker: '拾う人',
};
const ROLE_ENTRIES = Object.entries(ASSIGNMENT_ROLES);
function build_area_titles(titles) {
  return Object.fromEntries(PLANET_ENTRIES.map(([key, { default_area }]) => {
    const title = titles?.[key];
    return [key, (typeof title === 'string' && title.trim()) || default_area];
  }));
}

const assignment_intents = new Map();

const state = {
  planet_order: [],
  planet_assignments: {},
  members_by_slot: [],
  color_members: {},
  member_id: null,
  self_slot: -1,
  selected_slot: null,
  state_loaded: false,
  area_titles: build_area_titles(),
  element_times: build_element_times(),
};

function normalize_assignment_slots(value) {
  const slots = new Set();
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const slot = item === true ? index : normalize_color_slot(item);
      if (slot >= 0) slots.add(slot);
    });
  } else if (value && typeof value === 'object') {
    Object.keys(value).forEach((key) => {
      if (!value[key]) return;
      const slot = normalize_color_slot(key);
      if (slot >= 0) slots.add(slot);
    });
  } else {
    const slot = normalize_color_slot(value);
    if (slot >= 0) slots.add(slot);
  }
  return [...slots].sort((first, second) => first - second);
}

function get_assignment_path(planet_key, role) {
  const planet = String(planet_key || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return planet ? `planet_assignments/${planet}/${role === 'picker' ? 'picker' : 'shooter'}` : '';
}

async function update_assignment(room_sync, planet_key, role, slot, should_add) {
  const path = get_assignment_path(planet_key, role);
  if (!path) return { committed: false };
  const result = await room_sync.transact_state_child(
    `${path}/${slot}`,
    () => (should_add ? true : null),
    path,
  );
  if (!result.committed || result.value === undefined) return result;
  return { committed: true, slots: normalize_assignment_slots(result.value) };
}

function clear_assignment_paths(room_sync, paths, extra_updates = {}) {
  const updates = { ...extra_updates };
  paths.forEach((path) => {
    updates[path ? `planet_assignments/${path}` : 'planet_assignments'] = null;
  });
  room_sync.write_state_updates(updates);
}

function same_assignment_slots(first, second) {
  if (!Array.isArray(first) || !Array.isArray(second) || first.length !== second.length) return false;
  return first.every((value, index) => value === second[index]);
}

function sanitize_planet_assignments(raw) {
  const assignments = {};
  for (const key of state.planet_order) {
    const entry = raw?.[key];
    const shooter = normalize_assignment_slots(entry?.shooter);
    const picker = normalize_assignment_slots(entry?.picker);
    if (shooter.length || picker.length) assignments[key] = { shooter, picker };
  }
  return assignments;
}

function set_role_slots(planet_key, role, slots) {
  state.planet_assignments[planet_key] = { ...state.planet_assignments[planet_key], [role]: slots };
}

function apply_assignment_intents() {
  for (const [key, intent] of assignment_intents) {
    if (!state.planet_order.includes(intent.planet_key)) {
      assignment_intents.delete(key);
      continue;
    }
    const remote_slots = state.planet_assignments[intent.planet_key]?.[intent.role] ?? EMPTY_SLOTS;
    if (same_assignment_slots(remote_slots, intent.slots)) {
      assignment_intents.delete(key);
      continue;
    }
    const merged_slots = intent.should_add
      ? [...new Set([...remote_slots, intent.slot])].sort((first, second) => first - second)
      : remote_slots.filter((value) => value !== intent.slot);
    if (same_assignment_slots(remote_slots, merged_slots)) {
      assignment_intents.delete(key);
      continue;
    }
    intent.remote_slots = [...remote_slots];
    intent.slots = merged_slots;
    set_role_slots(intent.planet_key, intent.role, merged_slots);
  }
}

function sanitize_color_members(raw) {
  const history = {};
  for (const slot of ROOM_MEMBER_COLORS.keys()) {
    const entry = raw?.[slot];
    const id = typeof entry?.id === 'string' ? entry.id : '';
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (id || name) history[slot] = { id, name: name || '名前未取得' };
  }
  return history;
}

function update_members(members, member_id) {
  state.member_id = member_id;
  state.self_slot = normalize_color_slot(members?.[member_id]?.color);
  state.members_by_slot = [];
  for (const [id, member] of Object.entries(members ?? {})) {
    const slot = normalize_color_slot(member?.color);
    if (slot >= 0) {
      state.members_by_slot[slot] ??= { id, name: String(member.name ?? '').trim() || '名前未取得' };
    }
  }
  if (!member_id) state.selected_slot = null;
}

function get_color_member(slot) {
  return state.members_by_slot[slot] ?? state.color_members[slot];
}

function get_active_assignment_slot() {
  if (!state.member_id) return -1;
  return get_color_member(state.selected_slot) ? state.selected_slot : state.self_slot;
}

function reconcile_color_members() {
  const replaced_slots = new Set();
  const cleared_paths = [];
  let changed = false;
  state.members_by_slot.forEach((current, slot) => {
    const previous = state.color_members[slot];
    if (previous && (previous.id ? previous.id !== current.id : previous.name !== current.name)) {
      replaced_slots.add(slot);
    }
    if (previous?.id === current.id && previous.name === current.name) return;
    state.color_members[slot] = current;
    changed = true;
  });

  if (replaced_slots.size) {
    changed = true;
    for (const [key, assignment] of Object.entries(state.planet_assignments)) {
      for (const role of ['shooter', 'picker']) {
        (assignment[role] ?? EMPTY_SLOTS)
          .filter((slot) => replaced_slots.has(slot))
          .forEach((slot) => cleared_paths.push(`${key}/${role}/${slot}`));
      }
      state.planet_assignments[key] = {
        shooter: (assignment.shooter ?? EMPTY_SLOTS).filter((slot) => !replaced_slots.has(slot)),
        picker: (assignment.picker ?? EMPTY_SLOTS).filter((slot) => !replaced_slots.has(slot)),
      };
    }
  }
  if (state.selected_slot === state.self_slot || !get_color_member(state.selected_slot)) state.selected_slot = null;
  return { changed, cleared_paths };
}

function get_state_payload() {
  return {
    planet_click_order: [...state.planet_order],
    planet_assignments: { ...state.planet_assignments },
    color_members: { ...state.color_members },
    element_times: { ...state.element_times },
  };
}

function get_time_digits(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10)).replace(/\D/g, '').slice(0, 4);
}

function normalize_time(digits) {
  if (!digits) return '';
  const hours = Math.min(Number(digits.slice(0, -2)), MAX_HOURS);
  const minutes = Math.min(Math.round(Number(digits.slice(-2)) / MINUTE_STEP) * MINUTE_STEP, 60 - MINUTE_STEP);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function build_element_times(times) {
  return Object.fromEntries(ELEMENTS.map(([key]) => [key, normalize_time(get_time_digits(times?.[key]))]));
}

function set_text(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function mount_time_grid(grid, sync) {
  grid.innerHTML = ELEMENTS.map(([key, symbol]) => `
    <div class="time-card" data-element="${key}">
      <span class="time-symbol">${symbol}</span>
      <input class="time-input" type="text" inputmode="numeric" placeholder="HH:MM" data-element="${key}" aria-label="${key}に対応する時刻" />
    </div>
  `,
  ).join('');

  const inputs = [...grid.querySelectorAll('.time-input')].map((input) => {
    const key = input.dataset.element;
    const edit = { input, key, dirty: false };

    function share_time(digits) {
      const time = normalize_time(digits);
      if ((state.element_times[key] ?? '') !== time) {
        state.element_times[key] = time;
        sync();
      }
      return time;
    }

    function update_input() {
      const digits = get_time_digits(input.value);
      const display = digits.length === 4 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
      if (input.value !== display) input.value = display;
      share_time(digits.length >= 3 ? digits : '');
    }

    input.addEventListener('click', () => input.select());
    input.addEventListener('input', (event) => {
      edit.dirty = true;
      if (!event.isComposing) update_input();
    });
    input.addEventListener('compositionstart', () => { edit.dirty = true; });
    input.addEventListener('compositionend', () => {
      if (edit.dirty) update_input();
    });
    input.addEventListener('blur', () => {
      if (!edit.dirty) return;
      edit.dirty = false;
      input.value = share_time(get_time_digits(input.value));
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      input.blur();
    });
    return edit;
  });

  return (reset = false) => {
    for (const edit of inputs) {
      if (reset) edit.dirty = false;
      const value = state.element_times[edit.key] ?? '';
      if (!edit.dirty && edit.input.value !== value) edit.input.value = value;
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

function mount_color_legend(container, render_order) {
  const items = ROOM_MEMBER_COLORS.map((color, slot) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'order-legend-item';
    button.style.setProperty('--member-color', color.value);
    button.innerHTML = `
      <span class="order-legend-dot" aria-hidden="true"></span>
      <span class="order-legend-label">
        <span class="order-legend-color">${color.label}</span>
        <span class="order-legend-name"></span>
      </span>`;
    button.addEventListener('click', () => {
      state.selected_slot = slot === get_active_assignment_slot() || slot === state.self_slot ? null : slot;
      render_order();
    });
    return { button, name: button.querySelector('.order-legend-name') };
  });
  container.replaceChildren(...items.map(({ button }) => button));

  return (active_slot) => {
    items.forEach(({ button, name }, slot) => {
      const member = get_color_member(slot);
      button.hidden = !member;
      if (!member) return;
      const is_active = slot === active_slot;
      button.disabled = !state.member_id;
      button.classList.toggle('is-left', !state.members_by_slot[slot]);
      button.classList.toggle('is-active', is_active);
      button.setAttribute('aria-pressed', String(is_active));
      set_text(name, member.name);
    });
  };
}

function create_order_row(position, assign_role) {
  const row = document.createElement('li');
  row.className = 'order-item';
  row.innerHTML = `
    <span class="seq">${position}</span>
    <span class="order-planet"></span>
    <span class="order-area"></span>
    <span class="order-assign">
      ${ROLE_ENTRIES.map(([role, label]) => `
        <button type="button" class="assign-slot" data-role="${role}">
          <span class="assign-slot-role" title="${label}">${label.charAt(0)}</span>
          <span class="assign-slot-value"></span>
        </button>`,
      ).join('')}
    </span>`;

  const roles = [...row.querySelectorAll('.assign-slot')].map((button) => {
    const role = button.dataset.role;
    button.addEventListener('click', () => {
      if (row.dataset.planet) void assign_role(row.dataset.planet, role);
    });
    return { button, role, value_node: button.querySelector('.assign-slot-value') };
  });
  return {
    row,
    roles,
    name: row.querySelector('.order-planet'),
    area: row.querySelector('.order-area'),
    assigns: row.querySelector('.order-assign'),
  };
}

function render_assignment(view, slots, planet_label, active_slot, active_name) {
  const { button, role, value_node } = view;
  const entries = slots.map((slot) => [slot, get_color_member(slot)?.name ?? '不明', !state.members_by_slot[slot]]);
  const signature = JSON.stringify(entries);
  if (view.signature !== signature) {
    view.signature = signature;
    button.style.setProperty('--member-color', slots.length === 1 ? ROOM_MEMBER_COLORS[slots[0]].value : '#94a3b8');
    button.classList.toggle('is-set', slots.length > 0);
    if (!slots.length) {
      value_node.textContent = '—';
    } else {
      value_node.replaceChildren(
        ...entries.map(([slot, name, is_absent]) => {
          const dot = document.createElement('span');
          dot.className = is_absent ? 'assign-slot-dot is-absent' : 'assign-slot-dot';
          dot.style.setProperty('--member-color', ROOM_MEMBER_COLORS[slot].value);
          dot.title = name;
          return dot;
        }),
      );
    }
  }

  const action = active_name ? `タップで${active_name}を追加または解除` : '設定できる色がありません';
  button.setAttribute('aria-pressed', String(slots.includes(active_slot)));
  const names = entries.map(([, name]) => name).join('、');
  button.setAttribute('aria-label', `${planet_label}の${ASSIGNMENT_ROLES[role]}: ${names || '未設定'}。${action}`);
}

function mount_planet_grid(grid, list, legend, room_sync) {
  const { sync_current_state, get_session_token } = room_sync;
  const pending_assignments = new Map();
  grid.innerHTML = PLANET_ENTRIES.map(build_planet_markup).join('');

  async function assign_role(planet_key, role) {
    const slot = get_active_assignment_slot();
    if (slot < 0) {
      if (state.member_id) show_toast('色がまだ割り当てられていません', { type: 'info' });
      return;
    }
    const request_key = `${planet_key}:${role}`;
    const session_token = get_session_token();

    const assignment = state.planet_assignments[planet_key];
    const slots = assignment?.[role] ?? EMPTY_SLOTS;
    const should_add = !slots.includes(slot);
    const next_slots = should_add
      ? [...slots, slot].sort((first, second) => first - second)
      : slots.filter((assigned_slot) => assigned_slot !== slot);
    const request = {
      planet_key,
      role,
      slot,
      should_add,
      session_token,
      slots: next_slots,
      remote_slots: [...slots],
    };
    assignment_intents.set(request_key, request);
    set_role_slots(planet_key, role, next_slots);
    render_order();

    pending_assignments.set(request_key, request);
    const rollback = () => {
      if (assignment_intents.get(request_key) !== request) return;
      assignment_intents.delete(request_key);
      if (get_session_token() !== session_token
        || !state.planet_order.includes(planet_key)
        || !same_assignment_slots(state.planet_assignments[planet_key]?.[role] ?? EMPTY_SLOTS, next_slots)) return;
      set_role_slots(planet_key, role, [...request.remote_slots]);
      render_order();
    };

    try {
      if (get_session_token() !== session_token || !state.planet_order.includes(planet_key)) {
        rollback();
        return;
      }

      if (!same_assignment_slots(state.planet_assignments[planet_key]?.[role] ?? EMPTY_SLOTS, next_slots)) {
        set_role_slots(planet_key, role, next_slots);
        render_order();
      }

      const result = await update_assignment(room_sync, planet_key, role, slot, should_add);
      if (!result.committed) {
        rollback();
        return;
      }
      if (!state.planet_order.includes(planet_key)) {
        if (assignment_intents.get(request_key) === request) assignment_intents.delete(request_key);
        return;
      }
      if (Array.isArray(result.slots)) {
        set_role_slots(planet_key, role, result.slots);
        render_order();
      }
      if (assignment_intents.get(request_key) === request) assignment_intents.delete(request_key);
      sync_current_state(true);
    } finally {
      if (pending_assignments.get(request_key) === request) pending_assignments.delete(request_key);
    }
  }

  const rows = Array.from(SELECTABLE_PLANETS, (_, index) => create_order_row(index + 1, assign_role));
  list.replaceChildren(...rows.map(({ row }) => row));
  const buttons = [...grid.querySelectorAll('button[data-planet]')].map((button) => {
    const key = button.dataset.planet;
    button.addEventListener('click', () => {
      const position = state.planet_order.indexOf(key);
      if (position < 0) {
        state.planet_order.push(key);
      } else {
        state.planet_order.splice(position, 1);
        delete state.planet_assignments[key];
        for (const [role] of ROLE_ENTRIES) assignment_intents.delete(`${key}:${role}`);
        clear_assignment_paths(room_sync, [key], { planet_click_order: state.planet_order.length ? [...state.planet_order] : null });
      }
      render_order();
      sync_current_state();
    });
    return { key, button, badge: button.querySelector('.planet-order-badge') };
  });
  const render_legend = mount_color_legend(legend, render_order);

  function render_order() {
    const active_slot = get_active_assignment_slot();
    const active_name = active_slot >= 0 ? (get_color_member(active_slot)?.name ?? '不明') : '';
    const positions = new Map(state.planet_order.map((key, index) => [key, index + 1]));
    for (const [key, { planet_key }] of pending_assignments) {
      if (!positions.has(planet_key)) {
        pending_assignments.delete(key);
        assignment_intents.delete(key);
      }
    }
    for (const { key, button, badge } of buttons) {
      const position = positions.get(key);
      button.classList.toggle('pressed', Boolean(position));
      button.setAttribute('aria-pressed', String(Boolean(position)));
      button.setAttribute('aria-label', `${PLANETS[key].label} ${position ? `${position}番目` : '未選択'}`);
      set_text(badge, position ? String(position) : '');
    }
    rows.forEach(({ row, name, area, assigns, roles }, index) => {
      const key = state.planet_order[index];
      row.classList.toggle('is-empty', !key);
      row.dataset.planet = key ?? '';
      area.hidden = !key;
      assigns.hidden = !key || !state.member_id;
      set_text(name, key ? PLANETS[key].label : '—');
      if (!key) return;
      set_text(area, state.area_titles[key]);
      for (const view of roles) {
        const slots = state.planet_assignments[key]?.[view.role] ?? EMPTY_SLOTS;
        render_assignment(view, slots, PLANETS[key].label, active_slot, active_name);
      }
    });
    legend.parentElement.hidden = !state.member_id;
    render_legend(active_slot);
  }

  render_order();
  mount_planet_spheres(grid);
  return render_order;
}

function mount_area_editor(render_order) {
  const editor = document.getElementById('areaTitleEditor');
  const actions = document.getElementById('areaTitleActions');
  const trigger = document.getElementById('showAreaTitleEditorBtn');
  editor.innerHTML = PLANET_ENTRIES.map(
    ([key, { label, default_area }]) => `
    <div>
      <label class="menu-label" for="title_${key}">${label}</label>
      <input id="title_${key}" class="menu-title-input" type="text" maxlength="20" placeholder="${default_area}" />
    </div>
  `,
  ).join('');
  const inputs = PLANET_ENTRIES.map(([key, { default_area }]) => ({
    key,
    default_area,
    input: document.getElementById(`title_${key}`),
  }));

  function toggle_editor(is_open) {
    editor.classList.toggle('hidden', !is_open);
    actions.classList.toggle('hidden', !is_open);
    trigger.hidden = is_open;
  }

  function save_area_titles(reset = false) {
    state.area_titles = build_area_titles(reset ? null : Object.fromEntries(inputs.map(({ key, input }) => [key, input.value])));
    const overrides = Object.fromEntries(PLANET_ENTRIES
      .filter(([key, { default_area }]) => state.area_titles[key] !== default_area)
      .map(([key]) => [key, state.area_titles[key]]));
    if (Object.keys(overrides).length) {
      write_json_cache(AREA_TITLE_STORAGE_KEY, overrides);
    } else {
      localStorage.removeItem(AREA_TITLE_STORAGE_KEY);
    }
    set_menu_open(MENU_PANEL_ID, false);
    toggle_editor(false);
    render_order();
  }

  trigger.addEventListener('click', () => {
    for (const { key, default_area, input } of inputs) {
      const title = state.area_titles[key];
      input.value = title === default_area ? '' : title;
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
  state.area_titles = build_area_titles(read_json_cache(AREA_TITLE_STORAGE_KEY));

  const room_sync = create_room_sync({
    room_path_prefix: 'voyageOfDespairRooms',
    url_param: 'room',
    get_state_payload,
    state_keys: ['planet_click_order', 'planet_assignments', 'color_members', 'element_times'],
    state_map_keys: ['planet_assignments'],
    direct_write_keys: ['planet_assignments'],
    on_room_ready() {
      assignment_intents.clear();
      state.color_members = {};
      state.state_loaded = false;
      state.selected_slot = null;
      render_order();
      render_times(true);
    },
    apply_remote_state(payload) {
      const order = Array.isArray(payload?.planet_click_order) ? payload.planet_click_order : [];
      state.planet_order = [...new Set(order.filter((key) => SELECTABLE_PLANETS.has(key)))];
      state.planet_assignments = sanitize_planet_assignments(payload?.planet_assignments);
      apply_assignment_intents();
      if (payload && Object.hasOwn(payload, 'color_members')) {
        state.color_members = sanitize_color_members(payload.color_members);
      }
      state.element_times = build_element_times(payload?.element_times);
      state.state_loaded = true;
      const { changed, cleared_paths } = reconcile_color_members();
      clear_assignment_paths(room_sync, cleared_paths);
      render_order();
      render_times();
      if (changed) {
        const session_token = room_sync.get_session_token();
        queueMicrotask(() => {
          if (room_sync.get_session_token() === session_token) sync_current_state();
        });
      }
    },
    on_members_change(members, member_id) {
      update_members(members, member_id);
      const { changed, cleared_paths } = state.state_loaded
        ? reconcile_color_members()
        : { changed: false, cleared_paths: [] };
      clear_assignment_paths(room_sync, cleared_paths);
      render_order();
      if (changed) sync_current_state();
    },
  });

  const { sync_current_state } = room_sync;
  const render_times = mount_time_grid(document.getElementById('timeGrid'), sync_current_state);
  const render_order = mount_planet_grid(
    document.getElementById('planetGrid'),
    document.getElementById('orderList'),
    document.getElementById('orderColorLegend'),
    room_sync,
  );
  mount_area_editor(render_order);
  document.getElementById('resetPlanetBtn').addEventListener('click', () => {
    assignment_intents.clear();
    state.planet_order = [];
    state.planet_assignments = {};
    clear_assignment_paths(room_sync, [''], { planet_click_order: null });
    render_order();
    sync_current_state();
  });
  document.getElementById('resetTimeBtn').addEventListener('click', () => {
    state.element_times = build_element_times();
    render_times(true);
    sync_current_state();
  });

  bind_room_controls({
    room_input: document.getElementById('roomIdInput'),
    join_room_btn: document.getElementById('joinRoomBtn'),
    copy_room_btn: document.getElementById('copyRoomBtn'),
    leave_room_btn: document.getElementById('leaveRoomBtn')
  }, room_sync);
  bind_show_home_button(document.getElementById('showHomeBtn'), room_sync.leave_room_sync);
  bind_modal_toggle(document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');
  room_sync.init();
}

init_app();
