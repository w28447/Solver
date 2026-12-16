import {
  ref, child, get, update,
  onValue as on_value, onChildAdded as on_child_added,
  onChildChanged as on_child_changed, onChildRemoved as on_child_removed,
  runTransaction as run_transaction, getDatabase as get_database
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
import { show_toast, make_member_id, copy_to_clipboard, get_firebase_app } from './utils.js';
import { create_room_presence } from './room-members.js';

const SYNC_DEBOUNCE_MS = 120;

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
      const active_room_id =
        room_input && room_input.value ? sanitize_room_id(room_input.value) : read_room_id_from_url(url_param);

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
    const created_at_ref = child(room_ref, 'created_at');
    const snapshot = await get(created_at_ref);
    if (Number(snapshot.val())) return;
    const created_at = Date.now();
    await run_transaction(created_at_ref, (current) => (Number(current) ? undefined : created_at));
  } catch {}
}

function stable_stringify(value) {
  if (Array.isArray(value)) return `[${value.map(stable_stringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable_stringify(value[key])}`).join(',')}}}`;
  }
  return JSON.stringify(value);
}

function diff_state_updates(prev, next, prefix = '', out = {}) {
  const is_plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (is_plain(next) && is_plain(prev || {})) {
    const prev_obj = prev || {};
    const keys = new Set([...Object.keys(prev_obj), ...Object.keys(next)]);
    keys.forEach((key) => diff_state_updates(prev_obj[key], next[key], prefix ? `${prefix}/${key}` : key, out));
    return out;
  }
  if (next === undefined || next === null) {
    if (prev !== undefined && prev !== null) out[prefix] = null;
    return out;
  }
  if (stable_stringify(prev) !== stable_stringify(next)) out[prefix] = next;
  return out;
}

function get_state_signature(payload) {
  const { updated_at, ...state_payload } = payload;
  return stable_stringify(state_payload);
}

function watch_state_parts(state_ref, keys, map_keys, on_data) {
  const parts = {};
  const unsubs = [];
  let ready = false;
  let stopped = false;

  const normalize = (value) => {
    if (value == null) return null;
    if (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) return null;
    return value;
  };
  const emit = () => {
    const data = Object.keys(parts).length ? JSON.parse(JSON.stringify(parts)) : null;
    on_data(data);
  };
  const commit = (key, next) => {
    next = normalize(next);
    if (stable_stringify(normalize(parts[key])) === stable_stringify(next)) return;
    if (next == null) delete parts[key];
    else parts[key] = next;
    if (ready) emit();
  };

  (async () => {
    const snapshots = await Promise.all(keys.map((key) => get(child(state_ref, key))));
    if (stopped) return;
    keys.forEach((key, i) => commit(key, snapshots[i].val()));
    ready = true;
    emit();

    keys.forEach((key) => {
      const part_ref = child(state_ref, key);
      if (map_keys.includes(key)) {
        const set_child = (snapshot) => commit(key, { ...(parts[key] ?? {}), [snapshot.key]: snapshot.val() });
        const drop_child = (snapshot) => {
          const next = { ...(parts[key] ?? {}) };
          delete next[snapshot.key];
          commit(key, next);
        };
        unsubs.push(
          on_child_added(part_ref, set_child),
          on_child_changed(part_ref, set_child),
          on_child_removed(part_ref, drop_child)
        );
      } else {
        unsubs.push(on_value(part_ref, (snapshot) => commit(key, snapshot.val())));
      }
    });
  })().catch((e) => console.error('state watch failed', e));

  return () => {
    stopped = true;
    unsubs.forEach((unsub) => unsub());
  };
}

export function create_room_sync(config) {
  const {
    room_path_prefix,
    url_param = 'room',
    get_state_payload,
    apply_remote_state,
    on_room_ready,
    on_members_change,
    state_keys = null,
    state_map_keys = [],
    direct_write_keys = [],
  } = config;

  const state = {
    session_token: 0,
    db: null,
    room_id: '',
    room_ref: null,
    state_ref: null,
    members_ref: null,
  };

  let unsub_state = null;
  let sync_timer = null;
  let is_applying_remote = false;
  let last_synced_signature = null;
  let last_local_payload = null;
  let state_message = '';
  let write_chain = Promise.resolve();

  function notify_status(message, is_error) {
    if (is_error) {
      show_toast(message, { type: 'error' });
      return;
    }
    update_status_display(message);
  }

  function update_status_display(message, is_error = false) {
    state_message = message;
    const status_node = document.getElementById('shareStatus');
    if (status_node) {
      status_node.textContent = message;
      status_node.style.color = is_error ? '#ff8a8a' : '#93c5fd';
    }

    member_presence.render_member_count();
  }

  function rerender_status_display() {
    const message =
      state_message || (state.room_id ? `共有中: ${state.room_id}` : 'ローカルモード: ルームIDが未設定');
    update_status_display(message);
  }

  const member_presence = create_room_presence({
    state,
    on_members_change,
    update_status_display,
    rerender_status_display,
    show_toast,
  });

  function reset_sync_timers() {
    clearTimeout(sync_timer);
    sync_timer = null;
    unsub_state?.();
    unsub_state = null;
  }

  function detach() {
    reset_sync_timers();
    state.session_token += 1;
    last_synced_signature = null;
    last_local_payload = null;
    state.room_ref = null;
    state.state_ref = null;
    state.members_ref = null;
  }

  function sync_current_state(immediate = false) {
    if (
      !state.state_ref ||
      is_applying_remote ||
      member_presence.is_member_removal_pending()
    )
      return;

    clearTimeout(sync_timer);
    const write = () => {
      sync_timer = null;
      if (member_presence.is_member_removal_pending()) return;
      const payload = Object.assign({ updated_at: Date.now() }, get_state_payload());
      const signature = get_state_signature(payload);
      if (signature === last_synced_signature) return;
      const local_updates = diff_state_updates(last_local_payload || {}, payload);
      Object.keys(local_updates)
        .filter((path) => direct_write_keys.some((key) => path === key || path.startsWith(`${key}/`)))
        .forEach((path) => delete local_updates[path]);
      last_local_payload = JSON.parse(JSON.stringify(payload));
      if (Object.keys(local_updates).length === 0) return;
      const session_token = state.session_token;
      write_chain = write_chain
        .then(() => update(state.state_ref, local_updates))
        .then(() => {
          if (session_token === state.session_token) {
            last_synced_signature = signature;
          }
        })
        .catch((error) => {
          console.error('create_room_sync: write failed', error);
          if (session_token === state.session_token) notify_status('共有の更新に失敗しました', true);
        });
    };
    if (immediate) write();
    else sync_timer = setTimeout(write, SYNC_DEBOUNCE_MS);
  }

  function write_state_updates(updates) {
    if (!state.state_ref || !Object.keys(updates).length) return;
    write_chain = write_chain
      .then(() => update(state.state_ref, updates))
      .catch((error) => {
        console.error('create_room_sync: state write failed', error);
        notify_status('共有の更新に失敗しました', true);
      });
  }

  async function transact_state_child(path, resolve_next, read_path = path) {
    if (member_presence.is_member_removal_pending()) return { committed: false };
    if (!state.state_ref) return { committed: true, value: undefined };

    const session_token = state.session_token;
    try {
      const value_ref = child(state.state_ref, path);
      const transaction = write_chain.then(() => run_transaction(value_ref, (current) => resolve_next(current)));
      write_chain = transaction.catch(() => {});
      await transaction;
      const value = (await get(child(state.state_ref, read_path))).val();
      if (session_token === state.session_token) last_synced_signature = null;
      return { committed: true, value };
    } catch (e) {
      console.error('create_room_sync: state transaction failed', e);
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
      show_toast('共有の初期化に失敗しました', { type: 'error' });
      update_status_display('ローカルモード: 共有の初期化に失敗しました', true);
      return;
    }

    const user_id_request = make_member_id();
    let user_id = null;
    let pending_state = null;

    const room_ref = ref(state.db, `${room_path_prefix}/${room_id}`);
    state.room_ref = room_ref;
    state.state_ref = child(room_ref, 'state');
    state.members_ref = child(room_ref, 'members');
    member_presence.set_room_refs(state.db, room_ref, state.members_ref);

    if (typeof on_room_ready === 'function') on_room_ready(room_ref);

    let first_state_snapshot = true;
    const handle_state_data = (data) => {
      if (session_token !== state.session_token) return;
      if (!user_id) {
        pending_state = { data };
        return;
      }
      if (!data) {
        if (first_state_snapshot) {
          first_state_snapshot = false;
          sync_current_state();
        }
        return;
      }
      first_state_snapshot = false;
      is_applying_remote = true;
      last_synced_signature = get_state_signature(data);
      last_local_payload = JSON.parse(JSON.stringify(data));
      try {
        apply_remote_state(data);
      } finally {
        is_applying_remote = false;
      }
    };
    unsub_state = state_keys
      ? watch_state_parts(state.state_ref, state_keys, state_map_keys, handle_state_data)
      : on_value(state.state_ref, (snapshot) => handle_state_data(snapshot.val()));
    notify_status(`共有中: ${room_id}`);

    user_id = await user_id_request;
    if (session_token !== state.session_token) return;
    if (!user_id) {
      detach();
      show_toast('認証に失敗しました', { type: 'error' });
      update_status_display('ローカルモード: 認証に失敗しました', true);
      return;
    }
    if (pending_state) {
      const { data } = pending_state;
      pending_state = null;
      handle_state_data(data);
    }

    await member_presence.setup_presence(user_id, session_token);
    if (session_token !== state.session_token || member_presence.is_member_removal_pending()) return;
  }

  async function set_room_id(next_room_id) {
    const normalized = sanitize_room_id(next_room_id);
    if (!normalized) return leave_room();
    const input = document.getElementById('roomIdInput');
    if (input) input.value = normalized;
    if (normalized === state.room_id && member_presence.get_member_id() && !member_presence.is_member_removal_pending()) return;

    const session_token = ++state.session_token;
    const removal = member_presence.remove_current_member();
    if (removal) await removal;
    if (session_token !== state.session_token) return;

    set_url_room_param(url_param, normalized);
    member_presence.detach();
    detach();
    await init();
  }

  async function leave_room() {
    const session_token = ++state.session_token;
    const removal = member_presence.remove_current_member();
    if (removal) await removal;
    if (session_token !== state.session_token) return;
    member_presence.detach();
    detach();
    state.room_id = '';

    const input = document.getElementById('roomIdInput');
    if (input) input.value = '';

    set_url_room_param(url_param, '');
    notify_status('ローカルモード: ルームIDが未設定');
  }

  function leave_room_sync() {
    return member_presence.leave_room_before_unload();
  }

  return {
    state,
    get_session_token: () => state.session_token,
    init,
    set_room_id,
    leave_room,
    leave_room_sync,
    sync_current_state,
    transact_state_child,
    write_state_updates,
  };
}
