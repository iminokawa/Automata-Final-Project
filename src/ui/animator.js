/**
 * SVG State Machine Motion Animator (src/ui/animator.js)
 * Animates glowing state tokens physically traveling along SVG transition edges
 * for both Main Machine (M1: A–E) and Battery Machine (M2: F–H), with arrival ripples
 * and step-by-step cascade playback so multi-hop transitions (e.g. A → C → D → E)
 * are clearly visible to the user.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function round2(num) {
  return Math.round(num * 100) / 100;
}

/**
 * Smooth, requestAnimationFrame-driven dynamic slider animator for the
 * Utilization Bar, Thumb indicator, Hero % readout, and Active Load counter.
 */
export class UtilSliderAnimator {
  constructor({ wrapEl, fillEl, thumbEl, percentEl, loadEl, shedMarkEl }) {
    this.wrapEl = wrapEl;
    this.fillEl = fillEl;
    this.thumbEl = thumbEl;
    this.percentEl = percentEl;
    this.loadEl = loadEl;
    this.shedMarkEl = shedMarkEl;

    this.currentPct = 0;
    this.targetPct = 0;
    this.currentLoadKw = 0;
    this.targetLoadKw = 0;
    this.inverterKw = 5;
    this.isInfinite = false;
    this.isShutdown = false;

    this.rafId = null;
    this.animId = 0;
    this.activeResolve = null;
  }

  zoneForPct(pct, isShutdown) {
    if (isShutdown) return "off";
    if (pct >= 100) return "overloaded";
    if (pct >= 90) return "critical";
    if (pct >= 80) return "high";
    return "normal";
  }

  paint(pct, loadKw, { inverterKw = this.inverterKw, isInfinite = this.isInfinite, isShutdown = this.isShutdown } = {}) {
    const safePct = Math.max(0, Number.isFinite(pct) ? pct : 0);
    const clampedPct = Math.min(safePct, 120);
    const trackRatio = (clampedPct / 120) * 100;
    const zone = this.zoneForPct(isInfinite ? 120 : safePct, isShutdown);

    if (this.fillEl) {
      this.fillEl.style.width = `${trackRatio}%`;
    }
    if (this.thumbEl) {
      this.thumbEl.style.left = `${trackRatio}%`;
    }
    if (this.wrapEl) {
      this.wrapEl.dataset.zone = zone;
    }
    if (this.shedMarkEl) {
      this.shedMarkEl.classList.toggle("is-triggered", !isShutdown && (isInfinite || safePct >= 90));
    }
    if (this.percentEl) {
      this.percentEl.textContent = isInfinite ? "∞%" : `${Math.round(safePct)}%`;
    }
    if (this.loadEl && typeof loadKw === "number" && Number.isFinite(loadKw)) {
      this.loadEl.textContent = `${round2(Math.max(0, loadKw))} / ${round2(inverterKw)} kW`;
    }
  }

  cancel() {
    this.animId++;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.wrapEl) {
      this.wrapEl.classList.remove("is-moving");
    }
    if (this.activeResolve) {
      const done = this.activeResolve;
      this.activeResolve = null;
      done(false);
    }
  }

  setImmediate(pct, { loadKw = 0, inverterKw = 5, isInfinite = false, isShutdown = false } = {}) {
    this.cancel();
    const numericPct = isInfinite ? 120 : Math.max(0, Number(pct) || 0);
    this.currentPct = numericPct;
    this.targetPct = numericPct;
    this.currentLoadKw = Number(loadKw) || 0;
    this.targetLoadKw = this.currentLoadKw;
    this.inverterKw = inverterKw;
    this.isInfinite = isInfinite;
    this.isShutdown = isShutdown;
    this.paint(numericPct, this.currentLoadKw, { inverterKw, isInfinite, isShutdown });
  }

  animateTo(
    targetPct,
    {
      loadKw = this.currentLoadKw,
      inverterKw = this.inverterKw,
      isInfinite = false,
      isShutdown = false,
      durationMs = null,
      easing = "out",
    } = {}
  ) {
    const destPct = isInfinite ? 120 : Math.max(0, Number(targetPct) || 0);
    const destLoad = Math.max(0, Number(loadKw) || 0);

    // If already heading to the exact same state, keep existing motion uninterrupted
    if (
      this.rafId !== null &&
      Math.abs(destPct - this.targetPct) < 0.05 &&
      Math.abs(destLoad - this.targetLoadKw) < 0.005 &&
      inverterKw === this.inverterKw &&
      isInfinite === this.isInfinite &&
      isShutdown === this.isShutdown
    ) {
      return Promise.resolve(true);
    }

    const deltaPct = Math.abs(destPct - this.currentPct);
    const deltaLoad = Math.abs(destLoad - this.currentLoadKw);

    if (deltaPct < 0.05 && deltaLoad < 0.005 && inverterKw === this.inverterKw && isShutdown === this.isShutdown && isInfinite === this.isInfinite) {
      this.setImmediate(destPct, { loadKw: destLoad, inverterKw, isInfinite, isShutdown });
      return Promise.resolve(true);
    }

    this.cancel();

    const startPct = this.currentPct;
    const startLoad = this.currentLoadKw;
    this.targetPct = destPct;
    this.targetLoadKw = destLoad;
    this.inverterKw = inverterKw;
    this.isInfinite = isInfinite;
    this.isShutdown = isShutdown;

    // Auto-scale duration smoothly based on travel distance when not explicitly supplied
    const computedMs =
      durationMs !== null
        ? Math.max(120, durationMs)
        : Math.round(Math.min(820, Math.max(360, 320 + deltaPct * 6.5)));

    const easeFn = easing === "inout" ? easeInOutCubic : easeOutCubic;
    const myId = ++this.animId;
    const startTime = performance.now();

    if (this.wrapEl) {
      this.wrapEl.classList.add("is-moving");
    }

    return new Promise((resolve) => {
      this.activeResolve = resolve;

      const frame = (now) => {
        if (myId !== this.animId) return;
        const rawT = Math.min(1, (now - startTime) / computedMs);
        const eased = easeFn(rawT);

        this.currentPct = startPct + (destPct - startPct) * eased;
        this.currentLoadKw = startLoad + (destLoad - startLoad) * eased;

        this.paint(this.currentPct, this.currentLoadKw, {
          inverterKw,
          isInfinite: isInfinite && rawT >= 1,
          isShutdown,
        });

        if (rawT < 1) {
          this.rafId = requestAnimationFrame(frame);
        } else {
          this.currentPct = destPct;
          this.currentLoadKw = destLoad;
          this.rafId = null;
          if (this.wrapEl) {
            this.wrapEl.classList.remove("is-moving");
          }
          this.activeResolve = null;
          resolve(true);
        }
      };

      this.rafId = requestAnimationFrame(frame);
    });
  }
}

function getOrCreateToken(svg) {
  let token = svg.querySelector(".fsm-token");
  if (!token) {
    token = document.createElementNS(SVG_NS, "circle");
    token.setAttribute("class", "fsm-token");
    token.setAttribute("r", "6");
    token.style.display = "none";
    svg.appendChild(token);
  }
  return token;
}

function triggerNodeRipple(svg, stateId) {
  const node = svg.querySelector(`.fsm-node[data-state="${stateId}"]`);
  if (!node) return;
  const old = node.querySelector(".node-ripple");
  if (old) old.remove();

  const ripple = document.createElementNS(SVG_NS, "circle");
  ripple.setAttribute("class", "node-ripple");
  ripple.setAttribute("r", "24");
  node.insertBefore(ripple, node.firstChild);

  setTimeout(() => ripple.remove(), 650);
}

/**
 * Animates a traveling glowing dot along the SVG path from `fromState` to `toState`.
 */
export function animateEdgeTravel(svg, fromState, toState, durationMs = 460) {
  return new Promise((resolve) => {
    if (!svg || !fromState || !toState) {
      resolve();
      return;
    }

    // Highlight active edge
    svg.querySelectorAll(".edge").forEach((e) => e.classList.remove("active-edge"));
    const edge = svg.querySelector(`.edge[data-from="${fromState}"][data-to="${toState}"]`);
    if (!edge) {
      triggerNodeRipple(svg, toState);
      resolve();
      return;
    }

    edge.classList.add("active-edge");
    const token = getOrCreateToken(svg);

    let totalLength = 0;
    try {
      totalLength = edge.getTotalLength();
    } catch {
      triggerNodeRipple(svg, toState);
      resolve();
      return;
    }

    if (!totalLength) {
      triggerNodeRipple(svg, toState);
      resolve();
      return;
    }

    token.style.display = "block";
    const startTime = performance.now();

    function frame(now) {
      const elapsed = now - startTime;
      const rawT = Math.min(1, elapsed / durationMs);
      const t = easeInOutCubic(rawT);
      const pt = edge.getPointAtLength(t * totalLength);
      token.setAttribute("cx", String(pt.x));
      token.setAttribute("cy", String(pt.y));

      if (rawT < 1) {
        requestAnimationFrame(frame);
      } else {
        token.style.display = "none";
        triggerNodeRipple(svg, toState);
        resolve();
      }
    }

    requestAnimationFrame(frame);
  });
}

/**
 * Plays a sequence of transition steps one-by-one with visual edge travel,
 * invoking `onStepDisplay(step)` at each hop so badges, DFAs, and nodes update visibly.
 */
export class TransitionPlayer {
  constructor() {
    this.runId = 0;
    this.playing = false;
    this.activeCancelCb = null;
  }

  cancel() {
    this.runId++;
    this.playing = false;
    if (typeof this.activeCancelCb === "function") {
      const cb = this.activeCancelCb;
      this.activeCancelCb = null;
      cb();
    }
  }

  async playSteps(
    steps,
    {
      svgM1,
      svgM2,
      onStepStart,
      onStepLand,
      onDone,
      onCancel,
      stepDuration = 500,
      holdMs = 260,
    }
  ) {
    if (!steps || steps.length === 0) return;

    this.cancel();
    const myId = ++this.runId;
    this.playing = true;
    this.activeCancelCb = typeof onCancel === "function" ? onCancel : null;

    const isCancelled = () => myId !== this.runId;

    const wait = (ms) =>
      new Promise((resolve) => {
        if (isCancelled() || ms <= 0) {
          resolve(!isCancelled());
          return;
        }
        const start = performance.now();
        const check = (now) => {
          if (isCancelled()) {
            resolve(false);
            return;
          }
          if (now - start >= ms) {
            resolve(true);
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });

    const runCountdown = (durationMs, onTick) =>
      new Promise((resolve) => {
        if (isCancelled() || durationMs <= 0) {
          resolve(!isCancelled());
          return;
        }
        const start = performance.now();
        const frame = (now) => {
          if (isCancelled()) {
            resolve(false);
            return;
          }
          const elapsed = now - start;
          const progress = Math.min(1, elapsed / durationMs);
          const remainingMs = Math.max(0, durationMs - elapsed);
          if (typeof onTick === "function") {
            onTick(remainingMs, progress);
          }
          if (progress < 1) {
            requestAnimationFrame(frame);
          } else {
            resolve(true);
          }
        };
        requestAnimationFrame(frame);
      });

    const helpers = { isCancelled, wait, runCountdown };

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (isCancelled()) return;

      const animations = [];
      if (typeof onStepStart === "function") {
        const res = onStepStart(step, helpers, i, steps.length);
        if (res && typeof res.then === "function") {
          animations.push(res);
        }
      }

      if (step.m1From && step.m1To) {
        animations.push(animateEdgeTravel(svgM1, step.m1From, step.m1To, stepDuration));
      }
      if (step.m2From && step.m2To && (step.m2From !== step.m2To || step.animateM2Always)) {
        animations.push(animateEdgeTravel(svgM2, step.m2From, step.m2To, stepDuration));
      }

      await Promise.all(animations);
      if (isCancelled()) return;

      if (typeof onStepLand === "function") {
        await onStepLand(step, helpers, i, steps.length);
      }
      if (isCancelled()) return;

      if (steps.length > 1 && holdMs > 0 && i < steps.length - 1) {
        await wait(holdMs);
        if (isCancelled()) return;
      }
    }

    if (isCancelled()) return;
    this.playing = false;
    this.activeCancelCb = null;
    if (typeof onDone === "function") {
      onDone();
    }
  }
}
