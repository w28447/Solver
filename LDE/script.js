import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle } from '../shared/menu.js';

document.addEventListener('DOMContentLoaded', () => {
  const menu_toggle_btn = document.getElementById('menuToggleBtn');
  const menu_close_btn = document.getElementById('menuCloseBtn');
  const show_home_btn = document.getElementById('showHomeBtn');

  bind_menu_toggle(menu_toggle_btn, menu_close_btn, 'menuPanel');

  bind_show_home_button(show_home_btn);

  bind_modal_toggle( document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');

  const result_content = document.getElementById('resultContent');

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function update_calculation() {
    const points_per_action = clamp(parseInt(document.getElementById('pointsInput').value, 10) || 0, 0, 1000);
    const spawn_round = clamp(parseInt(document.getElementById('spawnRoundInput').value, 10) || 1, 1, 255);
    const current_round = clamp(parseInt(document.getElementById('roundInput').value, 10) || 1, 1, 255);
    const collected = clamp( parseInt(document.getElementById('currentCollectedInput').value, 10) || 0, 0, 40);

    const initial_target_round = 8 + spawn_round - 1;
    const current_target_round = initial_target_round + collected * 9;

    const test2_passed = current_round >= 5;

    const test3_probability = (points_per_action / 1000) * 0.33;

    const difference = Math.max(current_target_round - current_round, 1);
    const test4_probability = 1 / (difference * difference);

    const final_probability = test2_passed ? test3_probability * test4_probability : 0;

    result_content.innerHTML = `
      <div class="ld-result-list">
        <div class="ld-result-row">
          <span class="ld-result-label">現在のラウンド</span>
          <span class="ld-result-value">${current_round}</span>
        </div>
        <div class="ld-result-row">
          <span class="ld-result-label">現在の目標ラウンド</span>
          <span class="ld-result-value">${current_target_round}</span>
        </div>
        <div class="ld-result-row">
          <span class="ld-result-label">目標ラウンド抽選確率</span>
          <span class="ld-result-value">${(test4_probability * 100).toFixed(2)}%</span>
        </div>
        <div class="ld-result-row">
          <span class="ld-result-label">ポイント抽選確率</span>
          <span class="ld-result-value">${(test3_probability * 100).toFixed(2)}%</span>
        </div>
        <div class="ld-result-row ld-result-row--final">
          <span class="ld-result-label">最終獲得確率</span>
          <span class="ld-result-value">${(final_probability * 100).toFixed(2)}%</span>
        </div>
      </div>`;
  }

  function bind_pair(slider_id, input_id, min, max, fallback, wheel_step) {
    const slider = document.getElementById(slider_id);
    const input = document.getElementById(input_id);
    let calculation_timer = null;

    function sync(value) {
      const v = clamp(parseInt(value, 10) || fallback, min, max);
      slider.value = String(v);
      input.value = String(v);
      update_calculation();
    }

    slider.addEventListener('input', () => sync(slider.value));
    input.addEventListener('input', () => sync(input.value));

    slider.addEventListener('wheel', (event) => {
      event.preventDefault();
      event.stopPropagation();

      const direction = event.deltaY < 0 ? 1 : -1;
      const new_value = clamp(Number(slider.value) + direction * wheel_step, min, max);

      slider.value = String(new_value);
      input.value = String(new_value);

      clearTimeout(calculation_timer);
      calculation_timer = setTimeout(update_calculation, 200);
    },
    { passive: false }
    );
  }

  document.querySelectorAll('.ld-step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      const next = (parseInt(input.value, 10) || 0) + Number(btn.dataset.step);
      input.value = String(clamp(next, Number(input.min), Number(input.max)));
      input.dispatchEvent(new Event('input'));
    });
  });

  bind_pair('pointsSlider', 'pointsInput', 0, 1000, 0, 50);
  bind_pair('spawnRoundSlider', 'spawnRoundInput', 1, 255, 1, 1);
  bind_pair('roundSlider', 'roundInput', 5, 255, 5, 1);
  bind_pair('currentCollectedSlider', 'currentCollectedInput', 0, 40, 0, 1);

  update_calculation();
});
