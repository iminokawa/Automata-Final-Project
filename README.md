# SolarGrid EMS · Residential Microgrid Moore Machine Simulator

An interactive 1-tier client-side web application simulating a residential solar and battery microgrid microcontroller with automated, priority-based load shedding driven by **4 Regular Expression DFAs ($R_1$–$R_4$)** and **2 Moore Machines ($M_1$ & $M_2$)**.

## Workflow (Matches Proposal Architecture)

1. **1. Setup (Builder Phase):** Choose a Small/Standard/Large home preset or adjust Inverter (`kW`), Battery (`kWh`), and Solar PV (`kWp`) sliders with plain-English guidance, and configure household appliances with running kW, startup surge kW, and shedding priority (`Low`, `Medium`, `High`).
2. **2. Live Simulator (Simulation Dashboard):** Clean ON/OFF appliance switchboard, real-time Utilization & Battery meters, **Manual Test** vs. **24-Hour Day** mode, live `M₁`/`M₂` state stepper strip, Live Timeline graph, and a toggleable **24-Hour Forecast Report** with CSV export.
3. **3. Automata Lab:** Full formal visualization of the 4-DFA Categorization Layer ($R_1$–$R_4$ → tuple $s(w)$), animated SVG Moore machine diagrams ($M_1$: `A–E`, $M_2$: `F–H`) with traveling state tokens, one-click Live Demos, an interactive **Input Tape** runner, and the formal Transition Log.

## Project Structure

```text
Automata-Final-Project/
├── index.html                  # Clean 3-tab application shell
├── styles/
│   ├── theme.css               # Light Mode design tokens, shell, header, buttons & tables
│   ├── setup.css               # Tab 1: Setup (Builder Phase) sliders & appliance editor
│   ├── simulator.css           # Tab 2: Live Simulator switchboard, telemetry & 24h report
│   └── automata.css            # Tab 3: Automata Lab (DFAs, animated SVGs, demos & tape)
├── src/
│   ├── automata/
│   │   ├── categorizer.js      # Logic Layer 1: DFAs R1–R4 (0–79, 80–89, 90–99, 100+) & s(w)
│   │   └── moore.js            # Logic Layer 2: Moore Machines M1 (A–E) & M2 (F–H)
│   ├── core/
│   │   └── simulation.js       # Data & Physics Layer: Solar curve, charge controller, shedding & 24h forecast
│   └── ui/
│       ├── app.js              # Streamlined 3-tab UI controller
│       ├── animator.js         # Animated SVG traveling token & step-by-step transition player
│       └── chart.js            # HTML5 Canvas power/solar/battery timeline renderer
└── tests/
    └── automata.test.mjs       # Automated verification suite (13 tests)
```

## Running Locally & Testing

```bash
python -m http.server 8080
# Open http://localhost:8080

node tests/automata.test.mjs
```
