'use strict';

// Minuteur lancé par un greffon ({timer: {title, phases: [{seconds, label}], repeat}}) : chronomètre
// sans phase, compte à rebours, ou pomodoro (phases répétées). Même logique que PluginTimer.kt
// (Android/desktop) : calculé depuis l'horloge, pas depuis des tics comptés.
const PluginTimer = (() => {
  /** Position à l'instant `elapsed` : phase -1 = chronomètre ; `step` change à chaque phase. */
  function position(spec, elapsed) {
    elapsed = Math.max(0, elapsed);
    const phases = spec.phases;
    if (phases.length === 0) return { phase: -1, step: 0, shownMs: elapsed, finished: false };
    const total = phases.reduce((s, p) => s + p.seconds * 1000, 0);
    if (!spec.repeat && elapsed >= total) return { phase: phases.length - 1, step: phases.length, shownMs: 0, finished: true };
    const cycle = Math.floor(elapsed / total);
    let t = elapsed % total;
    for (let i = 0; i < phases.length; i++) {
      const ms = phases[i].seconds * 1000;
      if (t < ms) return { phase: i, step: cycle * phases.length + i, shownMs: ms - t, finished: false };
      t -= ms;
    }
    return { phase: phases.length - 1, step: (cycle + 1) * phases.length - 1, shownMs: 0, finished: false };
  }

  /** "m:ss" ou "h:mm:ss" ; arrondi au-dessus pour un compte à rebours. */
  function format(ms, countdown) {
    const total = countdown ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
    const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
    const pad = n => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  let _spec = null;
  let _accumulated = 0;
  let _since = null;   // null = en pause
  let _lastStep = 0;
  let _flashUntil = 0;
  let _interval = null;
  let _audio = null;

  const elapsed = now => _accumulated + (_since == null ? 0 : now - _since);

  function beep(count) {
    try {
      _audio = _audio || new (window.AudioContext || window.webkitAudioContext)();
      _audio.resume();
      const t0 = _audio.currentTime + 0.05;
      for (let i = 0; i < count; i++) {
        const osc = _audio.createOscillator(), gain = _audio.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.25, t0 + i * 0.3);
        gain.gain.setValueAtTime(0, t0 + i * 0.3 + 0.18);
        osc.connect(gain).connect(_audio.destination);
        osc.start(t0 + i * 0.3);
        osc.stop(t0 + i * 0.3 + 0.2);
      }
    } catch (e) { /* pas d'audio : rien */ }
  }

  function render() {
    const box = document.getElementById('editor-timer');
    if (!box) return;
    if (!_spec) { box.hidden = true; return; }
    const now = Date.now();
    const pos = position(_spec, elapsed(now));
    if (pos.step !== _lastStep) {
      _lastStep = pos.step;
      _flashUntil = now + 8000;
      beep(pos.finished ? 3 : 2);
    }
    const label = pos.finished ? I18n.t('timer.done')
      : ((_spec.phases[pos.phase] && _spec.phases[pos.phase].label) || _spec.title);
    box.hidden = false;
    box.classList.toggle('flash', pos.finished || now < _flashUntil);
    const toggle = document.getElementById('editor-timer-toggle');
    toggle.innerHTML = _since == null ? Icons.pause(14) : Icons.clock(14);
    const text = document.createElement('span');
    text.textContent = `${label}  ${format(pos.shownMs, pos.phase >= 0)}`;
    toggle.appendChild(text);
    toggle.title = I18n.t(_since == null ? 'timer.resume' : 'timer.pause') + '\n' + I18n.t('timer.insert');
    toggle.disabled = pos.finished;
    document.getElementById('editor-timer-stop').title = I18n.t('timer.stop');
  }

  function start(spec) {
    _spec = spec;
    _accumulated = 0;
    _since = Date.now();
    _flashUntil = 0;
    _lastStep = position(spec, 0).step;
    beep(0);   // crée le contexte audio pendant le geste de l'utilisateur
    clearInterval(_interval);
    _interval = setInterval(render, 250);
    render();
  }

  function stop() {
    _spec = null;
    clearInterval(_interval);
    _interval = null;
    render();
  }

  function toggle() {
    if (!_spec) return;
    const now = Date.now();
    if (_since == null) _since = now; else { _accumulated += now - _since; _since = null; }
    render();
  }

  /** Temps affiché, tel quel. */
  function shownTime() {
    const pos = position(_spec, elapsed(Date.now()));
    return format(pos.shownMs, pos.phase >= 0);
  }

  // Clic droit, ou appui long sur écran tactile (même événement).
  function init(onInsert) {
    const btn = document.getElementById('editor-timer-toggle');
    btn.addEventListener('click', toggle);
    document.getElementById('editor-timer').addEventListener('contextmenu', e => {
      e.preventDefault();
      if (_spec && e.target.id !== 'editor-timer-stop') onInsert(shownTime());
    });
    document.getElementById('editor-timer-stop').addEventListener('click', stop);
  }

  return { position, format, start, stop, toggle, init, shownTime };
})();
