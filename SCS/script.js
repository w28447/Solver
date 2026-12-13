import { doc, updateDoc, setDoc, increment } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';
import { get_firebase_store } from '../shared/utils.js';
import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle, set_menu_open } from '../shared/menu.js';

const WORD_GROUPS = {
  rave: ['harpoon', 'trees', 'dance', 'basement', 'slasher', 'memories', 'charms', 'boat', 'kevinsmith', 'fairies'],
  spaceland: ['brute', 'octonian', 'rollercoaster', 'arcade', 'slide', 'geyser', 'zapper', 'forgefreeze', 'bumpercars', 'yetieyes'],
  disco: ['rollerskates', 'katana', 'kungfu', 'nunchucks', 'dragon', 'crane', 'snake', 'tiger', 'pamgrier', 'arthur'],
  disco2: ['disco', 'ratking', 'subway', 'punks', 'blackcat', 'pinkcat', 'inferno', 'mcintosh', 'staff', 'shield'],
  extinction: ['cryptid', 'drcross', 'hives', 'ancestor', 'breeder', 'kraken', 'obelisk', 'davidarcher', 'nightfall', 'samantha'],
  willard: ['shuffle', 'winonawyler', 'director', 'death', 'redwoods', 'mephistopheles', 'sixtymillion', 'afterlife', 'spaceland', 'shaolin'],
  characters: ['werewolfpoets', 'losangeles', 'realitytv', 'beverlyhills', 'ghetto', 'broadway', 'comicbooks', 'newyork', 'actors', 'audition'],
};

const ALL_GROUPS = Object.keys(WORD_GROUPS);
const ALL_WORDS = ALL_GROUPS.flatMap((group) => WORD_GROUPS[group].map((word) => ({ group, word })));

const letters_container = document.getElementById('letters');
const prefix_display = document.getElementById('prefixDisplay');
const letter_count = document.getElementById('letterCount');
const miss_count_display = document.getElementById('missCount');
const candidate_count = document.getElementById('candidateCount');

let prefix = '';
let active_groups = new Set(ALL_GROUPS);
let miss_count = 0;

function get_candidates() {
  return ALL_WORDS.filter(({ group, word }) => active_groups.has(group) && word.startsWith(prefix));
}

function get_next_letters(candidates) {
  const letters = new Set(
    candidates.filter(({ word }) => word.length > prefix.length).map(({ word }) => word[prefix.length].toUpperCase()),
  );
  return [...letters].sort();
}

const symbol_images = new Map();
const failed_symbols = new Set();

function get_symbol_content(letter) {
  if (failed_symbols.has(letter)) return letter;
  if (!symbol_images.has(letter)) {
    const image = new Image();
    image.src = `resource/symbols/${letter}.png`;
    image.alt = `記号 ${letter}`;
    image.className = 'symbol-image';
    image.decoding = 'async';
    image.onerror = () => failed_symbols.add(letter);
    symbol_images.set(letter, image);
  }
  return symbol_images.get(letter);
}

function create_letter_button(letter, use_symbol) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'letter-button';
  button.dataset.letter = letter;

  if (!use_symbol) {
    button.textContent = letter;
    return button;
  }

  button.append(get_symbol_content(letter));
  return button;
}

function render() {
  const candidates = get_candidates();
  const next_letters = get_next_letters(candidates);
  const use_symbol = prefix !== '';

  prefix_display.textContent = use_symbol ? prefix.toUpperCase().split('').join(' ') : '—';
  miss_count_display.textContent = `失敗：${String(miss_count).padStart(2, ' ')}回`;
  candidate_count.textContent = `候補：${String(candidates.length).padStart(2, ' ')}件`;
  letter_count.textContent = `${next_letters.length}文字`;
  letters_container.replaceChildren(...next_letters.map((letter) => create_letter_button(letter, use_symbol)));
}

function input_letter(event) {
  const button = event.target.closest('.letter-button');
  if (!button) return;

  prefix += button.dataset.letter.toLowerCase();
  render();
}

function clear_input() {
  prefix = '';
  render();
}

function delete_last_letter() {
  if (prefix === '') return;

  prefix = prefix.slice(0, -1);
  render();
}

function reset_all() {
  active_groups = new Set(ALL_GROUPS);
  miss_count = 0;
  clear_input();
}

function next_word() {
  if (prefix === '') return;

  const candidate_groups = new Set(get_candidates().map(({ group }) => group));
  const remaining_groups = ALL_GROUPS.filter((group) => candidate_groups.has(group));

  if (remaining_groups.length === 0) {
    alert('候補がありません。入力を確認するか、すべてリセットしてください。');
    return;
  }

  active_groups = new Set(remaining_groups);
  miss_count++;
  clear_input();
}

async function record_access_count() {
  try {
    const counter_doc = doc(get_firebase_store(), 'analytics', 'scs_pageviews');
    const payload = { views: increment(1) };

    try {
      await updateDoc(counter_doc, payload);
    } catch {
      await setDoc(counter_doc, payload, { merge: true });
    }
  } catch (err) {
    console.warn('Failed to record access count:', err.message);
  }
}

bind_menu_toggle(document.getElementById('menuToggleBtn'), document.getElementById('menuCloseBtn'), 'menuPanel', () =>
  set_menu_open('menuPanel', false),
);
bind_show_home_button(document.getElementById('showHomeBtn'));
bind_modal_toggle(document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');

letters_container.addEventListener('click', input_letter);
document.getElementById('nextWord').addEventListener('click', next_word);
document.getElementById('clearInput').addEventListener('click', delete_last_letter);
document.getElementById('resetAll').addEventListener('click', reset_all);

record_access_count();
render();
