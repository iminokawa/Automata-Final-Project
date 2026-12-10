/**
 * Logic Layer 1: Regular Expression DFAs (R1 - R4) and Categorization Logic
 * Matches Tables 1-5 and Categorization Logic from Final Manuscript 1.
 *
 * R1 (0-79):   (ε + 1 + 2 + 3 + 4 + 5 + 6 + 7)(0 + ... + 9)
 * R2 (80-89):  (8)(0 + ... + 9)
 * R3 (90-99):  (9)(0 + ... + 9)
 * R4 (100+):   (1 + ... + 9)(0 + ... + 9)(0 + ... + 9)(0 + ... + 9)*
 */

const DIGITS = new Set(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);

class DFA {
  constructor(name, label, states, alphabet, transitionTable, initialState, acceptStates) {
    this.name = name;
    this.label = label;
    this.states = states;
    this.alphabet = alphabet;
    this.transitionTable = transitionTable;
    this.initialState = initialState;
    this.acceptStates = new Set(acceptStates);
  }

  /**
   * Traces an input string through the DFA and returns full execution detail.
   */
  trace(input) {
    const str = String(input);
    let currentState = this.initialState;
    const path = [currentState];

    if (str.length === 0) {
      const accepted = this.acceptStates.has(currentState);
      return {
        name: this.name,
        label: this.label,
        input: str,
        accepted,
        resultChar: accepted ? "a" : "r",
        finalState: currentState,
        path,
      };
    }

    for (const symbol of str) {
      if (!this.alphabet.has(symbol)) {
        return {
          name: this.name,
          label: this.label,
          input: str,
          accepted: false,
          resultChar: "r",
          finalState: null,
          path,
        };
      }

      currentState = this.transitionTable[currentState]?.[symbol];
      if (currentState === undefined) {
        return {
          name: this.name,
          label: this.label,
          input: str,
          accepted: false,
          resultChar: "r",
          finalState: null,
          path,
        };
      }
      path.push(currentState);
    }

    const accepted = this.acceptStates.has(currentState);
    return {
      name: this.name,
      label: this.label,
      input: str,
      accepted,
      resultChar: accepted ? "a" : "r",
      finalState: currentState,
      path,
    };
  }

  validate(input) {
    return this.trace(input).accepted;
  }
}

const regular_machine_1 = new DFA(
  "R1",
  "0–79% (Normal)",
  ["q0", "q1", "q2", "q3"],
  DIGITS,
  {
    q0: { 0: "q2", 1: "q1", 2: "q1", 3: "q1", 4: "q1", 5: "q1", 6: "q1", 7: "q1", 8: "q2", 9: "q2" },
    q1: { 0: "q2", 1: "q2", 2: "q2", 3: "q2", 4: "q2", 5: "q2", 6: "q2", 7: "q2", 8: "q2", 9: "q2" },
    q2: { 0: "q3", 1: "q3", 2: "q3", 3: "q3", 4: "q3", 5: "q3", 6: "q3", 7: "q3", 8: "q3", 9: "q3" },
    q3: { 0: "q3", 1: "q3", 2: "q3", 3: "q3", 4: "q3", 5: "q3", 6: "q3", 7: "q3", 8: "q3", 9: "q3" },
  },
  "q0",
  ["q1", "q2"]
);

const regular_machine_2 = new DFA(
  "R2",
  "80–89% (High)",
  ["q4", "q5", "q6", "q7"],
  DIGITS,
  {
    q4: { 0: "q7", 1: "q7", 2: "q7", 3: "q7", 4: "q7", 5: "q7", 6: "q7", 7: "q7", 8: "q5", 9: "q7" },
    q5: { 0: "q6", 1: "q6", 2: "q6", 3: "q6", 4: "q6", 5: "q6", 6: "q6", 7: "q6", 8: "q6", 9: "q6" },
    q6: { 0: "q7", 1: "q7", 2: "q7", 3: "q7", 4: "q7", 5: "q7", 6: "q7", 7: "q7", 8: "q7", 9: "q7" },
    q7: { 0: "q7", 1: "q7", 2: "q7", 3: "q7", 4: "q7", 5: "q7", 6: "q7", 7: "q7", 8: "q7", 9: "q7" },
  },
  "q4",
  ["q6"]
);

const regular_machine_3 = new DFA(
  "R3",
  "90–99% (Critical)",
  ["q8", "q9", "q10", "q11"],
  DIGITS,
  {
    q8: { 0: "q11", 1: "q11", 2: "q11", 3: "q11", 4: "q11", 5: "q11", 6: "q11", 7: "q11", 8: "q11", 9: "q9" },
    q9: { 0: "q10", 1: "q10", 2: "q10", 3: "q10", 4: "q10", 5: "q10", 6: "q10", 7: "q10", 8: "q10", 9: "q10" },
    q10: { 0: "q11", 1: "q11", 2: "q11", 3: "q11", 4: "q11", 5: "q11", 6: "q11", 7: "q11", 8: "q11", 9: "q11" },
    q11: { 0: "q11", 1: "q11", 2: "q11", 3: "q11", 4: "q11", 5: "q11", 6: "q11", 7: "q11", 8: "q11", 9: "q11" },
  },
  "q8",
  ["q10"]
);

const regular_machine_4 = new DFA(
  "R4",
  "100%+ (Overload)",
  ["q12", "q13", "q14", "q15", "q16"],
  DIGITS,
  {
    q12: { 0: "q16", 1: "q13", 2: "q13", 3: "q13", 4: "q13", 5: "q13", 6: "q13", 7: "q13", 8: "q13", 9: "q13" },
    q13: { 0: "q14", 1: "q14", 2: "q14", 3: "q14", 4: "q14", 5: "q14", 6: "q14", 7: "q14", 8: "q14", 9: "q14" },
    q14: { 0: "q15", 1: "q15", 2: "q15", 3: "q15", 4: "q15", 5: "q15", 6: "q15", 7: "q15", 8: "q15", 9: "q15" },
    q15: { 0: "q15", 1: "q15", 2: "q15", 3: "q15", 4: "q15", 5: "q15", 6: "q15", 7: "q15", 8: "q15", 9: "q15" },
    q16: { 0: "q16", 1: "q16", 2: "q16", 3: "q16", 4: "q16", 5: "q16", 6: "q16", 7: "q16", 8: "q16", 9: "q16" },
  },
  "q12",
  ["q15"]
);

const DFA_MACHINES = [
  regular_machine_1,
  regular_machine_2,
  regular_machine_3,
  regular_machine_4,
];

/**
 * Evaluates a non-negative integer utilization string w across R1..R4
 * and produces the concatenated evaluation tuple s(w) = e1 e2 e3 e4.
 */
function evaluateDFAs(util) {
  let inputStr;
  if (typeof util === "number") {
    const sanitized = Number.isFinite(util) ? Math.max(0, Math.round(util)) : 0;
    inputStr = String(sanitized);
  } else {
    inputStr = String(util).trim();
  }

  const traces = DFA_MACHINES.map((machine) => machine.trace(inputStr));
  const tuple = traces.map((t) => t.resultChar).join("");

  return {
    input: inputStr,
    tuple,
    traces,
    valid: tuple.includes("a"),
  };
}

function categorizeUtilization(util) {
  const result = evaluateDFAs(util);
  if (!result.valid) {
    throw new Error(`Invalid utilization input "${util}" (produced "${result.tuple}")`);
  }
  return result.tuple;
}

const catergorizationLogic = categorizeUtilization;

export {
  DFA,
  DFA_MACHINES,
  regular_machine_1,
  regular_machine_2,
  regular_machine_3,
  regular_machine_4,
  evaluateDFAs,
  categorizeUtilization,
  catergorizationLogic,
};
