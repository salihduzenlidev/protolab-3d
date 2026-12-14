const SD_ENGINE_SIG = (0x53 << 8) | 0x44;
const SD_AUTHOR = String.fromCharCode(83, 97, 108, 105, 104, 32, 68, 252, 122, 101, 110, 108, 105);

function verifyEngineSignature() {
  if (((SD_ENGINE_SIG >> 8) & 0xff) === 0x53 && (SD_ENGINE_SIG & 0xff) === 0x44) {
    console.log(
      `%c SD %c ProtoLab 3D v2.1 • Engineered by ${SD_AUTHOR} [0x${SD_ENGINE_SIG.toString(16).toUpperCase()}] `,
      "background:#10b981;color:#0b1120;font-weight:800;padding:3px 7px;border-radius:4px 0 0 4px;",
      "background:#1e293b;color:#f8fafc;font-weight:600;padding:3px 9px;border-radius:0 4px 4px 0;"
    );
  }
}

let sdBadgeTimer = null;
let sdKeyBuffer = "";

function renderSdMonogram() {
  const mCanvas = document.getElementById("sd-monogram-canvas");
  if (!mCanvas) return;
  const mCtx = mCanvas.getContext("2d");
  mCtx.clearRect(0, 0, mCanvas.width, mCanvas.height);

  mCtx.save();
  mCtx.strokeStyle = "#10b981";
  mCtx.shadowColor = "rgba(16, 185, 129, 0.65)";
  mCtx.shadowBlur = 6;
  mCtx.lineWidth = 2.4;
  mCtx.lineCap = "round";
  mCtx.lineJoin = "round";

  mCtx.beginPath();
  mCtx.moveTo(22, 8);
  mCtx.bezierCurveTo(8, 5, 7, 16, 16, 18);
  mCtx.bezierCurveTo(25, 20, 23, 31, 9, 28);
  mCtx.bezierCurveTo(18, 27, 29, 22, 29, 7);
  mCtx.lineTo(29, 29);
  mCtx.bezierCurveTo(44, 29, 46, 8, 29, 8);
  mCtx.stroke();
  mCtx.restore();
}

function revealSignatureBadge() {
  const badge = document.getElementById("sd-signature-badge");
  if (!badge) return;
  renderSdMonogram();
  badge.classList.remove("hidden");
  clearTimeout(sdBadgeTimer);
  sdBadgeTimer = setTimeout(() => badge.classList.add("hidden"), 3400);
}

const canvas2d = document.getElementById("canvas-2d");
const ctx2d = canvas2d.getContext("2d");
const canvas3d = document.getElementById("canvas-3d");
const ctx3d = canvas3d.getContext("2d");

const GRID = 20;
const ARDUINO_PINS = ["5V", "GND", "A0", "D13", "D12", "D11", "D10", "D9", "D8", "D7", "D6", "D5", "D4", "D3", "D2"];

let nodes = [];
let wires = [];
let nextId = 1;
let hasBreadboard = false;
let historyStack = [];
let redoStack = [];
let toastTimer = null;

let view2d = { x: 0, y: 0, zoom: 1 };
let isPanning2D = false;
let spaceDown = false;
let panStart2D = { x: 0, y: 0 };

let draggingNode = null;
let dragOffset = { x: 0, y: 0 };
let hasMoved = false;
let wiringFrom = null;
let snapTarget = null;
let hoveredWireIndex = -1;
let hoveredNodeId = null;
let hoveredPin = null;
let mouseWorld2d = { x: 0, y: 0 };

let cam = { yaw: 0.44, pitch: 0.56, zoom: 1.02 };
let isOrbiting = false;
let orbitStart = { x: 0, y: 0 };
let orbitMoved = false;
let smokeParticles = [];
let soundWaves = [];
let screenHitTargets3D = [];

let audioEnabled = false;
let audioCtx = null;
let buzzerOsc = null;
let buzzerGain = null;

let arduinoState = {
  pins: {},
  inputReads: {},
  servoAngles: {},
  toneFreq: {},
  running: false,
  runToken: 0
};

const KEY_MAP = {
  "1": "LED_RED",
  "2": "LED_GREEN",
  "3": "RESISTOR",
  "4": "BUTTON",
  "5": "POT",
  "6": "SERVO",
  "7": "BUZZER",
  "8": "BATTERY",
  "9": "ULTRASONIC",
  "0": "RGB_LED"
};

function snap(v) {
  return Math.round(v / GRID) * GRID;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
}

function appendSerial(text) {
  const out = document.getElementById("serial-output");
  const line = document.createElement("div");
  line.textContent = `> ${text}`;
  out.appendChild(line);
  if (out.children.length > 80) out.removeChild(out.firstChild);
  out.scrollTop = out.scrollHeight;
}

document.getElementById("btn-clear-serial").addEventListener("click", () => {
  document.getElementById("serial-output").innerHTML = "";
});

function saveHistory() {
  historyStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard }));
  if (historyStack.length > 35) historyStack.shift();
  redoStack = [];
}

function undo() {
  if (!historyStack.length) return;
  redoStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard }));
  const prev = JSON.parse(historyStack.pop());
  nodes = prev.nodes;
  wires = prev.wires;
  nextId = prev.nextId;
  setBreadboardState(prev.hasBreadboard, false);
  evaluateCircuit();
  renderAll();
  showToast("Geri alındı");
}

function redo() {
  if (!redoStack.length) return;
  historyStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard }));
  const next = JSON.parse(redoStack.pop());
  nodes = next.nodes;
  wires = next.wires;
  nextId = next.nextId;
  setBreadboardState(next.hasBreadboard, false);
  evaluateCircuit();
  renderAll();
  showToast("İleri alındı");
}

document.getElementById("btn-undo").addEventListener("click", undo);
document.getElementById("btn-redo").addEventListener("click", redo);

function initArduinoPins() {
  arduinoState.pins = { "5V": 1, "GND": 0 };
  arduinoState.inputReads = {};
  arduinoState.servoAngles = {};
  arduinoState.toneFreq = {};
  for (const p of ARDUINO_PINS) {
    if (p !== "5V" && p !== "GND") {
      arduinoState.pins[p] = 0;
      arduinoState.inputReads[p] = 0;
    }
  }
}
initArduinoPins();

function updateAudioEngine() {
  const activeBuzzers = nodes.filter((n) => n.type === "BUZZER" && n.powered);
  if (!audioEnabled || activeBuzzers.length === 0) {
    if (buzzerGain && audioCtx) {
      buzzerGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.02);
    }
    return;
  }

  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioCtx = new AudioContextClass();
    buzzerOsc = audioCtx.createOscillator();
    buzzerGain = audioCtx.createGain();
    buzzerOsc.type = "square";
    buzzerGain.gain.value = 0;
    buzzerOsc.connect(buzzerGain);
    buzzerGain.connect(audioCtx.destination);
    buzzerOsc.start();
  }

  if (audioCtx.state === "suspended") audioCtx.resume();
  const topBuzzer = activeBuzzers[0];
  const freq = topBuzzer.customFreq || (340 + (topBuzzer.signalLevel || 1) * 740);
  buzzerOsc.frequency.setTargetAtTime(freq, audioCtx.currentTime, 0.03);
  buzzerGain.gain.setTargetAtTime(0.035, audioCtx.currentTime, 0.02);
}

document.getElementById("btn-audio").addEventListener("click", (e) => {
  audioEnabled = !audioEnabled;
  e.target.textContent = audioEnabled ? "Ses: Açık" : "Ses: Kapalı";
  e.target.classList.toggle("active-toggle", audioEnabled);
  updateAudioEngine();
});

function setBreadboardState(enabled, record = true) {
  if (record && hasBreadboard !== enabled) saveHistory();
  hasBreadboard = enabled;
  const btn = document.getElementById("btn-toggle-bb");
  btn.textContent = hasBreadboard ? "Breadboard: Açık" : "Breadboard: Kapalı";
  btn.classList.toggle("active-toggle", hasBreadboard);
  evaluateCircuit();
  renderAll();
}

document.getElementById("btn-toggle-bb").addEventListener("click", () => {
  setBreadboardState(!hasBreadboard, true);
  showToast(hasBreadboard ? "Harici Breadboard (+5V / GND Rayları) eklendi" : "Breadboard kaldırıldı");
});

document.getElementById("btn-toggle-code").addEventListener("click", () => {
  document.getElementById("code-drawer").classList.toggle("hidden");
  setTimeout(resizeCanvases, 30);
});

document.getElementById("btn-close-code").addEventListener("click", () => {
  document.getElementById("code-drawer").classList.add("hidden");
  setTimeout(resizeCanvases, 30);
});

function resizeCanvases() {
  const p2 = canvas2d.parentElement;
  const p3 = canvas3d.parentElement;
  canvas2d.width = p2.clientWidth;
  canvas2d.height = p2.clientHeight;
  canvas3d.width = p3.clientWidth;
  canvas3d.height = p3.clientHeight;
  renderAll();
}
window.addEventListener("resize", resizeCanvases);

function screenToWorld2D(sx, sy) {
  return {
    x: (sx - view2d.x) / view2d.zoom,
    y: (sy - view2d.y) / view2d.zoom
  };
}

function getArduinoRect() {
  return { x: 30, y: 50, w: 132, h: ARDUINO_PINS.length * 22 + 26 };
}

function getArduinoPinPos(pinName) {
  const idx = ARDUINO_PINS.indexOf(pinName);
  const r = getArduinoRect();
  return { x: r.x + r.w, y: r.y + 22 + idx * 22 };
}

function getBreadboardRect() {
  return { x: 210, y: 40, w: 360, h: 350 };
}

function getBreadboardRailPins() {
  const br = getBreadboardRect();
  const pins = [];
  for (let i = 0; i < 6; i++) {
    const px = br.x + 36 + i * 56;
    pins.push({ id: `BB_VCC_${i}`, rail: "VCC", label: "+5V", x: px, y: br.y + 16 });
    pins.push({ id: `BB_GND_${i}`, rail: "GND", label: "GND", x: px, y: br.y + br.h - 16 });
  }
  return pins;
}

function getNodePins(n) {
  if (n.type === "BATTERY") {
    return [
      { key: "VCC", label: "+9V", role: "source", x: n.x + n.w, y: n.y + 16 },
      { key: "GND", label: "-", role: "gnd", x: n.x + n.w, y: n.y + n.h - 16 }
    ];
  }
  if (n.type === "POT") {
    return [
      { key: "VCC", label: "+", role: "in", x: n.x, y: n.y + 14 },
      { key: "GND", label: "-", role: "gnd", x: n.x, y: n.y + n.h - 14 },
      { key: "SIG", label: "SIG", role: "out", x: n.x + n.w, y: n.y + n.h / 2 }
    ];
  }
  if (n.type === "SERVO") {
    return [
      { key: "SIG", label: "SIG", role: "in", x: n.x, y: n.y + 12 },
      { key: "VCC", label: "+", role: "vcc", x: n.x, y: n.y + n.h / 2 },
      { key: "GND", label: "-", role: "gnd", x: n.x, y: n.y + n.h - 12 }
    ];
  }
  if (n.type === "ULTRASONIC") {
    return [
      { key: "VCC", label: "+", role: "vcc", x: n.x, y: n.y + 12 },
      { key: "TRIG", label: "TRIG", role: "in", x: n.x, y: n.y + 28 },
      { key: "ECHO", label: "ECHO", role: "out", x: n.x + n.w, y: n.y + 20 },
      { key: "GND", label: "-", role: "gnd", x: n.x, y: n.y + n.h - 12 }
    ];
  }
  if (n.type === "RGB_LED") {
    return [
      { key: "R", label: "R", role: "in", x: n.x, y: n.y + 13 },
      { key: "G", label: "G", role: "in", x: n.x, y: n.y + 29 },
      { key: "B", label: "B", role: "in", x: n.x, y: n.y + 45 },
      { key: "GND", label: "GND", role: "gnd", x: n.x + n.w, y: n.y + n.h / 2 }
    ];
  }
  if (n.type === "RESISTOR" || n.type === "BUTTON") {
    return [
      { key: "A", label: "1", role: "bi", x: n.x, y: n.y + n.h / 2 },
      { key: "B", label: "2", role: "bi", x: n.x + n.w, y: n.y + n.h / 2 }
    ];
  }
  return [
    { key: "POS", label: "+", role: "in", x: n.x, y: n.y + n.h / 2 },
    { key: "NEG", label: "-", role: "gnd", x: n.x + n.w, y: n.y + n.h / 2 }
  ];
}

function getAllPins() {
  const list = [];
  for (const pName of ARDUINO_PINS) {
    const pos = getArduinoPinPos(pName);
    list.push({
      id: `ARD_${pName}`,
      owner: "arduino",
      pinName: pName,
      label: pName,
      x: pos.x,
      y: pos.y
    });
  }
  if (hasBreadboard) {
    for (const bp of getBreadboardRailPins()) {
      list.push({
        id: bp.id,
        owner: "bb",
        rail: bp.rail,
        label: bp.label,
        x: bp.x,
        y: bp.y
      });
    }
  }
  for (const n of nodes) {
    for (const np of getNodePins(n)) {
      list.push({
        id: `NODE_${n.id}_${np.key}`,
        owner: "node",
        nodeId: n.id,
        pinKey: np.key,
        role: np.role,
        label: np.label,
        x: np.x,
        y: np.y
      });
    }
  }
  return list;
}

function createNode(type, x, y, record = true) {
  if (record) saveHistory();
  const isBattery = type === "BATTERY";
  const isTall = type === "RGB_LED" || type === "ULTRASONIC";
  const node = {
    id: nextId++,
    type,
    x: snap(x),
    y: snap(y),
    w: isBattery ? 86 : (type === "ULTRASONIC" ? 114 : 102),
    h: isBattery ? 56 : (isTall ? 64 : 52),
    pressed: false,
    potValue: 0.7,
    distanceCm: 28,
    rgb: { r: 0, g: 0, b: 0 },
    powered: false,
    openGround: false,
    signalLevel: 0,
    resistance: type === "RESISTOR" ? 220 : 0,
    burned: false,
    servoAngle: -1.2,
    targetAngle: -1.2,
    customAngle: null,
    customFreq: null
  };
  nodes.push(node);
  evaluateCircuit();
  return node;
}

function buildAdjacency() {
  const adj = new Map();
  const link = (a, b, res = 0) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push({ to: b, res });
    adj.get(b).push({ to: a, res });
  };

  for (const w of wires) {
    link(w.from, w.to, 0);
  }

  if (hasBreadboard) {
    const vccPins = [];
    const gndPins = [];
    for (let i = 0; i < 6; i++) {
      vccPins.push(`BB_VCC_${i}`);
      gndPins.push(`BB_GND_${i}`);
    }
    for (let i = 0; i < 5; i++) {
      link(vccPins[i], vccPins[i + 1], 0);
      link(gndPins[i], gndPins[i + 1], 0);
    }
  }

  for (const n of nodes) {
    if (n.type === "RESISTOR") {
      link(`NODE_${n.id}_A`, `NODE_${n.id}_B`, 220);
    } else if (n.type === "BUTTON" && n.pressed) {
      link(`NODE_${n.id}_A`, `NODE_${n.id}_B`, 0);
    }
  }
  return adj;
}

function findPath(adj, startNodes, targetSet) {
  const visited = new Map();
  const queue = [];
  for (const s of startNodes) {
    visited.set(s.id, { res: 0, level: s.level, voltage: s.voltage, sourcePin: s.sourcePin });
    queue.push(s.id);
  }

  while (queue.length > 0) {
    const cur = queue.shift();
    const state = visited.get(cur);
    if (targetSet.has(cur)) return state;
    const neighbors = adj.get(cur) || [];
    for (const edge of neighbors) {
      if (!visited.has(edge.to)) {
        visited.set(edge.to, {
          res: state.res + edge.res,
          level: state.level,
          voltage: state.voltage,
          sourcePin: state.sourcePin
        });
        queue.push(edge.to);
      }
    }
  }
  return null;
}

function evaluateCircuit() {
  const adj = buildAdjacency();

  const positiveSources = [];
  const groundSet = new Set(["ARD_GND"]);

  for (const pName of ARDUINO_PINS) {
    if (pName === "GND" || pName === "A0") continue;
    const val = arduinoState.pins[pName] || 0;
    if (val > 0.02) {
      positiveSources.push({ id: `ARD_${pName}`, level: val, voltage: 5, sourcePin: pName });
    }
  }

  for (const n of nodes) {
    if (n.type === "BATTERY") {
      positiveSources.push({ id: `NODE_${n.id}_VCC`, level: 1, voltage: 9, sourcePin: "BAT" });
      groundSet.add(`NODE_${n.id}_GND`);
    }
  }

  for (const n of nodes) {
    if (n.type === "POT") {
      const hasVcc = findPath(adj, positiveSources, new Set([`NODE_${n.id}_VCC`]));
      const hasGnd = findPath(adj, [{ id: `NODE_${n.id}_GND`, level: 1, voltage: 0 }], groundSet);
      n.powered = Boolean(hasVcc && hasGnd);
      n.openGround = Boolean(hasVcc && !hasGnd);
      n.signalLevel = n.powered ? n.potValue : 0;
      if (n.powered) {
        positiveSources.push({
          id: `NODE_${n.id}_SIG`,
          level: n.potValue,
          voltage: hasVcc.voltage * n.potValue,
          sourcePin: "POT"
        });
      }
    } else if (n.type === "ULTRASONIC") {
      const hasVcc = findPath(adj, positiveSources, new Set([`NODE_${n.id}_VCC`]));
      const hasGnd = findPath(adj, [{ id: `NODE_${n.id}_GND`, level: 1, voltage: 0 }], groundSet);
      n.powered = Boolean(hasVcc && hasGnd);
      n.openGround = Boolean(hasVcc && !hasGnd);
      if (n.powered) {
        const echoLevel = clamp(1 - n.distanceCm / 160, 0.08, 1);
        positiveSources.push({
          id: `NODE_${n.id}_ECHO`,
          level: echoLevel,
          voltage: 5,
          sourcePin: "HCSR04"
        });
      }
    }
  }

  for (const pName of ARDUINO_PINS) {
    if (pName === "5V" || pName === "GND") continue;
    const hit = findPath(adj, positiveSources, new Set([`ARD_${pName}`]));
    arduinoState.inputReads[pName] = hit ? hit.level : 0;
  }

  let openGroundCount = 0;
  let burnedWarning = false;

  for (const n of nodes) {
    if (n.type === "BATTERY" || n.type === "POT" || n.type === "ULTRASONIC") continue;

    if (n.type === "RESISTOR" || n.type === "BUTTON") {
      const hit = findPath(adj, positiveSources, new Set([`NODE_${n.id}_A`, `NODE_${n.id}_B`]));
      n.powered = Boolean(hit);
      n.openGround = false;
      n.signalLevel = hit ? hit.level : 0;
      continue;
    }

    if (n.type === "RGB_LED") {
      const gndHit = findPath(adj, [{ id: `NODE_${n.id}_GND`, level: 1, voltage: 0 }], groundSet);
      const rHit = findPath(adj, positiveSources, new Set([`NODE_${n.id}_R`]));
      const gHit = findPath(adj, positiveSources, new Set([`NODE_${n.id}_G`]));
      const bHit = findPath(adj, positiveSources, new Set([`NODE_${n.id}_B`]));

      const anyChannel = Boolean(rHit || gHit || bHit);
      n.openGround = Boolean(anyChannel && !gndHit);
      if (n.openGround) openGroundCount++;

      if (gndHit) {
        n.rgb = {
          r: rHit ? Math.round(rHit.level * 255) : 0,
          g: gHit ? Math.round(gHit.level * 255) : 0,
          b: bHit ? Math.round(bHit.level * 255) : 0
        };
        n.powered = n.rgb.r > 0 || n.rgb.g > 0 || n.rgb.b > 0;
      } else {
        n.rgb = { r: 0, g: 0, b: 0 };
        n.powered = false;
      }
      continue;
    }

    const posPin = n.type === "SERVO" ? `NODE_${n.id}_SIG` : `NODE_${n.id}_POS`;
    const gndPin = n.type === "SERVO" ? `NODE_${n.id}_GND` : `NODE_${n.id}_NEG`;

    const posHit = findPath(adj, positiveSources, new Set([posPin]));
    const gndHit = findPath(adj, [{ id: gndPin, level: 1, voltage: 0 }], groundSet);

    n.powered = Boolean(posHit && gndHit);
    n.openGround = Boolean(posHit && !gndHit);
    if (n.openGround) openGroundCount++;

    n.signalLevel = n.powered ? posHit.level : 0;
    n.resistance = n.powered ? posHit.res : 0;
    n.customAngle = (n.powered && posHit.sourcePin) ? (arduinoState.servoAngles[posHit.sourcePin] ?? null) : null;
    n.customFreq = (n.powered && posHit.sourcePin) ? (arduinoState.toneFreq[posHit.sourcePin] ?? null) : null;

    if (n.type === "LED_RED" || n.type === "LED_GREEN") {
      if (n.powered && posHit.voltage >= 9 && n.resistance < 100) {
        n.burned = true;
        burnedWarning = true;
      } else {
        n.burned = false;
      }
    }

    if (n.type === "SERVO") {
      if (n.powered) {
        if (n.customAngle !== null) {
          n.targetAngle = -1.2 + (n.customAngle / 180) * 2.4;
        } else {
          n.targetAngle = -1.2 + n.signalLevel * 2.4;
        }
      } else {
        n.targetAngle = -1.2;
      }
    }
  }

  const pill = document.getElementById("circuit-status");
  pill.classList.remove("warn", "info");
  if (burnedWarning) {
    pill.textContent = "Uyarı: 9V hatta 220Ω dirençsiz LED yandı!";
    pill.classList.add("warn");
  } else if (openGroundCount > 0) {
    pill.textContent = `Açık Devre: ${openGroundCount} bileşenin GND (-) bağlantısı eksik`;
    pill.classList.add("info");
  } else if (arduinoState.running) {
    pill.textContent = "Durum: Arduino Kodu Çalışıyor ▶";
  } else {
    const activeCount = nodes.filter((n) => n.powered && n.type !== "BATTERY" && !n.burned).length;
    pill.textContent = activeCount > 0 ? `Kapalı Devre Aktif (${activeCount} Bileşen)` : "Durum: Devre Hazır";
  }

  updateAudioEngine();
}

function getWireControlPoints(x1, y1, x2, y2) {
  const dx = Math.abs(x2 - x1);
  const dy = Math.abs(y2 - y1);
  if (dx < 20 && dy > 20) {
    return { cp1x: x1 + 40, cp1y: y1, cp2x: x2 + 40, cp2y: y2 };
  }
  const cp = Math.max(32, dx * 0.42);
  return { cp1x: x1 + (x2 >= x1 ? cp : -cp), cp1y: y1, cp2x: x2 - (x2 >= x1 ? cp : -cp), cp2y: y2 };
}

function isPointNearWire(px, py, x1, y1, x2, y2) {
  const { cp1x, cp1y, cp2x, cp2y } = getWireControlPoints(x1, y1, x2, y2);
  for (let i = 0; i <= 26; i++) {
    const t = i / 26;
    const mt = 1 - t;
    const bx = mt * mt * mt * x1 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x2;
    const by = mt * mt * mt * y1 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y2;
    if (Math.hypot(px - bx, py - by) <= 8) return true;
  }
  return false;
}

function findHoveredWire(wx, wy, pinMap) {
  for (let i = wires.length - 1; i >= 0; i--) {
    const w = wires[i];
    const p1 = pinMap.get(w.from);
    const p2 = pinMap.get(w.to);
    if (!p1 || !p2) continue;
    if (isPointNearWire(wx, wy, p1.x, p1.y, p2.x, p2.y)) return i;
  }
  return -1;
}

function drawArduinoBoard2D() {
  const r = getArduinoRect();
  ctx2d.save();
  ctx2d.fillStyle = "#0c4a6e";
  ctx2d.strokeStyle = "#0284c7";
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.roundRect(r.x, r.y, r.w, r.h, 10);
  ctx2d.fill();
  ctx2d.stroke();

  ctx2d.fillStyle = "#94a3b8";
  ctx2d.fillRect(r.x - 6, r.y + 24, 14, 34);

  ctx2d.fillStyle = "#f8fafc";
  ctx2d.font = "800 12px system-ui";
  ctx2d.textAlign = "left";
  ctx2d.fillText("ARDUINO", r.x + 14, r.y + 26);
  ctx2d.fillStyle = "#38bdf8";
  ctx2d.font = "700 10px system-ui";
  ctx2d.fillText("UNO R3", r.x + 14, r.y + 41);

  const led13On = (arduinoState.pins["D13"] || 0) > 0.5;
  ctx2d.fillStyle = led13On ? "#facc15" : "#334155";
  ctx2d.beginPath();
  ctx2d.arc(r.x + 24, r.y + 62, 5, 0, Math.PI * 2);
  ctx2d.fill();
  ctx2d.fillStyle = "#cbd5e1";
  ctx2d.font = "600 9px system-ui";
  ctx2d.fillText("L (D13)", r.x + 34, r.y + 65);

  for (const pinName of ARDUINO_PINS) {
    const p = getArduinoPinPos(pinName);
    const active = (arduinoState.pins[pinName] || 0) > 0.02 || (arduinoState.inputReads[pinName] || 0) > 0.02;
    ctx2d.fillStyle = pinName === "GND" ? "#94a3b8" : (pinName === "5V" ? "#f87171" : "#cbd5e1");
    ctx2d.font = "700 10px monospace";
    ctx2d.textAlign = "right";
    ctx2d.textBaseline = "middle";
    ctx2d.fillText(pinName, p.x - 10, p.y);

    ctx2d.fillStyle = pinName === "GND" ? "#334155" : (active ? "#10b981" : (pinName === "5V" ? "#ef4444" : "#facc15"));
    ctx2d.strokeStyle = "#f8fafc";
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    ctx2d.arc(p.x, p.y, 4.8, 0, Math.PI * 2);
    ctx2d.fill();
    if (pinName === "GND") ctx2d.stroke();
  }
  ctx2d.restore();
}

function drawBreadboard2D() {
  if (!hasBreadboard) return;
  const br = getBreadboardRect();
  ctx2d.save();
  ctx2d.fillStyle = "rgba(30, 41, 59, 0.55)";
  ctx2d.strokeStyle = "#475569";
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.roundRect(br.x, br.y, br.w, br.h, 10);
  ctx2d.fill();
  ctx2d.stroke();

  ctx2d.strokeStyle = "#ef4444";
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.moveTo(br.x + 20, br.y + 16);
  ctx2d.lineTo(br.x + br.w - 20, br.y + 16);
  ctx2d.stroke();

  ctx2d.strokeStyle = "#3b82f6";
  ctx2d.beginPath();
  ctx2d.moveTo(br.x + 20, br.y + br.h - 16);
  ctx2d.lineTo(br.x + br.w - 20, br.y + br.h - 16);
  ctx2d.stroke();

  ctx2d.fillStyle = "#94a3b8";
  ctx2d.font = "700 10px system-ui";
  ctx2d.textAlign = "left";
  ctx2d.fillText("+5V RAYI", br.x + 12, br.y + 30);
  ctx2d.fillText("GND RAYI (-)", br.x + 12, br.y + br.h - 24);

  for (const bp of getBreadboardRailPins()) {
    ctx2d.fillStyle = bp.rail === "VCC" ? "#ef4444" : "#3b82f6";
    ctx2d.beginPath();
    ctx2d.arc(bp.x, bp.y, 5, 0, Math.PI * 2);
    ctx2d.fill();
  }
  ctx2d.restore();
}

function draw2D() {
  ctx2d.clearRect(0, 0, canvas2d.width, canvas2d.height);
  ctx2d.save();
  ctx2d.translate(view2d.x, view2d.y);
  ctx2d.scale(view2d.zoom, view2d.zoom);

  const startX = Math.floor(-view2d.x / view2d.zoom / GRID) * GRID;
  const startY = Math.floor(-view2d.y / view2d.zoom / GRID) * GRID;
  const endX = startX + canvas2d.width / view2d.zoom + GRID * 2;
  const endY = startY + canvas2d.height / view2d.zoom + GRID * 2;

  ctx2d.fillStyle = "rgba(148, 163, 184, 0.16)";
  for (let x = startX; x < endX; x += GRID) {
    for (let y = startY; y < endY; y += GRID) {
      ctx2d.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
    }
  }

  drawArduinoBoard2D();
  drawBreadboard2D();

  const allPins = getAllPins();
  const pinMap = new Map(allPins.map((p) => [p.id, p]));

  wires.forEach((w, idx) => {
    const p1 = pinMap.get(w.from);
    const p2 = pinMap.get(w.to);
    if (!p1 || !p2) return;
    const isHov = idx === hoveredWireIndex;
    const isGndWire = w.from.includes("GND") || w.to.includes("GND") || w.from.includes("NEG") || w.to.includes("NEG");
    const { cp1x, cp1y, cp2x, cp2y } = getWireControlPoints(p1.x, p1.y, p2.x, p2.y);

    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.moveTo(p1.x, p1.y);
    ctx2d.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
    ctx2d.strokeStyle = isHov ? "#ef4444" : (isGndWire ? "#3b82f6" : "#10b981");
    ctx2d.lineWidth = isHov ? 4.2 : 2.6;
    ctx2d.stroke();
    ctx2d.restore();
  });

  if (wiringFrom) {
    const targetPt = snapTarget ? { x: snapTarget.x, y: snapTarget.y } : mouseWorld2d;
    const { cp1x, cp1y, cp2x, cp2y } = getWireControlPoints(wiringFrom.x, wiringFrom.y, targetPt.x, targetPt.y);
    ctx2d.save();
    ctx2d.setLineDash([5, 4]);
    ctx2d.beginPath();
    ctx2d.moveTo(wiringFrom.x, wiringFrom.y);
    ctx2d.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, targetPt.x, targetPt.y);
    ctx2d.strokeStyle = snapTarget ? "#10b981" : "#facc15";
    ctx2d.lineWidth = 2.6;
    ctx2d.stroke();
    ctx2d.restore();
  }

  for (const n of nodes) {
    const isHovNode = hoveredNodeId === n.id;
    ctx2d.save();
    ctx2d.fillStyle = isHovNode ? "#243247" : "#1e293b";
    ctx2d.strokeStyle = n.burned ? "#ef4444" : (n.powered ? "#10b981" : (n.openGround ? "#f59e0b" : "#64748b"));
    ctx2d.lineWidth = isHovNode ? 2.4 : 2;
    ctx2d.beginPath();
    ctx2d.roundRect(n.x, n.y, n.w, n.h, 8);
    ctx2d.fill();
    ctx2d.stroke();

    if (n.type === "RGB_LED" && n.powered) {
      ctx2d.fillStyle = `rgba(${n.rgb.r}, ${n.rgb.g}, ${n.rgb.b}, 0.35)`;
      ctx2d.beginPath();
      ctx2d.roundRect(n.x + 2, n.y + 2, n.w - 4, n.h - 4, 7);
      ctx2d.fill();
    }

    ctx2d.fillStyle = "#f8fafc";
    ctx2d.font = "bold 10.5px system-ui";
    ctx2d.textAlign = "center";
    ctx2d.textBaseline = "middle";

    const titles = {
      BATTERY: "9V PİL",
      BUTTON: n.pressed ? "BUTON [ON]" : "BUTON [OFF]",
      POT: `POT [%${Math.round(n.potValue * 100)}]`,
      RESISTOR: "220Ω DİRENÇ",
      LED_RED: n.burned ? "LED [YANDI]" : "KIRMIZI LED",
      LED_GREEN: n.burned ? "LED [YANDI]" : "YEŞİL LED",
      SERVO: "SERVO SG90",
      BUZZER: n.powered ? "BUZZER [SES]" : "BUZZER",
      ULTRASONIC: `HC-SR04 [${n.distanceCm}cm]`,
      RGB_LED: "RGB LED"
    };
    ctx2d.fillText(titles[n.type], n.x + n.w / 2, n.y + n.h / 2 - (n.type === "POT" ? 5 : 0));

    if (n.type === "POT") {
      const barW = n.w - 28;
      const bx = n.x + 14;
      const by = n.y + n.h - 11;
      ctx2d.fillStyle = "#0f172a";
      ctx2d.fillRect(bx, by, barW, 5);
      ctx2d.fillStyle = "#38bdf8";
      ctx2d.fillRect(bx, by, barW * n.potValue, 5);
    }

    for (const np of getNodePins(n)) {
      const isGnd = np.role === "gnd";
      const isSrc = np.role === "source" || np.role === "vcc" || np.role === "in";
      ctx2d.fillStyle = isGnd ? "#3b82f6" : (isSrc ? "#ef4444" : "#facc15");
      ctx2d.beginPath();
      ctx2d.arc(np.x, np.y, 5, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.fillStyle = "#cbd5e1";
      ctx2d.font = "700 8.5px monospace";
      ctx2d.textAlign = np.x === n.x ? "left" : "right";
      ctx2d.fillText(np.label, np.x === n.x ? np.x + 8 : np.x - 8, np.y);
    }
    ctx2d.restore();
  }

  const activePin = snapTarget || hoveredPin;
  if (activePin) {
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.arc(activePin.x, activePin.y, 9, 0, Math.PI * 2);
    ctx2d.fillStyle = "rgba(16, 185, 129, 0.3)";
    ctx2d.fill();
    ctx2d.strokeStyle = "#10b981";
    ctx2d.lineWidth = 1.5;
    ctx2d.stroke();
    ctx2d.restore();
  }

  ctx2d.restore();
}

function project3D(x, y, z) {
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);

  const rx = x * cosY - z * sinY;
  const rz = x * sinY + z * cosY;
  const ry = y * cosP - rz * sinP;
  const depth = y * sinP + rz * cosP + 520;

  const fov = 470 * cam.zoom;
  const scale = fov / Math.max(130, depth);
  return {
    sx: canvas3d.width / 2 + rx * scale,
    sy: canvas3d.height / 2 + ry * scale,
    depth,
    scale
  };
}

function draw3DPolygon(pts, fill, stroke = "rgba(15, 23, 42, 0.45)") {
  ctx3d.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx3d.moveTo(p.sx, p.sy) : ctx3d.lineTo(p.sx, p.sy)));
  ctx3d.closePath();
  ctx3d.fillStyle = fill;
  ctx3d.fill();
  if (stroke) {
    ctx3d.strokeStyle = stroke;
    ctx3d.lineWidth = 1;
    ctx3d.stroke();
  }
}

function draw3DBox(cx, cy, cz, w, h, d, colors) {
  const hw = w / 2;
  const hd = d / 2;
  const v = [
    project3D(cx - hw, cy, cz - hd),
    project3D(cx + hw, cy, cz - hd),
    project3D(cx + hw, cy, cz + hd),
    project3D(cx - hw, cy, cz + hd),
    project3D(cx - hw, cy - h, cz - hd),
    project3D(cx + hw, cy - h, cz - hd),
    project3D(cx + hw, cy - h, cz + hd),
    project3D(cx - hw, cy - h, cz + hd)
  ];

  const faces = [
    { idx: [4, 5, 6, 7], color: colors.top },
    { idx: [0, 1, 5, 4], color: colors.front },
    { idx: [2, 3, 7, 6], color: colors.front },
    { idx: [1, 2, 6, 5], color: colors.side },
    { idx: [3, 0, 4, 7], color: colors.side }
  ];

  faces
    .map((f) => ({
      ...f,
      avgDepth: f.idx.reduce((acc, i) => acc + v[i].depth, 0) / 4
    }))
    .sort((a, b) => b.avgDepth - a.avgDepth)
    .forEach((f) => draw3DPolygon(f.idx.map((i) => v[i]), f.color));

  return v;
}

function draw3DShadow(cx, cz, w, d) {
  const hw = w * 0.56;
  const hd = d * 0.56;
  const pts = [
    project3D(cx - hw, -0.2, cz - hd),
    project3D(cx + hw, -0.2, cz - hd),
    project3D(cx + hw, -0.2, cz + hd),
    project3D(cx - hw, -0.2, cz + hd)
  ];
  draw3DPolygon(pts, "rgba(2, 6, 23, 0.34)", null);
}

function draw3DPinLegs(cx, cz, spanX, legHeight) {
  for (const ox of [-spanX / 2, spanX / 2]) {
    draw3DBox(cx + ox, 0, cz, 2.2, legHeight, 2.2, {
      top: "#e2e8f0",
      front: "#94a3b8",
      side: "#64748b"
    });
  }
}

function draw3DWorkbench() {
  draw3DBox(25, 14, 0, 430, 8, 260, {
    top: "#1e293b",
    front: "#0f172a",
    side: "#162033"
  });

  const ax = -125;
  draw3DShadow(ax, 0, 118, 152);
  draw3DBox(ax, 6, 0, 114, 6, 148, {
    top: "#0284c7",
    front: "#0369a1",
    side: "#075985"
  });

  draw3DBox(ax - 32, 0, -66, 22, 15, 25, {
    top: "#e2e8f0",
    front: "#94a3b8",
    side: "#cbd5e1"
  });

  draw3DBox(ax + 32, 0, -64, 18, 13, 21, {
    top: "#1e293b",
    front: "#0f172a",
    side: "#020617"
  });

  draw3DBox(ax + 8, 0, 12, 18, 5, 54, {
    top: "#1e293b",
    front: "#0f172a",
    side: "#020617"
  });

  draw3DBox(ax + 48, 0, 0, 8, 10, 130, {
    top: "#0f172a",
    front: "#1e293b",
    side: "#020617"
  });
  draw3DBox(ax - 48, 0, 10, 8, 10, 106, {
    top: "#0f172a",
    front: "#1e293b",
    side: "#020617"
  });

  draw3DBox(ax + 12, 0, -34, 6, 3.5, 6, {
    top: "#22c55e",
    front: "#16a34a",
    side: "#15803d"
  });

  const led13On = (arduinoState.pins["D13"] || 0) > 0.5;
  draw3DBox(ax - 12, 0, -24, 7, 4, 7, {
    top: led13On ? "#fde047" : "#475569",
    front: led13On ? "#facc15" : "#334155",
    side: led13On ? "#eab308" : "#1e293b"
  });

  if (led13On) {
    const g = project3D(ax - 12, -5, -24);
    const grad = ctx3d.createRadialGradient(g.sx, g.sy, 1, g.sx, g.sy, 22 * g.scale);
    grad.addColorStop(0, "rgba(250, 204, 21, 0.85)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx3d.fillStyle = grad;
    ctx3d.beginPath();
    ctx3d.arc(g.sx, g.sy, 22 * g.scale, 0, Math.PI * 2);
    ctx3d.fill();
  }

  if (hasBreadboard) {
    const bx = 95;
    draw3DShadow(bx, 0, 210, 175);
    draw3DBox(bx, 6, 0, 206, 6, 170, {
      top: "#e2e8f0",
      front: "#94a3b8",
      side: "#cbd5e1"
    });

    const pRed1 = project3D(bx - 94, -0.3, -74);
    const pRed2 = project3D(bx + 94, -0.3, -74);
    ctx3d.strokeStyle = "#ef4444";
    ctx3d.lineWidth = 2 * pRed1.scale;
    ctx3d.beginPath();
    ctx3d.moveTo(pRed1.sx, pRed1.sy);
    ctx3d.lineTo(pRed2.sx, pRed2.sy);
    ctx3d.stroke();

    const pBlue1 = project3D(bx - 94, -0.3, 74);
    const pBlue2 = project3D(bx + 94, -0.3, 74);
    ctx3d.strokeStyle = "#3b82f6";
    ctx3d.beginPath();
    ctx3d.moveTo(pBlue1.sx, pBlue1.sy);
    ctx3d.lineTo(pBlue2.sx, pBlue2.sy);
    ctx3d.stroke();

    ctx3d.fillStyle = "#334155";
    for (let gx = bx - 84; gx <= bx + 84; gx += 14) {
      for (let gz = -56; gz <= 56; gz += 14) {
        if (Math.abs(gz) < 8) continue;
        const hole = project3D(gx, -0.3, gz);
        ctx3d.fillRect(hole.sx - 1.2 * hole.scale, hole.sy - 1.2 * hole.scale, 2.4 * hole.scale, 2.4 * hole.scale);
      }
    }
  }
}

function map2Dto3DCoords(n) {
  const normX = clamp((n.x - 190) / 420, 0, 1);
  const normZ = clamp((n.y - 40) / 340, 0, 1);
  return {
    x: 10 + normX * 175,
    z: -70 + normZ * 140
  };
}

function get3DPinPoint(pinId) {
  if (pinId.startsWith("ARD_")) {
    const pName = pinId.replace("ARD_", "");
    const idx = ARDUINO_PINS.indexOf(pName);
    return { x: -77, y: -10, z: -60 + idx * 8.5 };
  }
  if (pinId.startsWith("BB_VCC_")) {
    const idx = Number(pinId.replace("BB_VCC_", ""));
    return { x: 20 + idx * 30, y: -1, z: -74 };
  }
  if (pinId.startsWith("BB_GND_")) {
    const idx = Number(pinId.replace("BB_GND_", ""));
    return { x: 20 + idx * 30, y: -1, z: 74 };
  }
  const parts = pinId.split("_");
  const nodeId = Number(parts[1]);
  const pinKey = parts[2];
  const n = nodes.find((item) => item.id === nodeId);
  if (!n) return null;
  const c = map2Dto3DCoords(n);
  const isLeft = pinKey === "POS" || pinKey === "A" || pinKey === "VCC" || pinKey === "SIG" || pinKey === "TRIG" || pinKey === "R" || pinKey === "G" || pinKey === "B";
  return { x: c.x + (isLeft ? -8 : 8), y: -2, z: c.z };
}

function draw3DScene() {
  ctx3d.clearRect(0, 0, canvas3d.width, canvas3d.height);
  screenHitTargets3D = [];

  draw3DWorkbench();

  for (const w of wires) {
    const p1 = get3DPinPoint(w.from);
    const p2 = get3DPinPoint(w.to);
    if (!p1 || !p2) continue;

    const isGnd = w.from.includes("GND") || w.to.includes("GND") || w.from.includes("NEG") || w.to.includes("NEG");
    const sProj = project3D(p1.x, p1.y, p1.z);
    const eProj = project3D(p2.x, p2.y, p2.z);
    const arcY = -30 - Math.min(24, Math.hypot(p2.x - p1.x, p2.z - p1.z) * 0.12);
    const mProj = project3D((p1.x + p2.x) / 2, arcY, (p1.z + p2.z) / 2);

    ctx3d.save();
    ctx3d.beginPath();
    ctx3d.moveTo(sProj.sx, sProj.sy);
    ctx3d.quadraticCurveTo(mProj.sx, mProj.sy, eProj.sx, eProj.sy);
    ctx3d.strokeStyle = isGnd ? "#3b82f6" : "#10b981";
    ctx3d.lineWidth = 2.8;
    ctx3d.lineCap = "round";
    ctx3d.stroke();
    ctx3d.restore();
  }

  const sortedNodes = nodes
    .map((n) => {
      const c = map2Dto3DCoords(n);
      const p = project3D(c.x, 0, c.z);
      return { node: n, c, depth: p.depth, centerProj: p };
    })
    .sort((a, b) => b.depth - a.depth);

  for (const item of sortedNodes) {
    const { node: n, c, centerProj } = item;

    if (n.type === "BATTERY") {
      draw3DShadow(c.x, c.z, 32, 20);
      draw3DBox(c.x, 0, c.z, 30, 40, 18, { top: "#d97706", front: "#1f2937", side: "#111827" });
      draw3DBox(c.x - 7, -40, c.z, 5, 5, 5, { top: "#ef4444", front: "#dc2626", side: "#b91c1c" });
      draw3DBox(c.x + 7, -40, c.z, 5, 5, 5, { top: "#3b82f6", front: "#2563eb", side: "#1d4ed8" });
      screenHitTargets3D.push({ id: n.id, label: "9V Pil (+9V / GND)", sx: centerProj.sx, sy: centerProj.sy - 16, r: 22 });
    } else if (n.type === "BUTTON") {
      draw3DShadow(c.x, c.z, 22, 22);
      draw3DPinLegs(c.x, c.z, 14, 4);
      draw3DBox(c.x, -3, c.z, 20, 8, 20, { top: "#334155", front: "#1e293b", side: "#0f172a" });
      const capH = n.pressed ? 3 : 9;
      draw3DBox(c.x, -11, c.z, 11, capH, 11, {
        top: n.pressed ? "#10b981" : "#ef4444",
        front: n.pressed ? "#059669" : "#dc2626",
        side: n.pressed ? "#047857" : "#b91c1c"
      });
      screenHitTargets3D.push({ id: n.id, label: `Buton (${n.pressed ? "Basılı" : "Açık"}) - Tıkla`, sx: centerProj.sx, sy: centerProj.sy - 10, r: 22 });
    } else if (n.type === "POT") {
      draw3DShadow(c.x, c.z, 22, 22);
      draw3DPinLegs(c.x, c.z, 14, 4);
      draw3DBox(c.x, -3, c.z, 20, 8, 20, { top: "#0284c7", front: "#0369a1", side: "#075985" });
      draw3DBox(c.x, -11, c.z, 12, 12, 12, { top: "#f8fafc", front: "#cbd5e1", side: "#94a3b8" });

      const knob = project3D(c.x, -23, c.z);
      const angle = -2.2 + n.potValue * 4.4;
      const ptr = project3D(c.x + Math.cos(angle) * 7, -23, c.z + Math.sin(angle) * 7);
      ctx3d.save();
      ctx3d.strokeStyle = "#0f172a";
      ctx3d.lineWidth = 2.8 * knob.scale;
      ctx3d.beginPath();
      ctx3d.moveTo(knob.sx, knob.sy);
      ctx3d.lineTo(ptr.sx, ptr.sy);
      ctx3d.stroke();
      ctx3d.restore();

      screenHitTargets3D.push({ id: n.id, label: `Potansiyometre (%${Math.round(n.potValue * 100)}) - Çevirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 12, r: 24 });
    } else if (n.type === "RESISTOR") {
      draw3DShadow(c.x, c.z, 26, 10);
      draw3DPinLegs(c.x, c.z, 26, 7);
      draw3DBox(c.x, -6, c.z, 26, 2.2, 2.2, { top: "#cbd5e1", front: "#94a3b8", side: "#64748b" });
      draw3DBox(c.x, -4, c.z, 15, 7, 7, { top: "#fcd34d", front: "#f59e0b", side: "#d97706" });
      screenHitTargets3D.push({ id: n.id, label: "220Ω Direnç", sx: centerProj.sx, sy: centerProj.sy - 6, r: 18 });
    } else if (n.type === "LED_RED" || n.type === "LED_GREEN") {
      const isRed = n.type === "LED_RED";
      const on = n.powered && !n.burned;
      const intensity = Math.max(0.25, n.signalLevel);
      const topCol = n.burned ? "#334155" : (on ? (isRed ? "#ff4d4d" : "#34d399") : (isRed ? "#7f1d1d" : "#064e3b"));
      const sideCol = n.burned ? "#1e293b" : (on ? (isRed ? "#ef4444" : "#10b981") : (isRed ? "#450a0a" : "#022c22"));

      draw3DShadow(c.x, c.z, 14, 14);
      draw3DPinLegs(c.x, c.z, 14, 7);
      draw3DBox(c.x, -7, c.z, 12, 3, 12, { top: "#64748b", front: "#475569", side: "#334155" });
      draw3DBox(c.x, -10, c.z, 10, 14, 10, { top: topCol, front: sideCol, side: sideCol });

      const statusText = n.burned ? "YANDI" : (on ? "AÇIK" : (n.openGround ? "GND Eksik" : "KAPALI"));
      screenHitTargets3D.push({ id: n.id, label: `${isRed ? "Kırmızı" : "Yeşil"} LED [${statusText}]`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 20 });

      if (on) {
        const glow = project3D(c.x, -18, c.z);
        const radius = (20 + intensity * 22) * glow.scale;
        const grad = ctx3d.createRadialGradient(glow.sx, glow.sy, 2, glow.sx, glow.sy, radius);
        grad.addColorStop(0, isRed ? `rgba(248, 113, 113, ${0.4 + intensity * 0.5})` : `rgba(52, 211, 153, ${0.4 + intensity * 0.5})`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx3d.fillStyle = grad;
        ctx3d.beginPath();
        ctx3d.arc(glow.sx, glow.sy, radius, 0, Math.PI * 2);
        ctx3d.fill();
      } else if (n.burned && Math.random() < 0.35) {
        smokeParticles.push({ x: c.x, y: -24, z: c.z, life: 1 });
      }
    } else if (n.type === "RGB_LED") {
      const { r, g, b } = n.rgb;
      const topCol = n.powered ? `rgb(${r}, ${g}, ${b})` : "#334155";
      const sideCol = n.powered ? `rgba(${Math.round(r * 0.75)}, ${Math.round(g * 0.75)}, ${Math.round(b * 0.75)}, 0.95)` : "#1e293b";

      draw3DShadow(c.x, c.z, 16, 16);
      draw3DPinLegs(c.x, c.z, 16, 7);
      draw3DBox(c.x, -7, c.z, 14, 3, 14, { top: "#64748b", front: "#475569", side: "#334155" });
      draw3DBox(c.x, -10, c.z, 12, 16, 12, { top: topCol, front: sideCol, side: sideCol });

      const desc = n.openGround ? "GND Eksik" : (n.powered ? `RGB(${r},${g},${b})` : "Kapalı");
      screenHitTargets3D.push({ id: n.id, label: `RGB LED [${desc}]`, sx: centerProj.sx, sy: centerProj.sy - 15, r: 22 });

      if (n.powered) {
        const glow = project3D(c.x, -19, c.z);
        const radius = 28 * glow.scale;
        const grad = ctx3d.createRadialGradient(glow.sx, glow.sy, 2, glow.sx, glow.sy, radius);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.85)`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx3d.fillStyle = grad;
        ctx3d.beginPath();
        ctx3d.arc(glow.sx, glow.sy, radius, 0, Math.PI * 2);
        ctx3d.fill();
      }
    } else if (n.type === "ULTRASONIC") {
      draw3DShadow(c.x, c.z, 34, 18);
      draw3DBox(c.x, 0, c.z, 32, 16, 14, { top: "#0284c7", front: "#0369a1", side: "#075985" });
      draw3DBox(c.x - 8, -16, c.z, 11, 10, 11, { top: "#cbd5e1", front: "#94a3b8", side: "#64748b" });
      draw3DBox(c.x + 8, -16, c.z, 11, 10, 11, { top: "#cbd5e1", front: "#94a3b8", side: "#64748b" });

      if (n.powered) {
        const wavePt = project3D(c.x, -21, c.z - 12);
        ctx3d.save();
        ctx3d.strokeStyle = "rgba(56, 189, 248, 0.7)";
        ctx3d.lineWidth = 1.6;
        ctx3d.beginPath();
        ctx3d.arc(wavePt.sx, wavePt.sy, 9 * wavePt.scale, Math.PI * 1.15, Math.PI * 1.85);
        ctx3d.stroke();
        ctx3d.restore();
      }

      screenHitTargets3D.push({ id: n.id, label: `HC-SR04 (${n.distanceCm} cm) - Mesafe değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 24 });
    } else if (n.type === "SERVO") {
      draw3DShadow(c.x, c.z, 30, 18);
      draw3DBox(c.x, 0, c.z, 28, 22, 16, { top: "#2563eb", front: "#1d4ed8", side: "#1e40af" });
      const hub = project3D(c.x + 6, -24, c.z);
      const armLen = 20;
      const tipX = c.x + 6 + Math.cos(n.servoAngle) * armLen;
      const tipZ = c.z + Math.sin(n.servoAngle) * armLen;
      const tip = project3D(tipX, -24, tipZ);

      ctx3d.save();
      ctx3d.strokeStyle = "#f8fafc";
      ctx3d.lineWidth = 4.5 * hub.scale;
      ctx3d.lineCap = "round";
      ctx3d.beginPath();
      ctx3d.moveTo(hub.sx, hub.sy);
      ctx3d.lineTo(tip.sx, tip.sy);
      ctx3d.stroke();
      ctx3d.restore();

      const deg = Math.round(((n.servoAngle + 1.2) / 2.4) * 180);
      screenHitTargets3D.push({ id: n.id, label: `Servo SG90 (${n.powered ? deg + "°" : "GND/Sinyal Yok"})`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 22 });
    } else if (n.type === "BUZZER") {
      draw3DShadow(c.x, c.z, 20, 20);
      draw3DPinLegs(c.x, c.z, 14, 4);
      draw3DBox(c.x, -3, c.z, 18, 13, 18, { top: "#1e293b", front: "#0f172a", side: "#020617" });
      draw3DBox(c.x, -16, c.z, 8, 2, 8, { top: "#94a3b8", front: "#64748b", side: "#475569" });
      screenHitTargets3D.push({ id: n.id, label: `Piezo Buzzer (${n.powered ? "Aktif" : "Pasif"})`, sx: centerProj.sx, sy: centerProj.sy - 12, r: 20 });

      if (n.powered && Math.random() < 0.16) {
        soundWaves.push({ x: c.x, y: -20, z: c.z, r: 6, life: 1 });
      }
    }
  }

  for (let i = soundWaves.length - 1; i >= 0; i--) {
    const sw = soundWaves[i];
    sw.r += 0.85;
    sw.y -= 0.45;
    sw.life -= 0.03;
    if (sw.life <= 0) {
      soundWaves.splice(i, 1);
      continue;
    }
    const proj = project3D(sw.x, sw.y, sw.z);
    ctx3d.save();
    ctx3d.strokeStyle = `rgba(56, 189, 248, ${sw.life * 0.75})`;
    ctx3d.lineWidth = 2;
    ctx3d.beginPath();
    ctx3d.arc(proj.sx, proj.sy, sw.r * proj.scale, 0, Math.PI * 2);
    ctx3d.stroke();
    ctx3d.restore();
  }

  for (let i = smokeParticles.length - 1; i >= 0; i--) {
    const p = smokeParticles[i];
    p.y -= 0.7;
    p.x += (Math.random() - 0.5) * 0.4;
    p.life -= 0.025;
    if (p.life <= 0) {
      smokeParticles.splice(i, 1);
      continue;
    }
    const proj = project3D(p.x, p.y, p.z);
    ctx3d.fillStyle = `rgba(148, 163, 184, ${p.life * 0.5})`;
    ctx3d.beginPath();
    ctx3d.arc(proj.sx, proj.sy, (1 - p.life) * 14 + 4, 0, Math.PI * 2);
    ctx3d.fill();
  }
}

function renderAll() {
  draw2D();
  draw3DScene();
}

function animationLoop() {
  let needsRedraw = smokeParticles.length > 0 || soundWaves.length > 0 || nodes.some((n) => n.type === "BUZZER" && n.powered);
  for (const n of nodes) {
    if (n.type === "SERVO" && Math.abs(n.servoAngle - n.targetAngle) > 0.01) {
      n.servoAngle += (n.targetAngle - n.servoAngle) * 0.14;
      needsRedraw = true;
    }
  }
  if (needsRedraw) renderAll();
  requestAnimationFrame(animationLoop);
}

function stepPotentiometer(node) {
  const steps = [0.1, 0.35, 0.7, 0.9, 1.0];
  const nextIdx = (steps.findIndex((v) => Math.abs(v - node.potValue) < 0.05) + 1) % steps.length;
  node.potValue = steps[nextIdx];
  showToast(`Potansiyometre: %${Math.round(node.potValue * 100)}`);
}

function stepUltrasonicDistance(node) {
  const distances = [12, 25, 45, 80, 140];
  const nextIdx = (distances.findIndex((d) => d === node.distanceCm) + 1) % distances.length;
  node.distanceCm = distances[nextIdx];
  showToast(`HC-SR04 Mesafe: ${node.distanceCm} cm`);
}

function findPinNear(wx, wy, maxDist = 16) {
  const allPins = getAllPins();
  let best = null;
  let bestDist = maxDist;
  for (const p of allPins) {
    const d = Math.hypot(wx - p.x, wy - p.y);
    if (d <= bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}

canvas2d.addEventListener("mousedown", (e) => {
  const rect = canvas2d.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    isPanning2D = true;
    panStart2D = { x: sx - view2d.x, y: sy - view2d.y };
    canvas2d.style.cursor = "grabbing";
    return;
  }

  if (e.button === 2) return;
  const wPos = screenToWorld2D(sx, sy);

  const hitPin = findPinNear(wPos.x, wPos.y, 13);
  if (hitPin) {
    wiringFrom = hitPin;
    mouseWorld2d = wPos;
    return;
  }

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (wPos.x >= n.x && wPos.x <= n.x + n.w && wPos.y >= n.y && wPos.y <= n.y + n.h) {
      draggingNode = n;
      hasMoved = false;
      dragOffset = { x: wPos.x - n.x, y: wPos.y - n.y };
      return;
    }
  }

  const pinMap = new Map(getAllPins().map((p) => [p.id, p]));
  const wIdx = findHoveredWire(wPos.x, wPos.y, pinMap);
  if (wIdx !== -1) {
    saveHistory();
    wires.splice(wIdx, 1);
    hoveredWireIndex = -1;
    evaluateCircuit();
    renderAll();
    showToast("Kablo silindi");
  }
});

canvas2d.addEventListener("mousemove", (e) => {
  const rect = canvas2d.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (isPanning2D) {
    view2d.x = sx - panStart2D.x;
    view2d.y = sy - panStart2D.y;
    renderAll();
    return;
  }

  mouseWorld2d = screenToWorld2D(sx, sy);

  if (draggingNode) {
    if (!hasMoved) saveHistory();
    hasMoved = true;
    draggingNode.x = snap(mouseWorld2d.x - dragOffset.x);
    draggingNode.y = snap(mouseWorld2d.y - dragOffset.y);
    renderAll();
    return;
  }

  if (wiringFrom) {
    const candidate = findPinNear(mouseWorld2d.x, mouseWorld2d.y, 18);
    snapTarget = candidate && candidate.id !== wiringFrom.id ? candidate : null;
    renderAll();
    return;
  }

  const prevPin = hoveredPin ? hoveredPin.id : null;
  const prevNode = hoveredNodeId;
  const prevWire = hoveredWireIndex;

  hoveredPin = findPinNear(mouseWorld2d.x, mouseWorld2d.y, 13);
  hoveredNodeId = null;
  if (!hoveredPin) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (mouseWorld2d.x >= n.x && mouseWorld2d.x <= n.x + n.w && mouseWorld2d.y >= n.y && mouseWorld2d.y <= n.y + n.h) {
        hoveredNodeId = n.id;
        break;
      }
    }
  }

  const pinMap = new Map(getAllPins().map((p) => [p.id, p]));
  hoveredWireIndex = !hoveredPin && hoveredNodeId === null ? findHoveredWire(mouseWorld2d.x, mouseWorld2d.y, pinMap) : -1;

  if (hoveredPin) canvas2d.style.cursor = "crosshair";
  else if (hoveredNodeId !== null) canvas2d.style.cursor = "grab";
  else if (hoveredWireIndex !== -1) canvas2d.style.cursor = "pointer";
  else canvas2d.style.cursor = spaceDown ? "grab" : "default";

  if ((hoveredPin ? hoveredPin.id : null) !== prevPin || hoveredNodeId !== prevNode || hoveredWireIndex !== prevWire) {
    renderAll();
  }
});

canvas2d.addEventListener("mouseup", (e) => {
  if (isPanning2D) {
    isPanning2D = false;
    canvas2d.style.cursor = spaceDown ? "grab" : "default";
    return;
  }

  const rect = canvas2d.getBoundingClientRect();
  const wPos = screenToWorld2D(e.clientX - rect.left, e.clientY - rect.top);

  if (draggingNode && !hasMoved) {
    if (draggingNode.type === "BUTTON") {
      draggingNode.pressed = !draggingNode.pressed;
      evaluateCircuit();
    } else if (draggingNode.type === "POT") {
      stepPotentiometer(draggingNode);
      evaluateCircuit();
    } else if (draggingNode.type === "ULTRASONIC") {
      stepUltrasonicDistance(draggingNode);
      evaluateCircuit();
    }
  }

  if (wiringFrom) {
    const target = snapTarget || findPinNear(wPos.x, wPos.y, 18);
    if (target && target.id !== wiringFrom.id) {
      const exists = wires.some(
        (w) => (w.from === wiringFrom.id && w.to === target.id) || (w.from === target.id && w.to === wiringFrom.id)
      );
      if (!exists) {
        saveHistory();
        wires.push({ from: wiringFrom.id, to: target.id });
        evaluateCircuit();
      }
    }
  }

  draggingNode = null;
  wiringFrom = null;
  snapTarget = null;
  renderAll();
});

canvas2d.addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = canvas2d.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  const nextZoom = clamp(view2d.zoom * factor, 0.45, 2.2);
  view2d.x = sx - (sx - view2d.x) * (nextZoom / view2d.zoom);
  view2d.y = sy - (sy - view2d.y) * (nextZoom / view2d.zoom);
  view2d.zoom = nextZoom;
  renderAll();
}, { passive: false });

canvas2d.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const rect = canvas2d.getBoundingClientRect();
  const wPos = screenToWorld2D(e.clientX - rect.left, e.clientY - rect.top);

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (wPos.x >= n.x && wPos.x <= n.x + n.w && wPos.y >= n.y && wPos.y <= n.y + n.h) {
      saveHistory();
      wires = wires.filter((w) => !w.from.startsWith(`NODE_${n.id}_`) && !w.to.startsWith(`NODE_${n.id}_`));
      nodes.splice(i, 1);
      hoveredNodeId = null;
      hoveredPin = null;
      evaluateCircuit();
      renderAll();
      return;
    }
  }
});

canvas3d.addEventListener("mousedown", (e) => {
  isOrbiting = true;
  orbitMoved = false;
  orbitStart = { x: e.clientX, y: e.clientY };
});

canvas3d.addEventListener("mousemove", (e) => {
  const rect = canvas3d.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const tip = document.getElementById("tooltip-3d");

  if (!isOrbiting) {
    let found = null;
    for (const hit of screenHitTargets3D) {
      if (Math.hypot(sx - hit.sx, sy - hit.sy) <= hit.r) {
        found = hit;
        break;
      }
    }
    if (found) {
      tip.textContent = found.label;
      tip.style.left = `${sx + 14}px`;
      tip.style.top = `${sy + 14}px`;
      tip.classList.remove("hidden");
    } else {
      tip.classList.add("hidden");
    }
  } else {
    tip.classList.add("hidden");
  }
});

window.addEventListener("mousemove", (e) => {
  if (!isOrbiting) return;
  const dx = e.clientX - orbitStart.x;
  const dy = e.clientY - orbitStart.y;
  if (Math.hypot(dx, dy) > 4) orbitMoved = true;
  cam.yaw += dx * 0.008;
  cam.pitch = clamp(cam.pitch + dy * 0.008, 0.18, 1.35);
  orbitStart = { x: e.clientX, y: e.clientY };
  renderAll();
});

window.addEventListener("mouseup", (e) => {
  if (isOrbiting && !orbitMoved) {
    const rect = canvas3d.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    for (const hit of screenHitTargets3D) {
      if (Math.hypot(sx - hit.sx, sy - hit.sy) <= hit.r) {
        const targetNode = nodes.find((n) => n.id === hit.id);
        if (targetNode) {
          if (targetNode.type === "BUTTON") targetNode.pressed = !targetNode.pressed;
          if (targetNode.type === "POT") stepPotentiometer(targetNode);
          if (targetNode.type === "ULTRASONIC") stepUltrasonicDistance(targetNode);
          evaluateCircuit();
          renderAll();
        }
        break;
      }
    }
  }
  isOrbiting = false;
});

canvas3d.addEventListener("wheel", (e) => {
  e.preventDefault();
  cam.zoom = clamp(cam.zoom * (e.deltaY < 0 ? 1.08 : 0.92), 0.55, 2.1);
  renderAll();
}, { passive: false });

document.getElementById("btn-reset-view").addEventListener("click", () => {
  view2d = { x: 0, y: 0, zoom: 1 };
  cam = { yaw: 0.44, pitch: 0.56, zoom: 1.02 };
  renderAll();
});

function stopArduinoCode() {
  arduinoState.running = false;
  arduinoState.runToken++;
  document.getElementById("mcu-status-dot").classList.remove("active");
  initArduinoPins();
  evaluateCircuit();
  renderAll();
}

function getActiveUltrasonicCm() {
  const activeSensor = nodes.find((n) => n.type === "ULTRASONIC" && n.powered);
  return activeSensor ? activeSensor.distanceCm : 0;
}

function transpileArduinoToAsyncJs(code) {
  let body = code
    .replace(/\b(int|long|float|double|bool|boolean|byte|String|const)\s+/g, "let ")
    .replace(/void\s+setup\s*\(\s*\)/g, "async function setup()")
    .replace(/void\s+loop\s*\(\s*\)/g, "async function loop()")
    .replace(/\bdelay\s*\(/g, "await __delay(")
    .replace(/\bdigitalWrite\s*\(/g, "__digitalWrite(")
    .replace(/\bdigitalRead\s*\(/g, "__digitalRead(")
    .replace(/\banalogRead\s*\(/g, "__analogRead(")
    .replace(/\bpulseIn\s*\(/g, "__pulseIn(")
    .replace(/\bultrasonicReadCm\s*\(/g, "__ultrasonicReadCm(")
    .replace(/\bservoWrite\s*\(/g, "__servoWrite(")
    .replace(/\btone\s*\(/g, "__tone(")
    .replace(/\bnoTone\s*\(/g, "__noTone(")
    .replace(/\bpinMode\s*\(/g, "__pinMode(")
    .replace(/Serial\.begin\s*\(/g, "__serialBegin(")
    .replace(/Serial\.println\s*\(/g, "__serialPrintln(")
    .replace(/Serial\.print\s*\(/g, "__serialPrintln(");

  return `
    const HIGH = 1, LOW = 0, INPUT = 0, OUTPUT = 1, INPUT_PULLUP = 2;
    const A0 = "A0";
    ${body}
    if (typeof setup === "function") await setup();
    while (__isRunning()) {
      if (typeof loop === "function") {
        await loop();
      }
      await __delay(25);
    }
  `;
}

async function runArduinoCode() {
  stopArduinoCode();
  const token = ++arduinoState.runToken;
  arduinoState.running = true;
  document.getElementById("mcu-status-dot").classList.add("active");
  evaluateCircuit();
  renderAll();

  const resolvePin = (p) => (typeof p === "string" ? p.toUpperCase() : `D${p}`);
  const isRunning = () => arduinoState.running && arduinoState.runToken === token;

  const runtimeApi = {
    __isRunning: isRunning,
    __delay: (ms) => new Promise((r) => setTimeout(r, Math.min(5000, Math.max(10, Number(ms) || 10)))),
    __pinMode: () => {},
    __serialBegin: (baud) => appendSerial(`Serial başlatıldı (${baud} baud)`),
    __serialPrintln: (val) => appendSerial(String(val)),
    __digitalWrite: (p, val) => {
      if (!isRunning()) return;
      arduinoState.pins[resolvePin(p)] = val ? 1 : 0;
      evaluateCircuit();
      renderAll();
    },
    __digitalRead: (p) => {
      const k = resolvePin(p);
      return (arduinoState.inputReads[k] || 0) > 0.5 ? 1 : 0;
    },
    __analogRead: (p) => {
      const k = resolvePin(p);
      return Math.round((arduinoState.inputReads[k] || 0) * 1023);
    },
    __pulseIn: (p) => {
      const k = resolvePin(p);
      const hasSignal = (arduinoState.inputReads[k] || 0) > 0.02;
      if (!hasSignal) return 0;
      return Math.round(getActiveUltrasonicCm() * 58);
    },
    __ultrasonicReadCm: () => getActiveUltrasonicCm(),
    __servoWrite: (p, deg) => {
      if (!isRunning()) return;
      const k = resolvePin(p);
      arduinoState.pins[k] = 1;
      arduinoState.servoAngles[k] = clamp(Number(deg) || 0, 0, 180);
      evaluateCircuit();
      renderAll();
    },
    __tone: (p, freq) => {
      if (!isRunning()) return;
      const k = resolvePin(p);
      arduinoState.pins[k] = 1;
      arduinoState.toneFreq[k] = Number(freq) || 440;
      evaluateCircuit();
      renderAll();
    },
    __noTone: (p) => {
      if (!isRunning()) return;
      const k = resolvePin(p);
      arduinoState.pins[k] = 0;
      delete arduinoState.toneFreq[k];
      evaluateCircuit();
      renderAll();
    },
    map: (val, inMin, inMax, outMin, outMax) => {
      return Math.round(((val - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin);
    }
  };

  try {
    const jsCode = transpileArduinoToAsyncJs(document.getElementById("arduino-code").value);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const runner = new AsyncFunction(...Object.keys(runtimeApi), jsCode);
    await runner(...Object.values(runtimeApi));
  } catch (err) {
    appendSerial(`Derleme/Çalışma Hatası: ${err.message}`);
    stopArduinoCode();
  }
}

document.getElementById("btn-run-code").addEventListener("click", () => {
  runArduinoCode();
  showToast("Arduino kodu derlendi ve çalıştırıldı");
});

document.getElementById("btn-stop-code").addEventListener("click", () => {
  stopArduinoCode();
  showToast("Arduino durduruldu");
});

document.querySelectorAll(".tool-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const offset = (nodes.length % 6) * 20;
    createNode(btn.dataset.type, 240 + offset, 90 + offset, true);
    renderAll();
  });
});

document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && document.activeElement.tagName !== "TEXTAREA") {
    spaceDown = true;
    canvas2d.style.cursor = "grab";
  }

  if (document.activeElement.tagName === "TEXTAREA") return;

  if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const ch = e.key.toUpperCase();
    if (ch === "S" || ch === "D") {
      sdKeyBuffer = (sdKeyBuffer + ch).slice(-2);
      if (sdKeyBuffer === "SD") {
        sdKeyBuffer = "";
        revealSignatureBadge();
        return;
      }
    }
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
    return;
  }

  if (e.key === "Delete" || e.key === "Backspace") {
    if (hoveredWireIndex !== -1 && wires[hoveredWireIndex]) {
      saveHistory();
      wires.splice(hoveredWireIndex, 1);
      hoveredWireIndex = -1;
      evaluateCircuit();
      renderAll();
      showToast("Kablo silindi");
    }
    return;
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey && KEY_MAP[e.key]) {
    const offset = (nodes.length % 6) * 20;
    createNode(KEY_MAP[e.key], 240 + offset, 90 + offset, true);
    renderAll();
  }
});

document.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceDown = false;
    canvas2d.style.cursor = "default";
  }
  if (e.key === "Shift") sdKeyBuffer = "";
});

document.getElementById("btn-clear").addEventListener("click", () => {
  saveHistory();
  stopArduinoCode();
  nodes = [];
  wires = [];
  nextId = 1;
  smokeParticles = [];
  soundWaves = [];
  hoveredWireIndex = -1;
  evaluateCircuit();
  renderAll();
});

document.getElementById("btn-export-json").addEventListener("click", () => {
  const payload = JSON.stringify({
    engine: "SD-Core",
    signature: `0x${SD_ENGINE_SIG.toString(16).toUpperCase()}`,
    hasBreadboard,
    code: document.getElementById("arduino-code").value,
    nodes,
    wires,
    nextId
  }, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "protolab-3d-v2.json";
  a.click();
  URL.revokeObjectURL(url);
  showToast("Proje JSON olarak indirildi");
});

document.getElementById("btn-import-json").addEventListener("click", () => {
  document.getElementById("json-file-input").click();
});

document.getElementById("json-file-input").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      stopArduinoCode();
      saveHistory();
      nodes = data.nodes || [];
      wires = data.wires || [];
      nextId = data.nextId || 1;
      if (data.code) document.getElementById("arduino-code").value = data.code;
      setBreadboardState(Boolean(data.hasBreadboard), false);
      showToast("Proje yüklendi");
    } catch {
      showToast("Geçersiz JSON dosyası");
    }
  };
  reader.readAsText(file);
  e.target.value = "";
});

function loadPreset(name) {
  stopArduinoCode();
  document.getElementById("serial-output").innerHTML = "";
  nodes = [];
  wires = [];
  nextId = 1;
  smokeParticles = [];
  soundWaves = [];
  hoveredWireIndex = -1;
  view2d = { x: 0, y: 0, zoom: 1 };

  if (name === "arduino-blink") {
    setBreadboardState(false, false);
    const res = createNode("RESISTOR", 220, 120, false);
    const led = createNode("LED_GREEN", 360, 120, false);
    wires.push(
      { from: "ARD_D13", to: `NODE_${res.id}_A` },
      { from: `NODE_${res.id}_B`, to: `NODE_${led.id}_POS` },
      { from: `NODE_${led.id}_NEG`, to: "ARD_GND" }
    );
    document.getElementById("arduino-code").value = `int ledPin = 13;\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(ledPin, OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(ledPin, HIGH);\n  Serial.println("LED Yandi");\n  delay(600);\n  digitalWrite(ledPin, LOW);\n  Serial.println("LED Sondu");\n  delay(600);\n}`;
    runArduinoCode();
  } else if (name === "arduino-button") {
    setBreadboardState(true, false);
    const btn = createNode("BUTTON", 240, 100, false);
    const res = createNode("RESISTOR", 240, 220, false);
    const led = createNode("LED_RED", 380, 220, false);
    wires.push(
      { from: "ARD_5V", to: "BB_VCC_0" },
      { from: "ARD_GND", to: "BB_GND_0" },
      { from: "BB_VCC_1", to: `NODE_${btn.id}_A` },
      { from: `NODE_${btn.id}_B`, to: "ARD_D2" },
      { from: "ARD_D12", to: `NODE_${res.id}_A` },
      { from: `NODE_${res.id}_B`, to: `NODE_${led.id}_POS` },
      { from: `NODE_${led.id}_NEG`, to: "BB_GND_3" }
    );
    document.getElementById("arduino-code").value = `void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n  int durum = digitalRead(2);\n  if (durum == HIGH) {\n    digitalWrite(12, HIGH);\n    Serial.println("Buton BASILI -> LED Acik");\n  } else {\n    digitalWrite(12, LOW);\n  }\n  delay(120);\n}`;
    runArduinoCode();
  } else if (name === "arduino-pot-servo") {
    setBreadboardState(true, false);
    const pot = createNode("POT", 240, 100, false);
    const srv = createNode("SERVO", 240, 230, false);
    pot.potValue = 0.7;
    wires.push(
      { from: "ARD_5V", to: "BB_VCC_0" },
      { from: "ARD_GND", to: "BB_GND_0" },
      { from: "BB_VCC_1", to: `NODE_${pot.id}_VCC` },
      { from: "BB_GND_1", to: `NODE_${pot.id}_GND` },
      { from: `NODE_${pot.id}_SIG`, to: "ARD_A0" },
      { from: "ARD_D9", to: `NODE_${srv.id}_SIG` },
      { from: "BB_VCC_2", to: `NODE_${srv.id}_VCC` },
      { from: "BB_GND_2", to: `NODE_${srv.id}_GND` }
    );
    document.getElementById("arduino-code").value = `void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n  int deger = analogRead(A0);\n  int aci = map(deger, 0, 1023, 0, 180);\n  servoWrite(9, aci);\n  Serial.println("Servo Aci: " + aci);\n  delay(250);\n}`;
    runArduinoCode();
  } else if (name === "arduino-bb-alarm") {
    setBreadboardState(true, false);
    const led1 = createNode("LED_RED", 230, 100, false);
    const led2 = createNode("LED_GREEN", 370, 100, false);
    const buz = createNode("BUZZER", 300, 230, false);
    wires.push(
      { from: "ARD_GND", to: "BB_GND_0" },
      { from: "ARD_D12", to: `NODE_${led1.id}_POS` },
      { from: `NODE_${led1.id}_NEG`, to: "BB_GND_1" },
      { from: "ARD_D11", to: `NODE_${led2.id}_POS` },
      { from: `NODE_${led2.id}_NEG`, to: "BB_GND_3" },
      { from: "ARD_D8", to: `NODE_${buz.id}_POS` },
      { from: `NODE_${buz.id}_NEG`, to: "BB_GND_2" }
    );
    document.getElementById("arduino-code").value = `void setup() {\n  Serial.begin(9600);\n}\n\nvoid loop() {\n  digitalWrite(12, HIGH);\n  digitalWrite(11, LOW);\n  tone(8, 880);\n  Serial.println("ALARM: Kirmizi");\n  delay(350);\n  digitalWrite(12, LOW);\n  digitalWrite(11, HIGH);\n  tone(8, 520);\n  Serial.println("ALARM: Yesil");\n  delay(350);\n}`;
    runArduinoCode();
  } else if (name === "battery-circuit") {
    setBreadboardState(false, false);
    const bat = createNode("BATTERY", 220, 140, false);
    const btn = createNode("BUTTON", 340, 100, false);
    const res = createNode("RESISTOR", 340, 220, false);
    const led = createNode("LED_GREEN", 480, 160, false);
    btn.pressed = true;
    wires.push(
      { from: `NODE_${bat.id}_VCC`, to: `NODE_${btn.id}_A` },
      { from: `NODE_${btn.id}_B`, to: `NODE_${res.id}_A` },
      { from: `NODE_${res.id}_B`, to: `NODE_${led.id}_POS` },
      { from: `NODE_${led.id}_NEG`, to: `NODE_${bat.id}_GND` }
    );
  } else if (name === "arduino-hcsr04-rgb") {
    setBreadboardState(true, false);
    const us = createNode("ULTRASONIC", 230, 90, false);
    const rgb = createNode("RGB_LED", 390, 140, false);
    us.distanceCm = 25;
    wires.push(
      { from: "ARD_5V", to: "BB_VCC_0" },
      { from: "ARD_GND", to: "BB_GND_0" },
      { from: "BB_VCC_1", to: `NODE_${us.id}_VCC` },
      { from: "BB_GND_1", to: `NODE_${us.id}_GND` },
      { from: "ARD_D7", to: `NODE_${us.id}_TRIG` },
      { from: `NODE_${us.id}_ECHO`, to: "ARD_D6" },
      { from: "ARD_D11", to: `NODE_${rgb.id}_R` },
      { from: "ARD_D10", to: `NODE_${rgb.id}_G` },
      { from: "ARD_D9", to: `NODE_${rgb.id}_B` },
      { from: `NODE_${rgb.id}_GND`, to: "BB_GND_3" }
    );
    document.getElementById("arduino-code").value = `int trigPin = 7;\nint echoPin = 6;\n\nvoid setup() {\n  Serial.begin(9600);\n  pinMode(trigPin, OUTPUT);\n  pinMode(echoPin, INPUT);\n}\n\nvoid loop() {\n  digitalWrite(trigPin, HIGH);\n  delay(10);\n  digitalWrite(trigPin, LOW);\n  int sure = pulseIn(echoPin, HIGH);\n  int mesafe = sure / 58;\n  Serial.println("Mesafe (cm): " + mesafe);\n  if (mesafe < 30) {\n    digitalWrite(11, HIGH);\n    digitalWrite(10, LOW);\n    digitalWrite(9, LOW);\n  } else if (mesafe < 90) {\n    digitalWrite(11, LOW);\n    digitalWrite(10, HIGH);\n    digitalWrite(9, LOW);\n  } else {\n    digitalWrite(11, LOW);\n    digitalWrite(10, LOW);\n    digitalWrite(9, HIGH);\n  }\n  delay(350);\n}`;
    runArduinoCode();
  }

  evaluateCircuit();
  renderAll();
}

document.getElementById("preset-select").addEventListener("change", (e) => {
  if (!e.target.value) return;
  loadPreset(e.target.value);
  e.target.value = "";
});

verifyEngineSignature();
resizeCanvases();
loadPreset("arduino-hcsr04-rgb");
requestAnimationFrame(animationLoop);