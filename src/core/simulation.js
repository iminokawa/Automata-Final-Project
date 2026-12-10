/**
 * Data & Simulation Engine for the Residential Solar + Battery Microgrid
 * Integrates:
 *  - Solar PV panel array generation (24-hour irradiance profile)
 *  - Charge controller max charge rate limiting
 *  - Inverter output capacity & battery bank storage
 *  - Appliance steady & startup surge wattages (kW) with priority-based load shedding
 *  - Centralized Moore Machines (M1 & M2) driven by 4-DFA categorization
 */

import { evaluateDFAs } from "../automata/categorizer.js";
import {
  main_machine,
  battery_machine,
  createMainMachine,
  createBatteryMachine,
} from "../automata/moore.js";

const STORAGE_KEY = "automata_microgrid_v2_state";
const TICK_MINUTES = 15; // Each simulation step = 15 simulated minutes (0.25 hr)
const TICK_HOURS = TICK_MINUTES / 60;
const MAX_HISTORY = 96; // Full 24 hours of 15-minute intervals
const MAX_LOGS = 60;

export const PRESET_APPLIANCES = [
  { name: "Lights", kw: 0.15, surgeKw: 0.2, priority: "medium" },
  { name: "Refrigerator", kw: 0.2, surgeKw: 0.9, priority: "high" },
  { name: "Aircon", kw: 1.0, surgeKw: 1.8, priority: "medium" },
  { name: "Television", kw: 0.15, surgeKw: 0.2, priority: "low" },
  { name: "Washing Machine", kw: 0.6, surgeKw: 1.4, priority: "low" },
  { name: "Desktop Computer", kw: 0.4, surgeKw: 0.55, priority: "medium" },
  { name: "Electric Kettle", kw: 1.5, surgeKw: 1.6, priority: "low" },
  { name: "Rice Cooker", kw: 0.7, surgeKw: 0.8, priority: "low" },
  { name: "Wi-Fi & Medical", kw: 0.15, surgeKw: 0.2, priority: "high" },
];

export const STATE_META = {
  A: { status: "normal", badge: "NORMAL (A)", colorVar: "ok-bright" },
  B: { status: "high", badge: "HIGH (B)", colorVar: "high-bright" },
  C: { status: "critical", badge: "SHED LOW (C)", colorVar: "crit-bright" },
  D: { status: "critical", badge: "SHED MED (D)", colorVar: "crit-bright" },
  E: { status: "overloaded", badge: "OVERLOAD (E)", colorVar: "over-bright" },
  H: { status: "off", badge: "SHUTDOWN (H)", colorVar: "over-bright" },
};

export function round2(num) {
  return Math.round(num * 100) / 100;
}

export function formatSimTime(totalMinutes) {
  const day = Math.floor(totalMinutes / 1440) + 1;
  const minsOfDay = ((totalMinutes % 1440) + 1440) % 1440;
  const hh = String(Math.floor(minsOfDay / 60)).padStart(2, "0");
  const mm = String(minsOfDay % 60).padStart(2, "0");
  return { day, hh, mm, minsOfDay, label: `${hh}:${mm}`, fullLabel: `Day ${day} · ${hh}:${mm}` };
}

/**
 * Smooth residential solar irradiance factor across a 24-hour cycle.
 * Sunrise at 06:00 (360m), solar noon peak at 12:00 (720m), sunset at 18:00 (1080m).
 */
export function solarIrradianceFactor(minsOfDay) {
  if (minsOfDay <= 360 || minsOfDay >= 1080) return 0;
  const progress = (minsOfDay - 360) / 720;
  return Math.sin(progress * Math.PI);
}

/**
 * Typical 24-hour residential appliance schedule used in 24-Hour Simulation mode.
 */
function scheduledStateForAppliance(name, hour) {
  switch (name) {
    case "Refrigerator":
    case "Wi-Fi & Medical":
      return true;
    case "Lights":
      return (hour >= 5 && hour < 6) || (hour >= 18 && hour < 23);
    case "Rice Cooker":
      return (hour >= 6 && hour < 7) || (hour >= 11 && hour < 12) || (hour >= 18 && hour < 19);
    case "Electric Kettle":
      return (hour >= 6 && hour < 7) || (hour >= 15 && hour < 16);
    case "Aircon":
      return (hour >= 12 && hour < 16) || (hour >= 20 && hour < 22);
    case "Television":
      return hour >= 18 && hour < 22;
    case "Washing Machine":
      return hour >= 9 && hour < 11;
    case "Desktop Computer":
      return (hour >= 8 && hour < 12) || (hour >= 13 && hour < 17) || (hour >= 19 && hour < 22);
    default:
      return null;
  }
}

export class MicrogridSimulation {
  constructor() {
    this.mode = "realtime"; // "realtime" | "24h"
    this.running = true;
    this.speed = 1;
    this.surgeEnabled = true;
    this.autoSchedule24h = true;

    // Hardware configuration
    this.inverterKw = 5.0;
    this.batteryCapacity = 10.0;
    this.solarPeakKw = 4.0;
    this.chargeControllerMaxKw = 3.4;

    // Runtime state
    this.battery = 10.0;
    this.simMinutes = 0; // Elapsed runtime on Real-Time Dashboard (00:00)
    this.nextId = 1;
    this.devices = [];

    // Telemetry & inspection state
    this.lastDFA = evaluateDFAs(0);
    this.lastSolarKw = 0;
    this.lastChargeKw = 0;
    this.lastBatteryDrawKw = 0;
    this.history = [];
    this.logs = [];
    this.stats24h = {
      peakLoadKw: 0,
      shedCount: 0,
      solarGeneratedKwh: 0,
      minBatteryPct: 100,
    };

    this.onNotify = null;
    this.deferTraceNotifications = false;
    this.lastTraceNotifications = [];

    this.loadFromStorage();
    this.evaluate({ reason: "Initial startup", silent: true });
    this.recordHistoryPoint();
  }

  notify(message, level = "high") {
    if (typeof this.onNotify === "function") {
      this.onNotify(message, level);
    }
  }

  saveToStorage() {
    try {
      const payload = {
        inverterKw: this.inverterKw,
        batteryCapacity: this.batteryCapacity,
        solarPeakKw: this.solarPeakKw,
        chargeControllerMaxKw: this.chargeControllerMaxKw,
        surgeEnabled: this.surgeEnabled,
        devices: this.devices.map(({ id, name, kw, surgeKw, priority, on }) => ({
          id,
          name,
          kw,
          surgeKw,
          priority,
          on,
        })),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage failures in private mode or Node test environments
    }
  }

  loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (typeof saved.inverterKw === "number") this.inverterKw = Math.max(0.5, Math.min(20, saved.inverterKw));
      if (typeof saved.batteryCapacity === "number") {
        this.batteryCapacity = Math.max(1, Math.min(50, saved.batteryCapacity));
        this.battery = this.batteryCapacity;
      }
      if (typeof saved.solarPeakKw === "number") this.solarPeakKw = Math.max(0, Math.min(15, saved.solarPeakKw));
      if (typeof saved.chargeControllerMaxKw === "number") {
        this.chargeControllerMaxKw = Math.max(0.5, Math.min(10, saved.chargeControllerMaxKw));
      }
      if (typeof saved.surgeEnabled === "boolean") this.surgeEnabled = saved.surgeEnabled;
      if (Array.isArray(saved.devices)) {
        this.devices = saved.devices.map((d) => ({
          id: this.nextId++,
          name: String(d.name),
          kw: Math.max(0.01, Number(d.kw) || 0.1),
          surgeKw: Math.max(Number(d.kw) || 0.1, Number(d.surgeKw) || Number(d.kw) || 0.1),
          priority: ["low", "medium", "high"].includes(d.priority) ? d.priority : "low",
          on: Boolean(d.on),
          shed: false,
          surgeTicks: 0,
        }));
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  // ---------- Hardware Setters ----------

  setInverterKw(val) {
    this.inverterKw = Math.max(0.5, Math.min(20, round2(Number(val) || 0.5)));
    this.saveToStorage();
    this.evaluate({ reason: `Inverter set to ${this.inverterKw} kW` });
  }

  setBatteryCapacity(val) {
    this.batteryCapacity = Math.max(1, Math.min(50, round2(Number(val) || 1)));
    this.battery = Math.min(this.battery, this.batteryCapacity);
    this.saveToStorage();
  }

  setSolarPeakKw(val) {
    this.solarPeakKw = Math.max(0, Math.min(15, round2(Number(val) || 0)));
    this.chargeControllerMaxKw = Math.max(1, round2(this.solarPeakKw * 0.85));
    this.saveToStorage();
  }

  setMode(newMode) {
    if (newMode !== "realtime" && newMode !== "24h") return;
    if (newMode === this.mode) return;
    this.mode = newMode;
    this.history = [];
    this.stats24h = {
      peakLoadKw: 0,
      shedCount: 0,
      solarGeneratedKwh: 0,
      minBatteryPct: this.batteryPercent(),
    };
    if (newMode === "24h") {
      this.simMinutes = 0; // Start 24-Hour Cycle cleanly at 00:00 (Midnight)
      if (this.autoSchedule24h) {
        this.applyScheduleForCurrentHour();
      }
    } else {
      this.simMinutes = 0; // Reset elapsed timer for Manual Mode
    }
    this.evaluate({ reason: `Switched to ${newMode === "24h" ? "24-Hour" : "Real-Time"} mode` });
    this.recordHistoryPoint();
  }

  // ---------- Appliance Management ----------

  addAppliance(name, kw, priority, surgeKw = null) {
    const cleanKw = Math.max(0.01, round2(Number(kw) || 0.1));
    const cleanSurge = surgeKw !== null && Number(surgeKw) >= cleanKw
      ? round2(Number(surgeKw))
      : cleanKw;

    this.devices.push({
      id: this.nextId++,
      name: name.trim(),
      kw: cleanKw,
      surgeKw: cleanSurge,
      priority: ["low", "medium", "high"].includes(priority) ? priority : "low",
      on: false,
      shed: false,
      surgeTicks: 0,
    });
    this.saveToStorage();
  }

  updateAppliance(id, patch) {
    const app = this.devices.find((d) => d.id === Number(id));
    if (!app) return;

    if (patch.kw !== undefined) {
      app.kw = Math.max(0.01, round2(Number(patch.kw) || 0.01));
      if (app.surgeKw < app.kw) app.surgeKw = app.kw;
    }
    if (patch.surgeKw !== undefined) {
      app.surgeKw = Math.max(app.kw, round2(Number(patch.surgeKw) || app.kw));
    }
    if (patch.priority !== undefined && ["low", "medium", "high"].includes(patch.priority)) {
      app.priority = patch.priority;
    }
    if (patch.on !== undefined) {
      const turningOn = Boolean(patch.on) && !app.on;
      app.on = Boolean(patch.on);
      app.shed = false;
      app.surgeTicks = turningOn && this.surgeEnabled && app.surgeKw > app.kw ? 1 : 0;
    }

    this.saveToStorage();
    this.evaluate({
      reason: patch.on !== undefined
        ? `${app.name} switched ${app.on ? "ON" : "OFF"}`
        : `Updated ${app.name}`,
    });
  }

  removeAppliance(id) {
    const removed = this.devices.find((d) => d.id === Number(id));
    this.devices = this.devices.filter((d) => d.id !== Number(id));
    this.saveToStorage();
    if (removed) {
      this.evaluate({ reason: `Removed ${removed.name}` });
    }
  }

  clearAppliances() {
    if (this.devices.length === 0) return;
    this.devices = [];
    this.saveToStorage();
    this.evaluate({ reason: "Cleared all appliances" });
  }

  restoreShedAppliances() {
    if (this.isShutdown()) return;
    let restored = 0;
    for (const d of this.devices) {
      if (d.shed) {
        d.shed = false;
        d.on = true;
        d.surgeTicks = this.surgeEnabled && d.surgeKw > d.kw ? 1 : 0;
        restored++;
      }
    }
    if (restored > 0) {
      this.evaluate({ reason: `Restored ${restored} shed appliance(s)` });
      this.saveToStorage();
    }
  }

  loadHouseholdPreset() {
    this.devices = [];
    this.nextId = 1;
    for (const preset of PRESET_APPLIANCES) {
      this.addAppliance(preset.name, preset.kw, preset.priority, preset.surgeKw);
    }
    for (const d of this.devices) {
      if (["Refrigerator", "Wi-Fi & Medical", "Lights", "Desktop Computer", "Television"].includes(d.name)) {
        d.on = true;
      }
    }
    this.saveToStorage();
    this.evaluate({ reason: "Loaded PH household preset" });
    this.notify("Loaded typical residential household appliances.", "ok");
  }

  resetAll() {
    main_machine.reset();
    battery_machine.reset();
    this.inverterKw = 5.0;
    this.batteryCapacity = 10.0;
    this.solarPeakKw = 4.0;
    this.chargeControllerMaxKw = 3.4;
    this.battery = this.batteryCapacity;
    this.simMinutes = 0;
    this.history = [];
    this.logs = [];
    this.stats24h = { peakLoadKw: 0, shedCount: 0, solarGeneratedKwh: 0, minBatteryPct: 100 };
    for (const d of this.devices) {
      d.on = false;
      d.shed = false;
      d.surgeTicks = 0;
    }
    this.saveToStorage();
    this.evaluate({ reason: "System reset", silent: true });
    this.recordHistoryPoint();
  }

  // ---------- Computed Metrics ----------

  isShutdown() {
    return battery_machine.currentState === "H";
  }

  deviceDrawKw(device) {
    if (!device.on) return 0;
    if (this.surgeEnabled && device.surgeTicks > 0) return device.surgeKw;
    return device.kw;
  }

  totalLoadKw() {
    return round2(this.devices.reduce((sum, app) => sum + this.deviceDrawKw(app), 0));
  }

  steadyLoadKw() {
    return round2(this.devices.filter((a) => a.on).reduce((sum, app) => sum + app.kw, 0));
  }

  activeSurgeKw() {
    return round2(Math.max(0, this.totalLoadKw() - this.steadyLoadKw()));
  }

  currentSolarKw() {
    if (this.mode === "24h") {
      const { minsOfDay } = formatSimTime(this.simMinutes);
      return round2(this.solarPeakKw * solarIrradianceFactor(minsOfDay));
    }
    return round2(this.solarPeakKw * 0.75);
  }

  utilizationPercent() {
    const load = this.totalLoadKw();
    if (this.inverterKw > 0) return Math.round((load / this.inverterKw) * 100);
    return load > 0 ? 999 : 0;
  }

  batteryPercent() {
    if (this.batteryCapacity <= 0) return 0;
    return Math.max(0, Math.min(100, (this.battery / this.batteryCapacity) * 100));
  }

  currentStateMeta() {
    if (this.isShutdown()) return STATE_META.H;
    return STATE_META[main_machine.currentState] || STATE_META.A;
  }

  // ---------- Core Automata Evaluation & Priority Shedding ----------

  addLog(entry) {
    const time = formatSimTime(this.simMinutes);
    this.logs.unshift({
      time: time.label,
      day: time.day,
      ...entry,
    });
    if (this.logs.length > MAX_LOGS) {
      this.logs.pop();
    }
  }

  snapshotDevices() {
    return this.devices.map((d) => ({
      id: d.id,
      on: d.on,
      shed: d.shed,
      surgeTicks: d.surgeTicks,
    }));
  }

  shedPriorityDetailed(priority) {
    const names = [];
    const items = [];
    while (this.utilizationPercent() >= 90) {
      const candidate = this.devices
        .filter((a) => a.on && a.priority === priority)
        .sort((a, b) => this.deviceDrawKw(b) - this.deviceDrawKw(a))[0];

      if (!candidate) break;

      const drawKw = this.deviceDrawKw(candidate);
      candidate.on = false;
      candidate.shed = true;
      candidate.surgeTicks = 0;
      names.push(`${candidate.name} (${candidate.kw} kW)`);
      items.push({
        id: candidate.id,
        name: candidate.name,
        kw: candidate.kw,
        drawKw,
        priority: candidate.priority,
      });
      this.stats24h.shedCount++;
    }
    return { names, items };
  }

  shedPriority(priority) {
    return this.shedPriorityDetailed(priority).names;
  }

  evaluate({ reason = "", silent = false } = {}) {
    if (this.isShutdown()) return [];

    const MAX_CASCADE_STEPS = 6;
    let steps = 0;
    const allShedLow = [];
    const allShedMed = [];
    const traceSteps = [];
    const deferredNotifications = [];

    while (steps < MAX_CASCADE_STEPS) {
      steps++;
      const preUtilPct = this.utilizationPercent();
      const preLoadKw = this.totalLoadKw();
      const preSurgeKw = this.activeSurgeKw();
      const preDevices = this.snapshotDevices();

      const dfaResult = evaluateDFAs(preUtilPct);
      this.lastDFA = dfaResult;

      const m1Step = main_machine.changeState(dfaResult.tuple);
      let shedNow = [];
      let shedItemsNow = [];

      if (m1Step.currentState === "C") {
        const resLow = this.shedPriorityDetailed("low");
        allShedLow.push(...resLow.names);
        shedNow = resLow.names;
        shedItemsNow = resLow.items;
      } else if (m1Step.currentState === "D") {
        const resLow = this.shedPriorityDetailed("low");
        const resMed = this.shedPriorityDetailed("medium");
        allShedLow.push(...resLow.names);
        allShedMed.push(...resMed.names);
        shedNow = [...resLow.names, ...resMed.names];
        shedItemsNow = [...resLow.items, ...resMed.items];
      }

      const postUtilPct = this.utilizationPercent();
      const postLoadKw = this.totalLoadKw();
      const postSurgeKw = this.activeSurgeKw();
      const postDevices = this.snapshotDevices();

      const stepRecord = {
        dfaResult,
        tuple: dfaResult.tuple,
        m1From: m1Step.previousState,
        m1To: m1Step.currentState,
        m1Output: m1Step.output,
        m2From: battery_machine.currentState,
        m2To: battery_machine.currentState,
        m2Output: battery_machine.getOutput(),
        shedNow,
        shedItems: shedItemsNow,
        preUtilPct,
        postUtilPct,
        preLoadKw,
        postLoadKw,
        preSurgeKw,
        postSurgeKw,
        preDevices,
        postDevices,
        notification: null,
      };
      traceSteps.push(stepRecord);

      if (m1Step.changed || shedNow.length > 0) {
        this.addLog({
          inputW: dfaResult.input,
          tuple: dfaResult.tuple,
          m1: `${m1Step.previousState} → ${m1Step.currentState}`,
          m1Output: m1Step.output,
          mooreOutput: `λ(${m1Step.currentState}) = ${m1Step.output}`,
          m2: `${battery_machine.currentState}`,
          detail: shedNow.length > 0
            ? `Shed: ${shedNow.join(", ")}`
            : reason || "State transition",
          severity: STATE_META[m1Step.currentState]?.status || "normal",
        });
      }

      if (m1Step.currentState === "B" && m1Step.changed && !silent) {
        const note = {
          message: `High load warning (${preUtilPct}% of inverter limit). Consider reducing usage.`,
          level: "high",
        };
        if (this.deferTraceNotifications) {
          stepRecord.notification = note;
          deferredNotifications.push(note);
        } else {
          this.notify(note.message, note.level);
        }
      }

      const postTuple = evaluateDFAs(postUtilPct).tuple;

      const needRecoveryStep = m1Step.previousState === "E" && m1Step.currentState === "D" && (postTuple === "arrr" || postTuple === "rarr");
      const needShedSettle = shedNow.length > 0 && postUtilPct < 90;
      const needEscalateToD = m1Step.currentState === "C" && (postTuple === "rrar" || postTuple === "rrra");
      const needEscalateToE = m1Step.currentState === "D" && postTuple === "rrra";

      if (needRecoveryStep || needShedSettle || needEscalateToD || needEscalateToE) {
        continue;
      }
      break;
    }

    const settledUtil = this.utilizationPercent();
    const settledDFA = evaluateDFAs(settledUtil);
    this.lastDFA = settledDFA;

    // In 24-Hour Cycle mode, if active load exceeds current Solar PV (e.g. nighttime),
    // the battery is actively discharging to supply the home -> M2 enters State G (Use Battery).
    const settledLoad = this.totalLoadKw();
    const solarDeficit = this.mode === "24h" && settledLoad > this.currentSolarKw();
    const m2Input = solarDeficit ? "rrra" : settledDFA.tuple;
    const m2Step = battery_machine.changeState(m2Input);

    if (traceSteps.length > 0) {
      const last = traceSteps[traceSteps.length - 1];
      last.m2From = m2Step.previousState;
      last.m2To = m2Step.currentState;
      last.m2Output = m2Step.output;
    }

    this.lastTransitionTrace = traceSteps;

    if (m2Step.changed) {
      this.addLog({
        inputW: settledDFA.input,
        tuple: m2Input,
        m1: `${main_machine.currentState}`,
        m1Output: main_machine.getOutput(),
        mooreOutput: `λ(${m2Step.currentState}) = ${m2Step.output}`,
        m2: `${m2Step.previousState} → ${m2Step.currentState}`,
        detail: solarDeficit
          ? "Solar < Load (Battery supplying)"
          : m2Step.currentState === "G"
          ? "Inverter overloaded (Battery backup)"
          : "Power balanced (Battery charging)",
        severity: m2Step.currentState === "G" ? "overloaded" : "normal",
      });
    }

    if (!silent) {
      let summaryNote = null;
      if (allShedLow.length > 0 || allShedMed.length > 0) {
        const count = allShedLow.length + allShedMed.length;
        summaryNote = {
          message: `Load shedding triggered: turned off ${count} appliance${count > 1 ? "s" : ""} (${[...allShedLow, ...allShedMed].slice(0, 2).join(", ")}${count > 2 ? "…" : ""}).`,
          level: "critical",
        };
      } else if (main_machine.currentState === "E" && main_machine.previousState !== "E") {
        summaryNote = {
          message: "System overloaded! Battery backup is supplying excess demand.",
          level: "overloaded",
        };
      }

      if (summaryNote) {
        if (this.deferTraceNotifications) {
          if (traceSteps.length > 0) {
            traceSteps[traceSteps.length - 1].finalNotification = summaryNote;
          }
          deferredNotifications.push(summaryNote);
        } else {
          this.notify(summaryNote.message, summaryNote.level);
        }
      }
    }

    this.lastTraceNotifications = deferredNotifications;
    return traceSteps;
  }

  applyScheduleForCurrentHour() {
    const { minsOfDay } = formatSimTime(this.simMinutes);
    const hour = Math.floor(minsOfDay / 60);
    for (const d of this.devices) {
      const target = scheduledStateForAppliance(d.name, hour);
      if (target === null) continue;
      if (target && !d.on && !d.shed) {
        d.on = true;
        d.surgeTicks = this.surgeEnabled && d.surgeKw > d.kw ? 1 : 0;
      } else if (!target && (d.on || d.shed)) {
        d.on = false;
        d.shed = false;
        d.surgeTicks = 0;
      }
    }
  }

  tick() {
    if (this.isShutdown()) return;

    this.simMinutes += TICK_MINUTES;

    if (this.mode === "24h" && this.autoSchedule24h && this.simMinutes % 60 === 0) {
      this.applyScheduleForCurrentHour();
    }

    this.evaluate({ reason: "Simulation tick" });

    const loadKw = this.totalLoadKw();
    const solarKw = this.currentSolarKw();
    this.lastSolarKw = solarKw;

    const excessOverInverter = Math.max(0, loadKw - this.inverterKw);
    let netBatteryDeltaKw = 0;

    if (excessOverInverter > 0) {
      netBatteryDeltaKw = -excessOverInverter;
      this.lastBatteryDrawKw = round2(excessOverInverter);
      this.lastChargeKw = 0;
    } else if (this.mode === "24h") {
      const solarBalance = solarKw - loadKw;
      if (solarBalance >= 0) {
        const chargeRate = Math.min(solarBalance, this.chargeControllerMaxKw);
        netBatteryDeltaKw = chargeRate;
        this.lastChargeKw = round2(chargeRate);
        this.lastBatteryDrawKw = 0;
      } else {
        const deficit = -solarBalance;
        netBatteryDeltaKw = -deficit;
        this.lastBatteryDrawKw = round2(deficit);
        this.lastChargeKw = 0;
      }
    } else {
      const spare = Math.max(0, this.inverterKw - loadKw);
      const chargeRate = Math.min(spare, this.chargeControllerMaxKw);
      netBatteryDeltaKw = chargeRate;
      this.lastChargeKw = round2(chargeRate);
      this.lastBatteryDrawKw = 0;
    }

    this.battery = this.battery + netBatteryDeltaKw * TICK_HOURS;

    if (this.battery <= 0) {
      this.battery = 0;
      this.shutdown();
    } else if (this.battery > this.batteryCapacity) {
      this.battery = this.batteryCapacity;
      this.lastChargeKw = 0;
    }

    this.stats24h.peakLoadKw = Math.max(this.stats24h.peakLoadKw, loadKw);
    this.stats24h.solarGeneratedKwh = round2(this.stats24h.solarGeneratedKwh + solarKw * TICK_HOURS);
    this.stats24h.minBatteryPct = Math.min(this.stats24h.minBatteryPct, Math.round(this.batteryPercent()));

    let surgeDecayed = false;
    for (const d of this.devices) {
      if (d.surgeTicks > 0) {
        d.surgeTicks--;
        if (d.surgeTicks === 0) surgeDecayed = true;
      }
    }
    if (surgeDecayed && !this.isShutdown()) {
      this.evaluate({ reason: "Startup surge settled", silent: true });
    }

    this.recordHistoryPoint();
  }

  /**
   * Skips the 24-Hour Day clock directly to the next Morning Sunrise/Daytime (07:00)
   * without simulating intermediate nighttime discharge ticks (prevents night battery-depletion loops).
   */
  fastForwardToSunrise() {
    if (this.isShutdown()) {
      return { skipped: false, reachedSunrise: false, stoppedByShutdown: true };
    }

    const SUNRISE_DAYTIME_MINS = 420; // 07:00 Morning Sun (active solar generation)
    const { minsOfDay } = formatSimTime(this.simMinutes);
    let deltaMins = SUNRISE_DAYTIME_MINS - minsOfDay;
    if (deltaMins <= 0) deltaMins += 1440;

    this.simMinutes += deltaMins;

    if (this.mode === "24h" && this.autoSchedule24h) {
      this.applyScheduleForCurrentHour();
    }

    const time = formatSimTime(this.simMinutes);
    this.evaluate({ reason: `Skipped to Sunrise (${time.label})` });

    const loadKw = this.totalLoadKw();
    const solarKw = this.currentSolarKw();
    this.lastSolarKw = solarKw;

    const excessOverInverter = Math.max(0, loadKw - this.inverterKw);
    if (excessOverInverter > 0) {
      this.lastBatteryDrawKw = round2(excessOverInverter);
      this.lastChargeKw = 0;
    } else if (this.mode === "24h") {
      const solarBalance = solarKw - loadKw;
      if (solarBalance >= 0) {
        this.lastChargeKw = this.battery >= this.batteryCapacity ? 0 : round2(Math.min(solarBalance, this.chargeControllerMaxKw));
        this.lastBatteryDrawKw = 0;
      } else {
        this.lastBatteryDrawKw = round2(-solarBalance);
        this.lastChargeKw = 0;
      }
    }

    this.recordHistoryPoint();

    return {
      skipped: true,
      reachedSunrise: true,
      stoppedByShutdown: false,
      deltaMins,
      solarKw,
      time,
    };
  }

  shutdown() {
    for (const device of this.devices) {
      if (device.on) {
        device.on = false;
        device.shed = true;
        device.surgeTicks = 0;
      }
    }
    this.battery = 0;
    this.lastBatteryDrawKw = 0;
    this.lastChargeKw = 0;
    const prevM2 = battery_machine.currentState;
    battery_machine.changeState("depleted");

    this.lastTransitionTrace = [
      {
        dfaResult: this.lastDFA,
        tuple: "depleted",
        m1From: main_machine.currentState,
        m1To: main_machine.currentState,
        m1Output: "Grid Halted",
        m2From: prevM2,
        m2To: "H",
        m2Output: "Shutdown Grid",
        animateM2Always: true,
        shedNow: [],
      },
    ];

    this.addLog({
      inputW: this.lastDFA.input,
      tuple: "depleted",
      m1: `${main_machine.currentState}`,
      m1Output: "Grid Halted",
      mooreOutput: "λ(H) = Shutdown Grid",
      m2: `${prevM2} → H`,
      detail: "Battery depleted! All appliances disconnected.",
      severity: "overloaded",
    });

    this.notify("Battery drained! System shut down to protect microgrid.", "overloaded");
  }

  turnGridBackOn() {
    main_machine.reset();
    battery_machine.reset();
    this.battery = round2(this.batteryCapacity * 0.15);
    for (const device of this.devices) {
      device.on = false;
      device.shed = false;
      device.surgeTicks = 0;
    }
    this.lastDFA = evaluateDFAs(0);
    this.addLog({
      inputW: "0",
      tuple: "arrr",
      m1: "A (Reset)",
      m1Output: main_machine.getOutput(),
      mooreOutput: `λ(A) = ${main_machine.getOutput()} · λ(F) = ${battery_machine.getOutput()}`,
      m2: "H → F (Grid Reset)",
      detail: "Grid restored manually with 15% reserve battery.",
      severity: "normal",
    });
    this.notify("Grid restored. Appliances remain off for safe restart.", "ok");
    this.recordHistoryPoint();
  }

  recordHistoryPoint() {
    const time = formatSimTime(this.simMinutes);
    this.history.push({
      label: time.label,
      loadKw: this.totalLoadKw(),
      inverterKw: this.inverterKw,
      solarKw: this.currentSolarKw(),
      batteryPct: Math.round(this.batteryPercent()),
      stateM1: this.isShutdown() ? "H" : main_machine.currentState,
    });
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    }
  }
}

const STATE_RANK = { A: 0, B: 1, C: 2, D: 3, E: 4, H: 5 };

/**
 * Pure, non-destructive 24-hour projection engine (00:00 -> 23:45 in 96 x 15-min intervals).
 * Uses isolated Moore machine instances (M1 & M2) so live simulation state is never mutated.
 */
export function estimate24HourRecords(
  sim,
  { useHouseholdSchedule = true, startBatteryMode = "full" } = {}
) {
  const m1 = createMainMachine();
  const m2 = createBatteryMachine();

  const inverterKw = sim.inverterKw;
  const batteryCapacity = sim.batteryCapacity;
  const solarPeakKw = sim.solarPeakKw;
  const chargeControllerMaxKw = sim.chargeControllerMaxKw;
  const surgeEnabled = sim.surgeEnabled;

  let battery = startBatteryMode === "current"
    ? Math.max(0, Math.min(batteryCapacity, sim.battery))
    : batteryCapacity;

  const devices = sim.devices.map((d) => ({
    ...d,
    shed: false,
    surgeTicks: 0,
  }));

  const deviceDraw = (d) => (!d.on ? 0 : surgeEnabled && d.surgeTicks > 0 ? d.surgeKw : d.kw);
  const totalLoad = () => round2(devices.reduce((s, d) => s + deviceDraw(d), 0));
  const utilPct = () => {
    const l = totalLoad();
    return inverterKw > 0 ? Math.round((l / inverterKw) * 100) : l > 0 ? 999 : 0;
  };
  const batPct = () =>
    batteryCapacity > 0 ? Math.max(0, Math.min(100, (battery / batteryCapacity) * 100)) : 0;

  const shedTier = (priority) => {
    const names = [];
    while (utilPct() >= 90) {
      const cand = devices
        .filter((a) => a.on && a.priority === priority)
        .sort((a, b) => deviceDraw(b) - deviceDraw(a))[0];
      if (!cand) break;
      cand.on = false;
      cand.shed = true;
      cand.surgeTicks = 0;
      names.push(cand.name);
    }
    return names;
  };

  let totalLoadKwh = 0;
  let totalSolarKwh = 0;
  let peakLoadKw = 0;
  let peakLoadTime = "00:00";
  let minBatteryPct = Math.round(batPct());
  let minBatteryTime = "00:00";
  let shedCount = 0;
  const shedDevices = new Set();
  let shutdownTime = null;

  const timeline = [];
  const hourlyBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    hourLabel: `${String(hour).padStart(2, "0")}:00`,
    solarSum: 0,
    loadMax: 0,
    loadSum: 0,
    utilMax: 0,
    batteryEndPct: Math.round(batPct()),
    worstM1: "A",
    worstM2: "F",
    shedList: [],
    shutdownHere: false,
  }));

  for (let step = 0; step < 96; step++) {
    const minsOfDay = step * TICK_MINUTES;
    const hour = Math.floor(minsOfDay / 60);
    const timeLabel = `${String(hour).padStart(2, "0")}:${String(minsOfDay % 60).padStart(2, "0")}`;
    const bucket = hourlyBuckets[hour];

    // Apply hourly schedule at top of each hour if enabled (only while grid is alive)
    if (m2.currentState !== "H" && useHouseholdSchedule && minsOfDay % 60 === 0) {
      for (const d of devices) {
        const target = scheduledStateForAppliance(d.name, hour);
        if (target === null) continue;
        if (target && !d.on) {
          d.on = true;
          d.shed = false;
          d.surgeTicks = surgeEnabled && d.surgeKw > d.kw ? 1 : 0;
        } else if (!target && (d.on || d.shed)) {
          d.on = false;
          d.shed = false;
          d.surgeTicks = 0;
        }
      }
    }

    const solarKw = round2(solarPeakKw * solarIrradianceFactor(minsOfDay));
    totalSolarKwh += solarKw * TICK_HOURS;
    bucket.solarSum += solarKw;

    if (m2.currentState !== "H") {
      // Evaluate DFA -> M1 cascade
      for (let c = 0; c < 6; c++) {
        const u = utilPct();
        const tuple = evaluateDFAs(u).tuple;
        const m1Step = m1.changeState(tuple);

        if (STATE_RANK[m1Step.currentState] > STATE_RANK[bucket.worstM1]) {
          bucket.worstM1 = m1Step.currentState;
        }

        let shedNow = [];
        if (m1Step.currentState === "C") {
          shedNow = shedTier("low");
        } else if (m1Step.currentState === "D") {
          shedNow = [...shedTier("low"), ...shedTier("medium")];
        }

        if (shedNow.length > 0) {
          shedCount += shedNow.length;
          for (const n of shedNow) {
            shedDevices.add(n);
            if (!bucket.shedList.includes(n)) bucket.shedList.push(n);
          }
        }

        const postU = utilPct();
        const postTuple = evaluateDFAs(postU).tuple;
        const needRecovery =
          m1Step.previousState === "E" &&
          m1Step.currentState === "D" &&
          (postTuple === "arrr" || postTuple === "rarr");
        const needSettle = shedNow.length > 0 && postU < 90;
        const needD = m1Step.currentState === "C" && (postTuple === "rrar" || postTuple === "rrra");
        const needE = m1Step.currentState === "D" && postTuple === "rrra";
        if (!(needRecovery || needSettle || needD || needE)) break;
      }

      const settledU = utilPct();
      const settledTuple = evaluateDFAs(settledU).tuple;
      const loadKw = totalLoad();
      const m2Input = loadKw > solarKw ? "rrra" : settledTuple;
      m2.changeState(m2Input);
      if (m2.currentState === "G" && bucket.worstM2 === "F") bucket.worstM2 = "G";

      totalLoadKwh += loadKw * TICK_HOURS;

      if (loadKw > peakLoadKw) {
        peakLoadKw = loadKw;
        peakLoadTime = timeLabel;
      }
      bucket.loadMax = Math.max(bucket.loadMax, loadKw);
      bucket.loadSum += loadKw;
      bucket.utilMax = Math.max(bucket.utilMax, settledU);

      // Battery physics
      const excessOverInverter = Math.max(0, loadKw - inverterKw);
      let deltaKw = 0;
      if (excessOverInverter > 0) {
        deltaKw = -excessOverInverter;
      } else {
        const solarBalance = solarKw - loadKw;
        deltaKw = solarBalance >= 0
          ? Math.min(solarBalance, chargeControllerMaxKw)
          : solarBalance;
      }

      battery += deltaKw * TICK_HOURS;
      if (battery <= 0) {
        battery = 0;
        for (const d of devices) {
          d.on = false;
          d.shed = true;
          d.surgeTicks = 0;
        }
        m2.changeState("depleted");
        shutdownTime = timeLabel;
        bucket.worstM1 = "H";
        bucket.worstM2 = "H";
        bucket.shutdownHere = true;
      } else if (battery > batteryCapacity) {
        battery = batteryCapacity;
      }

      // Decay startup surge
      for (const d of devices) {
        if (d.surgeTicks > 0) d.surgeTicks--;
      }
    } else {
      bucket.worstM1 = "H";
      bucket.worstM2 = "H";
    }

    const curBatPct = Math.round(batPct());
    if (curBatPct < minBatteryPct) {
      minBatteryPct = curBatPct;
      minBatteryTime = timeLabel;
    }
    bucket.batteryEndPct = curBatPct;

    timeline.push({
      label: timeLabel,
      loadKw: m2.currentState === "H" ? 0 : totalLoad(),
      inverterKw,
      solarKw,
      batteryPct: curBatPct,
    });
  }

  const hourlyRecords = hourlyBuckets.map((b) => {
    const avgSolar = round2(b.solarSum / 4);
    const avgLoad = round2(b.loadSum / 4);
    let note = "Normal operation";
    let severity = "normal";

    if (b.shutdownHere) {
      note = `Battery depleted — Grid Shutdown (${shutdownTime})`;
      severity = "overloaded";
    } else if (b.worstM2 === "H") {
      note = "Grid offline (awaiting manual reset)";
      severity = "overloaded";
    } else if (b.shedList.length > 0) {
      note = `Load shedding: ${b.shedList.join(", ")}`;
      severity = "critical";
    } else if (b.worstM1 === "E") {
      note = "Inverter overloaded — battery supplying excess";
      severity = "overloaded";
    } else if (b.worstM1 === "B") {
      note = "High utilization warning (80–89%)";
      severity = "high";
    } else if (avgSolar > avgLoad && avgSolar > 0.2) {
      note = b.batteryEndPct >= 100 ? "Solar surplus (battery full)" : "Solar charging battery";
    } else if (avgSolar === 0 && avgLoad > 0) {
      note = "Nighttime battery supply";
    }

    return {
      hourLabel: b.hourLabel,
      solarKw: avgSolar,
      loadKw: avgLoad,
      peakLoadKw: round2(b.loadMax),
      utilPct: b.utilMax,
      batteryPct: b.batteryEndPct,
      m1State: b.worstM1,
      m2State: b.worstM2,
      note,
      severity,
    };
  });

  return {
    summary: {
      totalLoadKwh: round2(totalLoadKwh),
      totalSolarKwh: round2(totalSolarKwh),
      netEnergyKwh: round2(totalSolarKwh - totalLoadKwh),
      peakLoadKw: round2(peakLoadKw),
      peakLoadTime,
      minBatteryPct,
      minBatteryTime,
      shedCount,
      shedDevices: [...shedDevices],
      shutdownTime,
      survived24h: shutdownTime === null,
    },
    hourlyRecords,
    timeline,
  };
}
