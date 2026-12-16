import {
  ref, child, get, set, update,
  onValue as on_value, onDisconnect as on_disconnect,
  onChildAdded as on_child_added, onChildChanged as on_child_changed, onChildRemoved as on_child_removed,
  runTransaction as run_transaction
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
import {
  doc, getDoc as get_doc, setDoc as set_doc, increment, deleteField as delete_field
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';
import {
  escape_html, make_member_id, make_hash, get_firebase_store, clear_toasts, read_json_cache, write_json_cache
} from './utils.js';

const USER_CONNECTION_CACHE_KEY = 'sharedUserConnectionCache';
const UNKNOWN_USER_NAME = 'unknown user';
const CUSTOM_USER_NAME_KEY = 'sharedCustomUserName';

const user_profile = read_user_profile(read_json_cache(USER_CONNECTION_CACHE_KEY));

function clean_user_name(value) {
  const name = String(value || '').trim();
  return name === UNKNOWN_USER_NAME ? '' : name;
}

function read_user_profile(connection) {
  let custom_name = normalize_custom_user_name(connection?.custom_name);
  try {
    custom_name = normalize_custom_user_name(localStorage.getItem(CUSTOM_USER_NAME_KEY) || '') || custom_name;
  } catch {}

  return {
    name: custom_name || clean_user_name(connection?.name) || clean_user_name(connection?.default_name),
    custom_name,
    default_name: clean_user_name(connection?.default_name),
  };
}

function truncate_custom_user_name(text) {
  const MAX_UNITS = 10;
  const HALF_WIDTH_MAX_LENGTH = 15;
  const HALF_WIDTH_COST = 0.75;
  const HALF_WIDTH_PATTERN = /^[A-Za-z0-9_-]$/;
  let result = '';
  let units = 0;
  let only_half_width = true;

  for (const character of text) {
    const is_half_width = HALF_WIDTH_PATTERN.test(character);
    only_half_width &&= is_half_width;
    units += is_half_width ? HALF_WIDTH_COST : 1;
    if (only_half_width ? result.length >= HALF_WIDTH_MAX_LENGTH : units > MAX_UNITS) break;
    result += character;
  }

  return result;
}

function normalize_custom_user_name(raw_value) {
  const cleaned = String(raw_value ?? '')
    .replace(/[<>\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return truncate_custom_user_name(cleaned);
}

function get_cached_user_name(mode = 'display') {
  switch (mode) {
    case 'custom':
      return user_profile.custom_name;
    case 'default':
      return user_profile.default_name;
    case 'is-custom':
      return Boolean(user_profile.custom_name);
    default:
      return user_profile.custom_name || user_profile.name;
  }
}

function update_user_profile(values) {
  Object.assign(user_profile, values);
}

async function set_custom_user_name(name) {
  update_user_profile({ custom_name: name, name });

  try {
    localStorage.setItem(CUSTOM_USER_NAME_KEY, name);
  } catch {}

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
  if (user_profile.default_name) {
    return { name: user_profile.default_name, should_store: false };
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
        return { name: generated_name, should_store: generated_name !== UNKNOWN_USER_NAME };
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

  update_user_profile({
    custom_name: '',
    default_name: clean_user_name(resolved.name),
    name: resolved.name,
  });

  try {
    localStorage.removeItem(CUSTOM_USER_NAME_KEY);
  } catch {}

  const cached_connection = read_json_cache(USER_CONNECTION_CACHE_KEY);
  write_json_cache(USER_CONNECTION_CACHE_KEY, {
    user_id: user_id || (cached_connection && cached_connection.user_id) || null,
    name: resolved.name,
    default_name: user_profile.default_name || undefined,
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
    return UNKNOWN_USER_NAME;
  }

  const part_a = group_a.length > 0 ? group_a[hash % group_a.length] : '';
  const part_b = group_b.length > 0 ? group_b[(hash + 115) % group_b.length] : '';
  const part_c = group_c.length > 0 ? group_c[(hash + 935) % group_c.length] : '';

  return part_a + part_b + part_c + '_' + (hash % 1000);
}

async function record_user_connection(user_id) {
  const cached_connection = read_json_cache(USER_CONNECTION_CACHE_KEY);

  if (cached_connection && cached_connection.user_id === user_id && cached_connection.name) {
    if (!user_profile.default_name && cached_connection.default_name) {
      update_user_profile({ default_name: clean_user_name(cached_connection.default_name) });
    }
    update_user_profile({ name: user_profile.custom_name || cached_connection.custom_name || cached_connection.name });
    return;
  }

  try {
    const store = get_firebase_store();
    const user_ref = doc(store, 'users', user_id);

    const snapshot = await get_doc(user_ref);
    const data = snapshot.data() ?? {};
    const default_name = data.default_name || (await generate_user_name(user_id));
    const custom_name = normalize_custom_user_name(data.custom_name || '') || user_profile.custom_name;
    const user_name = custom_name || default_name;

    update_user_profile({
      custom_name,
      default_name: clean_user_name(default_name),
      name: user_name,
    });

    if (custom_name) {
      try {
        localStorage.setItem(CUSTOM_USER_NAME_KEY, custom_name);
      } catch {}
    }

    const update_data = { count: increment(1), time: Date.now() };
    if (!data.default_name && default_name !== UNKNOWN_USER_NAME) update_data.default_name = default_name;
    if (custom_name && custom_name !== data.custom_name) update_data.custom_name = custom_name;
    await set_doc(user_ref, update_data, { merge: true });

    write_json_cache(USER_CONNECTION_CACHE_KEY, {
      user_id,
      name: user_name,
      default_name: user_profile.default_name || undefined,
      custom_name: custom_name || undefined,
    });
  } catch (e) {
    console.warn('Failed to record user connection in Firestore:', e);
  }
}

export {
  get_cached_user_name,
  normalize_custom_user_name,
  truncate_custom_user_name,
  set_custom_user_name,
  reset_custom_user_name,
  record_user_connection,
};

export const ROOM_MEMBER_COLORS = [
  { label: '緑', value: '#4ade80' },
  { label: '黄色', value: '#facc15' },
  { label: '水色', value: '#38bdf8' },
  { label: 'ピンク', value: '#f472b6' },
  { label: 'オレンジ', value: '#fb923c' },
  { label: '白', value: '#f8fafc' },
];

const UNKNOWN_MEMBER_NAME = '名前未取得';

export function get_member_color(slot) {
  if (typeof slot !== 'number' && (typeof slot !== 'string' || !slot.trim())) return null;
  const index = Number(slot);
  return Number.isInteger(index) && index >= 0 && index < ROOM_MEMBER_COLORS.length ? ROOM_MEMBER_COLORS[index] : null;
}

export function normalize_color_slot(slot) {
  return get_member_color(slot) ? Number(slot) : -1;
}

export function compare_member_join_order([id_a, member_a], [id_b, member_b]) {
  const joined_a = Number(member_a?.joined_at) || 0;
  const joined_b = Number(member_b?.joined_at) || 0;
  if (joined_a !== joined_b) return joined_a - joined_b;
  return id_a < id_b ? -1 : id_a > id_b ? 1 : 0;
}

export function is_member_active(member) {
  if (!member || typeof member !== 'object') return false;
  if (!member.session_based && !('sessions' in member)) return true;
  const sessions = member.sessions;
  return Boolean(sessions && typeof sessions === 'object' && Object.keys(sessions).length);
}

export function assign_member_colors(members) {
  const entries = Object.entries(members || {})
    .filter(([, member]) => is_member_active(member))
    .sort(compare_member_join_order);
  const used_slots = new Set();
  const unassigned = [];

  for (const [, member] of entries) {
    const slot = normalize_color_slot(member.color);
    if (slot < 0 || used_slots.has(slot)) {
      unassigned.push(member);
    } else {
      used_slots.add(slot);
      member.color = slot;
    }
  }

  const reserved_slots = new Set();
  for (const member of Object.values(members || {})) {
    if (is_member_active(member)) continue;
    const slot = normalize_color_slot(member.color);
    if (slot >= 0) reserved_slots.add(slot);
  }
  const pick_slot = () => {
    const free_slots = [...ROOM_MEMBER_COLORS.keys()].filter((slot) => !used_slots.has(slot));
    return free_slots.find((slot) => !reserved_slots.has(slot)) ?? free_slots[0] ?? -1;
  };
  for (const member of unassigned) {
    const slot = pick_slot();
    if (slot >= 0) used_slots.add(slot);
    member.color = slot;
  }
}

export function needs_member_color_fix(members) {
  const used = new Set();
  let has_unassigned = false;

  for (const member of Object.values(members || {})) {
    if (!is_member_active(member)) continue;
    const slot = normalize_color_slot(member.color);
    if (slot < 0) {
      has_unassigned = true;
      continue;
    }
    if (used.has(slot)) return true;
    used.add(slot);
  }

  return has_unassigned && used.size < ROOM_MEMBER_COLORS.length;
}

export function get_user_name_class(name, is_custom) {
  const text = String(name || '').trim();
  if (is_custom || !text || text === UNKNOWN_MEMBER_NAME) return '';
  if (text.includes('_115') || text.includes('_935')) return 'rare';
  return text.includes('_') ? '' : 'special';
}

export function snapshot_member_names(members) {
  return Object.fromEntries(Object.entries(members).map(([id, member]) => [
    id, { name: member.name || '', custom: Boolean(member.custom) }
  ]));
}

function get_text_offset(root, node, offset) {
  if (!node || !root.contains(node)) return null;
  const range = document.createRange();
  range.selectNodeContents(root);
  try {
    range.setEnd(node, offset);
  } catch {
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

export function create_room_member_ui(config) {
  const {
    state,
    get_current_member_id,
    get_cached_user_name,
    get_default_user_name_hint,
    normalize_custom_user_name,
    truncate_custom_user_name,
    set_custom_user_name,
    reset_custom_user_name,
    update_presence_name,
    rerender_status_display,
    show_toast,
  } = config;

  let name_editing = false;
  let name_draft = '';
  let name_edit_focus_pending = false;
  let name_saving = false;
  let dropdown_open = false;

  function finish_name_edit() {
    name_editing = false;
    name_draft = '';
    name_edit_focus_pending = false;
  }

  function start_name_edit() {
    name_editing = true;
    name_draft = get_cached_user_name('custom');
    name_edit_focus_pending = true;
    rerender_status_display();
  }

  function cancel_name_edit() {
    finish_name_edit();
    rerender_status_display();
  }

  async function commit_name_edit() {
    if (name_saving) return;

    const session_token = state.session_token;
    const next_name = normalize_custom_user_name(name_draft);
    const is_custom = Boolean(next_name);

    name_saving = true;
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
      if (session_token === state.session_token) name_saving = false;
    }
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
      name_draft = limited_value;
      if (hint) hint.hidden = !!limited_value.trim();
    };

    input.addEventListener('focus', () => {
      if (!(input.textContent || '') && input.children.length > 0) input.textContent = '';
    });
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('input', (event) => {
      if (!event.isComposing && !composing) {
        sync_name_value();
      } else {
        name_draft = input.textContent || '';
        if (hint) hint.hidden = !!name_draft.trim();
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

    if (name_edit_focus_pending) {
      name_edit_focus_pending = false;
      input.focus();
      set_selection_offsets(input, input.textContent.length);
    } else if (restore_focus) {
      input.focus();
      const fallback = (input.textContent || '').length;
      set_selection_offsets(input, selection_start ?? fallback, selection_end ?? fallback);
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
    const default_name_hint = get_default_user_name_hint();

    const rows = ordered_members.map(([id, member]) => {
      const is_self = id === current_uid;
      const cached_self_name = is_self ? (get_cached_user_name() || get_cached_user_name('default') || '') : '';
      const raw_member_name = String(member.name || cached_self_name || '').trim();
      const has_member_name = !!raw_member_name;
      const member_name = has_member_name ? raw_member_name : UNKNOWN_MEMBER_NAME;
      const is_custom = !!member.custom || (is_self && get_cached_user_name('is-custom'));
      const item_class = ['member-dropdown-item'];
      if (!has_member_name) item_class.push('member-name-missing');
      const name_class = get_user_name_class(member_name, is_custom);
      if (name_class) item_class.push(name_class);
      if (is_self) item_class.push('is-self');
      const class_value = item_class.join(' ');
      const member_color = get_member_color(member.color);
      const color_style = ` style="--member-color:${member_color ? member_color.value : '#64748b'}"`;
      const color_mark = `<span class="member-color-mark"${color_style} aria-hidden="true"><span class="member-status-dot"></span></span>`;

      if (is_self && name_editing) {
        return `
          <div class="${class_value} member-dropdown-item--editing">
            ${color_mark}
            <div class="member-name-editor">
              <span class="member-name-hint" ${name_draft.trim() ? 'hidden' : ''} aria-hidden="true">${escape_html(default_name_hint)}</span>
              <div id="memberNameInput" class="member-name-input" contenteditable="true" role="textbox" aria-multiline="false" aria-label="ルームで使う名前" aria-placeholder="${escape_html(default_name_hint)}" enterkeyhint="done" spellcheck="false">${escape_html(name_draft)}</div>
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
      <div class="member-dropdown-header"><span>メンバー</span></div>
      ${rows}
      ${ordered_members.length <= 1 ? '<div class="member-dropdown-empty">他のメンバーはいません</div>' : ''}
    `;
    bind_member_name_controls(list_container, restore_focus, selection_start, selection_end);
  }

  function render_member_count(members) {
    const meta_container = document.getElementById('roomMetaInfo');
    const list_container = document.getElementById('roomMemberListDropdown');
    if (!meta_container) return;

    const current_uid = get_current_member_id() || 'guest';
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
      const is_open = dropdown_open;
      badge.textContent = `人数: ${member_count} ${is_open ? '▲' : '▼'}`;
      badge.setAttribute('aria-expanded', String(is_open));
      if (!list_container) return;
      list_container.style.display = is_open ? 'flex' : 'none';
      if (is_open) render_member_dropdown(members, current_uid, list_container);
    };

    badge.onclick = list_container ? () => {
      dropdown_open = !dropdown_open;
      render_dropdown();
    } : null;
    render_dropdown();
  }

  function apply_member_diff(previous_members, current_members, current_uid) {
    const current_names = snapshot_member_names(current_members);
    for (const [before, after, type, label] of [
      [previous_members, current_names, 'leave', 'が退室'],
      [current_names, previous_members, 'join', 'が入室'],
    ]) {
      for (const [id, member] of Object.entries(before)) {
        if (id === current_uid || Object.hasOwn(after, id)) continue;
        show_toast(member.name, {
          type,
          label,
          name_class: get_user_name_class(member.name, member.custom),
        });
      }
    }
    return current_names;
  }

  return {
    finish_name_edit,
    render_member_dropdown,
    render_member_count,
    apply_member_diff,
    is_dropdown_open: () => dropdown_open,
  };
}

export function create_room_presence(config) {
  const { state, on_members_change, update_status_display, rerender_status_display, show_toast } = config;

  const get_default_user_name_hint = () => {
    const default_name = get_cached_user_name('default');
    if (default_name) return default_name;
    if (get_cached_user_name('is-custom')) return '';
    return get_cached_user_name() || '';
  };
  let last_cached_members = {};
  let member_removal_request = null;
  let member_id = null;
  let member_fingerprint = null;
  const tab_id = globalThis.crypto?.randomUUID?.() ?? `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  let known_members = {};
  let first_member_snapshot = false;
  let member_diff_timer = null;
  let color_fix_running = false;
  let color_fix_pending = false;
  let unsub_members = null;
  let unsub_connection = null;
  let resume_cleanup = null;
  let last_resume_at = 0;
  let page_close_cleanup = null;
  let session_path = `sessions/${tab_id}`;

  async function update_presence_name(next_name, is_custom = true) {
    if (!state.members_ref || !member_id || member_removal_request) return;

    const session_token = state.session_token;
    const my_member_ref = child(state.members_ref, member_id);
    const current_data = last_cached_members[member_id] || {};
    const next_data = {
      joined_at: Number(current_data.joined_at) || Date.now(),
      name: next_name,
      fp: member_fingerprint || current_data.fp || '',
      custom: is_custom,
    };

    await update(my_member_ref, { ...next_data, [session_path]: true });
    if (session_token !== state.session_token || member_removal_request) return;

    last_cached_members = { ...last_cached_members, [member_id]: { ...current_data, ...next_data } };
    known_members[member_id] = { name: next_name, custom: is_custom };
  }

  const member_ui = create_room_member_ui({
    state,
    get_current_member_id: () => member_id,
    get_cached_user_name,
    get_default_user_name_hint,
    normalize_custom_user_name,
    truncate_custom_user_name,
    set_custom_user_name,
    reset_custom_user_name,
    update_presence_name,
    rerender_status_display,
    show_toast,
  });

  function notify_members(members) {
    if (typeof on_members_change !== 'function') return;
    try {
      on_members_change(members || {}, member_id);
    } catch (e) {
      console.warn('on_members_change failed:', e);
    }
  }

  async function ensure_room_colors() {
    if (!state.members_ref) return;
    if (color_fix_running) {
      color_fix_pending = true;
      return;
    }

    const members_ref = state.members_ref;
    color_fix_running = true;
    try {
      await run_transaction(members_ref, (members) => {
        if (!members) return undefined;
        const active = Object.fromEntries(
          Object.entries(members).filter(([, member]) => is_member_active(member))
        );
        if (!needs_member_color_fix(active)) return undefined;
        assign_member_colors(active);
        return active;
      });
    } catch (e) {
      console.warn('member color assignment failed:', e);
    } finally {
      if (state.members_ref === members_ref) {
        color_fix_running = false;
        if (color_fix_pending) {
          color_fix_pending = false;
          ensure_room_colors();
        }
      }
    }
  }

  function apply_member_diff(current_members) {
    known_members = member_ui.apply_member_diff(known_members, current_members, member_id);
  }

  function handle_members_snapshot(members) {
    const active_members = Object.fromEntries(Object.entries(members ?? {}).filter(([, member]) => is_member_active(member)));
    last_cached_members = active_members;

    if (needs_member_color_fix(active_members)) {
      assign_member_colors(active_members);
      ensure_room_colors();
    }

    notify_members(active_members);

    if (!first_member_snapshot) {
      first_member_snapshot = true;
      known_members = snapshot_member_names(active_members);
    } else {
      clearTimeout(member_diff_timer);
      member_diff_timer = setTimeout(() => {
        member_diff_timer = null;
        apply_member_diff(last_cached_members);
      }, 400);
    }
    update_status_display(`共有中: ${state.room_id}`);
  }

  async function restore_member_presence() {
    if (!state.members_ref || !member_id || !member_fingerprint || member_removal_request) return;

    const token = state.session_token;
    const my_member_ref = child(state.members_ref, member_id);

    try {
      const snapshot = await get(my_member_ref);
      if (token !== state.session_token || member_removal_request) return;

      const current_data = snapshot.val() || {};
      const member_name = get_cached_user_name();
      const is_custom_name = get_cached_user_name('is-custom');
      const session_ref = child(my_member_ref, session_path);
      const has_session = Boolean(current_data.sessions?.[tab_id]);
      const is_registered =
        current_data.fp === member_fingerprint &&
        current_data.name === member_name &&
        Boolean(current_data.custom) === is_custom_name && current_data.session_based === true;

      if (!is_registered) {
        await update(my_member_ref, {
          joined_at: current_data.joined_at || Date.now(),
          name: member_name,
          fp: member_fingerprint,
          custom: is_custom_name,
          session_based: true,
          [session_path]: true,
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
    unsub_connection = on_value(ref(state.db, '.info/connected'), (snapshot) => {
      if (!first_emit && snapshot.val() === true) restore_member_presence();
      first_emit = false;
    });
  }

  function bind_resume_reconnect() {
    if (resume_cleanup) return;

    const handle_resume = () => {
      if (document.visibilityState === 'hidden') return;

      const now = Date.now();
      if (now - last_resume_at < 1500) return;
      last_resume_at = now;
      restore_member_presence();
    };

    document.addEventListener('visibilitychange', handle_resume);
    window.addEventListener('pageshow', handle_resume);
    window.addEventListener('online', handle_resume);
    resume_cleanup = () => {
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
      const is_custom_name = get_cached_user_name('is-custom');
      const members = snapshot.val() || {};

      let final_key = member_hash;
      let branch = 1;
      while (members[final_key] && members[final_key].fp !== fingerprint) {
        branch += 1;
        final_key = `${member_hash}-${branch}`;
      }
      member_id = final_key;
      member_fingerprint = fingerprint;

      const my_member_ref = child(members_ref, final_key);
      const current_data = members[final_key] || {};
      const member_data = {
        joined_at: current_data.joined_at || Date.now(),
        name: display_name,
        fp: fingerprint,
        custom: is_custom_name,
        color: current_data.color,
        session_based: true,
        sessions: { [tab_id]: true },
      };

      const merged_members = { ...members, [final_key]: member_data };
      const needs_color_fix = needs_member_color_fix(merged_members);
      assign_member_colors(merged_members);
      const { sessions, ...presence } = member_data;

      await update(my_member_ref, { ...presence, [session_path]: sessions[tab_id] });
      if (session_token !== state.session_token || member_removal_request) return;
      await on_disconnect(child(my_member_ref, session_path)).remove();
      if (session_token !== state.session_token || member_removal_request) return;
      if (needs_color_fix) await ensure_room_colors();
    } catch (e) {
      console.warn('setup_presence failed:', e);
    }

    if (session_token !== state.session_token || member_removal_request) return;
    const members_cache = {};
    let members_flush_scheduled = false;
    const flush_members = () => {
      members_flush_scheduled = false;
      if (session_token !== state.session_token) return;
      handle_members_snapshot(JSON.parse(JSON.stringify(members_cache)));
    };
    const schedule_members_flush = () => {
      if (members_flush_scheduled) return;
      members_flush_scheduled = true;
      queueMicrotask(flush_members);
    };
    const member_unsubs = [
      on_child_added(members_ref, (snapshot) => {
        members_cache[snapshot.key] = snapshot.val();
        schedule_members_flush();
      }),
      on_child_changed(members_ref, (snapshot) => {
        members_cache[snapshot.key] = snapshot.val();
        schedule_members_flush();
      }),
      on_child_removed(members_ref, (snapshot) => {
        delete members_cache[snapshot.key];
        schedule_members_flush();
      })
    ];
    unsub_members = () => member_unsubs.forEach((unsub) => unsub());
    bind_page_close_cleanup();
    watch_connection();
    bind_resume_reconnect();
  }

  function detach() {
    clearTimeout(member_diff_timer);
    member_diff_timer = null;
    first_member_snapshot = false;
    known_members = {};
    member_fingerprint = null;
    member_removal_request = null;
    member_id = null;
    color_fix_running = false;
    color_fix_pending = false;
    member_ui.finish_name_edit();
    last_cached_members = {};
    notify_members({});

    resume_cleanup?.();
    resume_cleanup = null;
    unsub_connection?.();
    unsub_connection = null;
    clear_toasts();
    const dropdown = document.getElementById('roomMemberListDropdown');
    if (dropdown && !member_ui.is_dropdown_open()) {
      dropdown.style.display = 'none';
      dropdown.innerHTML = '';
    }
    unsub_members?.();
    unsub_members = null;
    if (page_close_cleanup) {
      window.removeEventListener('pagehide', page_close_cleanup);
      page_close_cleanup = null;
    }
  }

  function remove_current_member() {
    if (!member_id || !state.members_ref) return;
    if (member_removal_request) return member_removal_request;

    const removing_member_id = member_id;
    const current_session_path = session_path;
    member_removal_request = run_transaction(state.room_ref, (room) => {
      if (!room) return null;
      const members = { ...(room.members ?? {}) };
      const member = members[removing_member_id];
      if (member) {
        const sessions = { ...member.sessions };
        delete sessions[tab_id];
        if (Object.keys(sessions).length) members[removing_member_id] = { ...member, sessions };
        else delete members[removing_member_id];
      }
      if (Object.values(members).some(is_member_active)) return { ...room, members };
      return null;
    }, { applyLocally: false })
      .then(() => on_disconnect(child(state.members_ref, `${removing_member_id}/${current_session_path}`)).cancel())
      .catch((error) => {
        console.warn('remove_current_member failed:', error);
      });
    return member_removal_request;
  }

  function leave_room_before_unload() {
    if (!member_id || !state.room_ref) return null;
    return remove_current_member();
  }

  function bind_page_close_cleanup() {
    page_close_cleanup = (event) => {
      if (!event.persisted) remove_current_member();
    };
    window.addEventListener('pagehide', page_close_cleanup, { passive: true });
  }

  return {
    setup_presence,
    detach,
    remove_current_member,
    leave_room_before_unload,
    get_member_id: () => member_id,
    is_member_removal_pending: () => Boolean(member_removal_request),
    render_member_count: (members) => member_ui.render_member_count(members ?? last_cached_members),
    set_room_refs: (database, room_ref, members_ref) => {
      state.db = database;
      state.room_ref = room_ref;
      state.members_ref = members_ref;
    },
  };
}
