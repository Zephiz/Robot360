// Compare and Another date both use a percentage of the full panorama width.
window.bindReveal = function (line, grip, { min, max, width, value, set, stop }) {
  grip.tabIndex = 0;
  grip.setAttribute('role', 'slider');
  grip.setAttribute('aria-label', 'Reveal between dates');
  grip.setAttribute('aria-valuemin', min);
  grip.setAttribute('aria-valuemax', max);
  grip.setAttribute('aria-valuenow', Math.round(value()));

  let drag = null;
  line.addEventListener('pointerdown', ev => {
    if (grip.hidden || grip.classList.contains('hidden') || drag || !ev.isPrimary || ev.button !== 0) return;
    ev.stopPropagation();
    stop();
    // Keep the original offset when a finger lands just beside the visible line.
    drag = { id: ev.pointerId, x: ev.clientX, start: value(), width: width() || 1 };
    line.setPointerCapture(ev.pointerId);
    line.classList.add('wiping');
  });
  line.addEventListener('pointermove', ev => {
    if (drag?.id !== ev.pointerId) return;
    set(drag.start + (ev.clientX - drag.x) * 100 / drag.width);
  });
  function release(ev) {
    if (drag?.id !== ev.pointerId) return;
    drag = null;
    line.classList.remove('wiping');
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) line.addEventListener(name, release);

  grip.addEventListener('keydown', ev => {
    const step = ev.shiftKey ? 10 : 1;
    let next;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = value() - step;
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = value() + step;
    else if (ev.key === 'Home') next = min;
    else if (ev.key === 'End') next = max;
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    stop();
    set(next);
  });
};
