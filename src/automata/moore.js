/**
 * Logic Layer 2: Centralized Moore Machines (M1 & M2)
 * Matches Tables 5-10 from Final Document.
 *
 * M = (Q, Σ, Δ, δ, λ, s)
 */

import { categorizeUtilization } from "./categorizer.js";

const VALID_TUPLES = new Set(["arrr", "rarr", "rrar", "rrra"]);

class MOORE {
  constructor(name, states, initialState, alphabet, outputs, transitionTable) {
    this.name = name;
    this.states = states;
    this.initialState = initialState;
    this.currentState = initialState;
    this.previousState = initialState;
    this.lastInput = null;
    this.alphabet = alphabet;
    this.outputs = outputs;
    this.transitionTable = transitionTable;
  }

  /**
   * Returns λ(q), the Moore machine output associated with the current state.
   */
  getOutput(state = this.currentState) {
    return this.outputs[state] ?? "";
  }

  /**
   * Transitions the Moore machine given either an alphabet symbol directly
   * ('arrr', 'rarr', 'rrar', 'rrra', 'depleted') or a numeric utilization value.
   */
  changeState(input) {
    let symbol;
    if (typeof input === "string" && (VALID_TUPLES.has(input) || input === "depleted")) {
      symbol = input;
    } else {
      symbol = categorizeUtilization(input);
    }

    if (!this.alphabet.has(symbol)) {
      throw new Error(`Input symbol "${symbol}" is not in alphabet of ${this.name}`);
    }

    const nextState = this.transitionTable[this.currentState]?.[symbol];
    if (nextState === undefined) {
      throw new Error(`Undefined transition δ(${this.currentState}, ${symbol}) in ${this.name}`);
    }

    this.previousState = this.currentState;
    this.currentState = nextState;
    this.lastInput = symbol;

    return {
      machine: this.name,
      input: symbol,
      previousState: this.previousState,
      currentState: this.currentState,
      output: this.getOutput(),
      changed: this.previousState !== this.currentState,
    };
  }

  reset() {
    this.previousState = this.initialState;
    this.currentState = this.initialState;
    this.lastInput = null;
  }
}

function createMainMachine() {
  return new MOORE(
    "Main Microcontroller (M1)",
    ["A", "B", "C", "D", "E"],
    "A",
    new Set(["arrr", "rarr", "rrar", "rrra"]),
    {
      A: "All Appliances are Running",
      B: "Sends Alert",
      C: "Turn off low-priority appliances",
      D: "Turn off medium-priority appliances",
      E: "Utilize Battery",
    },
    {
      A: { arrr: "A", rarr: "B", rrar: "C", rrra: "C" },
      B: { arrr: "A", rarr: "B", rrar: "C", rrra: "C" },
      C: { arrr: "A", rarr: "B", rrar: "D", rrra: "D" },
      D: { arrr: "A", rarr: "B", rrar: "D", rrra: "E" },
      E: { arrr: "D", rarr: "D", rrar: "D", rrra: "E" },
    }
  );
}

function createBatteryMachine() {
  return new MOORE(
    "Battery Status Machine (M2)",
    ["F", "G", "H"],
    "F",
    new Set(["arrr", "rarr", "rrar", "rrra", "depleted"]),
    {
      F: "Charging",
      G: "Use Battery",
      H: "Shutdown Grid",
    },
    {
      F: { arrr: "F", rarr: "F", rrar: "F", rrra: "G", depleted: "H" },
      G: { arrr: "F", rarr: "F", rrar: "F", rrra: "G", depleted: "H" },
      H: { arrr: "H", rarr: "H", rrar: "H", rrra: "H", depleted: "H" },
    }
  );
}

/**
 * Main Machine (M1): Solar Battery Microcontroller
 * Exact transition table from Final Document Table 5 & outputs from Table 6.
 */
const main_machine = createMainMachine();

/**
 * Battery Status Machine (M2)
 * Matches Final Document Tables 8-10.
 * State H (Shutdown Grid) remains halted until explicit grid reset via reset().
 */
const battery_machine = createBatteryMachine();

export { MOORE, createMainMachine, createBatteryMachine, main_machine, battery_machine };
