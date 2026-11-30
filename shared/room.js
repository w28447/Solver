import { ref, child, get, set, remove, onValue, onDisconnect } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
import { getDatabase } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-database.js';
import {
  show_status, get_cached_user_name, make_member_id,
  make_hash, record_user_connection, get_user_class,
  copy_to_clipboard, get_firebase_app, escape_html
} from './utils.js';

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

export function bind_room_controls(elements, room_sync, url_param = 'room') {
  const { room_input, join_room_btn, copy_room_btn, leave_room_btn } = elements;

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
        show_status('ルームIDが未設定', true);
        return;
      }

      const url = new URL(window.location.href);
      url.searchParams.set(url_param, active_room_id);

      try {
        await copy_to_clipboard(url.toString());
        show_status('URLをコピーしました');
      } catch (e) {
        let message = 'URLのコピーに失敗しました';

        if (e.name === 'NotAllowedError') {
          message = 'コピー権限が拒否されたか、操作の有効期限が切れました';
        } else if (e.message && e.message.includes('not supported')) {
          message = 'お使いのブラウザはコピー機能に対応していません';
        }
        show_status(message, true);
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
    const snapshot = await get(room_ref);
    const room_data = snapshot.val() || {};
    if (!Number(room_data.created_at || 0)) {
      await set(child(room_ref, 'created_at'), Date.now());
    }
  } catch (e) {}
}

const SYNC_DEBOUNCE_MS = 250;
const MEMBER_DIFF_DEBOUNCE_MS = 400;
const TOAST_LIFETIME_MS = 4500;
const MAX_TOASTS = 4;
const RECONNECT_MIN_INTERVAL_MS = 1500;

function snapshot_member_names(members) {
  const result = {};
  Object.keys(members || {}).forEach((id) => {
    result[id] = (members[id] || {}).name || '???';
  });
  return result;
}

function ensure_toast_container() {
  let container = document.getElementById('roomToastContainer');
  if (container) return container;

  container = document.createElement('div');
  container.id = 'roomToastContainer';
  container.className = 'room-toast-container';
  container.setAttribute('aria-live', 'polite');
  container.setAttribute('aria-atomic', 'false');
  document.body.appendChild(container);
  return container;
}

function dismiss_toast(toast) {
  if (!toast || toast.classList.contains('is-leaving')) return;
  toast.classList.add('is-leaving');
  setTimeout(() => toast.remove(), 220);
}

function push_room_toast(type, name) {
  if (!document.body) return;

  const is_join = type === 'join';
  const container = ensure_toast_container();
  while (container.children.length >= MAX_TOASTS) {
    container.firstElementChild.remove();
  }

  const safe_name = name || '???';
  const toast = document.createElement('div');
  toast.className = is_join ? 'room-toast' : 'room-toast room-toast--leave';
  toast.setAttribute('role', 'status');
  toast.title = 'クリックで閉じる';
  toast.innerHTML =
    '<span class="room-toast-text">' +
      '<span class="room-toast-name ' + get_user_class(String(safe_name)) + '">' + escape_html(safe_name) + '</span>' +
      '<span class="room-toast-label">' + (is_join ? 'が入室' : 'が退室') + '</span>' +
    '</span>';

  toast.addEventListener('click', () => dismiss_toast(toast));
  container.appendChild(toast);
  setTimeout(() => dismiss_toast(toast), TOAST_LIFETIME_MS);
}

export function create_room_sync(config) {
  const {
    room_path_prefix,
    url_param = 'room',
    get_state_payload,
    apply_remote_state,
    on_room_ready
  } = config;

  const state = {
    room_id: '',
    db: null,
    room_ref: null,
    state_ref: null,
    members_ref: null,
    member_id: null,
    has_realtime_sync: false,
    is_applying_remote: false,
    unsub_state: null,
    unsub_members: null,
    sync_debounce_timer: null,
    page_close_cleanup: null,
    member_diff_timer: null,
    first_member_snapshot: false,
    known_members: {},
    pending_members: null,
    dropdown_open: false,
    session_token: 0,
    member_fingerprint: null,
    unsub_connection: null,
    resume_cleanup: null,
    last_resume_at: 0
  };

  let last_cached_members = {};

  function notify_status(message, is_error) {
    update_status_display(message, is_error, last_cached_members);
  }

  function update_status_display(message, is_error, members = {}) {
    show_status(message, is_error);

    const meta_container = document.getElementById('roomMetaInfo');
    const list_container = document.getElementById('roomMemberListDropdown');
    if (!meta_container) return;

    const current_uid = state.member_id || 'guest';
    const my_member = members[current_uid];
    const my_name = (my_member && my_member.name) || get_cached_user_name() || '';
    const member_ids = Object.keys(members);
    const member_count = member_ids.length > 0 ? member_ids.length : 1;
    const is_open = !!state.dropdown_open;

    const name_class = ['username', get_user_class(my_name)];

    meta_container.innerHTML = `
      <span class="${name_class.join(' ')}">${escape_html(my_name)}</span>
      <button id="memberCountBadge" class="btn btn-neutral member-count-badge" aria-expanded="${is_open}" aria-controls="roomMemberListDropdown">人数: ${member_count} ${is_open ? '▲' : '▼'}</button>
    `;

    bind_member_count_badge(member_ids, members, current_uid, list_container);

    if (is_open && list_container) {
      list_container.style.display = 'flex';
      render_member_dropdown(member_ids, members, current_uid, list_container);
    }
  }

  function bind_member_count_badge(member_ids, members, current_uid, list_container) {
    const badge = document.getElementById('memberCountBadge');
    if (!badge || !list_container) return;

    badge.onclick = () => {
      state.dropdown_open = !state.dropdown_open;

      list_container.style.display = state.dropdown_open ? 'flex' : 'none';
      badge.textContent = `人数: ${member_ids.length > 0 ? member_ids.length : 1} ${state.dropdown_open ? '▲' : '▼'}`;
      badge.setAttribute('aria-expanded', String(state.dropdown_open));

      if (state.dropdown_open) {
        render_member_dropdown(member_ids, members, current_uid, list_container);
      }
    };
  }

  function render_member_dropdown(member_ids, members, current_uid, list_container) {
    const unique_ids = member_ids.length > 0 ? member_ids : [current_uid];
    const ordered_ids = unique_ids.slice().sort((a, b) => {
      if (a === current_uid) return -1;
      if (b === current_uid) return 1;
      const joined_a = Number((members[a] || {}).joined_at) || 0;
      const joined_b = Number((members[b] || {}).joined_at) || 0;
      return joined_a - joined_b;
    });

    const rows = ordered_ids.map((id) => {
      const member_name = (members[id] || {}).name || '???';
      const is_self = id === current_uid;
      const item_class = ['member-dropdown-item', get_user_class(member_name)];
      if (is_self) item_class.push('is-self');

      return `
        <div class="${item_class.filter(Boolean).join(' ')}">
          <span class="member-status-dot" aria-hidden="true"></span>
          <span class="member-dropdown-name">${escape_html(member_name)}</span>
          ${is_self ? '<span class="member-self-tag">あなた</span>' : ''}
        </div>
      `;
    }).join('');

    list_container.innerHTML = `
      <div class="member-dropdown-header">
        <span>メンバー</span>
        <span class="member-dropdown-count">${unique_ids.length}人</span>
      </div>
      ${rows}
      ${ordered_ids.length <= 1 ? '<div class="member-dropdown-empty">他のメンバーはいません</div>' : ''}
    `;
  }

  function apply_member_diff(members) {
    const current = members || {};
    const known = state.known_members || {};
    const added_ids = [];
    const removed_ids = [];

    Object.keys(current).forEach((id) => {
      if (!(id in known)) added_ids.push(id);
    });
    Object.keys(known).forEach((id) => {
      if (!(id in current)) removed_ids.push(id);
    });

    state.known_members = snapshot_member_names(current);

    if (added_ids.length === 0 && removed_ids.length === 0) return;

    removed_ids.forEach((id) => {
      if (id === state.member_id) return;
      push_room_toast('leave', known[id]);
    });
    added_ids.forEach((id) => {
      if (id === state.member_id) return;
      push_room_toast('join', (current[id] || {}).name);
    });

    if (state.room_id) {
      update_status_display(`共有中: ${state.room_id}`, false, current);
    }
  }

  function handle_members_snapshot(members) {
    last_cached_members = members;

    if (!state.first_member_snapshot) {
      state.first_member_snapshot = true;
      state.known_members = snapshot_member_names(members);
      update_status_display(`共有中: ${state.room_id}`, false, members);
    } else {
      state.pending_members = members;
      if (state.member_diff_timer) clearTimeout(state.member_diff_timer);
      state.member_diff_timer = setTimeout(() => {
        state.member_diff_timer = null;
        apply_member_diff(state.pending_members);
      }, MEMBER_DIFF_DEBOUNCE_MS);

      update_status_display(`共有中: ${state.room_id}`, false, members);
    }

    if (Object.keys(members).length === 0 && state.room_ref) {
      remove(state.room_ref).catch(() => {});
    }
  }

  async function restore_member_presence() {
    if (!state.members_ref || !state.member_id || !state.member_fingerprint) return;

    const token = state.session_token;
    const my_member_ref = child(state.members_ref, state.member_id);

    try {
      const snapshot = await get(my_member_ref);
      if (token !== state.session_token) return;

      const current_data = snapshot.val() || {};
      const member_name = get_cached_user_name();
      const is_registered =
        current_data.fp === state.member_fingerprint && current_data.name === member_name;

      if (!is_registered) {
        await set(my_member_ref, {
          joined_at: current_data.joined_at || Date.now(),
          name: member_name,
          fp: state.member_fingerprint
        });
        if (token !== state.session_token) return;
      }

      onDisconnect(my_member_ref).remove();
    } catch (e) {
      console.warn('room presence restore failed:', e);
    }
  }

  function watch_connection() {
    if (state.unsub_connection) {
      state.unsub_connection();
      state.unsub_connection = null;
    }
    if (!state.db) return;

    let first_emit = true;
    state.unsub_connection = onValue(ref(state.db, '.info/connected'), (snapshot) => {
      if (snapshot.val() !== true) {
        first_emit = false;
        return;
      }
      if (first_emit) {
        first_emit = false;
        return;
      }
      restore_member_presence();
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

  async function setup_presence() {
    if (!state.db || !state.room_ref || !state.state_ref || !state.members_ref) return;

    const member_id = await make_member_id();
    await record_user_connection(member_id);

    const member_hash = String(Math.abs(make_hash(String(member_id))));
    const fingerprint = String(Math.abs(make_hash(`${member_id}::fp`)));
    const display_name = get_cached_user_name();
    state.member_id = member_hash;
    state.member_fingerprint = fingerprint;

    try {
      const snapshot = await get(state.members_ref);
      const members = snapshot.val() || {};

      let final_key = member_hash;
      let branch = 1;
      while (members[final_key] && members[final_key].fp !== fingerprint) {
        branch += 1;
        final_key = `${member_hash}-${branch}`;
      }
      state.member_id = final_key;

      const my_member_ref = child(state.members_ref, final_key);
      const current_data = members[final_key] || {};

      await set(my_member_ref, {
        joined_at: current_data.joined_at || Date.now(),
        name: display_name,
        fp: fingerprint
      });

      onDisconnect(my_member_ref).remove();
    } catch (e) {
      console.warn('setup_presence failed:', e);
    }

    const session_token = state.session_token;
    state.unsub_members = onValue(state.members_ref, (snapshot) => {
      if (session_token !== state.session_token) return;
      handle_members_snapshot(snapshot.val() || {});
    });

    bind_page_close_cleanup();

    const snapshot = await get(state.state_ref);
    if (!snapshot.exists()) sync_current_state();
  }

  function detach() {
    if (state.sync_debounce_timer) clearTimeout(state.sync_debounce_timer);
    state.sync_debounce_timer = null;
    if (state.member_diff_timer) clearTimeout(state.member_diff_timer);
    state.member_diff_timer = null;
    state.pending_members = null;
    state.session_token += 1;
    state.first_member_snapshot = false;
    state.known_members = {};
    state.dropdown_open = false;
    state.member_fingerprint = null;
    last_cached_members = {};

    if (state.resume_cleanup) {
      state.resume_cleanup();
      state.resume_cleanup = null;
    }

    if (state.unsub_connection) {
      state.unsub_connection();
      state.unsub_connection = null;
    }

    const dropdown = document.getElementById('roomMemberListDropdown');
    if (dropdown) {
      dropdown.style.display = 'none';
      dropdown.innerHTML = '';
    }

    const toast_container = document.getElementById('roomToastContainer');
    if (toast_container) toast_container.innerHTML = '';
    if (state.unsub_state) state.unsub_state();
    if (state.unsub_members) state.unsub_members();
    state.unsub_state = null;
    state.unsub_members = null;
    if (state.page_close_cleanup) {
      window.removeEventListener('beforeunload', state.page_close_cleanup);
      window.removeEventListener('pagehide', state.page_close_cleanup);
      state.page_close_cleanup = null;
    }
    state.room_ref = null;
    state.state_ref = null;
    state.members_ref = null;
  }

  async function remove_current_member() {
    if (!state.member_id || !state.members_ref) return;
    const my_member_ref = child(state.members_ref, state.member_id);
    try {
      await remove(my_member_ref);
      if (!state.members_ref) return;
      const snapshot = await get(state.members_ref);
      const members = snapshot.val() || {};
      if (Object.keys(members).length === 0 && state.room_ref) {
        await remove(state.room_ref).catch(() => {});
      }
    } catch (e) {
      console.warn('remove_current_member failed:', e);
    }
  }

  function bind_page_close_cleanup() {
    if (state.page_close_cleanup) {
      window.removeEventListener('beforeunload', state.page_close_cleanup);
      window.removeEventListener('pagehide', state.page_close_cleanup);
    }
    state.page_close_cleanup = () => remove_current_member();
    window.addEventListener('beforeunload', state.page_close_cleanup, { passive: true });
    window.addEventListener('pagehide', state.page_close_cleanup, { passive: true });
  }

  function sync_current_state() {
    if (!state.has_realtime_sync || !state.state_ref || state.is_applying_remote) return;

    if (state.sync_debounce_timer) clearTimeout(state.sync_debounce_timer);
    state.sync_debounce_timer = setTimeout(() => {
      state.sync_debounce_timer = null;
      const payload = Object.assign({ updated_at: Date.now() }, get_state_payload());
      set(state.state_ref, payload).catch((e) => {
        console.error('create_room_sync: write failed', e);
        notify_status('共有の更新に失敗しました', true);
      });
    }, SYNC_DEBOUNCE_MS);
  }

  async function init() {
    try {
      state.db = getDatabase(get_firebase_app());
      state.has_realtime_sync = true;
    } catch (e) {
      console.error('Firebase init failed', e);
      state.has_realtime_sync = false;
      notify_status('共有の初期化に失敗しました', true);
      return;
    }

    try {
      await make_member_id();
    } catch (e) {
      console.warn('Anonymous auth failed during init:', e);
      notify_status('認証に失敗しました', true);
      return;
    }

    const room_id = read_room_id_from_url(url_param);
    state.room_id = room_id;

    detach();
    if (!room_id) {
      state.member_id = null;
      notify_status('ローカルモード: ルームIDが未設定');
      return;
    }

    const room_ref = ref(state.db, `${room_path_prefix}/${room_id}`);
    state.room_ref = room_ref;
    state.state_ref = child(room_ref, 'state');
    state.members_ref = child(room_ref, 'members');

    if (typeof on_room_ready === 'function') on_room_ready(room_ref);

    state.unsub_state = onValue(state.state_ref, (snapshot) => {
      const data = snapshot.val();
      if (!data) return;
      state.is_applying_remote = true;
      apply_remote_state(data);
      state.is_applying_remote = false;
    });

    notify_status(`共有中: ${room_id}`);
    await setup_presence();
    watch_connection();
    bind_resume_reconnect();
  }

  async function set_room_id(next_room_id) {
    const normalized = sanitize_room_id(next_room_id);
    if (!normalized) {
      await leave_room();
      return;
    }

    if (state.member_id && state.members_ref) await remove_current_member();
    state.room_id = normalized;

    const input = document.getElementById('roomIdInput');
    if (input) input.value = normalized;

    set_url_room_param(url_param, normalized);
    detach();
    await init();
  }

  async function leave_room() {
    if (state.member_id && state.members_ref) await remove_current_member();
    detach();
    state.room_id = '';
    state.member_id = null;

    const input = document.getElementById('roomIdInput');
    if (input) input.value = '';

    set_url_room_param(url_param, '');
    notify_status('ローカルモード: ルームIDが未設定');
  }

  return { state, init, set_room_id, leave_room, sync_current_state };
}
