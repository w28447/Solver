import { create_room_sync, bind_room_controls, touch_room_created_at } from '../shared/room.js';
import { bind_menu_toggle, bind_show_home_button } from '../shared/menu.js';
import { escape_html, read_json_cache, write_json_cache } from '../shared/utils.js';

const DEFAULT_CANDIDATES = [
  { id: 'church', label: '教会時計', detail: '教会のドラゴンの上にある時計' },
  { id: 'radio', label: '教会機器', detail: '教会階段近くにある機器' },
  { id: 'power', label: '電源部屋', detail: '電源部屋にある電話' },
  { id: 'clock', label: '時計', detail: '時計塔と協会間にある2階通路の時計' },
  { id: 'globe', label: '地球儀', detail: 'サマンサの部屋を過ぎた場所の地球儀' },
  { id: 'crate', label: '木箱', detail: 'ダブルタップの上の部屋の木箱' },
  { id: 'tire', label: 'タイヤ', detail: '初期部屋とダブルタップの間にある車' },
  { id: 'spawn', label: '初期部屋', detail: 'クイックリバイブ向かい机の上の電話' },
];
const DEFAULT_LABEL_MAP = Object.fromEntries(DEFAULT_CANDIDATES.map(({ id, label }) => [id, label]));
const NO_BREAK_WORDS = ['地球儀', 'ダブルタップ', 'クイックリバイブ', 'サマンサ', '時計塔', '電源部屋', '教会階段', '初期部屋', '教会時計', '教会機器'];
const protect_words = (text) => NO_BREAK_WORDS.reduce(
  (acc, word) => acc.split(word).join([...word].join('\u2060')),
  text,
);

const DISTANCE_MAP = {
  church: ['radio', 'power', 'globe', 'clock', 'tire', 'crate', 'spawn'],
  radio: ['power', 'church', 'globe', 'clock', 'tire', 'crate', 'spawn'],
  power: ['globe', 'radio', 'church', 'tire', 'crate', 'clock', 'spawn'],
  clock: ['radio', 'power', 'church', 'spawn', 'globe', 'tire', 'crate'],
  globe: ['power', 'radio', 'church', 'crate', 'tire', 'clock', 'spawn'],
  crate: ['tire', 'power', 'globe', 'spawn', 'radio', 'clock', 'church'],
  tire: ['crate', 'spawn', 'power', 'globe', 'radio', 'clock', 'church'],
  spawn: ['tire', 'crate', 'clock', 'power', 'radio', 'globe', 'church'],
};

const MAX_HISTORY = 4;
const STORAGE_KEYS = {
  order: 'dewCandidateOrder',
  titles: 'dewCustomTitles',
};

const show_area_title_editor_btn = document.getElementById('showAreaTitleEditorBtn');
const area_title_editor = document.getElementById('areaTitleEditor');
const area_title_actions = document.getElementById('areaTitleActions');
const save_room_title_btn = document.getElementById('saveRoomTitleBtn');
const reset_room_title_btn = document.getElementById('resetRoomTitleBtn');
const editor_rows_container = document.getElementById('editorRowsContainer');
const candidate_buttons = document.getElementById('candidateButtons');
const history_container = document.getElementById('historyContainer');
const history_section = document.getElementById('historySection');
const selected_label = document.getElementById('selectedLabel');
const reset_btn = document.getElementById('resetBtn');
const player_count_group = document.getElementById('playerCountGroup');

let whisper_candidates = load_custom_settings();

const local_state = {
  selected_id: null,
  player_count: 1,
  history: [],
};

function load_custom_settings() {
  const candidates = structuredClone(DEFAULT_CANDIDATES);

  const title_map = read_json_cache(STORAGE_KEYS.titles) || {};
  candidates.forEach((candidate) => {
    if (title_map[candidate.id]) candidate.label = title_map[candidate.id];
  });

  const order_ids = read_json_cache(STORAGE_KEYS.order);
  if (!order_ids) return candidates;

  const reordered = order_ids.map((id) => candidates.find((c) => c.id === id)).filter(Boolean);
  candidates.forEach((candidate) => {
    if (!reordered.includes(candidate)) reordered.push(candidate);
  });
  return reordered;
}

const has_started = () => local_state.selected_id !== null || local_state.history.length > 0;
const find_candidate = (id) => whisper_candidates.find((c) => c.id === id);

function close_title_editor() {
  area_title_editor.classList.add('hidden');
  area_title_actions.classList.add('hidden');
  show_area_title_editor_btn.textContent = '候補地名変更';
}

function move_candidate(index, offset) {
  const target = index + offset;
  if (target < 0 || target >= whisper_candidates.length) return;
  [whisper_candidates[index], whisper_candidates[target]] = [whisper_candidates[target], whisper_candidates[index]];
  render_area_title_editor();
}

function render_area_title_editor() {
  if (!editor_rows_container) return;
  editor_rows_container.innerHTML = '';

  whisper_candidates.forEach((candidate, index) => {
    const row = document.createElement('div');
    row.className = 'editor-row';
    const default_label = DEFAULT_LABEL_MAP[candidate.id];
    row.innerHTML = `
      <label class="menu-label" for="title_${candidate.id}">${escape_html(candidate.label)} (位置 ${index + 1})</label>
      <div class="editor-row-controls">
        <input id="title_${candidate.id}" class="menu-title-input" type="text" maxlength="20" value="${escape_html(candidate.label === default_label ? '' : candidate.label)}" placeholder="${escape_html(default_label)}" />
        <button type="button" class="btn btn-neutral move-up-btn" data-index="${index}" ${index === 0 ? 'disabled' : ''}>▲</button>
        <button type="button" class="btn btn-neutral move-down-btn" data-index="${index}" ${index === whisper_candidates.length - 1 ? 'disabled' : ''}>▼</button>
      </div>
    `;
    editor_rows_container.appendChild(row);
  });

  editor_rows_container.querySelectorAll('.move-up-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => move_candidate(parseInt(e.target.dataset.index, 10), -1));
  });
  editor_rows_container.querySelectorAll('.move-down-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => move_candidate(parseInt(e.target.dataset.index, 10), 1));
  });
}

function get_valid_next_candidates() {
  if (local_state.history.length >= MAX_HISTORY) return [];
  if (!local_state.selected_id) return [...whisper_candidates];

  const max_count = local_state.player_count + 1;
  return (DISTANCE_MAP[local_state.selected_id] || [])
    .filter((id) => id !== local_state.selected_id && !local_state.history.includes(id))
    .map(find_candidate)
    .filter(Boolean)
    .slice(0, max_count);
}

function record_history(id) {
  if (!local_state.history.includes(id)) local_state.history.push(id);
}

function render_candidates() {
  if (!candidate_buttons) return;
  candidate_buttons.innerHTML = '';
  if (local_state.history.length >= MAX_HISTORY) return;

  get_valid_next_candidates().forEach((candidate) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'candidate-btn';
    btn.dataset.id = candidate.id;
    btn.innerHTML = `<div class="btn-title">${escape_html(candidate.label)}</div><div class="btn-sub">${protect_words(escape_html(candidate.detail))}</div>`;
    btn.addEventListener('click', () => select_candidate(candidate.id));
    candidate_buttons.appendChild(btn);
  });
}

function render_history() {
  if (!history_container || !history_section) return;
  history_container.innerHTML = '';
  history_section.style.display = local_state.history.length === 0 ? 'none' : 'block';

  const current_id = local_state.selected_id;
  const ids = [...local_state.history];
  if (current_id && !ids.includes(current_id)) ids.push(current_id);

  ids.forEach((id, index) => {
    const candidate = find_candidate(id);
    if (!candidate) return;
    const chip = document.createElement('div');
    chip.className = id === current_id ? 'history-chip history-chip--current' : 'history-chip';
    chip.textContent = `${index + 1}: ${candidate.label}`;
    history_container.appendChild(chip);
  });
}

function update_ui() {
  const started = has_started();

  player_count_group?.querySelectorAll('.player-btn').forEach((btn) => {
    btn.classList.toggle('active', parseInt(btn.dataset.count, 10) === local_state.player_count);
    btn.disabled = started;
    btn.style.opacity = started ? '0.5' : '1';
    btn.style.cursor = started ? 'not-allowed' : 'pointer';
  });

  if (selected_label) {
    const current = find_candidate(local_state.selected_id);
    if (local_state.history.length >= MAX_HISTORY) {
      selected_label.textContent = `完了 (全${MAX_HISTORY}回達成)`;
    } else {
      selected_label.textContent = current ? current.label : '未選択';
    }
  }

  render_candidates();
  render_history();
}

function update_and_sync() {
  update_ui();
  room_sync.sync_current_state();
}

function select_candidate(id) {
  if (local_state.selected_id) record_history(local_state.selected_id);
  local_state.selected_id = id;

  if (local_state.history.length >= MAX_HISTORY - 1) record_history(id);

  update_and_sync();
}

function reset_state_to_default() {
  local_state.selected_id = null;
  local_state.history = [];
  update_and_sync();
}

const room_sync = create_room_sync({
  room_path_prefix: 'derEisendracheRooms',
  url_param: 'room',
  get_state_payload: () => ({
    selected_id: local_state.selected_id,
    player_count: local_state.player_count,
    history: local_state.history,
  }),
  state_keys: ['selected_id', 'player_count', 'history'],
  apply_remote_state: (payload) => {
    const is_payload_empty = !payload || (payload.selected_id === undefined && (!payload.history || payload.history.length === 0));

    if (is_payload_empty) {
      local_state.selected_id = null;
      local_state.history = [];
      if (payload?.player_count !== undefined) local_state.player_count = payload.player_count;
      update_ui();
      return;
    }

    if (payload.selected_id !== undefined) local_state.selected_id = payload.selected_id;
    if (payload.player_count !== undefined) local_state.player_count = payload.player_count;
    if (Array.isArray(payload.history)) local_state.history = payload.history;
    update_ui();
  },
  on_room_ready: (room_ref) => touch_room_created_at(room_ref),
});

function bind_title_editor_controls() {
  show_area_title_editor_btn?.addEventListener('click', () => {
    const is_hidden = area_title_editor.classList.contains('hidden');
    area_title_editor.classList.toggle('hidden', !is_hidden);
    area_title_actions.classList.toggle('hidden', !is_hidden);
    show_area_title_editor_btn.textContent = is_hidden ? '候補地名変更を閉じる' : '候補地名変更';

    if (is_hidden) render_area_title_editor();
  });

  save_room_title_btn?.addEventListener('click', () => {
    const title_map = {};
    const order_ids = whisper_candidates.map((candidate) => {
      const value = document.getElementById(`title_${candidate.id}`)?.value.trim();
      candidate.label = value || DEFAULT_LABEL_MAP[candidate.id];
      if (value) title_map[candidate.id] = value;
      return candidate.id;
    });

    write_json_cache(STORAGE_KEYS.titles, title_map);
    write_json_cache(STORAGE_KEYS.order, order_ids);

    update_and_sync();
    close_title_editor();
  });

  reset_room_title_btn?.addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.titles);
    localStorage.removeItem(STORAGE_KEYS.order);
    whisper_candidates = structuredClone(DEFAULT_CANDIDATES);

    if (!area_title_editor.classList.contains('hidden')) render_area_title_editor();
    update_and_sync();
  });
}

function bind_player_controls() {
  player_count_group?.addEventListener('click', (e) => {
    if (has_started()) return;

    const btn = e.target.closest('.player-btn');
    if (!btn || btn.disabled) return;

    local_state.player_count = parseInt(btn.dataset.count, 10);
    update_and_sync();
  });

  reset_btn?.addEventListener('click', reset_state_to_default);
}

document.addEventListener('DOMContentLoaded', () => {
  bind_room_controls({
    room_input: document.getElementById('roomIdInput'),
    join_room_btn: document.getElementById('joinRoomBtn'),
    copy_room_btn: document.getElementById('copyRoomBtn'),
    leave_room_btn: document.getElementById('leaveRoomBtn'),
  }, room_sync);

  bind_menu_toggle(document.getElementById('menuToggleBtn'), document.getElementById('menuCloseBtn'), 'menuPanel', close_title_editor);
  bind_show_home_button(document.getElementById('showHomeBtn'), room_sync.leave_room_sync);
  bind_title_editor_controls();
  bind_player_controls();

  update_ui();
  room_sync.init();
});
