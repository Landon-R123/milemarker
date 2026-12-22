(() => {
  "use strict";
  const STORAGE_KEY = "milemarker-colorado-drive-log-v1";
  let activeStorageKey = STORAGE_KEY;
  const MIN_NIGHT = 10 * 60;
  const $ = (id) => document.getElementById(id);
  const safeInt = (value) =>
    Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const todayISO = () => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  };
  const freshState = () => ({
    version: 1,
    goalHours: 50,
    goalUpdatedAt: 0,
    entries: [],
  });
  let state = loadState(activeStorageKey);

  function loadState(key = activeStorageKey) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      if (parsed && Array.isArray(parsed.entries)) {
        return {
          version: 1,
          goalHours: parsed.goalHours === 62 ? 62 : 50,
          goalUpdatedAt: Math.max(0, Number(parsed.goalUpdatedAt) || 0),
          entries: parsed.entries.filter(validEntry).map(normalizeEntry),
        };
      }
    } catch (_) {}
    return freshState();
  }
  function validEntry(entry) {
    return (
      entry &&
      typeof entry.date === "string" &&
      Number.isFinite(Number(entry.dayMinutes)) &&
      Number.isFinite(Number(entry.nightMinutes))
    );
  }
  function normalizeEntry(entry) {
    return {
      id: String(entry.id || makeId()),
      date: entry.date.slice(0, 10),
      verifier: String(entry.verifier || "").slice(0, 8),
      dayMinutes: Math.max(0, Math.floor(Number(entry.dayMinutes))),
      nightMinutes: Math.max(0, Math.floor(Number(entry.nightMinutes))),
      notes: String(entry.notes || "").slice(0, 120),
      createdAt: Number(entry.createdAt) || Date.now(),
    };
  }
  function makeId() {
    return globalThis.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
        });
  }
  function saveState() {
    localStorage.setItem(activeStorageKey, JSON.stringify(state));
    window.dispatchEvent(new Event("milemarker:localchange"));
  }
  function totals() {
    return state.entries.reduce(
      (acc, e) => {
        acc.day += e.dayMinutes;
        acc.night += e.nightMinutes;
        return acc;
      },
      { day: 0, night: 0 },
    );
  }
  function formatHours(minutes) {
    const whole = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return remainder ? `${whole}h ${remainder}m` : `${whole}h`;
  }
  function percent(value, goal) {
    return Math.min(100, Math.round((value / goal) * 100));
  }
  function render() {
    const sums = totals();
    const total = sums.day + sums.night;
    const goalMinutes = state.goalHours * 60;
    const totalPct = percent(total, goalMinutes);
    const nightPct = percent(sums.night, MIN_NIGHT);
    $("total-main").textContent = formatHours(total);
    $("total-goal").textContent = String(state.goalHours);
    $("day-total").textContent = formatHours(sums.day);
    $("night-total").textContent = formatHours(sums.night);
    $("total-bar").style.width = `${totalPct}%`;
    $("night-bar").style.width = `${nightPct}%`;
    $("total-caption").textContent = `${totalPct}% complete`;
    $("night-caption").textContent = `${formatHours(sums.night)} of 10h`;
    document
      .querySelector('[aria-label="Total supervised driving hours"]')
      .setAttribute("aria-valuenow", String(totalPct));
    document
      .querySelector('[aria-label="Night driving hours"]')
      .setAttribute("aria-valuenow", String(nightPct));
    const done = total >= goalMinutes && sums.night >= MIN_NIGHT;
    const badge = $("total-badge");
    badge.textContent = done ? "Goal reached" : "In progress";
    badge.classList.toggle("pending", !done);
    $("exception-goal").checked = state.goalHours === 62;
    $("entry-count").textContent =
      `${state.entries.length} ${state.entries.length === 1 ? "drive" : "drives"} logged`;
    renderEntries();
  }
  function renderEntries() {
    const container = $("entries-container");
    const sorted = [...state.entries].sort(
      (a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt,
    );
    if (!sorted.length) {
      container.innerHTML =
        '<div class="empty"><span class="empty-icon"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 18c2.6-4.8 4.7-7.2 7-7.2 2.7 0 3.2 3.8 5.7 3.8 1.1 0 2.1-.6 3.3-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M16.7 12.4 20 12l-.3 3.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><strong>Your log starts here</strong><p>Add your first drive and your totals will update automatically.</p></div>';
      return;
    }
    container.innerHTML = `<ul class="log-list">${sorted
      .map((e) => {
        const date = new Date(`${e.date}T12:00:00`).toLocaleDateString(
          undefined,
          { month: "short", day: "numeric", year: "numeric" },
        );
        const totalMins = e.dayMinutes + e.nightMinutes;
        return `<li class="log-row">
            <div><div class="log-date">${escapeHTML(date)}</div><div class="log-sub">Verified by ${escapeHTML(e.verifier || "—")}${e.notes ? ` · ${escapeHTML(e.notes)}` : ""}</div></div>
            <div class="log-hours"><span class="hour-chip"><i></i>${formatHours(e.dayMinutes)} day</span><span class="hour-chip night"><i></i>${formatHours(e.nightMinutes)} night</span></div>
            <button class="delete-btn" type="button" aria-label="Delete drive from ${escapeHTML(date)}" data-delete="${escapeHTML(e.id)}"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3.5 5.5h13m-11.5 0 .7 11h7.6l.7-11M8 5.5V3.7h4v1.8m-3 3v5m2-5v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <div class="hour-total">Drive total: ${formatHours(totalMins)}</div>
          </li>`;
      })
      .join("")}</ul>`;
    container.querySelectorAll("[data-delete]").forEach((button) =>
      button.addEventListener("click", () => {
        const entry = state.entries.find((e) => e.id === button.dataset.delete);
        if (!entry || !confirm("Delete this drive from your log?")) return;
        state.entries = state.entries.filter((e) => e.id !== entry.id);
        window.dispatchEvent(
          new CustomEvent("milemarker:deleted", { detail: { id: entry.id } }),
        );
        saveState();
        render();
      }),
    );
  }
  function escapeHTML(value) {
    return String(value).replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  }
  function download(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function csvCell(value) {
    return `"${String(value).replace(/"/g, '""')}"`;
  }

  $("drive-date").value = todayISO();
  $("drive-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const dayH = safeInt($("day-hours").value),
      dayM = safeInt($("day-minutes").value);
    const nightH = safeInt($("night-hours").value),
      nightM = safeInt($("night-minutes").value);
    if (dayM > 59 || nightM > 59) {
      $("form-status").textContent = "Minutes must be between 0 and 59.";
      return;
    }
    const dayMinutes = dayH * 60 + dayM,
      nightMinutes = nightH * 60 + nightM;
    if (dayMinutes + nightMinutes < 1) {
      $("form-status").textContent =
        "Enter at least one minute of driving time.";
      return;
    }
    if (!$("drive-date").value || !$("verifier").value.trim()) {
      $("form-status").textContent =
        "Add the drive date and verifier’s initials.";
      return;
    }
    state.entries.push({
      id: makeId(),
      date: $("drive-date").value,
      verifier: $("verifier").value.trim().toUpperCase(),
      dayMinutes,
      nightMinutes,
      notes: $("notes").value.trim(),
      createdAt: Date.now(),
    });
    saveState();
    render();
    $("day-hours").value = "0";
    $("day-minutes").value = "0";
    $("night-hours").value = "0";
    $("night-minutes").value = "0";
    $("notes").value = "";
    $("form-status").textContent = "Drive saved on this device.";
    $("day-hours").focus();
  });
  $("exception-goal").addEventListener("change", (event) => {
    state.goalHours = event.target.checked ? 62 : 50;
    state.goalUpdatedAt = Date.now();
    saveState();
    render();
  });
  $("print-btn").addEventListener("click", () => window.print());
  $("csv-btn").addEventListener("click", () => {
    if (!state.entries.length) {
      alert("Log a drive before exporting.");
      return;
    }
    const lines = [
      [
        "Date",
        "Verifier initials",
        "Day minutes",
        "Night minutes",
        "Total minutes",
        "Notes",
      ],
      ...[...state.entries]
        .sort(
          (a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt,
        )
        .map((e) => [
          e.date,
          e.verifier,
          e.dayMinutes,
          e.nightMinutes,
          e.dayMinutes + e.nightMinutes,
          e.notes,
        ]),
    ];
    download(
      "\ufeff" + lines.map((row) => row.map(csvCell).join(",")).join("\r\n"),
      `milemarker-drive-log-${todayISO()}.csv`,
      "text/csv;charset=utf-8",
    );
  });
  $("backup-btn").addEventListener("click", () =>
    download(
      JSON.stringify(
        { ...state, exportedAt: new Date().toISOString() },
        null,
        2,
      ),
      `milemarker-backup-${todayISO()}.json`,
      "application/json",
    ),
  );
  $("restore-btn").addEventListener("click", () => $("restore-file").click());
  $("restore-file").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (
        !parsed ||
        !Array.isArray(parsed.entries) ||
        !parsed.entries.every(validEntry)
      )
        throw new Error("This file is not a valid Milemarker backup.");
      if (
        state.entries.length &&
        !confirm(
          "Restoring this backup replaces the drives currently saved in this browser. Continue?",
        )
      ) {
        event.target.value = "";
        return;
      }
      state = {
        version: 1,
        goalHours: parsed.goalHours === 62 ? 62 : 50,
        goalUpdatedAt: Math.max(0, Number(parsed.goalUpdatedAt) || 0),
        entries: parsed.entries.map(normalizeEntry),
      };
      saveState();
      render();
      $("form-status").textContent = "Backup restored on this device.";
    } catch (error) {
      alert(error.message || "Could not read that backup file.");
    }
    event.target.value = "";
  });
  $("clear-btn").addEventListener("click", () => {
    if (activeStorageKey !== STORAGE_KEY) {
      alert(
        "Clear all is unavailable while you are signed in to a cloud account, including offline. Individual drive deletion remains available.",
      );
      return;
    }
    if (!state.entries.length) {
      alert("Your log is already empty.");
      return;
    }
    if (
      !confirm(
        "Permanently clear all drives saved in this browser? Export a backup first if you want to keep them.",
      )
    )
      return;
    state = {
      ...freshState(),
      goalHours: state.goalHours,
      goalUpdatedAt: state.goalUpdatedAt,
    };
    window.dispatchEvent(
      new CustomEvent("milemarker:cleared", { detail: { clearAll: true } }),
    );
    saveState();
    render();
    $("form-status").textContent = "All drives cleared.";
  });
  function cloneState(value) {
    return JSON.parse(JSON.stringify(value));
  }
  function normalizeState(value) {
    const candidate = value && typeof value === "object" ? value : freshState();
    return {
      version: 1,
      goalHours: candidate.goalHours === 62 ? 62 : 50,
      goalUpdatedAt: Math.max(0, Number(candidate.goalUpdatedAt) || 0),
      entries: Array.isArray(candidate.entries)
        ? candidate.entries.filter(validEntry).map(normalizeEntry)
        : [],
    };
  }
  window.Milemarker = {
    getCurrentState: () => cloneState(state),
    getGuestState: () => loadState(STORAGE_KEY),
    addEntry(entry) {
      const normalized = normalizeEntry({ ...entry, id: entry.id || makeId() });
      state.entries.push(normalized);
      saveState();
      render();
      return cloneState(normalized);
    },
    activateAccount(uid) {
      activeStorageKey = `${STORAGE_KEY}:${uid}`;
      state = loadState(activeStorageKey);
      render();
      return cloneState(state);
    },
    setCurrentState(next) {
      state = normalizeState(next);
      saveState();
      render();
      return cloneState(state);
    },
    switchToGuest() {
      activeStorageKey = STORAGE_KEY;
      state = loadState(STORAGE_KEY);
      render();
    },
    clearGuestState() {
      localStorage.removeItem(STORAGE_KEY);
    },
  };
  render();
})();
