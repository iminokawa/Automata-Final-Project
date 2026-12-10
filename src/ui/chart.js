/**
 * Live & 24-Hour Forecast Telemetry Chart (HTML5 Canvas — Light Mode Palette)
 * Plots Load (kW), Inverter Limit (kW), Solar PV Generation (kW), and Battery SoC (%).
 */

import { round2 } from "../core/simulation.js";

export function renderPowerChart(canvas, source) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

  // Skip drawing when hidden in an inactive tab
  if (!width || !height) return;

  const targetH = Math.max(150, height);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(targetH * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(targetH * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, targetH);

  const padL = 40;
  const padR = 40;
  const padT = 16;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = targetH - padT - padB;

  const data = source.history || source.timeline || [];
  const inverterKw = source.inverterKw ?? 5;
  const solarPeakKw = source.solarPeakKw ?? 4;

  const maxKw = Math.max(
    inverterKw * 1.25,
    solarPeakKw * 1.1,
    ...data.map((p) => Math.max(p.loadKw, p.solarKw)),
    2
  );

  // Subtle horizontal grid lines
  ctx.strokeStyle = "rgba(15, 23, 42, 0.08)";
  ctx.lineWidth = 1;
  ctx.font = "10.5px system-ui, sans-serif";
  ctx.fillStyle = "#526275";

  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();

    const kwVal = round2(maxKw * (1 - i / 4));
    ctx.textAlign = "right";
    ctx.fillText(`${kwVal}`, padL - 6, y + 3);

    const pctVal = Math.round(100 * (1 - i / 4));
    ctx.textAlign = "left";
    ctx.fillText(`${pctVal}%`, padL + plotW + 6, y + 3);
  }

  if (data.length < 2) {
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "center";
    ctx.fillText("Collecting timeline data…", padL + plotW / 2, padT + plotH / 2);
    ctx.restore();
    return;
  }

  const xAt = (i) => padL + (plotW * i) / Math.max(1, data.length - 1);
  const yKw = (kw) => padT + plotH - (Math.min(kw, maxKw) / maxKw) * plotH;
  const yPct = (pct) => padT + plotH - (Math.min(100, Math.max(0, pct)) / 100) * plotH;

  // Solar PV warm translucent fill
  ctx.beginPath();
  ctx.moveTo(xAt(0), padT + plotH);
  data.forEach((p, i) => ctx.lineTo(xAt(i), yKw(p.solarKw)));
  ctx.lineTo(xAt(data.length - 1), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = "rgba(217, 119, 6, 0.13)";
  ctx.fill();

  // Solar PV curve
  ctx.beginPath();
  data.forEach((p, i) => (i === 0 ? ctx.moveTo(xAt(i), yKw(p.solarKw)) : ctx.lineTo(xAt(i), yKw(p.solarKw))));
  ctx.strokeStyle = "#d97706";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Inverter Limit dashed line
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  data.forEach((p, i) => (i === 0 ? ctx.moveTo(xAt(i), yKw(p.inverterKw)) : ctx.lineTo(xAt(i), yKw(p.inverterKw))));
  ctx.strokeStyle = "rgba(220, 38, 38, 0.72)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();

  // Battery SoC % line
  ctx.beginPath();
  data.forEach((p, i) => (i === 0 ? ctx.moveTo(xAt(i), yPct(p.batteryPct)) : ctx.lineTo(xAt(i), yPct(p.batteryPct))));
  ctx.strokeStyle = "#16a34a";
  ctx.lineWidth = 1.9;
  ctx.stroke();

  // Load kW line
  ctx.beginPath();
  data.forEach((p, i) => (i === 0 ? ctx.moveTo(xAt(i), yKw(p.loadKw)) : ctx.lineTo(xAt(i), yKw(p.loadKw))));
  ctx.strokeStyle = "#0284c7";
  ctx.lineWidth = 2.3;
  ctx.stroke();

  // X-axis time labels
  ctx.fillStyle = "#526275";
  ctx.textAlign = "center";
  const labelSteps = Math.min(6, data.length - 1);
  for (let s = 0; s <= labelSteps; s++) {
    const idx = Math.round((s * (data.length - 1)) / labelSteps);
    ctx.fillText(data[idx].label, xAt(idx), targetH - 6);
  }

  // Optional interactive time cursor for 24-Hour Simulation scrubber
  const cursorIdx = source.cursorIndex;
  if (typeof cursorIdx === "number" && cursorIdx >= 0 && cursorIdx < data.length) {
    const pt = data[cursorIdx];
    const cx = xAt(cursorIdx);

    ctx.save();
    ctx.strokeStyle = "#0f766e";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // Highlight dots on Solar, Load, and Battery curves
    const dots = [
      { y: yKw(pt.solarKw), color: "#d97706" },
      { y: yKw(pt.loadKw), color: "#0284c7" },
      { y: yPct(pt.batteryPct), color: "#16a34a" },
    ];
    for (const d of dots) {
      ctx.beginPath();
      ctx.arc(cx, d.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = d.color;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();
}
