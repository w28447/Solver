function set_overlay_open(overlay, is_open, toggle_btn) {
  if (!overlay) return;

  if (!is_open && overlay.contains(document.activeElement)) {
    (toggle_btn || document.body).focus();
  }

  document.body.style.overflow = is_open ? 'hidden' : '';
  overlay.classList.toggle('open', is_open);
  overlay.setAttribute('aria-hidden', String(!is_open));
  overlay.toggleAttribute('inert', !is_open);
  toggle_btn?.setAttribute('aria-expanded', String(is_open));
}

function bind_overlay_toggle(overlay, toggle_btn, close_btn, on_close) {
  if (!overlay) return;

  const close_overlay = () => set_overlay_open(overlay, false, toggle_btn);
  toggle_btn?.addEventListener('click', () => {
    set_overlay_open(overlay, !overlay.classList.contains('open'), toggle_btn);
  });
  close_btn?.addEventListener('click', () => {
    close_overlay();
    if (typeof on_close === 'function') on_close();
  });
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close_overlay();
  });
}

export function set_menu_open(menu_id, is_open) {
  const menu = document.getElementById(menu_id);
  const toggle_btn = document.getElementById('menuToggleBtn');
  set_overlay_open(menu, is_open, toggle_btn);
}

export function bind_menu_toggle(toggle_btn, close_btn, menu_panel_id, on_close) {
  const panel = document.getElementById(menu_panel_id);
  bind_overlay_toggle(panel, toggle_btn, close_btn, on_close);
}

export function set_modal_open(modal_id, is_open, toggle_btn = null) {
  const modal = document.getElementById(modal_id);
  set_overlay_open(modal, is_open, toggle_btn);
}

export function bind_modal_toggle(toggle_btn, close_btn, modal_id) {
  const modal = document.getElementById(modal_id);
  if (!modal) return;

  bind_overlay_toggle(modal, toggle_btn, close_btn);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && modal.classList.contains('open')) {
      set_overlay_open(modal, false, toggle_btn);
    }
  });
}

export function go_home() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    url.pathname = url.pathname.replace(/\/[^/]+\/[^/]*$/, '/index.html');
    window.location.href = url.toString();
  } catch {
    window.location.href = '../index.html';
  }
}

export function bind_show_home_button(button) {
  button?.addEventListener('click', go_home);
}