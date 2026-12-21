(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TIMER_KEY = 'milemarker-active-drive-timer-v1';
  const SCHEDULE_DAYS = 14;
  const app = window.Milemarker;
  let selectedMode = 'auto';
  let timer = loadTimer();

  function loadTimer() {
    try {
      const saved = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null');
      if (!saved || !['day', 'night'].includes(saved.mode) || typeof saved.startedAt !== 'number') return null;
      const schedule = Array.isArray(saved.schedule) ? saved.schedule
        .filter((item) => item && Number.isFinite(Number(item.at)) && ['day', 'night'].includes(item.mode))
        .map((item) => ({ at: Number(item.at), mode: item.mode })) : [];
      return {
        startedAt: saved.startedAt,
        date: String(saved.date || localDate(saved.startedAt)),
        verifier: String(saved.verifier || '').slice(0, 8),
        notes: String(saved.notes || '').slice(0, 120),
        dayMs: Math.max(0, Number(saved.dayMs) || 0),
        nightMs: Math.max(0, Number(saved.nightMs) || 0),
        mode: saved.mode,
        runningSince: Number(saved.runningSince) || saved.startedAt,
        paused: Boolean(saved.paused),
        autoSwitch: Boolean(saved.autoSwitch) && schedule.length > 0,
        schedule
      };
    } catch (_) { return null; }
  }
  function persist() {
    if (timer) localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
    else localStorage.removeItem(TIMER_KEY);
  }
  function localDate(timestamp) {
    const date = new Date(timestamp);
    return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function normalizeDegrees(value) { return ((value % 360) + 360) % 360; }

  // NOAA sunrise/sunset approximation. Location is used in memory only; the
  // resulting transition times, not coordinates, are kept with the local timer.
  function solarEventTimestamp(date, latitude, longitude, sunrise) {
    const year = date.getFullYear(), month = date.getMonth(), day = date.getDate();
    const dayOfYear = Math.floor((Date.UTC(year, month, day) - Date.UTC(year, 0, 0)) / 86400000);
    const longitudeHour = longitude / 15;
    const approximateTime = dayOfYear + ((sunrise ? 6 : 18) - longitudeHour) / 24;
    const meanAnomaly = 0.9856 * approximateTime - 3.289;
    const trueLongitude = normalizeDegrees(meanAnomaly + 1.916 * Math.sin(meanAnomaly * Math.PI / 180) + 0.020 * Math.sin(2 * meanAnomaly * Math.PI / 180) + 282.634);
    let rightAscension = normalizeDegrees(Math.atan(0.91764 * Math.tan(trueLongitude * Math.PI / 180)) * 180 / Math.PI);
    rightAscension += Math.floor(trueLongitude / 90) * 90 - Math.floor(rightAscension / 90) * 90;
    rightAscension /= 15;
    const sinDeclination = 0.39782 * Math.sin(trueLongitude * Math.PI / 180);
    const cosDeclination = Math.cos(Math.asin(sinDeclination));
    const latitudeRadians = latitude * Math.PI / 180;
    const cosHourAngle = (Math.cos(90.833 * Math.PI / 180) - sinDeclination * Math.sin(latitudeRadians)) / (cosDeclination * Math.cos(latitudeRadians));
    if (cosHourAngle > 1 || cosHourAngle < -1) return null;
    const hourAngle = (sunrise ? 360 - Math.acos(cosHourAngle) * 180 / Math.PI : Math.acos(cosHourAngle) * 180 / Math.PI) / 15;
    const localMeanTime = hourAngle + rightAscension - 0.06571 * approximateTime - 6.622;
    const utcHour = ((localMeanTime - longitudeHour) % 24 + 24) % 24;
    const localUtcOffset = -new Date(year, month, day, 12).getTimezoneOffset() / 60;
    const utcDayShift = Math.floor((utcHour + localUtcOffset) / 24);
    return Date.UTC(year, month, day) + (utcHour - utcDayShift * 24) * 3600000;
  }
  function buildSolarSchedule(latitude, longitude, startAt) {
    const startDate = new Date(startAt);
    const events = [];
    for (let offset = -1; offset <= SCHEDULE_DAYS; offset++) {
      const date = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + offset, 12);
      const sunrise = solarEventTimestamp(date, latitude, longitude, true);
      const sunset = solarEventTimestamp(date, latitude, longitude, false);
      if (sunrise !== null) events.push({ at: sunrise, mode: 'day' });
      if (sunset !== null) events.push({ at: sunset, mode: 'night' });
    }
    events.sort((a, b) => a.at - b.at);
    const previous = events.filter((event) => event.at <= startAt).pop();
    const schedule = events.filter((event) => event.at > startAt);
    if (!previous || !schedule.length) throw new Error('Could not calculate sunrise and sunset here. Choose Day or Night for manual mode.');
    return { mode: previous.mode, schedule };
  }
  function requestLocationOnce() {
    if (!navigator.geolocation) return Promise.reject(new Error('Location is unavailable here. Choose Day or Night for manual mode.'));
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      () => reject(new Error('Location permission is needed for automatic sunrise/sunset switching. Choose Day or Night for manual mode.')),
      { enableHighAccuracy: false, maximumAge: 60000, timeout: 12000 }
    ));
  }
  function applySolarTransitions(now) {
    if (!timer || !timer.autoSwitch) return false;
    let changed = false;
    while (timer.schedule.length && timer.schedule[0].at <= now) {
      const transition = timer.schedule.shift();
      if (!timer.paused && transition.at > timer.runningSince) {
        timer[`${timer.mode}Ms`] += transition.at - timer.runningSince;
        timer.runningSince = transition.at;
      }
      timer.mode = transition.mode;
      changed = true;
    }
    if (changed) persist();
    return changed;
  }
  function snapshot() {
    if (!timer || timer.paused) return;
    const now = Date.now();
    timer[`${timer.mode}Ms`] += Math.max(0, now - timer.runningSince);
    timer.runningSince = now;
  }
  function liveDurations() {
    if (!timer) return { dayMs: 0, nightMs: 0, totalMs: 0 };
    let dayMs = timer.dayMs, nightMs = timer.nightMs;
    if (!timer.paused) {
      const elapsed = Math.max(0, Date.now() - timer.runningSince);
      if (timer.mode === 'day') dayMs += elapsed;
      else nightMs += elapsed;
    }
    return { dayMs, nightMs, totalMs: dayMs + nightMs };
  }
  function formatClock(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return [hours, minutes, remainder].map((value) => String(value).padStart(2, '0')).join(':');
  }
  function formatDuration(milliseconds) {
    const minutes = Math.floor(milliseconds / 60000);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
  }
  function setModeButtons(mode) {
    $('timer-mode-auto').setAttribute('aria-pressed', String(mode === 'auto'));
    $('timer-mode-day').setAttribute('aria-pressed', String(mode === 'day'));
    $('timer-mode-night').setAttribute('aria-pressed', String(mode === 'night'));
  }
  function showStatus(message, error = false) {
    const element = $('timer-status');
    element.textContent = message;
    element.style.color = error ? '#a34f47' : '';
  }
  function setSelectedMode(mode) {
    selectedMode = mode;
    setModeButtons(mode);
    if (mode !== 'auto') showStatus('Manual category selected. You can still switch day/night while the timer runs.');
    else showStatus('Auto mode will request one location reading when you start.');
  }
  function render() {
    if (timer) applySolarTransitions(Date.now());
    const active = Boolean(timer);
    $('timer-idle').hidden = active;
    $('timer-running').hidden = !active;
    const chip = $('timer-chip');
    chip.classList.toggle('active', active && !timer.paused);
    chip.classList.toggle('paused', active && timer.paused);
    chip.textContent = !active ? 'Ready' : (timer.paused ? 'Paused' : 'Tracking');
    if (!active) return;
    const current = liveDurations();
    $('timer-clock').textContent = formatClock(current.totalMs);
    $('timer-day-total').textContent = formatDuration(current.dayMs);
    $('timer-night-total').textContent = formatDuration(current.nightMs);
    $('timer-current-mode').textContent = `Timing ${timer.mode} hours${timer.autoSwitch ? ' · automatic' : ' · manual'}`;
    $('timer-auto-manual-btn').hidden = !timer.autoSwitch;
    $('timer-switch-mode').hidden = timer.autoSwitch;
    $('timer-switch-mode').textContent = timer.mode === 'day' ? 'Switch to night' : 'Switch to day';
    $('timer-pause-btn').textContent = timer.paused ? 'Resume' : 'Pause';
    const next = timer.autoSwitch ? timer.schedule[0] : null;
    if (next) {
      const eventName = next.mode === 'night' ? 'sunset' : 'sunrise';
      $('timer-auto-status').textContent = `Next switch: ${eventName} at ${new Date(next.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } else {
      $('timer-auto-status').textContent = timer.autoSwitch ? 'Auto schedule complete' : 'Switch category manually when conditions change';
    }
  }
  function allocateWholeMinutes(dayMs, nightMs) {
    const totalMinutes = Math.floor((dayMs + nightMs) / 60000);
    let dayMinutes = Math.floor(dayMs / 60000);
    let nightMinutes = Math.floor(nightMs / 60000);
    let remaining = totalMinutes - dayMinutes - nightMinutes;
    while (remaining > 0) {
      if (dayMs % 60000 >= nightMs % 60000) dayMinutes++;
      else nightMinutes++;
      remaining--;
    }
    return { dayMinutes, nightMinutes, totalMinutes };
  }

  $('timer-mode-auto').addEventListener('click', () => setSelectedMode('auto'));
  $('timer-mode-day').addEventListener('click', () => setSelectedMode('day'));
  $('timer-mode-night').addEventListener('click', () => setSelectedMode('night'));
  $('timer-start-btn').addEventListener('click', async () => {
    if (timer) return;
    const verifier = $('timer-verifier').value.trim();
    if (!verifier) { showStatus('Add the supervising verifier’s initials before starting.', true); $('timer-verifier').focus(); return; }
    const button = $('timer-start-btn');
    button.disabled = true;
    let autoSwitch = selectedMode === 'auto';
    let startAt = Date.now();
    let mode = selectedMode;
    let schedule = [];
    try {
      if (autoSwitch) {
        showStatus('Getting one location reading to calculate sunrise and sunset…');
        const location = await requestLocationOnce();
        startAt = Date.now();
        const solar = buildSolarSchedule(location.latitude, location.longitude, startAt);
        mode = solar.mode;
        schedule = solar.schedule;
      }
      timer = {
        startedAt: startAt,
        date: localDate(startAt),
        verifier: verifier.toUpperCase(),
        notes: $('timer-notes').value.trim(),
        dayMs: 0,
        nightMs: 0,
        mode,
        runningSince: startAt,
        paused: false,
        autoSwitch,
        schedule
      };
      persist();
      $('timer-notes').value = '';
      showStatus(autoSwitch ? `Timer started. Auto-switching at calculated sunrise/sunset; currently ${mode}.` : `Timer started. Recording ${mode} driving time manually.`);
      render();
    } catch (error) {
      showStatus(error.message || 'Could not start the timer. Choose Day or Night for manual mode.', true);
    } finally {
      button.disabled = false;
    }
  });
  $('timer-auto-manual-btn').addEventListener('click', () => {
    if (!timer || !timer.autoSwitch) return;
    applySolarTransitions(Date.now());
    snapshot();
    timer.autoSwitch = false;
    timer.schedule = [];
    persist();
    showStatus('Automatic switching turned off. Use Switch to day/night when needed.');
    render();
  });
  $('timer-switch-mode').addEventListener('click', () => {
    if (!timer || timer.autoSwitch) return;
    snapshot();
    timer.mode = timer.mode === 'day' ? 'night' : 'day';
    persist();
    showStatus(`Now recording ${timer.mode} driving time manually.`);
    render();
  });
  $('timer-pause-btn').addEventListener('click', () => {
    if (!timer) return;
    applySolarTransitions(Date.now());
    if (timer.paused) {
      timer.paused = false;
      timer.runningSince = Date.now();
      showStatus('Timer resumed.');
    } else {
      snapshot();
      timer.paused = true;
      showStatus('Timer paused; paused time will not be counted.');
    }
    persist();
    render();
  });
  $('timer-stop-btn').addEventListener('click', () => {
    if (!timer) return;
    applySolarTransitions(Date.now());
    snapshot();
    const finished = timer;
    const { dayMinutes, nightMinutes, totalMinutes } = allocateWholeMinutes(finished.dayMs, finished.nightMs);
    timer = null;
    persist();
    render();
    if (totalMinutes < 1) {
      showStatus('Timer stopped. Less than one minute elapsed, so no log entry was added.');
      return;
    }
    app.addEntry({
      date: finished.date,
      verifier: finished.verifier,
      dayMinutes,
      nightMinutes,
      notes: finished.notes,
      createdAt: finished.startedAt
    });
    const details = [dayMinutes ? `${formatDuration(dayMinutes * 60000)} day` : '', nightMinutes ? `${formatDuration(nightMinutes * 60000)} night` : ''].filter(Boolean).join(' + ');
    showStatus(`Drive saved automatically: ${details}.`);
  });

  render();
  setInterval(() => { if (timer) render(); }, 1000);
})();
