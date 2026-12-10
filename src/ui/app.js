/**
 * Presentation Layer Controller (src/ui/app.js)
 * Clean 3-step workflow aligned with Final Manuscript 1:
 *   1. Setup (Builder Phase — hardware sizing & appliance configuration)
 *   2. Live Simulator (Simulation Dashboard — Manual Test, 24-Hour Day & 24h Forecast Report)
 *   3. Automata Lab (4 DFAs R1–R4, Animated SVG Moore Machines M1/M2, Demos & Input Tape)
 */

import { evaluateDFAs } from "../automata/categorizer.js";
import { main_machine, battery_machine } from "../automata/moore.js";
import {
  MicrogridSimulation,
  PRESET_APPLIANCES,
  STATE_META,
  estimate24HourRecords,
  formatSimTime,
  round2,
} from "../core/simulation.js";
import { renderPowerChart } from "./chart.js";
import { TransitionPlayer, UtilSliderAnimator } from "./animator.js";

const $ = (id) => document.getElementById(id);

const sim = new MicrogridSimulation();
sim.deferTraceNotifications = true;
const player = new TransitionPlayer();
const utilSlider = new UtilSliderAnimator({
  wrapEl: $("util-bar-wrap"),
  fillEl: $("util-fill"),
  thumbEl: $("util-thumb"),
  percentEl: $("util"),
  loadEl: $("load"),
  shedMarkEl: $("shed-mark"),
});

// On a brand-new session with no saved storage, pre-load a friendly PH household so it's ready to test immediately
if (sim.devices.length === 0 && !localStorage.getItem("automata_microgrid_v2_state")) {
  sim.loadHouseholdPreset();
}

let activeTab = "setup";
let activeViz = "live"; // "live" | "report"
let latestEstimate = null;
let tapeTokens = [];
let tapeIndex = 0;
let tapeRunning = false;
let tapeTimer = null;
let stagedState = null;

// ---------- Toast Notifications ----------
let notifTimer;
function showNotif(message, level = "high") {
  const el = $("notif");
  el.textContent = message;
  el.className = `show lvl-${level}`;
  clearTimeout(notifTimer);
  notifTimer = setTimeout(() => el.classList.remove("show"), 4200);
}
sim.onNotify = showNotif;

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------- Tab Navigation ----------
function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });

  document.querySelectorAll(".view-panel").forEach((panel) => {
    const isActive = panel.id === `view-${tabName}`;
    panel.classList.toggle("active", isActive);
    panel.setAttribute("aria-hidden", String(!isActive));
  });

  requestAnimationFrame(() => {
    if (tabName === "simulator") {
      renderSwitchboard();
      if (activeViz === "live") renderPowerChart($("power-chart"), sim);
      else renderReportSubView();
    } else if (tabName === "automata") {
      renderAutomataLab();
      renderTapeStrip();
    } else if (tabName === "setup") {
      renderSetupList();
    }
  });
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

$("go-simulator-btn").onclick = () => switchTab("simulator");
$("edit-setup-btn").onclick = () => switchTab("setup");
$("quick-inspect-btn").onclick = () => switchTab("automata");

// ---------- Live Animated State Helpers ----------
function setVisualStates({ dfa, tuple, m1State, m1Output, m2State, m2Output, statusText }) {
  if (dfa) {
    $("dfa-input-w").textContent = `"${dfa.input}"`;
    $("dfa-cards").innerHTML = dfa.traces
      .map(
        (t) => `
        <div class="dfa-card ${t.accepted ? "accepted" : ""}">
          <div class="dfa-card-top">
            <span class="dfa-name">${t.name}</span>
            <span class="dfa-res">${t.resultChar}</span>
          </div>
          <div class="dfa-range">${t.label}</div>
          <div class="dfa-path">${t.path.join(" → ")}</div>
        </div>`
      )
      .join("");
  }

  if (tuple !== undefined) {
    $("dfa-tuple-out").textContent = tuple;
    $("dash-motion-note").textContent = `s(w) = ${tuple}`;
  }

  const curM1 = m1State || main_machine.currentState;
  const curM2 = m2State || battery_machine.currentState;
  const meta = curM2 === "H" ? STATE_META.H : STATE_META[curM1] || STATE_META.A;

  // Update M1 SVG & mini stepper
  $("m1-output-pill").textContent = `λ(${curM1}) = ${m1Output || main_machine.getOutput(curM1)}`;
  document.querySelectorAll("#svg-m1 .fsm-node").forEach((n) => {
    n.setAttribute("class", n.dataset.state === curM1 ? `fsm-node active-${curM1}` : "fsm-node");
  });
  document.querySelectorAll("[data-mini-m1]").forEach((el) => {
    el.className = el.dataset.miniM1 === curM1 ? `mini-node active-${curM1}` : "mini-node";
  });

  // Update M2 SVG & mini stepper
  $("m2-output-pill").textContent = `λ(${curM2}) = ${m2Output || battery_machine.getOutput(curM2)}`;
  document.querySelectorAll("#svg-m2 .fsm-node").forEach((n) => {
    n.setAttribute("class", n.dataset.state === curM2 ? `fsm-node active-${curM2}` : "fsm-node");
  });
  document.querySelectorAll("[data-mini-m2]").forEach((el) => {
    el.className = el.dataset.miniM2 === curM2 ? `mini-node active-${curM2}` : "mini-node";
  });

  // Dashboard status badge & Global Header pill
  $("status").textContent = meta.badge;
  $("status").className = `badge s-${meta.status}`;
  $("util-output-text").textContent =
    curM2 === "H" ? "Shutdown Grid" : m1Output || main_machine.getOutput(curM1);

  $("global-dot").className = `status-dot ${meta.status}`;
  $("global-state-text").textContent = curM2 === "H" ? "State H · Shutdown" : `State ${curM1} · ${meta.badge.split(" ")[0]}`;

  const batLabel = $("battery-state-text");
  if (curM2 === "F") {
    batLabel.textContent = "M₂: Charging (F)";
    batLabel.className = "bat-status-f";
  } else if (curM2 === "G") {
    batLabel.textContent = "M₂: Use Battery (G)";
    batLabel.className = "bat-status-g";
  } else {
    batLabel.textContent = "M₂: Shutdown (H)";
    batLabel.className = "bat-status-h";
  }

  if (statusText) {
    $("motion-status").textContent = statusText;
  }
}

function showShedCallout({ text, timerText = "", progress = 1, isOverload = false }) {
  const el = $("shed-callout");
  if (!el) return;
  el.style.display = "flex";
  el.classList.toggle("is-overload", Boolean(isOverload));
  $("shed-callout-text").textContent = text;
  $("shed-callout-timer").textContent = timerText;
  $("shed-callout-timer").style.display = timerText ? "inline-block" : "none";
  $("shed-countdown-fill").style.width = `${Math.max(0, Math.min(100, progress * 100)).toFixed(1)}%`;
}

function hideShedCallout() {
  const el = $("shed-callout");
  if (!el) return;
  el.style.display = "none";
  el.classList.remove("is-overload");
}

function updateSurgeBadge(surgeKw) {
  const surgeEl = $("surge-indicator");
  if (surgeKw > 0) {
    surgeEl.style.display = "block";
    surgeEl.textContent = `+${round2(surgeKw)} kW startup surge`;
  } else {
    surgeEl.style.display = "none";
  }
}

function clearStagedPlayback({ cancelPlayer = true } = {}) {
  if (cancelPlayer) player.cancel();
  stagedState = null;
  hideShedCallout();
}

function isSheddingTrace(trace) {
  if (!Array.isArray(trace) || trace.length === 0) return false;
  return trace.some((s) => (s.shedItems && s.shedItems.length > 0) || s.m1To === "C" || s.m1To === "D");
}

function flushDeferredNotifications(trace) {
  const notes = [];
  if (Array.isArray(trace)) {
    for (const s of trace) {
      if (s.notification) notes.push(s.notification);
      if (s.finalNotification) notes.push(s.finalNotification);
    }
  }
  sim.lastTraceNotifications = [];
  const last = notes[notes.length - 1];
  if (last) showNotif(last.message, last.level);
}

function animateTrace(traceSteps, { stepDuration = 480, holdMs = 300 } = {}) {
  if (!traceSteps || traceSteps.length === 0) return Promise.resolve();
  return player.playSteps(traceSteps, {
    svgM1: $("svg-m1"),
    svgM2: $("svg-m2"),
    stepDuration,
    holdMs,
    onStepStart: (step) => {
      const shedMsg = step.shedNow?.length ? ` · Shed: ${step.shedNow.join(", ")}` : "";
      setVisualStates({
        dfa: step.dfaResult,
        tuple: step.tuple,
        m1State: step.m1From,
        m1Output: main_machine.getOutput(step.m1From),
        m2State: step.m2From,
        m2Output: battery_machine.getOutput(step.m2From),
        statusText: `Moving: M₁ ${step.m1From} —(${step.tuple})→ ${step.m1To}${shedMsg}`,
      });
    },
    onStepLand: (step) => {
      const m2Moved = step.m2From !== step.m2To ? ` · M₂ ${step.m2From} → ${step.m2To}` : "";
      setVisualStates({
        dfa: step.dfaResult,
        tuple: step.tuple,
        m1State: step.m1To,
        m1Output: step.m1Output,
        m2State: step.m2To,
        m2Output: step.m2Output,
        statusText: `State ${step.m1To} (${step.m1Output})${m2Moved}`,
      });
      if (step.notification) {
        showNotif(step.notification.message, step.notification.level);
      }
      if (step.finalNotification) {
        showNotif(step.finalNotification.message, step.finalNotification.level);
      }
    },
    onDone: () => renderLogTable(),
  });
}

function playStagedSheddingTrace(traceSteps, { isManual = true, speed = 1 } = {}) {
  if (!traceSteps || traceSteps.length === 0) return Promise.resolve();

  const shedHoldMs = isManual ? 2800 : speed >= 6 ? 1200 : speed >= 3 ? 1800 : 2600;
  const escalateHoldMs = isManual ? 1400 : speed >= 6 ? 700 : speed >= 3 ? 950 : 1300;
  const slideUpMs = isManual ? 760 : Math.max(420, Math.round(720 / Math.sqrt(speed)));
  const slideDownMs = isManual ? 860 : Math.max(460, Math.round(820 / Math.sqrt(speed)));
  const postDropSettleMs = isManual ? 480 : Math.max(240, Math.round(440 / Math.sqrt(speed)));
  const stepDuration = isManual ? 560 : Math.max(260, Math.round(520 / Math.sqrt(speed)));

  return player.playSteps(traceSteps, {
    svgM1: $("svg-m1"),
    svgM2: $("svg-m2"),
    stepDuration,
    holdMs: 0,
    onStepStart: (step) => {
      if (Array.isArray(step.preDevices)) {
        stagedState = {
          deviceOverrides: new Map(step.preDevices.map((d) => [d.id, d])),
          pendingShedIds: new Set(),
          pendingShedSec: (shedHoldMs / 1000).toFixed(1),
        };
        renderSwitchboard();
      }
      if (typeof step.preSurgeKw === "number") {
        updateSurgeBadge(step.preSurgeKw);
      }

      const shedMsg = step.shedNow?.length ? ` · Target: ${step.shedNow.join(", ")}` : "";
      setVisualStates({
        dfa: step.dfaResult,
        tuple: step.tuple,
        m1State: step.m1From,
        m1Output: main_machine.getOutput(step.m1From),
        m2State: step.m2From,
        m2Output: battery_machine.getOutput(step.m2From),
        statusText: `Moving: M₁ ${step.m1From} —(${step.tuple})→ ${step.m1To}${shedMsg}`,
      });

      if (typeof step.preUtilPct === "number") {
        return utilSlider.animateTo(step.preUtilPct, {
          loadKw: step.preLoadKw ?? sim.totalLoadKw(),
          inverterKw: sim.inverterKw,
          isInfinite: step.preUtilPct >= 999,
          isShutdown: false,
          durationMs: slideUpMs,
          easing: "out",
        });
      }
      return undefined;
    },
    onStepLand: async (step, helpers) => {
      const m2Moved = step.m2From !== step.m2To ? ` · M₂ ${step.m2From} → ${step.m2To}` : "";
      const hasShedItems = Array.isArray(step.shedItems) && step.shedItems.length > 0;
      const isShedState = step.m1To === "C" || step.m1To === "D";
      const priorityLabel = step.m1To === "C" ? "Low-priority" : "Medium-priority";

      setVisualStates({
        dfa: step.dfaResult,
        tuple: step.tuple,
        m1State: step.m1To,
        m1Output: step.m1Output,
        m2State: step.m2To,
        m2Output: step.m2Output,
        statusText: hasShedItems
          ? `State ${step.m1To} · 90% Shed mark hit — turning off ${step.shedNow.join(", ")}…`
          : `State ${step.m1To} (${step.m1Output})${m2Moved}`,
      });

      if (hasShedItems) {
        const targetIds = new Set(step.shedItems.map((item) => item.id));
        const namesList = step.shedItems.map((item) => `${item.name} (${item.kw} kW)`).join(", ");
        const preLabel = step.preUtilPct >= 999 ? "∞%" : `${step.preUtilPct}%`;
        const calloutText = `90% Shed mark hit (${preLabel}) · Turning off ${priorityLabel}: ${namesList}`;

        if (Array.isArray(step.preDevices)) {
          stagedState = {
            deviceOverrides: new Map(step.preDevices.map((d) => [d.id, d])),
            pendingShedIds: targetIds,
            pendingShedSec: (shedHoldMs / 1000).toFixed(1),
          };
          renderSwitchboard();

          if (activeTab === "simulator") {
            const firstTarget = document.querySelector("#switch-list .switch-row.is-shedding-target");
            if (firstTarget) {
              firstTarget.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
          }
        }

        const completed = await helpers.runCountdown(shedHoldMs, (remainingMs, progress) => {
          const sec = (remainingMs / 1000).toFixed(1);
          const remainRatio = Math.max(0, 1 - progress);
          showShedCallout({
            text: calloutText,
            timerText: `Off in ${sec}s`,
            progress: remainRatio,
            isOverload: step.preUtilPct >= 100,
          });
          document.querySelectorAll("[data-shed-countdown]").forEach((el) => {
            el.textContent = `⚠ Turning off in ${sec}s (${el.dataset.shedPriority} priority)`;
          });
          document.querySelectorAll("[data-shed-bar]").forEach((el) => {
            el.style.width = `${(remainRatio * 100).toFixed(1)}%`;
          });
        });
        if (!completed || helpers.isCancelled()) return;

        // Reflect the appliance(s) actually turning OFF
        if (Array.isArray(step.postDevices)) {
          stagedState = {
            deviceOverrides: new Map(step.postDevices.map((d) => [d.id, d])),
            pendingShedIds: new Set(),
            pendingShedSec: "0.0",
          };
          renderSwitchboard();
        }
        if (typeof step.postSurgeKw === "number") {
          updateSurgeBadge(step.postSurgeKw);
        }

        const postLabel = step.postUtilPct >= 999 ? "∞%" : `${step.postUtilPct}%`;
        showShedCallout({
          text: `Turned off ${namesList} · Utilization dropping ${preLabel} → ${postLabel}`,
          timerText: "Shed Executed",
          progress: 0,
          isOverload: false,
        });

        await utilSlider.animateTo(step.postUtilPct, {
          loadKw: step.postLoadKw ?? sim.totalLoadKw(),
          inverterKw: sim.inverterKw,
          isInfinite: step.postUtilPct >= 999,
          isShutdown: false,
          durationMs: slideDownMs,
          easing: "inout",
        });
        if (helpers.isCancelled()) return;

        await helpers.wait(postDropSettleMs);
      } else if (isShedState) {
        const preLabel = step.preUtilPct >= 999 ? "∞%" : `${step.preUtilPct}%`;
        const nextHint =
          step.m1To === "C"
            ? "Escalating to Medium-priority (D)…"
            : step.preUtilPct >= 100
            ? "Escalating to Battery Overload (E)…"
            : "High-priority loads protected";
        const calloutText = `90% Shed mark hit (${preLabel}) · No ${priorityLabel} appliances to shed · ${nextHint}`;

        const completed = await helpers.runCountdown(escalateHoldMs, (remainingMs, progress) => {
          const sec = (remainingMs / 1000).toFixed(1);
          showShedCallout({
            text: calloutText,
            timerText: `${sec}s`,
            progress: Math.max(0, 1 - progress),
            isOverload: step.preUtilPct >= 100,
          });
        });
        if (!completed || helpers.isCancelled()) return;
      } else {
        hideShedCallout();
        if (typeof step.postUtilPct === "number") {
          await utilSlider.animateTo(step.postUtilPct, {
            loadKw: step.postLoadKw ?? sim.totalLoadKw(),
            inverterKw: sim.inverterKw,
            isInfinite: step.postUtilPct >= 999,
            isShutdown: step.m2To === "H",
            durationMs: 420,
            easing: "out",
          });
          if (helpers.isCancelled()) return;
        }
      }

      if (step.notification) {
        showNotif(step.notification.message, step.notification.level);
      }
      if (step.finalNotification) {
        showNotif(step.finalNotification.message, step.finalNotification.level);
      }
    },
    onDone: () => {
      stagedState = null;
      hideShedCallout();
      renderSwitchboard();
      renderSetupList();
      renderAll();
      renderLogTable();
    },
    onCancel: () => {
      stagedState = null;
      hideShedCallout();
    },
  });
}

function maybeAnimateLastTrace(speedOpts = { stepDuration: 420, holdMs: 260 }) {
  const trace = sim.lastTransitionTrace;
  if (!trace || trace.length === 0) return;
  sim.lastTransitionTrace = [];
  if (!trace.some((s) => s.m1From !== s.m1To || s.m2From !== s.m2To || (s.shedItems && s.shedItems.length > 0))) {
    flushDeferredNotifications(trace);
    return;
  }
  animateTrace(trace, speedOpts);
}

function handleSimUpdate({ isManual = true, animateOpts = { stepDuration: 460, holdMs: 300 }, allowStaged = true } = {}) {
  const trace = sim.lastTransitionTrace || [];
  if (allowStaged && activeTab !== "setup" && isSheddingTrace(trace)) {
    sim.lastTransitionTrace = [];
    // Update non-utilization metrics (clock, battery, solar, report) without snapping slider/switchboard early
    renderAll({ skipAutomata: true, skipSlider: true });
    playStagedSheddingTrace(trace, { isManual, speed: sim.speed });
    return true;
  }

  renderSwitchboard();
  renderAll();
  maybeAnimateLastTrace(animateOpts);
  return false;
}

// ==========================================================================
// TAB 1: SETUP (Hardware Sliders + Presets + Appliance Configuration)
// ==========================================================================
function syncHardwareInputs() {
  $("inverter").value = sim.inverterKw;
  $("battery").value = sim.batteryCapacity;
  $("solar").value = sim.solarPeakKw;
  $("inverter-value").textContent = round2(sim.inverterKw);
  $("battery-value").textContent = round2(sim.batteryCapacity);
  $("solar-value").textContent = round2(sim.solarPeakKw);
  $("cc-max").textContent = `${round2(sim.chargeControllerMaxKw)} kW`;
  $("surge-toggle").checked = sim.surgeEnabled;

  document.querySelectorAll(".preset-card").forEach((card) => {
    const match =
      Number(card.dataset.inv) === sim.inverterKw &&
      Number(card.dataset.bat) === sim.batteryCapacity &&
      Number(card.dataset.sol) === sim.solarPeakKw;
    card.classList.toggle("active", match);
  });
}

document.querySelectorAll(".preset-card").forEach((card) => {
  card.addEventListener("click", () => {
    stopTape();
    clearStagedPlayback();
    const inv = Number(card.dataset.inv);
    const bat = Number(card.dataset.bat);
    const sol = Number(card.dataset.sol);
    sim.setInverterKw(inv);
    sim.setBatteryCapacity(bat);
    sim.battery = bat;
    sim.setSolarPeakKw(sol);
    syncHardwareInputs();
    renderAll();
    maybeAnimateLastTrace();
    showNotif(`Loaded ${card.querySelector("strong").textContent} hardware preset.`, "ok");
  });
});

$("inverter").addEventListener("input", (e) => {
  sim.setInverterKw(Number(e.target.value));
  syncHardwareInputs();
  renderAll();
  maybeAnimateLastTrace({ stepDuration: 340, holdMs: 180 });
});

$("battery").addEventListener("input", (e) => {
  const val = Number(e.target.value);
  sim.setBatteryCapacity(val);
  sim.battery = Math.min(sim.battery, val);
  syncHardwareInputs();
  renderAll();
});

$("solar").addEventListener("input", (e) => {
  sim.setSolarPeakKw(Number(e.target.value));
  syncHardwareInputs();
  renderAll();
});

$("surge-toggle").addEventListener("change", (e) => {
  sim.surgeEnabled = e.target.checked;
  sim.saveToStorage();
});

// Quick-add appliance chips
$("chips").innerHTML = PRESET_APPLIANCES.map(
  (item, i) =>
    `<button data-i="${i}" title="Run ${item.kw} kW · Surge ${item.surgeKw} kW · Priority: ${item.priority}">` +
    `<span class="chip-pri ${item.priority}"></span>${item.name} · ${item.kw} kW</button>`
).join("");

$("chips").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-i]");
  if (!btn) return;
  const item = PRESET_APPLIANCES[Number(btn.dataset.i)];
  if (!item) return;
  sim.addAppliance(item.name, item.kw, item.priority, item.surgeKw);
  renderSetupList();
  renderSwitchboard();
  renderAll();
});

$("custom-kw").addEventListener("input", () => {
  const kw = parseFloat($("custom-kw").value);
  if (kw > 0 && parseFloat($("custom-surge").value) < kw) {
    $("custom-surge").value = kw;
  }
});

$("custom-add").onclick = () => {
  const name = $("custom-name").value.trim();
  const kw = parseFloat($("custom-kw").value);
  const surge = parseFloat($("custom-surge").value);
  const priority = $("custom-priority").value;
  if (!name || !(kw > 0)) {
    showNotif("Enter an appliance name and running kW above 0.", "high");
    return;
  }
  sim.addAppliance(name, kw, priority, Number.isFinite(surge) && surge >= kw ? surge : kw);
  $("custom-name").value = "";
  renderSetupList();
  renderSwitchboard();
  renderAll();
};

$("preset-btn").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.loadHouseholdPreset();
  renderSetupList();
  renderSwitchboard();
  renderAll();
};

$("clear-apps-btn").onclick = () => {
  clearStagedPlayback();
  sim.clearAppliances();
  renderSetupList();
  renderSwitchboard();
  renderAll();
};

function renderSetupList() {
  const el = $("setup-list");
  $("setup-app-count").textContent = `(${sim.devices.length} added)`;
  $("clear-apps-btn").style.display = sim.devices.length > 0 ? "inline-block" : "none";

  if (sim.devices.length === 0) {
    el.innerHTML = '<div class="empty-box">No appliances yet. Click any preset chip above or click <b>Load PH Home</b>.</div>';
    return;
  }

  el.innerHTML = sim.devices
    .map(
      (app) => `
      <div class="setup-app-row" data-id="${app.id}">
        <div class="setup-app-name">
          <span>${escapeHtml(app.name)}</span>
          <span class="pri-pill pri-${app.priority}">${app.priority}</span>
        </div>
        <input class="kw" type="number" min="0.05" step="0.05" value="${app.kw}" title="Running kW">
        <input class="surge" type="number" min="0.05" step="0.05" value="${app.surgeKw}" title="Startup surge kW">
        <select class="priority" title="Load shedding priority">
          <option value="low"${app.priority === "low" ? " selected" : ""}>Low (1st)</option>
          <option value="medium"${app.priority === "medium" ? " selected" : ""}>Medium (2nd)</option>
          <option value="high"${app.priority === "high" ? " selected" : ""}>High (Safe)</option>
        </select>
        <button class="remove-btn" title="Remove">✕</button>
      </div>`
    )
    .join("");
}

$("setup-list").addEventListener("click", (e) => {
  if (!e.target.classList.contains("remove-btn")) return;
  const row = e.target.closest(".setup-app-row");
  if (!row) return;
  sim.removeAppliance(row.dataset.id);
  renderSetupList();
  renderSwitchboard();
  renderAll();
});

$("setup-list").addEventListener("change", (e) => {
  const row = e.target.closest(".setup-app-row");
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.classList.contains("kw")) sim.updateAppliance(id, { kw: parseFloat(e.target.value) });
  else if (e.target.classList.contains("surge")) sim.updateAppliance(id, { surgeKw: parseFloat(e.target.value) });
  else if (e.target.classList.contains("priority")) sim.updateAppliance(id, { priority: e.target.value });
  renderSetupList();
  renderSwitchboard();
  renderAll();
  maybeAnimateLastTrace();
});

// ==========================================================================
// TAB 2: LIVE SIMULATOR (Switchboard + Telemetry + Live Graph / 24h Report)
// ==========================================================================
function syncModeUI() {
  const is24h = sim.mode === "24h";
  $("mode-manual").classList.toggle("active", !is24h);
  $("mode-manual").setAttribute("aria-selected", String(!is24h));
  $("mode-24h").classList.toggle("active", is24h);
  $("mode-24h").setAttribute("aria-selected", String(is24h));
  $("schedule-wrap").style.display = is24h ? "inline-flex" : "none";
  $("day-bar-row").style.display = is24h ? "flex" : "none";
}

$("mode-manual").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.setMode("realtime");
  syncModeUI();
  renderSwitchboard();
  renderAll();
  maybeAnimateLastTrace();
};

$("mode-24h").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.setMode("24h");
  syncModeUI();
  handleSimUpdate({ isManual: true });
};

$("schedule-toggle").addEventListener("change", (e) => {
  sim.autoSchedule24h = e.target.checked;
  if (sim.autoSchedule24h && sim.mode === "24h") {
    clearStagedPlayback();
    sim.applyScheduleForCurrentHour();
    sim.evaluate({ reason: "Auto household schedule enabled" });
    handleSimUpdate({ isManual: true });
  }
});

$("play-pause-btn").onclick = () => {
  stopTape();
  sim.running = !sim.running;
  renderAll({ skipSlider: Boolean(stagedState) });
};

$("step-btn").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.tick();
  handleSimUpdate({ isManual: true, animateOpts: { stepDuration: 420, holdMs: 240 } });
};

$("ff-sunrise-btn").onclick = () => {
  if (sim.isShutdown()) return;
  stopTape();
  clearStagedPlayback();
  const res = sim.fastForwardToSunrise();
  const staged = handleSimUpdate({ isManual: true, animateOpts: { stepDuration: 420, holdMs: 240 } });
  if (res.reachedSunrise && !staged) {
    showNotif(`Skipped to Sunrise (${res.time.fullLabel}) · Solar ${res.solarKw} kW active.`, "ok");
  }
};

document.querySelectorAll(".speed-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    sim.speed = Number(btn.dataset.speed) || 1;
    document.querySelectorAll(".speed-btn").forEach((b) => b.classList.toggle("active", b === btn));
    restartLoop();
  });
});

$("reset-btn").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.resetAll();
  syncHardwareInputs();
  renderSetupList();
  renderSwitchboard();
  renderAll();
  showNotif("Simulation reset (M₁: A, M₂: F).", "ok");
};

$("grid-btn").onclick = () => {
  stopTape();
  clearStagedPlayback();
  sim.turnGridBackOn();
  renderSwitchboard();
  renderAll();
};

$("restore-shed-btn").onclick = () => {
  clearStagedPlayback();
  sim.restoreShedAppliances();
  handleSimUpdate({ isManual: true, animateOpts: { stepDuration: 460, holdMs: 280 } });
};

function renderSwitchboard() {
  const el = $("switch-list");
  const overrides = stagedState?.deviceOverrides || null;
  const pendingShedIds = stagedState?.pendingShedIds || null;
  const pendingSec = stagedState?.pendingShedSec || "2.8";

  const visualDevices = sim.devices.map((app) => {
    const ov = overrides ? overrides.get(app.id) : null;
    return {
      ...app,
      on: ov ? ov.on : app.on,
      shed: ov ? ov.shed : app.shed,
      surgeTicks: ov ? ov.surgeTicks : app.surgeTicks,
      isPendingShed: pendingShedIds ? pendingShedIds.has(app.id) : false,
    };
  });

  const activeCount = visualDevices.filter((d) => d.on).length;
  const anyShed = visualDevices.some((d) => d.shed);
  $("sim-app-count").textContent = `(${activeCount}/${sim.devices.length} on)`;
  $("restore-shed-btn").style.display = anyShed && !sim.isShutdown() && !stagedState ? "inline-block" : "none";

  if (sim.devices.length === 0) {
    el.innerHTML = '<div class="empty-box">No appliances configured. Click <b>Edit in Setup</b> to add appliances.</div>';
    return;
  }

  const disabled = sim.isShutdown();
  el.innerHTML = visualDevices
    .map((app) => {
      const surging = app.on && sim.surgeEnabled && app.surgeTicks > 0 && app.surgeKw > app.kw;
      const cls = app.isPendingShed
        ? "switch-row is-shedding-target"
        : app.shed
        ? "switch-row is-shed"
        : surging
        ? "switch-row is-surging"
        : app.on
        ? "switch-row is-on"
        : "switch-row";
      return `
        <div class="${cls}" data-id="${app.id}">
          <div class="switch-info">
            <div class="switch-name">
              <span>${escapeHtml(app.name)}</span>
              <span class="pri-pill pri-${app.priority}">${app.priority}</span>
            </div>
            <div class="switch-meta">${app.kw} kW running · ${app.surgeKw} kW surge</div>
            ${
              app.isPendingShed
                ? `<div class="shed-pending-badge" data-shed-countdown="${app.id}" data-shed-priority="${app.priority}">⚠ Turning off in ${pendingSec}s (${app.priority} priority)</div>
                   <div class="shed-pending-bar"><div class="shed-pending-bar-fill" data-shed-bar="${app.id}" style="width:100%"></div></div>`
                : app.shed
                ? '<div class="shed-badge">Switched off by automated load shedding</div>'
                : ""
            }
            ${surging && !app.isPendingShed ? `<div class="surge-badge">Startup surge active (${app.surgeKw} kW)</div>` : ""}
          </div>
          <label class="switch" title="Toggle ${escapeHtml(app.name)}">
            <input class="toggle" type="checkbox"${app.on ? " checked" : ""}${disabled ? " disabled" : ""}>
            <span></span>
          </label>
        </div>`;
    })
    .join("");
}

$("switch-list").addEventListener("change", (e) => {
  if (!e.target.classList.contains("toggle")) return;
  const row = e.target.closest(".switch-row");
  if (!row) return;
  clearStagedPlayback();
  sim.updateAppliance(row.dataset.id, { on: e.target.checked });
  handleSimUpdate({ isManual: true, animateOpts: { stepDuration: 460, holdMs: 300 } });
});

// Viz Panel Toggle (Live Timeline vs 24-Hour Forecast Report)
function switchViz(mode) {
  activeViz = mode;
  const isLive = mode === "live";
  $("viz-live-btn").classList.toggle("active", isLive);
  $("viz-report-btn").classList.toggle("active", !isLive);
  $("viz-live").classList.toggle("active", isLive);
  $("viz-report").classList.toggle("active", !isLive);
  $("live-legend").style.display = isLive ? "flex" : "none";
  $("report-actions").style.display = isLive ? "none" : "flex";

  requestAnimationFrame(() => {
    if (isLive) renderPowerChart($("power-chart"), sim);
    else renderReportSubView();
  });
}

$("viz-live-btn").onclick = () => switchViz("live");
$("viz-report-btn").onclick = () => switchViz("report");

function renderReportSubView() {
  const useHouseholdSchedule = $("est-profile-select").value === "schedule";
  const est = estimate24HourRecords(sim, { useHouseholdSchedule, startBatteryMode: "full" });
  latestEstimate = est;
  const s = est.summary;

  $("est-total-load").textContent = `${s.totalLoadKwh} kWh`;
  $("est-total-solar").textContent = `${s.totalSolarKwh} kWh`;
  $("est-peak-load").textContent = `${s.peakLoadKw} kW`;
  $("est-min-bat").textContent = `${s.minBatteryPct}%`;
  $("est-shed-count").textContent = `${s.shedCount}`;

  const autoBox = $("est-autonomy-box");
  autoBox.className = s.survived24h ? "ok" : "danger";
  $("est-autonomy").textContent = s.survived24h ? "24h Stable" : `Off ${s.shutdownTime}`;

  $("estimate-table-body").innerHTML = est.hourlyRecords
    .map(
      (r) => `
      <tr class="log-row-${r.severity}">
        <td>${r.hourLabel}</td>
        <td>${r.solarKw} kW</td>
        <td>${r.loadKw} kW</td>
        <td>${r.utilPct}%</td>
        <td>${r.batteryPct}%</td>
        <td><span class="state-chip ${r.severity}">${r.m1State} / ${r.m2State}</span></td>
        <td>${escapeHtml(r.note)}</td>
      </tr>`
    )
    .join("");
}

$("est-profile-select").addEventListener("change", renderReportSubView);

$("est-export-btn").onclick = () => {
  if (!latestEstimate) renderReportSubView();
  const header = ["Hour", "Solar_kW", "Avg_Load_kW", "Peak_Load_kW", "Max_Util_Pct", "End_Battery_Pct", "M1_State", "M2_State", "Notes"];
  const rows = latestEstimate.hourlyRecords.map((r) => [
    r.hourLabel,
    r.solarKw,
    r.loadKw,
    r.peakLoadKw,
    r.utilPct,
    r.batteryPct,
    r.m1State,
    r.m2State,
    `"${r.note.replaceAll('"', '""')}"`,
  ]);
  const csv = [header.join(","), ...rows.map((row) => row.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "solargrid-24h-forecast.csv";
  link.click();
  URL.revokeObjectURL(url);
  showNotif("Exported 24-hour forecast to CSV.", "ok");
};

// ==========================================================================
// TAB 3: AUTOMATA LAB (Live Demos, Input Tape Runner & Animated SVGs)
// ==========================================================================
async function runDemoScenario(kind) {
  stopTape();
  clearStagedPlayback();
  sim.running = false;
  sim.mode = "realtime";
  syncModeUI();
  main_machine.reset();
  battery_machine.reset();
  sim.surgeEnabled = false;
  sim.setInverterKw(2.0);
  sim.setBatteryCapacity(4.0);
  sim.battery = 4.0;
  sim.setSolarPeakKw(2.5);
  sim.devices = [];
  sim.nextId = 1;
  syncHardwareInputs();

  let trace = [];
  if (kind === "high") {
    sim.addAppliance("Electric Kettle", 1.5, "low", 1.5);
    sim.addAppliance("Lights", 0.2, "medium", 0.2);
    sim.devices[0].on = true;
    sim.devices[1].on = true;
    trace = sim.evaluate({ reason: "Demo: High Load (85%)" });
  } else if (kind === "shed-low") {
    sim.addAppliance("Refrigerator", 0.9, "high", 0.9);
    sim.addAppliance("Electric Kettle", 1.0, "low", 1.0);
    sim.devices[0].on = true;
    sim.devices[1].on = true;
    trace = sim.evaluate({ reason: "Demo: Shed Low-Priority" });
  } else if (kind === "shed-med") {
    sim.addAppliance("Medical Unit", 1.0, "high", 1.0);
    sim.addAppliance("Aircon", 0.9, "medium", 0.9);
    sim.devices[0].on = true;
    sim.devices[1].on = true;
    trace = sim.evaluate({ reason: "Demo: Shed Medium-Priority" });
  } else if (kind === "overload") {
    sim.addAppliance("Critical Server", 2.5, "high", 2.5);
    sim.devices[0].on = true;
    trace = sim.evaluate({ reason: "Demo: High-Priority Overload" });
  } else if (kind === "shutdown") {
    sim.battery = 0.1;
    sim.addAppliance("Critical Server", 2.5, "high", 2.5);
    sim.devices[0].on = true;
    const overloadTrace = sim.evaluate({ reason: "Demo: Overload before depletion" });
    sim.shutdown();
    trace = [...overloadTrace, ...sim.lastTransitionTrace];
  }

  sim.saveToStorage();
  renderSetupList();
  renderLogTable();
  if (isSheddingTrace(trace)) {
    utilSlider.setImmediate(0, { loadKw: 0, inverterKw: sim.inverterKw });
    renderAll({ skipAutomata: true, skipSlider: true });
    await playStagedSheddingTrace(trace, { isManual: true });
  } else {
    renderSwitchboard();
    renderAll({ skipAutomata: true });
    await animateTrace(trace, { stepDuration: 540, holdMs: 380 });
  }
}

document.querySelectorAll(".demo-btn").forEach((btn) => {
  btn.addEventListener("click", () => runDemoScenario(btn.dataset.demo));
});

function parseTapeInput() {
  return $("tape-input")
    .value.split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function renderTapeStrip() {
  tapeTokens = parseTapeInput();
  const strip = $("tape-strip");
  if (tapeTokens.length === 0) {
    strip.innerHTML = '<span class="muted small">Enter comma-separated values (e.g. 45, 84, 95, 115)</span>';
    return;
  }
  strip.innerHTML = tapeTokens
    .map((tok, i) => {
      const cls = i < tapeIndex ? "tape-cell done" : i === tapeIndex ? "tape-cell active" : "tape-cell";
      return `<span class="${cls}">${escapeHtml(tok)}</span>`;
    })
    .join("");
}

function stopTape() {
  tapeRunning = false;
  if (tapeTimer) {
    clearTimeout(tapeTimer);
    tapeTimer = null;
  }
  $("tape-play-btn").textContent = "▶ Play";
}

async function stepTapeOnce() {
  tapeTokens = parseTapeInput();
  if (tapeTokens.length === 0) return false;
  if (tapeIndex >= tapeTokens.length) tapeIndex = 0;

  const raw = tapeTokens[tapeIndex];
  const isDepleted = raw.toLowerCase() === "depleted";
  sim.running = false;
  $("play-pause-btn").textContent = "Resume";
  $("clock-dot").classList.add("paused");

  let stepObj;
  if (isDepleted) {
    const prevM2 = battery_machine.currentState;
    const m2Step = battery_machine.changeState("depleted");
    sim.addLog({
      inputW: "0",
      tuple: "depleted",
      m1: `${main_machine.currentState}`,
      m1Output: main_machine.getOutput(),
      mooreOutput: `λ(${m2Step.currentState}) = ${m2Step.output}`,
      m2: `${prevM2} → ${m2Step.currentState}`,
      detail: 'Tape input "depleted"',
      severity: "overloaded",
    });
    stepObj = {
      dfaResult: sim.lastDFA,
      tuple: "depleted",
      m1From: main_machine.currentState,
      m1To: main_machine.currentState,
      m1Output: main_machine.getOutput(),
      m2From: prevM2,
      m2To: m2Step.currentState,
      m2Output: m2Step.output,
      animateM2Always: true,
    };
  } else {
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) {
      showNotif(`Invalid tape input "${raw}". Use numbers or "depleted".`, "high");
      stopTape();
      return false;
    }
    if (tapeIndex === 0 && battery_machine.currentState === "H") {
      main_machine.reset();
      battery_machine.reset();
    }
    const dfaRes = evaluateDFAs(Math.round(num));
    sim.lastDFA = dfaRes;
    const m1Step = main_machine.changeState(dfaRes.tuple);
    const m2Step = battery_machine.changeState(dfaRes.tuple);
    const tapeMooreOut =
      m2Step.changed
        ? `λ(${m1Step.currentState}) = ${m1Step.output} · λ(${m2Step.currentState}) = ${m2Step.output}`
        : `λ(${m1Step.currentState}) = ${m1Step.output}`;
    sim.addLog({
      inputW: dfaRes.input,
      tuple: dfaRes.tuple,
      m1: `${m1Step.previousState} → ${m1Step.currentState}`,
      m1Output: m1Step.output,
      mooreOutput: tapeMooreOut,
      m2: `${m2Step.previousState} → ${m2Step.currentState}`,
      detail: `Tape input w="${dfaRes.input}"`,
      severity: STATE_META[m1Step.currentState]?.status || "normal",
    });
    stepObj = {
      dfaResult: dfaRes,
      tuple: dfaRes.tuple,
      m1From: m1Step.previousState,
      m1To: m1Step.currentState,
      m1Output: m1Step.output,
      m2From: m2Step.previousState,
      m2To: m2Step.currentState,
      m2Output: m2Step.output,
      animateM2Always: true,
    };
  }

  renderTapeStrip();
  renderLogTable();
  await animateTrace([stepObj], { stepDuration: 500, holdMs: 140 });
  tapeIndex++;
  renderTapeStrip();
  return tapeIndex < tapeTokens.length;
}

$("tape-input").addEventListener("input", () => {
  stopTape();
  tapeIndex = 0;
  renderTapeStrip();
});

$("tape-step-btn").onclick = () => {
  stopTape();
  stepTapeOnce();
};

$("tape-play-btn").onclick = () => {
  if (tapeRunning) {
    stopTape();
    return;
  }
  tapeTokens = parseTapeInput();
  if (tapeIndex >= tapeTokens.length) {
    tapeIndex = 0;
    main_machine.reset();
    battery_machine.reset();
  }
  tapeRunning = true;
  $("tape-play-btn").textContent = "■ Stop";

  const advance = async () => {
    if (!tapeRunning) return;
    const more = await stepTapeOnce();
    if (!tapeRunning) return;
    if (more) tapeTimer = setTimeout(advance, 240);
    else {
      stopTape();
      $("motion-status").textContent = "Tape complete · Click ▶ Play to replay";
    }
  };
  advance();
};

$("tape-reset-btn").onclick = () => {
  stopTape();
  clearStagedPlayback();
  tapeIndex = 0;
  main_machine.reset();
  battery_machine.reset();
  sim.lastDFA = evaluateDFAs(0);
  renderTapeStrip();
  renderAutomataLab();
  $("motion-status").textContent = "Reset to initial states (M₁: A, M₂: F)";
};

function renderLogTable() {
  $("log-count").textContent = `${sim.logs.length} event${sim.logs.length === 1 ? "" : "s"}`;
  if (sim.logs.length === 0) {
    $("transition-log").innerHTML =
      '<tr><td colspan="7" class="muted" style="text-align:center;padding:14px;">No transitions yet. Toggle appliances in Live Simulator or click a Demo above!</td></tr>';
    return;
  }
  $("transition-log").innerHTML = sim.logs
    .slice(0, 40)
    .map(
      (entry) => `
      <tr class="log-row-${entry.severity || "normal"}">
        <td>${entry.time}</td>
        <td>${entry.inputW}%</td>
        <td><code>${entry.tuple}</code></td>
        <td>${entry.m1}</td>
        <td>${entry.m2}</td>
        <td class="log-moore-out">${escapeHtml(entry.mooreOutput || entry.m1Output || "—")}</td>
        <td>${escapeHtml(entry.detail)}</td>
      </tr>`
    )
    .join("");
}

function renderAutomataLab() {
  if (player.playing) return;
  const tupleDisplay = sim.isShutdown() ? "depleted" : sim.lastDFA.tuple;
  setVisualStates({
    dfa: sim.lastDFA,
    tuple: tupleDisplay,
    m1State: main_machine.currentState,
    m1Output: main_machine.getOutput(),
    m2State: battery_machine.currentState,
    m2Output: battery_machine.getOutput(),
  });
  document.querySelectorAll("#svg-m1 .edge").forEach((edge) => {
    edge.classList.toggle(
      "active-edge",
      edge.dataset.from === main_machine.previousState && edge.dataset.to === main_machine.currentState
    );
  });
  document.querySelectorAll("#svg-m2 .edge").forEach((edge) => {
    edge.classList.toggle(
      "active-edge",
      edge.dataset.from === battery_machine.previousState && edge.dataset.to === battery_machine.currentState
    );
  });
  renderLogTable();
}

// ==========================================================================
// Playback Loop & Master Render
// ==========================================================================
let tickInterval = null;
function deviceVisualSnapshot() {
  return sim.devices.map((d) => `${d.id}:${d.on ? 1 : 0}:${d.shed ? 1 : 0}:${d.surgeTicks}`).join("|");
}

function restartLoop() {
  if (tickInterval) clearInterval(tickInterval);
  const ms = Math.max(160, Math.round(1000 / sim.speed));
  tickInterval = setInterval(() => {
    if (!sim.running || tapeRunning || player.playing) return;
    const before = deviceVisualSnapshot();
    sim.tick();
    const trace = sim.lastTransitionTrace || [];
    if (activeTab !== "setup" && isSheddingTrace(trace)) {
      sim.lastTransitionTrace = [];
      renderAll({ skipAutomata: true, skipSlider: true });
      playStagedSheddingTrace(trace, { isManual: false, speed: sim.speed });
      return;
    }
    if (deviceVisualSnapshot() !== before) {
      renderSwitchboard();
      renderSetupList();
    }
    renderAll();
    const stepMs = Math.min(360, Math.max(140, Math.round(ms * 0.45)));
    maybeAnimateLastTrace({ stepDuration: stepMs, holdMs: Math.round(stepMs * 0.4) });
  }, ms);
}

function formatElapsed(mins) {
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

function sunPhaseBadge(minsOfDay) {
  if (minsOfDay < 360) return "🌙 Night (0% Solar)";
  if (minsOfDay < 540) return "🌅 Morning Sun";
  if (minsOfDay < 900) return "☀️ Peak Solar";
  if (minsOfDay < 1080) return "🌇 Afternoon Sun";
  return "🌙 Night (0% Solar)";
}

function renderAll({ skipAutomata = false, skipSlider = false, immediateSlider = false } = {}) {
  const utilPct = sim.utilizationPercent();
  const loadKw = sim.totalLoadKw();
  const surgeKw = sim.activeSurgeKw();
  const solarKw = sim.currentSolarKw();
  const batPct = sim.batteryPercent();

  if (sim.mode === "24h") {
    const time = formatSimTime(sim.simMinutes);
    $("sim-clock").textContent = time.fullLabel;
    $("day-phase-pill").textContent = `${sunPhaseBadge(time.minsOfDay)} · ${time.label}`;
    $("day-progress-fill").style.width = `${(time.minsOfDay / 1440) * 100}%`;
    $("day-summary-inline").textContent =
      `Peak ${round2(sim.stats24h.peakLoadKw)} kW · Solar ${round2(sim.stats24h.solarGeneratedKwh)} kWh · Sheds ${sim.stats24h.shedCount}`;
  } else {
    $("sim-clock").textContent = `Elapsed ${formatElapsed(sim.simMinutes)}`;
  }

  $("play-pause-btn").textContent = sim.running ? "Pause" : "Resume";
  $("clock-dot").classList.toggle("paused", !sim.running || sim.isShutdown());
  $("global-bat-text").textContent = `${Math.round(batPct)}% Bat`;

  if (!skipSlider && !stagedState) {
    if (immediateSlider) {
      utilSlider.setImmediate(utilPct, {
        loadKw,
        inverterKw: sim.inverterKw,
        isInfinite: utilPct >= 999,
        isShutdown: sim.isShutdown(),
      });
    } else {
      utilSlider.animateTo(utilPct, {
        loadKw,
        inverterKw: sim.inverterKw,
        isInfinite: utilPct >= 999,
        isShutdown: sim.isShutdown(),
      });
    }
    updateSurgeBadge(surgeKw);
  }

  $("solar-gen").textContent = `${solarKw} kW`;

  $("battery-text").textContent = `${round2(Math.max(sim.battery, 0))} / ${round2(sim.batteryCapacity)} kWh (${Math.round(batPct)}%)`;

  const batFill = $("battery-fill");
  batFill.style.width = `${batPct}%`;
  batFill.style.background =
    batPct <= 20 || sim.isShutdown()
      ? "var(--over-bright)"
      : sim.lastBatteryDrawKw > 0
      ? "var(--crit-bright)"
      : "var(--ok-bright)";

  if (sim.isShutdown()) {
    $("cc-status").textContent = "Disconnected";
  } else if (sim.lastBatteryDrawKw > 0) {
    $("cc-status").textContent = `Supplying -${sim.lastBatteryDrawKw} kW`;
  } else if (batPct >= 100) {
    $("cc-status").textContent = "Float (Full)";
  } else if (sim.lastChargeKw > 0) {
    $("cc-status").textContent = `Charging +${sim.lastChargeKw} kW`;
  } else {
    $("cc-status").textContent = "Standby";
  }

  $("shutdown-banner").style.display = sim.isShutdown() ? "flex" : "none";
  $("ff-sunrise-btn").disabled = sim.isShutdown();
  document.querySelectorAll(".toggle").forEach((box) => {
    box.disabled = sim.isShutdown();
  });

  if (!skipAutomata) {
    renderAutomataLab();
  }

  if (activeTab === "simulator") {
    if (activeViz === "live") renderPowerChart($("power-chart"), sim);
    else renderReportSubView();
  }
}

// ---------- Boot ----------
syncHardwareInputs();
syncModeUI();
renderSetupList();
renderSwitchboard();
renderTapeStrip();
renderAll({ immediateSlider: true });
restartLoop();

window.addEventListener("resize", () => {
  if (activeTab === "simulator" && activeViz === "live") {
    renderPowerChart($("power-chart"), sim);
  }
});
