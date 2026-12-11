/**
 * Automated verification suite for Version 2 DFAs (R1-R4), Moore Machines (M1 & M2),
 * and MicrogridSimulation load-shedding / battery-depletion behavior.
 * Run with: node tests/automata.test.mjs
 */

import assert from "node:assert/strict";
import {
  regular_machine_1,
  regular_machine_2,
  regular_machine_3,
  regular_machine_4,
  evaluateDFAs,
  categorizeUtilization,
} from "../src/automata/categorizer.js";
import { main_machine, battery_machine } from "../src/automata/moore.js";
import { MicrogridSimulation, estimate24HourRecords } from "../src/core/simulation.js";

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log("Running Automata & Microgrid v2 Verification Suite...\n");

test("DFAs R1-R4 classify all integers 0..500 accurately with zero overlap", () => {
  for (let n = 0; n <= 500; n++) {
    const s = String(n);
    const expected =
      n <= 79 ? "arrr" :
      n <= 89 ? "rarr" :
      n <= 99 ? "rrar" : "rrra";

    const actual = categorizeUtilization(n);
    assert.equal(actual, expected, `Expected ${expected} for ${n}, got ${actual}`);

    const acceptCount = [
      regular_machine_1.validate(s),
      regular_machine_2.validate(s),
      regular_machine_3.validate(s),
      regular_machine_4.validate(s),
    ].filter(Boolean).length;
    assert.equal(acceptCount, 1, `Input "${s}" must be accepted by exactly 1 DFA`);
  }
});

test("DFAs reject leading zeros, empty strings, and non-digit strings", () => {
  for (const invalid of ["", "00", "05", "080", "0100", "-5", "abc", "85.5"]) {
    const res = evaluateDFAs(invalid);
    assert.equal(res.valid, false, `Expected "${invalid}" to be rejected, got ${res.tuple}`);
    assert.equal(res.tuple, "rrrr");
  }
});

test("Main Moore Machine (M1) matches Final Document Table 5 exactly", () => {
  const expectedTable = {
    A: { arrr: "A", rarr: "B", rrar: "C", rrra: "C" },
    B: { arrr: "A", rarr: "B", rrar: "C", rrra: "C" },
    C: { arrr: "A", rarr: "B", rrar: "D", rrra: "D" },
    D: { arrr: "A", rarr: "B", rrar: "D", rrra: "E" },
    E: { arrr: "D", rarr: "D", rrar: "D", rrra: "E" },
  };

  for (const [state, transitions] of Object.entries(expectedTable)) {
    for (const [symbol, expectedNext] of Object.entries(transitions)) {
      main_machine.currentState = state;
      const step = main_machine.changeState(symbol);
      assert.equal(
        step.currentState,
        expectedNext,
        `M1 δ(${state}, ${symbol}) expected ${expectedNext}, got ${step.currentState}`
      );
    }
  }
  main_machine.reset();
});

test("Battery Moore Machine (M2) matches Final Document Table 8 + halt in H", () => {
  const expectedTable = {
    F: { arrr: "F", rarr: "F", rrar: "F", rrra: "G", depleted: "H" },
    G: { arrr: "F", rarr: "F", rrar: "F", rrra: "G", depleted: "H" },
    H: { arrr: "H", rarr: "H", rrar: "H", rrra: "H", depleted: "H" },
  };

  for (const [state, transitions] of Object.entries(expectedTable)) {
    for (const [symbol, expectedNext] of Object.entries(transitions)) {
      battery_machine.currentState = state;
      const step = battery_machine.changeState(symbol);
      assert.equal(
        step.currentState,
        expectedNext,
        `M2 δ(${state}, ${symbol}) expected ${expectedNext}, got ${step.currentState}`
      );
    }
  }
  battery_machine.reset();
});

test("Graduated load shedding turns off Low before Medium and never sheds High", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.surgeEnabled = false;
  sim.setInverterKw(5.0);
  sim.setBatteryCapacity(10.0);
  sim.devices = [];

  sim.addAppliance("Medical", 3.5, "high", 3.5);
  sim.addAppliance("Aircon", 1.2, "medium", 1.2);
  sim.addAppliance("Kettle", 1.5, "low", 1.5);

  // Turn on High (3.5 kW = 70%) -> Normal A
  sim.updateAppliance(sim.devices[0].id, { on: true });
  assert.equal(main_machine.currentState, "A");

  // Turn on Kettle (5.0 kW = 100%) -> Enters C, sheds Low (Kettle), settles back to A!
  sim.updateAppliance(sim.devices[2].id, { on: true });
  assert.equal(sim.devices[2].on, false, "Low-priority Kettle should be shed");
  assert.equal(sim.devices[2].shed, true);
  assert.equal(sim.devices[0].on, true, "High-priority Medical must remain ON");
  assert.equal(main_machine.currentState, "A", "Should settle back to Normal (A) after shedding");
  assert.equal(battery_machine.currentState, "F", "Battery should not discharge unnecessarily");

  // Turn on Aircon (3.5 + 1.2 = 4.7 kW = 94%) -> Enters C (no low left) -> D -> sheds Medium (Aircon) -> settles back to A
  sim.updateAppliance(sim.devices[1].id, { on: true });
  assert.equal(sim.devices[1].on, false, "Medium-priority Aircon should be shed in State D");
  assert.equal(sim.devices[0].on, true, "High-priority Medical must still remain ON");
  assert.equal(main_machine.currentState, "A");
});

test("Overload with only High-priority appliances enters E/G and shuts down to H when battery depletes", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.surgeEnabled = false;
  sim.setInverterKw(5.0);
  sim.setBatteryCapacity(1.0); // Small 1 kWh battery
  sim.battery = 0.5;
  sim.devices = [];

  sim.addAppliance("Critical Server", 7.0, "high", 7.0); // 140% load -> 2 kW excess
  sim.updateAppliance(sim.devices[0].id, { on: true });

  assert.equal(main_machine.currentState, "E", "High-only overload must enter State E");
  assert.equal(battery_machine.currentState, "G", "Battery machine must enter State G (Use Battery)");

  // Tick 1: 2 kW * 0.25 hr = 0.5 kWh drained -> battery hits 0 -> Shutdown H
  sim.tick();
  assert.equal(battery_machine.currentState, "H", "Battery machine must enter State H on depletion");
  assert.equal(sim.devices[0].on, false, "All appliances must switch off on grid shutdown");

  // Turn grid back on
  sim.turnGridBackOn();
  assert.equal(main_machine.currentState, "A");
  assert.equal(battery_machine.currentState, "F");
});

test("24-hour mode runs solar curve and updates 24h summary metrics cleanly", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.loadHouseholdPreset();
  sim.setMode("24h");
  for (let i = 0; i < 96; i++) {
    sim.tick();
  }
  assert.ok(sim.stats24h.solarGeneratedKwh > 0, "24h mode should harvest solar energy during daytime");
  assert.equal(sim.history.length, 96, "History should store 96 15-minute intervals for 24h");
});

test("Switching modes never re-adds removed appliances", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.loadHouseholdPreset();
  sim.clearAppliances();
  assert.equal(sim.devices.length, 0);
  sim.setMode("24h");
  assert.equal(sim.devices.length, 0, "Switching to 24h must keep appliance list empty");
  sim.setMode("realtime");
  assert.equal(sim.devices.length, 0, "Switching back to realtime must keep appliance list empty");
});

test("estimate24HourRecords produces 24 hourly records & 96 timeline points without mutating live machines", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.loadHouseholdPreset();
  const beforeM1 = main_machine.currentState;
  const beforeM2 = battery_machine.currentState;
  const beforeBattery = sim.battery;

  const est = estimate24HourRecords(sim, { useHouseholdSchedule: true, startBatteryMode: "full" });
  assert.equal(est.hourlyRecords.length, 24);
  assert.equal(est.timeline.length, 96);
  assert.ok(est.summary.totalSolarKwh > 0);
  assert.ok(est.summary.totalLoadKwh > 0);
  assert.equal(main_machine.currentState, beforeM1, "Dry-run estimate must not mutate live M1");
  assert.equal(battery_machine.currentState, beforeM2, "Dry-run estimate must not mutate live M2");
  assert.equal(sim.battery, beforeBattery, "Dry-run estimate must not mutate live battery");
});

test("24-Hour Cycle activates Battery State G (Use Battery) at night and returns to F (Charging) with solar surplus", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.loadHouseholdPreset();
  sim.setMode("24h"); // Starts at 00:00 (0 kW solar, Refrigerator + Wi-Fi ON = 0.35 kW)
  assert.equal(battery_machine.currentState, "G", "Nighttime battery discharge must activate State G (Use Battery)");

  // Advance to 10:00 (40 ticks = 10 hours) where solar > load
  for (let i = 0; i < 40; i++) {
    sim.tick();
  }
  assert.equal(battery_machine.currentState, "F", "Daytime solar surplus must return M2 to State F (Charging)");
});

test("Shedding transition trace preserves pre-shed and post-shed snapshots for staged UI playback", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.surgeEnabled = false;
  sim.setInverterKw(5.0);
  sim.devices = [];

  sim.addAppliance("Medical", 3.5, "high", 3.5);
  sim.addAppliance("Kettle", 1.5, "low", 1.5);

  sim.updateAppliance(sim.devices[0].id, { on: true });
  sim.updateAppliance(sim.devices[1].id, { on: true });

  const trace = sim.lastTransitionTrace;
  assert.equal(trace.length, 2, "Expected A->C shed step followed by C->A settle step");
  assert.equal(trace[0].m1From, "A");
  assert.equal(trace[0].m1To, "C");
  assert.equal(trace[0].preUtilPct, 100, "Pre-shed utilization should record 100% before shedding");
  assert.equal(trace[0].postUtilPct, 70, "Post-shed utilization should drop to 70%");
  assert.equal(trace[0].shedItems.length, 1);
  assert.equal(trace[0].shedItems[0].name, "Kettle");
  assert.equal(trace[0].preDevices[1].on, true, "Pre-shed device snapshot must keep Kettle ON");
  assert.equal(trace[0].postDevices[1].on, false, "Post-shed device snapshot must show Kettle OFF");
  assert.equal(trace[1].m1From, "C");
  assert.equal(trace[1].m1To, "A");
});

test("fastForwardToSunrise skips directly to 07:00 daytime without draining battery", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.loadHouseholdPreset();
  sim.setMode("24h"); // Day 1 · 00:00 (Night, M2 = G)
  sim.battery = 1.5; // Low 15% reserve battery that would otherwise deplete overnight

  assert.equal(battery_machine.currentState, "G");

  const first = sim.fastForwardToSunrise();
  assert.equal(first.reachedSunrise, true);
  assert.equal(first.time.label, "07:00");
  assert.equal(first.time.day, 1);
  assert.equal(sim.battery, 1.5, "Skipping to sunrise must not drain battery overnight");
  assert.ok(sim.currentSolarKw() > 0, "Daytime sunrise must have active solar generation");
  assert.equal(battery_machine.currentState, "F", "Daytime solar surplus should restore M2 to Charging (F)");

  // Calling again at 07:00 skips directly to Day 2 · 07:00 without draining battery
  const second = sim.fastForwardToSunrise();
  assert.equal(second.reachedSunrise, true);
  assert.equal(second.time.label, "07:00");
  assert.equal(second.time.day, 2);
  assert.equal(sim.battery, 1.5);
});

test("estimate24HourRecords keeps shed appliances off for the remainder of their scheduled window", () => {
  main_machine.reset();
  battery_machine.reset();
  const sim = new MicrogridSimulation();
  sim.surgeEnabled = false;
  sim.setInverterKw(1.0); // Tight limit so Television (low, 0.8 kW) sheds at 18:00 alongside Refrigerator (high, 0.3 kW)
  sim.setBatteryCapacity(20.0);
  sim.battery = 20.0;
  sim.devices = [];

  sim.addAppliance("Refrigerator", 0.3, "high", 0.3);
  sim.addAppliance("Television", 0.8, "low", 0.8); // Scheduled ON 18:00-22:00 (4 consecutive hours)

  const est = estimate24HourRecords(sim, { useHouseholdSchedule: true, startBatteryMode: "full" });
  assert.equal(
    est.summary.shedCount,
    1,
    "Television should be shed once at 18:00 and not repeatedly re-enabled at 19:00, 20:00, and 21:00"
  );
});

console.log(`\nAll ${passed} tests passed!`);
