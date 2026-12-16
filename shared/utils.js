import { initializeApp as initialize_app } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js';
import { getAuth as get_auth, signInAnonymously as sign_in_anonymously } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js';
import { getFirestore as get_firestore, doc, updateDoc as update_doc, setDoc as set_doc, increment } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';
import { FIREBASE_CONFIG } from './firebase-config.js';

const TOAST_LIFETIME_MS = 4500;
const MAX_TOASTS = 4;
const TOAST_TYPES = new Set(['join', 'leave', 'info', 'success', 'error']);

const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

let firebase_app = null;
let sign_in_request = null;

export function escape_html(text) {
  return String(text ?? '').replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

export async function copy_to_clipboard(text) {
  if (!navigator.clipboard?.writeText) {
    throw new Error('Clipboard API is not supported in this browser.');
  }
  await navigator.clipboard.writeText(text);
}

export function make_hash(text) {
  let hash = 0x4b9ace2f;
  for (let index = 0; index < text.length; index++) {
    const code = (text.charCodeAt(index) + hash) | 0;
    const mixed = code ^ (code << 10);
    hash = (mixed + (mixed >> 6)) | 0;
  }
  const scaled = 9 * hash;
  return Math.imul(0x8001, scaled ^ (scaled >> 11));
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
  if (!toast.isConnected || toast.classList.contains('is-leaving')) return;
  toast.classList.add('is-leaving');
  setTimeout(() => toast.remove(), 220);
}

export function clear_toasts() {
  const container = document.getElementById('roomToastContainer');
  container?.replaceChildren();
}

export function show_toast(message, options = {}) {
  if (!document.body) return null;

  const label = String(options?.label ?? '');
  const message_text = String(message ?? '');
  const text = message_text.trim() ? message_text : label ? '名前未取得のメンバー' : '';
  if (!text) return null;

  const type = TOAST_TYPES.has(options?.type) ? options.type : 'info';
  const container = ensure_toast_container();
  while (container.children.length >= MAX_TOASTS) {
    container.firstElementChild.remove();
  }

  const toast = document.createElement('div');
  toast.className = `room-toast room-toast--${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.title = 'クリックで閉じる';

  const text_container = document.createElement('span');
  text_container.className = 'room-toast-text';
  const text_node = document.createElement('span');
  text_node.className = label ? 'room-toast-name' : 'room-toast-message';
  text_node.textContent = text;
  text_container.append(text_node);
  if (label) {
    const name_class = String(options?.name_class ?? '');
    if (name_class) text_node.className += ` ${name_class}`;
    const label_node = document.createElement('span');
    label_node.className = 'room-toast-label';
    label_node.textContent = label;
    text_container.append(label_node);
  }
  toast.append(text_container);

  toast.addEventListener('click', () => dismiss_toast(toast));
  container.appendChild(toast);

  const duration = Number(options?.duration);
  const lifetime = Number.isFinite(duration) && duration > 0 ? duration : TOAST_LIFETIME_MS;
  setTimeout(() => dismiss_toast(toast), lifetime);
  return toast;
}

export function get_firebase_app() {
  firebase_app ??= initialize_app(FIREBASE_CONFIG);
  return firebase_app;
}

export function get_firebase_store() {
  return get_firestore(get_firebase_app());
}

export async function make_member_id() {
  try {
    const auth = get_auth(get_firebase_app());
    if (auth.currentUser) return auth.currentUser.uid;

    sign_in_request ??= sign_in_anonymously(auth).finally(() => {
      sign_in_request = null;
    });
    return (await sign_in_request).user?.uid ?? null;
  } catch (error) {
    console.warn('make_member_id auth error:', error);
    return null;
  }
}

export function read_json_cache(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function write_json_cache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export async function record_page_view(page_key) {
  try {
    const counter_ref = doc(get_firebase_store(), 'analytics', page_key);
    const payload = { views: increment(1) };

    try {
      await update_doc(counter_ref, payload);
    } catch {
      await set_doc(counter_ref, payload, { merge: true });
    }
  } catch (error) {
    console.warn('Failed to record access count:', error.message);
  }
}
