import { bind_menu_toggle, bind_show_home_button, bind_modal_toggle } from '../shared/menu.js';

document.addEventListener('DOMContentLoaded', () => {
  bind_menu_toggle(document.getElementById('menuToggleBtn'), document.getElementById('menuCloseBtn'), 'menuPanel');
  bind_show_home_button(document.getElementById('showHomeBtn'));
  bind_modal_toggle(document.getElementById('manualBtn'), document.getElementById('manualCloseBtn'), 'manualModal');

  const result_content = document.getElementById('resultContent');
  const percent = (value) => `${(value * 100).toFixed(2)}%`;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function render_row(label, value, is_final = false) {
    return `
        <div class="ld-result-row${is_final ? ' ld-result-row--final' : ''}">
          <span class="ld-result-label">${label}</span>
          <span class="ld-result-value">${value}</span>
        </div>`;
  }

  function update_calculation() {
    const points = clamp(parseInt(document.getElementById('pointsInput').value, 10) || 0, 0, 1000);
    const spawn_round = clamp(parseInt(document.getElementById('spawnRoundInput').value, 10) || 1, 1, 255);
    const current_round = clamp(parseInt(document.getElementById('roundInput').value, 10) || 1, 1, 255);
    const collected = clamp(parseInt(document.getElementById('currentCollectedInput').value, 10) || 0, 0, 40);

    const target_round = 8 + spawn_round - 1 + collected * 9;
    const round_passed = current_round >= 5;
    const point_probability = (points / 1000) * 0.33;
    const gap = Math.max(target_round - current_round, 1);
    const target_probability = 1 / (gap * gap);
    const final_probability = round_passed ? point_probability * target_probability : 0;

    result_content.innerHTML = `
      <div class="ld-result-list">${[
        render_row('現在のラウンド', current_round),
        render_row('現在の目標ラウンド', target_round),
        render_row('目標ラウンド抽選確率', percent(target_probability)),
        render_row('ポイント抽選確率', percent(point_probability)),
        render_row('最終獲得確率', percent(final_probability), true),
      ].join('')}
      </div>`;
  }

  function bind_pair(slider_id, input_id, min, max, fallback, wheel_step) {
    const slider = document.getElementById(slider_id);
    const input = document.getElementById(input_id);
    let calculation_timer = null;

    const clamp_value = (raw_value) => clamp(parseInt(raw_value, 10) || fallback, min, max);

    slider.addEventListener('input', () => {
      input.value = slider.value;
      update_calculation();
    });
    input.addEventListener('input', () => {
      slider.value = String(clamp_value(input.value));
      update_calculation();
    });
    input.addEventListener('change', () => {
      input.value = String(clamp_value(input.value));
      slider.value = input.value;
      update_calculation();
    });

    slider.addEventListener('wheel', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const direction = event.deltaY < 0 ? 1 : -1;
      const next_value = clamp(Number(slider.value) + direction * wheel_step, min, max);
      slider.value = input.value = String(next_value);
      clearTimeout(calculation_timer);
      calculation_timer = setTimeout(update_calculation, 200);
    }, { passive: false });
  }

  document.querySelectorAll('.ld-step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      input.value = String(clamp((parseInt(input.value, 10) || 0) + Number(btn.dataset.step), Number(input.min), Number(input.max)));
      input.dispatchEvent(new Event('input'));
    });
  });

  bind_pair('pointsSlider', 'pointsInput', 0, 1000, 0, 50);
  bind_pair('spawnRoundSlider', 'spawnRoundInput', 1, 255, 1, 1);
  bind_pair('roundSlider', 'roundInput', 5, 255, 5, 1);
  bind_pair('currentCollectedSlider', 'currentCollectedInput', 0, 40, 0, 1);

  update_calculation();
});
