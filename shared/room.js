import {
  ref, child, get, set, update,
  onValue as on_value, onDisconnect as on_disconnect,
  runTransaction as run_transaction, getDatabase as get_database
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
import {
  show_status, show_toast, clear_toasts,
  make_member_id, make_hash, copy_to_clipboard,
  get_firebase_app, get_firebase_store, escape_html
} from './utils.js';
import {
  doc, getDoc as get_doc, setDoc as set_doc, increment, deleteField as delete_field
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';

export const ROOM_MEMBER_COLORS = [
  { label: '緑', value: '#4ade80' },
  { label: '黄色', value: '#facc15' },
  { label: '水色', value: '#38bdf8' },
  { label: 'ピンク', value: '#f472b6' },
  { label: 'オレンジ', value: '#fb923c' },
  { label: '白', value: '#f8fafc' }
];

const USER_CONNECTION_CACHE_KEY = 'sharedUserConnectionCache';
const CUSTOM_USER_NAME_KEY = 'sharedCustomUserName';
const CUSTOM_USER_NAME_MAX_LENGTH = 10;
const CUSTOM_USER_NAME_HALF_WIDTH_MAX_LENGTH = 15;
const CUSTOM_USER_NAME_HALF_WIDTH_COST = 0.75;
const CUSTOM_USER_NAME_HALF_WIDTH_PATTERN = /^[A-Za-z0-9_-]$/;
const UNKNOWN_MEMBER_NAME = '名前未取得';
const SYNC_DEBOUNCE_MS = 600;
const MEMBER_DIFF_DEBOUNCE_MS = 400;
const RECONNECT_MIN_INTERVAL_MS = 1500;

export function get_member_color(slot) {
  if (typeof slot !== 'number' && (typeof slot !== 'string' || !slot.trim())) return null;
  const index = Number(slot);
  return Number.isInteger(index) && index >= 0 && index < ROOM_MEMBER_COLORS.length
    ? ROOM_MEMBER_COLORS[index]
    : null;
}

function normalize_member_color_slot(slot) {
  return get_member_color(slot) ? Number(slot) : -1;
}

function compare_member_join_order([id_a, member_a], [id_b, member_b]) {
  const joined_a = Number(member_a?.joined_at) || 0;
  const joined_b = Number(member_b?.joined_at) || 0;
  if (joined_a !== joined_b) return joined_a - joined_b;
  return id_a < id_b ? -1 : id_a > id_b ? 1 : 0;
}

// 同じユーザーが複数タブを開いても、メンバーは1人として扱う。
// sessions が無い古いデータは、従来どおり在室中とみなす。
function is_member_active(member) {
  if (!member || typeof member !== 'object') return false;
  if (!member.session_based && !('sessions' in member)) return true;
  const sessions = member.sessions;
  return Boolean(sessions && typeof sessions === 'object' && Object.keys(sessions).length);
}

function filter_active_members(members) {
  return Object.fromEntries(Object.entries(members ?? {}).filter(([, member]) => is_member_active(member)));
}

function make_tab_id() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// 既存の色は変えず、色のないメンバーへ空いている色を入室順に割り当てる。
function assign_member_colors(members) {
  const entries = Object.entries(members || {})
    .filter(([, member]) => is_member_active(member))
    .sort(compare_member_join_order);
  const used_slots = new Set();
  const unassigned = [];

  for (const [, member] of entries) {
    const slot = normalize_member_color_slot(member.color);
    if (slot < 0 || used_slots.has(slot)) {
      unassigned.push(member);
    } else {
      used_slots.add(slot);
      member.color = slot;
    }
  }

  let next_slot = 0;
  for (const member of unassigned) {
    while (used_slots.has(next_slot)) next_slot += 1;
    member.color = next_slot < ROOM_MEMBER_COLORS.length ? next_slot++ : -1;
  }
}

function needs_member_color_fix(members) {
  const used = new Set();
  let has_unassigned = false;

  for (const member of Object.values(members || {})) {
    if (!is_member_active(member)) continue;
    const slot = normalize_member_color_slot(member.color);
    if (slot < 0) {
      has_unassigned = true;
      continue;
    }
    if (used.has(slot)) return true;
    used.add(slot);
  }

  return has_unassigned && used.size < ROOM_MEMBER_COLORS.length;
}

const initial_connection = read_json_cache(USER_CONNECTION_CACHE_KEY);
let cached_user_name = read_user_name_cache(initial_connection);
let cached_custom_user_name = read_custom_user_name_cache(initial_connection);
let cached_default_user_name = read_default_user_name_cache(initial_connection);

function read_default_user_name_cache(cached_connection) {
  const cached_name = typeof cached_connection?.default_name === 'string'
    ? cached_connection.default_name.trim()
    : '';
  return cached_name && cached_name !== 'unknown user' ? cached_name : '';
}

function read_user_name_cache(cached_connection) {
  if (!cached_connection) return null;

  // カスタム名 → 解決済みの表示名 → デフォルト名の順でキャッシュを使う。
  const candidates = [
    cached_connection.custom_name,
    cached_connection.name,
    cached_connection.default_name
  ];
  for (const candidate of candidates) {
    const name = String(candidate || '').trim();
    if (name && name !== 'unknown user') return name;
  }

  return null;
}

function read_custom_user_name_cache(cached_connection) {
  try {
    const stored_name = normalize_custom_user_name(localStorage.getItem(CUSTOM_USER_NAME_KEY) || '');
    if (stored_name) return stored_name;
  } catch (e) {}

  return normalize_custom_user_name(cached_connection?.custom_name);
}

function truncate_custom_user_name(text) {
  let result = '';
  let units = 0;
  let only_half_width = true;

  for (const character of text) {
    const is_half_width = CUSTOM_USER_NAME_HALF_WIDTH_PATTERN.test(character);
    only_half_width &&= is_half_width;
    units += is_half_width ? CUSTOM_USER_NAME_HALF_WIDTH_COST : 1;
    if (only_half_width ? result.length >= CUSTOM_USER_NAME_HALF_WIDTH_MAX_LENGTH : units > CUSTOM_USER_NAME_MAX_LENGTH) break;
    result += character;
  }

  return result;
}

function normalize_custom_user_name(raw_value) {
  // タグの開始・終了記号は保存前に取り除く。
  // 表示側でも escape_html を通しているが、多重の防御として残す。
  const cleaned = String(raw_value ?? '')
    .replace(/[<>\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return truncate_custom_user_name(cleaned);
}

function get_cached_user_name() {
  return cached_custom_user_name || cached_user_name;
}

function has_custom_user_name() {
  return !!cached_custom_user_name;
}

async function set_custom_user_name(name) {
  cached_custom_user_name = name;
  cached_user_name = name;

  try {
    localStorage.setItem(CUSTOM_USER_NAME_KEY, name);
  } catch (e) {}

  try {
    const user_id = await make_member_id();
    if (user_id) {
      await set_doc(doc(get_firebase_store(), 'users', user_id), { custom_name: name }, { merge: true });
    }
  } catch (e) {
    console.warn('Failed to save custom name:', e);
  }

  return name;
}

async function resolve_default_user_name(user_id, user_ref) {
  if (cached_default_user_name) {
    return { name: cached_default_user_name, should_store: false };
  }

  if (user_ref) {
    try {
      const snapshot = await get_doc(user_ref);
      const data = snapshot.data() || {};
      const stored_name = String(data.default_name || '').trim();
      if (stored_name) return { name: stored_name, should_store: false };
    } catch (e) {
      console.warn('Failed to read default name:', e);
    }
  }

  if (user_id) {
    try {
      const generated_name = await generate_user_name(user_id);
      if (generated_name) {
        return { name: generated_name, should_store: generated_name !== 'unknown user' };
      }
    } catch (e) {
      console.warn('Failed to generate default name:', e);
    }
  }

  return { name: '', should_store: false };
}

async function reset_custom_user_name() {
  let user_id = null;
  let user_ref = null;

  try {
    user_id = await make_member_id();
    if (user_id) user_ref = doc(get_firebase_store(), 'users', user_id);
  } catch (e) {
    console.warn('Failed to resolve user for default name:', e);
  }

  const resolved = await resolve_default_user_name(user_id, user_ref);
  if (!resolved.name) return '';

  cached_custom_user_name = '';
  cached_default_user_name = resolved.name === 'unknown user' ? '' : resolved.name;
  cached_user_name = resolved.name;

  try {
    localStorage.removeItem(CUSTOM_USER_NAME_KEY);
  } catch (e) {}

  const cached_connection = read_json_cache(USER_CONNECTION_CACHE_KEY);
  write_json_cache(USER_CONNECTION_CACHE_KEY, {
    user_id: user_id || (cached_connection && cached_connection.user_id) || null,
    name: resolved.name,
    default_name: cached_default_user_name || undefined
  });

  if (user_ref) {
    try {
      const payload = { custom_name: delete_field() };
      if (resolved.should_store) payload.default_name = resolved.name;
      await set_doc(user_ref, payload, { merge: true });
    } catch (e) {
      console.warn('Failed to clear custom name:', e);
    }
  }

  return resolved.name;
}

function get_user_name_class(name, is_custom) {
  const text = String(name || '').trim();
  if (is_custom || !text || text === UNKNOWN_MEMBER_NAME) return '';
  if (text.includes('_115') || text.includes('_935')) return 'rare';
  return text.includes('_') ? '' : 'special';
}

function read_json_cache(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function write_json_cache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {}
}

async function load_name_word_groups() {
  const store = get_firebase_store();
  return Promise.all(['groupA', 'groupB', 'groupC', 'groupD'].map(async (group) => {
    const snapshot = await get_doc(doc(store, 'Words', group));
    return Object.keys(snapshot.data() ?? {});
  }));
}

async function generate_user_name(uid) {
  const hash = Math.abs(make_hash(String(uid)));
  const [group_a, group_b, group_c, group_d] = await load_name_word_groups();

  if (hash % 100000 < 50 && group_d.length) {
    return group_d[hash % group_d.length];
  }

  if (group_a.length === 0 && group_b.length === 0 && group_c.length === 0) {
    return 'unknown user';
  }

  const part_a = group_a.length > 0 ? group_a[hash % group_a.length] : '';
  const part_b = group_b.length > 0 ? group_b[(hash + 115) % group_b.length] : '';
  const part_c = group_c.length > 0 ? group_c[(hash + 935) % group_c.length] : '';

  return part_a + part_b + part_c + '_' + (hash % 1000);
}

async function record_user_connection(user_id) {
  const cached_connection = read_json_cache(USER_CONNECTION_CACHE_KEY);

  if (cached_connection && cached_connection.user_id === user_id && cached_connection.name) {
    if (!cached_default_user_name && cached_connection.default_name) {
      const cached_name = String(cached_connection.default_name).trim();
      cached_default_user_name = cached_name === 'unknown user' ? '' : cached_name;
    }
    cached_user_name = cached_custom_user_name || cached_connection.custom_name || cached_connection.name;
    return;
  }

  try {
    const store = get_firebase_store();
    const user_ref = doc(store, 'users', user_id);

    const snapshot = await get_doc(user_ref);
    const data = snapshot.data() ?? {};
    const default_name = data.default_name || await generate_user_name(user_id);
    const custom_name = normalize_custom_user_name(data.custom_name || '') || cached_custom_user_name;
    const user_name = custom_name || default_name;

    cached_custom_user_name = custom_name;
    cached_default_user_name = default_name === 'unknown user' ? '' : default_name;
    cached_user_name = user_name;

    if (custom_name) {
      try {
        localStorage.setItem(CUSTOM_USER_NAME_KEY, custom_name);
      } catch (e) {}
    }

    const update_data = { count: increment(1), time: Date.now() };
    if (!data.default_name && default_name !== 'unknown user') update_data.default_name = default_name;
    if (custom_name && custom_name !== data.custom_name) update_data.custom_name = custom_name;
    await set_doc(user_ref, update_data, { merge: true });

    write_json_cache(USER_CONNECTION_CACHE_KEY, {
      user_id,
      name: user_name,
      default_name: cached_default_user_name || undefined,
      custom_name: custom_name || undefined
    });
  } catch (e) {
    console.warn('Failed to record user connection in Firestore:', e);
  }
}

function get_text_offset(root, node, offset) {
  if (!node || !root.contains(node)) return null;
  const range = document.createRange();
  range.selectNodeContents(root);
  try {
    range.setEnd(node, offset);
  } catch (e) {
    return null;
  }
  return range.toString().length;
}

function get_selection_offsets(root) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const start = get_text_offset(root, range.startContainer, range.startOffset);
  const end = get_text_offset(root, range.endContainer, range.endOffset);
  if (start === null || end === null) return null;
  return { start, end };
}

function set_selection_offsets(root, start, end = start) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  const lower = Math.max(0, Math.min(start, end));
  const upper = Math.max(0, Math.max(start, end));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let position = 0;
  let start_point = null;
  let end_point = null;
  let node = walker.nextNode();
  while (node) {
    const length = node.nodeValue.length;
    if (!start_point && lower <= position + length) {
      start_point = { node, offset: lower - position };
    }
    if (!end_point && upper <= position + length) {
      end_point = { node, offset: upper - position };
    }
    if (start_point && end_point) break;
    position += length;
    node = walker.nextNode();
  }
  if (!start_point) {
    range.selectNodeContents(root);
    range.collapse(false);
  } else {
    range.setStart(start_point.node, start_point.offset);
    if (end_point) range.setEnd(end_point.node, end_point.offset);
    else range.setEnd(root, root.childNodes.length);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

export function sanitize_room_id(raw_value) {
  return String(raw_value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 20);
}

export function read_room_id_from_url(param_name = 'room') {
  try {
    const params = new URLSearchParams(window.location.search);
    const candidate = params.get(param_name);
    return candidate ? sanitize_room_id(candidate) : '';
  } catch (e) {
    return '';
  }
}

function set_url_room_param(url_param, value) {
  const url = new URL(window.location.href);
  if (value) {
    url.searchParams.set(url_param, value);
  } else {
    url.searchParams.delete(url_param);
  }
  window.history.replaceState({}, '', url.toString());
}

// iOS Safariのダブルタップズーム対策。ボタンから始まった2回目のタップだけを止める。
let double_tap_zoom_guard_bound = false;
function bind_double_tap_zoom_guard() {
  if (double_tap_zoom_guard_bound) return;
  double_tap_zoom_guard_bound = true;

  let last_tap_time = 0;
  let last_tap_x = 0;
  let last_tap_y = 0;
  let last_tap_was_button = false;

  document.addEventListener('touchend', (event) => {
    if (event.changedTouches.length !== 1) return;

    const touch = event.changedTouches[0];
    const now = Date.now();
    const is_double_tap = now - last_tap_time < 350 &&
      Math.abs(touch.clientX - last_tap_x) < 30 &&
      Math.abs(touch.clientY - last_tap_y) < 30;

    if (is_double_tap && last_tap_was_button) {
      event.preventDefault();
      last_tap_time = 0;
      last_tap_was_button = false;
      return;
    }

    last_tap_time = now;
    last_tap_x = touch.clientX;
    last_tap_y = touch.clientY;
    last_tap_was_button = !!(event.target.closest && event.target.closest('button'));
  }, { passive: false });
}

export function bind_room_controls(elements, room_sync, url_param = 'room') {
  const { room_input, join_room_btn, copy_room_btn, leave_room_btn } = elements;

  bind_double_tap_zoom_guard();

  if (room_input) {
    room_input.value = read_room_id_from_url(url_param);
    room_input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') room_sync.set_room_id(room_input.value);
    });
  }

  if (join_room_btn) {
    join_room_btn.addEventListener('click', () => {
      room_sync.set_room_id(room_input ? room_input.value : read_room_id_from_url(url_param));
    });
  }

  if (copy_room_btn) {
    copy_room_btn.addEventListener('click', async () => {
      const active_room_id = room_input && room_input.value
        ? sanitize_room_id(room_input.value)
        : read_room_id_from_url(url_param);

      if (!active_room_id) {
        show_toast('ルームIDが未設定', { type: 'error' });
        return;
      }

      const url = new URL(window.location.href);
      url.searchParams.set(url_param, active_room_id);

      try {
        await copy_to_clipboard(url.toString());
        show_toast('URLをコピーしました', { type: 'success' });
      } catch (e) {
        let message = 'URLのコピーに失敗しました';

        if (e.name === 'NotAllowedError') {
          message = 'コピー権限が拒否されたか、操作の有効期限が切れました';
        } else if (e.message && e.message.includes('not supported')) {
          message = 'お使いのブラウザはコピー機能に対応していません';
        }
        show_toast(message, { type: 'error' });
      }
    });
  }

  if (leave_room_btn) {
    leave_room_btn.addEventListener('click', () => room_sync.leave_room());
  }
}

export async function touch_room_created_at(room_ref) {
  if (!room_ref) return;
  try {
    // ルーム全体ではなく created_at だけを読む。
    const created_at_ref = child(room_ref, 'created_at');
    const snapshot = await get(created_at_ref);
    if (Number(snapshot.val())) return;
    const created_at = Date.now();
    await run_transaction(created_at_ref, (current) => Number(current) ? undefined : created_at);
  } catch {}
}

function stable_stringify(value) {
  if (Array.isArray(value)) return `[${value.map(stable_stringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable_stringify(value[key])}`).join(',')}}}`;
  }
  return JSON.stringify(value);
}

function get_assignment_path(planet_key, role) {
  const planet = String(planet_key || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return planet ? `${planet}/${role === 'picker' ? 'picker' : 'shooter'}` : '';
}

function get_state_signature(payload) {
  const { updated_at, ...state_payload } = payload;
  return stable_stringify(state_payload);
}

function snapshot_member_names(members) {
  return Object.fromEntries(Object.entries(members).map(([id, member]) => [
    id, { name: member.name || '', custom: Boolean(member.custom) }
  ]));
}

export function create_room_sync(config) {
  const {
    room_path_prefix,
    url_param = 'room',
    get_state_payload,
    apply_remote_state,
    on_room_ready,
    on_members_change
  } = config;

  const state = {
    room_id: '',
    db: null,
    room_ref: null,
    state_ref: null,
    members_ref: null,
    member_id: null,
    tab_id: make_tab_id(),
    has_realtime_sync: false,
    is_applying_remote: false,
    unsub_state: null,
    unsub_members: null,
    sync_debounce_timer: null,
    page_close_cleanup: null,
    member_diff_timer: null,
    first_member_snapshot: false,
    known_members: {},
    dropdown_open: false,
    session_token: 0,
    member_fingerprint: null,
    last_synced_signature: null,
    unsub_connection: null,
    resume_cleanup: null,
    last_resume_at: 0,
    status_message: '',
    name_editing: false,
    name_draft: '',
    name_edit_focus_pending: false,
    name_saving: false,
    member_color_fix_running: false,
    member_color_fix_pending: false
  };

  let last_cached_members = {};
  let member_removal_request = null;

  const session_path = `sessions/${state.tab_id}`;

  function notify_members(members) {
    if (typeof on_members_change !== 'function') return;
    try {
      on_members_change(members || {}, state.member_id);
    } catch (e) {
      console.warn('on_members_change failed:', e);
    }
  }

  async function ensure_room_colors() {
    if (!state.members_ref) return;
    if (state.member_color_fix_running) {
      // 実行中に色なしメンバーが増えた場合、終了後にもう一度確認する。
      state.member_color_fix_pending = true;
      return;
    }

    const members_ref = state.members_ref;
    state.member_color_fix_running = true;
    try {
      await run_transaction(members_ref, (members) => {
        if (!members || !needs_member_color_fix(members)) return undefined;
        assign_member_colors(members);
        return members;
      });
    } catch (e) {
      console.warn('member color assignment failed:', e);
    } finally {
      if (state.members_ref === members_ref) {
        state.member_color_fix_running = false;
        if (state.member_color_fix_pending) {
          state.member_color_fix_pending = false;
          ensure_room_colors();
        }
      }
    }
  }

  function notify_status(message, is_error) {
    if (is_error) {
      show_toast(message, { type: 'error' });
      return;
    }
    update_status_display(message);
  }

  function update_status_display(message, is_error = false) {
    state.status_message = message;
    show_status(message, is_error);

    const meta_container = document.getElementById('roomMetaInfo');
    const list_container = document.getElementById('roomMemberListDropdown');
    if (!meta_container) return;

    const current_uid = state.member_id || 'guest';
    const members = last_cached_members;
    const member_count = Object.keys(members).length || 1;
    let badge = document.getElementById('memberCountBadge');
    if (!badge) {
      badge = document.createElement('button');
      badge.id = 'memberCountBadge';
      badge.type = 'button';
      badge.className = 'btn btn-neutral member-count-badge';
      badge.setAttribute('aria-controls', 'roomMemberListDropdown');
      meta_container.replaceChildren(badge);
    }

    const render_dropdown = () => {
      const is_open = state.dropdown_open;
      badge.textContent = `人数: ${member_count} ${is_open ? '▲' : '▼'}`;
      badge.setAttribute('aria-expanded', String(is_open));
      if (!list_container) return;
      list_container.style.display = is_open ? 'flex' : 'none';
      if (is_open) render_member_dropdown(members, current_uid, list_container);
    };

    badge.onclick = list_container ? () => {
      state.dropdown_open = !state.dropdown_open;
      render_dropdown();
    } : null;
    render_dropdown();
  }

  function rerender_status_display() {
    const message = state.status_message ||
      (state.room_id ? `共有中: ${state.room_id}` : 'ローカルモード: ルームIDが未設定');
    update_status_display(message);
  }

  function get_default_name_hint() {
    // デフォルト名が未取得の環境では、カスタム名が無いときだけ有効名を代用する。
    return cached_default_user_name || (cached_custom_user_name ? '' : cached_user_name || '');
  }

  function finish_name_edit() {
    state.name_editing = false;
    state.name_draft = '';
    state.name_edit_focus_pending = false;
  }

  function start_name_edit() {
    state.name_editing = true;
    // デフォルト名のままなら入力欄は空欄扱いにする。
    state.name_draft = cached_custom_user_name;
    state.name_edit_focus_pending = true;
    rerender_status_display();
  }

  function cancel_name_edit() {
    finish_name_edit();
    rerender_status_display();
  }

  async function update_presence_name(next_name, is_custom = true) {
    if (!state.members_ref || !state.member_id || member_removal_request) return;

    const session_token = state.session_token;
    const member_id = state.member_id;
    const my_member_ref = child(state.members_ref, member_id);
    const current_data = last_cached_members[member_id] || {};
    const next_data = {
      joined_at: Number(current_data.joined_at) || Date.now(),
      name: next_name,
      fp: state.member_fingerprint || current_data.fp || '',
      custom: is_custom
    };

    // 名前の変更では色を消さない（update で既存フィールドを保持する）。
    // このタブのセッションも同時に残す。
    await update(my_member_ref, { ...next_data, [session_path]: true });
    if (session_token !== state.session_token || member_removal_request) return;

    last_cached_members[member_id] = { ...last_cached_members[member_id], ...next_data };
    state.known_members[member_id] = { name: next_name, custom: is_custom };
  }

  async function commit_name_edit() {
    if (state.name_saving) return;

    const session_token = state.session_token;
    const next_name = normalize_custom_user_name(state.name_draft);
    const is_custom = Boolean(next_name);

    state.name_saving = true;
    try {
      const saved_name = await (is_custom ? set_custom_user_name(next_name) : reset_custom_user_name());
      if (session_token !== state.session_token) return;
      if (!saved_name) {
        show_toast('デフォルト名に戻せませんでした', { type: 'error' });
        return;
      }

      await update_presence_name(saved_name, is_custom);
      if (session_token !== state.session_token) return;
      finish_name_edit();
      rerender_status_display();
      show_toast(is_custom ? '名前を変更しました' : 'デフォルト名に戻しました', { type: 'success' });
    } catch (error) {
      console.warn('change custom name failed:', error);
      if (session_token === state.session_token) show_toast('名前の変更に失敗しました', { type: 'error' });
    } finally {
      if (session_token === state.session_token) state.name_saving = false;
    }
  }

  function render_member_dropdown(members, current_uid, list_container) {
    const ordered_members = Object.entries(members).sort((entry_a, entry_b) => {
      const self_order = Number(entry_b[0] === current_uid) - Number(entry_a[0] === current_uid);
      return self_order || compare_member_join_order(entry_a, entry_b);
    });
    if (!ordered_members.length) ordered_members.push([current_uid, {}]);

    const active_element = document.activeElement;
    const restore_focus = !!(
      active_element &&
      active_element.id === 'memberNameInput' &&
      list_container.contains(active_element)
    );
    const selection_offsets = restore_focus ? get_selection_offsets(active_element) : null;
    const selection_start = selection_offsets ? selection_offsets.start : null;
    const selection_end = selection_offsets ? selection_offsets.end : null;
    const default_name_hint = get_default_name_hint();

    const rows = ordered_members.map(([id, member]) => {
      const is_self = id === current_uid;
      const cached_self_name = is_self
        ? (get_cached_user_name() || cached_default_user_name || '')
        : '';
      const raw_member_name = String(member.name || cached_self_name || '').trim();
      const has_member_name = !!raw_member_name;
      const member_name = has_member_name ? raw_member_name : UNKNOWN_MEMBER_NAME;
      const is_custom = !!member.custom || (is_self && has_custom_user_name());
      const item_class = ['member-dropdown-item'];

      if (!has_member_name) item_class.push('member-name-missing');
      const name_class = get_user_name_class(member_name, is_custom);
      if (name_class) item_class.push(name_class);
      if (is_self) item_class.push('is-self');
      const class_value = item_class.join(' ');
      const color = get_member_color(member.color);
      const color_style = ` style="--member-color:${color ? color.value : '#64748b'}"`;
      const color_mark = `<span class="member-color-mark"${color_style} aria-hidden="true"><span class="member-status-dot"></span></span>`;

      if (is_self && state.name_editing) {
        return `
          <div class="${class_value} member-dropdown-item--editing">
            ${color_mark}
            <div class="member-name-editor">
              <span class="member-name-hint" ${state.name_draft.trim() ? 'hidden' : ''} aria-hidden="true">${escape_html(default_name_hint)}</span>
              <div id="memberNameInput" class="member-name-input" contenteditable="true" role="textbox" aria-multiline="false" aria-label="ルームで使う名前" aria-placeholder="${escape_html(default_name_hint)}" enterkeyhint="done" spellcheck="false">${escape_html(state.name_draft)}</div>
            </div>
            <button class="member-name-edit-btn member-name-edit-btn--ghost" type="button" tabindex="-1" aria-hidden="true">変更</button>
            <div class="member-name-actions">
              <button id="memberNameSaveBtn" class="member-name-action member-name-action--save" type="button">決定</button>
              <button id="memberNameCancelBtn" class="member-name-action" type="button">キャンセル</button>
            </div>
          </div>
        `;
      }

      return `
        <div class="${class_value}">
          ${color_mark}
          <span class="member-dropdown-name">${escape_html(member_name)}</span>
          ${is_self ? '<button id="memberNameEditBtn" class="member-name-edit-btn" type="button">変更</button>' : ''}
        </div>
      `;
    }).join('');

    list_container.innerHTML = `
      <div class="member-dropdown-header">
        <span>メンバー</span>
      </div>
      ${rows}
      ${ordered_members.length <= 1 ? '<div class="member-dropdown-empty">他のメンバーはいません</div>' : ''}
    `;

    bind_member_name_controls(list_container, restore_focus, selection_start, selection_end);
  }

  function bind_member_name_controls(list_container, restore_focus, selection_start, selection_end) {
    const edit_btn = list_container.querySelector('#memberNameEditBtn');
    if (edit_btn) edit_btn.onclick = start_name_edit;

    const cancel_btn = list_container.querySelector('#memberNameCancelBtn');
    if (cancel_btn) cancel_btn.onclick = cancel_name_edit;

    const save_btn = list_container.querySelector('#memberNameSaveBtn');
    if (save_btn) save_btn.onclick = commit_name_edit;

    const input = list_container.querySelector('#memberNameInput');
    if (!input) return;

    const hint = list_container.querySelector('.member-name-hint');
    let composing = false;

    const sync_name_value = () => {
      const raw_value = input.textContent || '';
      const sanitized_value = raw_value.replace(/[\r\n\u0000-\u001f\u007f]/g, '');
      const limited_value = truncate_custom_user_name(sanitized_value);
      if (raw_value !== limited_value || input.children.length > 0) {
        const offsets = get_selection_offsets(input);
        const caret = offsets ? Math.min(offsets.end, limited_value.length) : limited_value.length;
        input.textContent = limited_value;
        input.scrollLeft = 0;
        if (document.activeElement === input) set_selection_offsets(input, caret);
      }
      state.name_draft = limited_value;
      if (hint) hint.hidden = !!limited_value.trim();
    };

    input.addEventListener('focus', () => {
      // 空欄時にブラウザが補う <br> を消し、キャレットを1行目に戻す。
      if (!(input.textContent || '') && input.children.length > 0) {
        input.textContent = '';
      }
    });

    input.addEventListener('compositionstart', () => {
      composing = true;
    });

    input.addEventListener('input', (event) => {
      if (!event.isComposing && !composing) {
        sync_name_value();
      } else {
        state.name_draft = input.textContent || '';
        if (hint) hint.hidden = !!state.name_draft.trim();
      }
    });

    input.addEventListener('compositionend', () => {
      composing = false;
      sync_name_value();
    });

    input.addEventListener('paste', (event) => {
      const clipboard = event.clipboardData || window.clipboardData;
      const pasted_text = clipboard ? clipboard.getData('text') : '';
      event.preventDefault();
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && input.contains(selection.anchorNode)) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const text_node = document.createTextNode(pasted_text);
        range.insertNode(text_node);
        range.setStartAfter(text_node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        input.textContent = (input.textContent || '') + pasted_text;
      }
      sync_name_value();
    });

    input.addEventListener('keydown', (event) => {
      // IME の変換確定 Enter では変更を確定しない。
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        commit_name_edit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel_name_edit();
      }
    });

    input.addEventListener('beforeinput', (event) => {
      if (event.isComposing || composing) return;
      if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') {
        event.preventDefault();
        commit_name_edit();
      }
    });

    if (state.name_edit_focus_pending) {
      state.name_edit_focus_pending = false;
      input.focus();
      // 全選択にはせず、キャレットだけ末尾に置く。
      set_selection_offsets(input, input.textContent.length);
    } else if (restore_focus) {
      input.focus();
      const fallback = (input.textContent || '').length;
      set_selection_offsets(
        input,
        selection_start ?? fallback,
        selection_end ?? fallback
      );
    }
  }

  function apply_member_diff(current_members) {
    const known_members = state.known_members;
    state.known_members = snapshot_member_names(current_members);

    for (const [before, after, type, label] of [
      [known_members, current_members, 'leave', 'が退室'],
      [current_members, known_members, 'join', 'が入室']
    ]) {
      for (const [id, member] of Object.entries(before)) {
        if (id === state.member_id || Object.hasOwn(after, id)) continue;
        show_toast(member.name, {
          type,
          label,
          name_class: get_user_name_class(member.name, member.custom)
        });
      }
    }
  }

  function handle_members_snapshot(members) {
    // セッションが空のメンバーは、タブを閉じた後の残骸なので表示しない。
    const active_members = filter_active_members(members);
    last_cached_members = active_members;

    // 色補正の書き込みを待たず、画面には空き色を仮表示する。
    // サーバー側の補正が終われば、次のスナップショットで確定する。
    if (needs_member_color_fix(active_members)) {
      assign_member_colors(active_members);
      ensure_room_colors();
    }

    notify_members(active_members);

    if (!state.first_member_snapshot) {
      state.first_member_snapshot = true;
      state.known_members = snapshot_member_names(active_members);
    } else {
      clearTimeout(state.member_diff_timer);
      state.member_diff_timer = setTimeout(() => {
        state.member_diff_timer = null;
        apply_member_diff(last_cached_members);
      }, MEMBER_DIFF_DEBOUNCE_MS);
    }
    update_status_display(`共有中: ${state.room_id}`);
  }

  async function restore_member_presence() {
    if (!state.members_ref || !state.member_id || !state.member_fingerprint || member_removal_request) return;

    const token = state.session_token;
    const my_member_ref = child(state.members_ref, state.member_id);

    try {
      const snapshot = await get(my_member_ref);
      if (token !== state.session_token || member_removal_request) return;

      const current_data = snapshot.val() || {};
      const member_name = get_cached_user_name();
      const is_custom_name = has_custom_user_name();
      const session_ref = child(my_member_ref, session_path);
      const has_session = Boolean(current_data.sessions?.[state.tab_id]);
      const is_registered =
        current_data.fp === state.member_fingerprint &&
        current_data.name === member_name &&
        Boolean(current_data.custom) === is_custom_name && current_data.session_based === true;

      if (!is_registered) {
        // 再接続時も既存の色を保持する。
        await update(my_member_ref, {
          joined_at: current_data.joined_at || Date.now(),
          name: member_name,
          fp: state.member_fingerprint,
          custom: is_custom_name,
          session_based: true,
          [session_path]: true
        });
        if (token !== state.session_token) return;
      } else if (!has_session) {
        await set(session_ref, true);
        if (token !== state.session_token) return;
      }

      if (!member_removal_request) await on_disconnect(session_ref).remove();
    } catch (e) {
      console.warn('room presence restore failed:', e);
    }
  }

  function watch_connection() {
    let first_emit = true;
    state.unsub_connection = on_value(ref(state.db, '.info/connected'), (snapshot) => {
      if (!first_emit && snapshot.val() === true) restore_member_presence();
      first_emit = false;
    });
  }

  function bind_resume_reconnect() {
    if (state.resume_cleanup) return;

    const handle_resume = () => {
      if (document.visibilityState === 'hidden') return;

      const now = Date.now();
      if (now - state.last_resume_at < RECONNECT_MIN_INTERVAL_MS) return;
      state.last_resume_at = now;

      restore_member_presence();
    };

    document.addEventListener('visibilitychange', handle_resume);
    window.addEventListener('pageshow', handle_resume);
    window.addEventListener('online', handle_resume);

    state.resume_cleanup = () => {
      document.removeEventListener('visibilitychange', handle_resume);
      window.removeEventListener('pageshow', handle_resume);
      window.removeEventListener('online', handle_resume);
    };
  }

  async function setup_presence(user_id, session_token) {
    const members_ref = state.members_ref;
    await record_user_connection(user_id);
    if (session_token !== state.session_token) return;

    const member_hash = String(Math.abs(make_hash(user_id)));
    const fingerprint = String(Math.abs(make_hash(`${user_id}::fp`)));
    try {
      const snapshot = await get(members_ref);
      if (session_token !== state.session_token) return;
      const display_name = get_cached_user_name();
      const is_custom_name = has_custom_user_name();
      const members = snapshot.val() || {};

      let final_key = member_hash;
      let branch = 1;
      while (members[final_key] && members[final_key].fp !== fingerprint) {
        branch += 1;
        final_key = `${member_hash}-${branch}`;
      }
      state.member_id = final_key;
      state.member_fingerprint = fingerprint;

      const my_member_ref = child(members_ref, final_key);
      const current_data = members[final_key] || {};
      const member_data = {
        joined_at: current_data.joined_at || Date.now(),
        name: display_name,
        fp: fingerprint,
        custom: is_custom_name,
        color: current_data.color,
        session_based: true,
        sessions: { [state.tab_id]: true }
      };

      // 既存メンバーの色を保ったまま、このメンバーの色もローカルで決める。
      // 全員に色が揃っていれば、色合わせのための追加読み込みは行わない。
      const needs_color_fix = needs_member_color_fix(members);
      assign_member_colors({ ...members, [final_key]: member_data });
      const { sessions, ...presence } = member_data;

      await update(my_member_ref, { ...presence, [session_path]: sessions[state.tab_id] });
      if (session_token !== state.session_token || member_removal_request) return;
      await on_disconnect(child(my_member_ref, session_path)).remove();
      if (session_token !== state.session_token || member_removal_request) return;
      if (needs_color_fix) await ensure_room_colors();
    } catch (e) {
      console.warn('setup_presence failed:', e);
    }

    if (session_token !== state.session_token || member_removal_request) return;
    state.unsub_members = on_value(members_ref, (snapshot) => {
      if (session_token !== state.session_token) return;
      handle_members_snapshot(snapshot.val() || {});
    });

    bind_page_close_cleanup();
  }

  function detach() {
    clearTimeout(state.sync_debounce_timer);
    state.sync_debounce_timer = null;
    clearTimeout(state.member_diff_timer);
    state.member_diff_timer = null;
    state.session_token += 1;
    state.first_member_snapshot = false;
    state.known_members = {};
    state.member_fingerprint = null;
    state.last_synced_signature = null;
    member_removal_request = null;
    state.member_id = null;
    state.member_color_fix_running = false;
    state.member_color_fix_pending = false;
    state.name_saving = false;
    finish_name_edit();
    last_cached_members = {};
    notify_members({});

    if (state.resume_cleanup) {
      state.resume_cleanup();
      state.resume_cleanup = null;
    }

    if (state.unsub_connection) {
      state.unsub_connection();
      state.unsub_connection = null;
    }

    // 開いている場合は再初期化中も閉じず、後続のメンバー再描画に任せる。
    const dropdown = document.getElementById('roomMemberListDropdown');
    if (dropdown && !state.dropdown_open) {
      dropdown.style.display = 'none';
      dropdown.innerHTML = '';
    }

    clear_toasts();
    if (state.unsub_state) state.unsub_state();
    if (state.unsub_members) state.unsub_members();
    state.unsub_state = null;
    state.unsub_members = null;
    if (state.page_close_cleanup) {
      window.removeEventListener('pagehide', state.page_close_cleanup);
      state.page_close_cleanup = null;
    }
    state.room_ref = null;
    state.state_ref = null;
    state.members_ref = null;
    state.has_realtime_sync = false;
  }

  function remove_current_member() {
    if (!state.member_id || !state.members_ref) return;
    if (member_removal_request) return member_removal_request;

    const room_ref = state.room_ref;
    const my_member_ref = child(state.members_ref, state.member_id);
    // このタブのセッションだけを外し、他のタブが残っていればメンバーを維持する。
    member_removal_request = run_transaction(my_member_ref, (member) => {
      if (!member) return member;
      const sessions = { ...member.sessions };
      delete sessions[state.tab_id];
      return Object.keys(sessions).length ? { ...member, sessions } : null;
    }).then(async () => {
      const snapshot = await get(child(room_ref, 'members'));
      if (Object.values(snapshot.val() ?? {}).some(is_member_active)) return;
      await run_transaction(room_ref, (room) => {
        if (Object.values(room?.members ?? {}).some(is_member_active)) return;
        return null;
      }, { applyLocally: false });
    }).catch((error) => {
      console.warn('remove_current_member failed:', error);
    });
    return member_removal_request;
  }

  function bind_page_close_cleanup() {
    state.page_close_cleanup = (event) => {
      if (!event.persisted) remove_current_member();
    };
    window.addEventListener('pagehide', state.page_close_cleanup, { passive: true });
  }

  function sync_current_state(immediate = false) {
    if (!state.has_realtime_sync || !state.state_ref || state.is_applying_remote || member_removal_request) return;

    if (state.sync_debounce_timer) {
      clearTimeout(state.sync_debounce_timer);
      state.sync_debounce_timer = null;
    }
    const write = () => {
      state.sync_debounce_timer = null;
      if (member_removal_request) return;
      const payload = Object.assign({ updated_at: Date.now() }, get_state_payload());
      const signature = get_state_signature(payload);
      if (signature === state.last_synced_signature) return;
      const session_token = state.session_token;
      set(state.state_ref, payload).catch((error) => {
        console.error('create_room_sync: write failed', error);
        if (session_token === state.session_token) notify_status('共有の更新に失敗しました', true);
      });
    };
    if (immediate) {
      write();
    } else {
      state.sync_debounce_timer = setTimeout(write, SYNC_DEBOUNCE_MS);
    }
  }

  // 同時入力時に先に操作した人を優先するための短いロック。
  // 同じ惑星・役割の項目だけをロックし、別の項目は同時に変更できる。
  async function acquire_assignment_lock(planet_key, role, duration_ms) {
    const now = Date.now();
    const member_id = state.member_id || '';
    const local_lock = { by: member_id, at: now, until: now + duration_ms };
    if (member_removal_request) return { committed: false, lock: null };
    if (!state.has_realtime_sync || !state.room_ref) {
      return { committed: true, lock: local_lock };
    }

    const assignment_path = get_assignment_path(planet_key, role);
    if (!assignment_path) return { committed: false, lock: null };

    try {
      const lock_ref = child(state.room_ref, `assignment_locks/${assignment_path}`);
      const result = await run_transaction(lock_ref, (current) => {
        const until = Number(current && current.until) || 0;
        const by = typeof (current && current.by) === 'string' ? current.by : '';
        if (until > now && by !== member_id) return;
        return local_lock;
      });
      return {
        committed: result.committed,
        lock: result.snapshot.val() || null
      };
    } catch (e) {
      console.error('create_room_sync: assignment lock failed', e);
      return { committed: false, lock: null, error: e };
    }
  }

  // ほかの項目を巻き込まず、変更した項目の配列だけを共有する。
  async function update_assignment(planet_key, role, slots) {
    if (member_removal_request) return { committed: false };
    if (!state.has_realtime_sync || !state.state_ref) {
      return { committed: true };
    }

    const assignment_path = get_assignment_path(planet_key, role);
    if (!assignment_path) return { committed: false };

    try {
      await update(state.state_ref, {
        [`planet_assignments/${assignment_path}`]: Array.isArray(slots) ? [...slots] : [],
        updated_at: Date.now()
      });
      return { committed: true };
    } catch (e) {
      console.error('create_room_sync: assignment update failed', e);
      notify_status('共有の更新に失敗しました', true);
      return { committed: false, error: e };
    }
  }

  async function init() {
    if (state.room_ref) return;
    const session_token = ++state.session_token;
    const room_id = read_room_id_from_url(url_param);
    state.room_id = room_id;

    if (!room_id) {
      update_status_display('ローカルモード: ルームIDが未設定');
      return;
    }

    try {
      state.db ??= get_database(get_firebase_app());
    } catch (e) {
      console.error('Firebase init failed', e);
      state.has_realtime_sync = false;
      show_toast('共有の初期化に失敗しました', { type: 'error' });
      update_status_display('ローカルモード: 共有の初期化に失敗しました', true);
      return;
    }

    const user_id = await make_member_id();
    if (session_token !== state.session_token) return;
    if (!user_id) {
      show_toast('認証に失敗しました', { type: 'error' });
      update_status_display('ローカルモード: 認証に失敗しました', true);
      return;
    }
    state.has_realtime_sync = true;

    const room_ref = ref(state.db, `${room_path_prefix}/${room_id}`);
    state.room_ref = room_ref;
    state.state_ref = child(room_ref, 'state');
    state.members_ref = child(room_ref, 'members');

    if (typeof on_room_ready === 'function') on_room_ready(room_ref);

    let first_state_snapshot = true;
    state.unsub_state = on_value(state.state_ref, (snapshot) => {
      if (session_token !== state.session_token) return;
      const data = snapshot.val();
      if (!data) {
        // 初回だけ空の共有状態を初期化する（get を1回減らす）。
        if (first_state_snapshot) {
          first_state_snapshot = false;
          sync_current_state();
        }
        return;
      }
      first_state_snapshot = false;
      state.is_applying_remote = true;
      state.last_synced_signature = get_state_signature(data);
      try {
        apply_remote_state(data);
      } finally {
        state.is_applying_remote = false;
      }
    });

    notify_status(`共有中: ${room_id}`);
    await setup_presence(user_id, session_token);
    if (session_token !== state.session_token || member_removal_request) return;
    watch_connection();
    bind_resume_reconnect();
  }

  async function set_room_id(next_room_id) {
    const normalized = sanitize_room_id(next_room_id);
    if (!normalized) return leave_room();
    const input = document.getElementById('roomIdInput');
    if (input) input.value = normalized;
    if (normalized === state.room_id && state.member_id && !member_removal_request) return;

    const session_token = ++state.session_token;
    const removal = remove_current_member();
    if (removal) await removal;
    if (session_token !== state.session_token) return;

    set_url_room_param(url_param, normalized);
    detach();
    await init();
  }

  async function leave_room() {
    const session_token = ++state.session_token;
    const removal = remove_current_member();
    if (removal) await removal;
    if (session_token !== state.session_token) return;
    detach();
    state.room_id = '';

    const input = document.getElementById('roomIdInput');
    if (input) input.value = '';

    set_url_room_param(url_param, '');
    notify_status('ローカルモード: ルームIDが未設定');
  }

  return { state, init, set_room_id, leave_room, sync_current_state, acquire_assignment_lock, update_assignment };
}
