const ExtComponents = {};
function registerComponent(def) {
  ExtComponents[def.type] = def;
}

const ArduinoDevices = {
  handlers: {},
  register(kind, handler) {
    this.handlers[kind] = handler;
  },
  call(kind, key, op, args, runCtx) {
    const h = this.handlers[kind];
    return h ? h.call(key, op, args, runCtx) : 0;
  },
  reset() {
    for (const h of Object.values(this.handlers)) h.reset?.();
  }
};

const SD_ENGINE_SIG = (0x53 << 8) | 0x44;
const SD_AUTHOR = String.fromCharCode(83, 97, 108, 105, 104, 32, 68, 252, 122, 101, 110, 108, 105);

function verifyEngineSignature() {
  if (((SD_ENGINE_SIG >> 8) & 0xff) === 0x53 && (SD_ENGINE_SIG & 0xff) === 0x44) {
    console.log(
      `%c SD %c ProtoLab 3D v3.0 • Engineered by ${SD_AUTHOR} [0x${SD_ENGINE_SIG.toString(16).toUpperCase()}] `,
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
const view3d = { width: 0, height: 0 };

const GRID = 20;
const RESISTOR_STEPS = [220, 1000, 10000];
const ARDUINO_PINS = ["5V", "GND", "A0", "D13", "D12", "D11", "D10", "D9", "D8", "D7", "D6", "D5", "D4", "D3", "D2", "A1", "A2", "A3", "A4", "A5"];
const ANALOG_PINS = ["A0", "A1", "A2", "A3", "A4", "A5"];

let nodes = [];
let wires = [];
let nextId = 1;
let hasBreadboard = false;
let showLabels = true;
let selectedNodeId = null;
let wireColorMode = "auto";
let historyStack = [];
let redoStack = [];
let toastTimer = null;
let serialQueue = [];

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

let paletteDragType = null;
let paletteDropPreview = null;

let cam = { yaw: 0.44, pitch: 0.56, zoom: 1.02, panX: 0, panY: 0 };
let isOrbiting = false;
let isPanning3D = false;
let orbitStart = { x: 0, y: 0 };
let panStart3D = { x: 0, y: 0 };
let orbitMoved = false;
let smokeParticles = [];
let soundWaves = [];
let screenHitTargets3D = [];

let audioEnabled = false;
let audioCtx = null;
let buzzerOsc = null;
let buzzerGain = null;

let simSpeed = 1;
let viewMode = "split";
let scopeSamples = [];
let scopeLastSampleTime = 0;

function syncScopeBoxPosition() {
  const scopeBox = document.getElementById("sd-scope-box");
  const drawer = document.getElementById("code-drawer");
  if (!scopeBox) return;
  const drawerOpen = drawer && !drawer.classList.contains("hidden");
  scopeBox.style.right = (viewMode !== "split" && drawerOpen) ? "362px" : "12px";
}

function cycleSimSpeed() {
  const order = [1, 2, 0.5];
  const idx = order.indexOf(simSpeed);
  simSpeed = order[(idx + 1) % order.length];
  const btn = document.getElementById("sd-speed-btn");
  if (btn) btn.textContent = `Hız: ${simSpeed}x`;
  showToast(`Simülasyon hızı: ${simSpeed}x`);
}

function cycleViewMode() {
  const order = ["split", "only2d", "only3d"];
  const labels = {
    split: "Görünüm: 2D+3D",
    only2d: "Görünüm: Sadece 2D",
    only3d: "Görünüm: Sadece 3D"
  };

  viewMode = order[(order.indexOf(viewMode) + 1) % order.length];

  const workspace = document.querySelector(".workspace");
  if (workspace) {
    workspace.setAttribute("data-view-mode", viewMode);
  }

  const btn = document.getElementById("sd-viewmode-btn");
  if (btn) btn.textContent = labels[viewMode];

  syncScopeBoxPosition();
  resizeCanvases();
  requestAnimationFrame(() => resizeCanvases());
  showToast(labels[viewMode]);
}

function saveQuickSlot() {
  try {
    const snapData = {
      hasBreadboard,
      showLabels,
      wireColorMode,
      code: document.getElementById("arduino-code")?.value || "",
      nodes,
      wires,
      nextId,
      savedAt: new Date().toLocaleTimeString("tr-TR")
    };
    localStorage.setItem("protolab3d_quick_save_v1", JSON.stringify(snapData));
    showToast(`Hızlı kayıt alındı (${snapData.savedAt})`);
  } catch {
    showToast("Tarayıcı kaydı alınamadı");
  }
}

function loadQuickSlot() {
  try {
    const raw = localStorage.getItem("protolab3d_quick_save_v1");
    if (!raw) {
      showToast("Kayıtlı devre bulunamadı");
      return;
    }
    const data = JSON.parse(raw);
    stopArduinoCode();
    saveHistory();
    nodes = data.nodes || [];
    wires = data.wires || [];
    nextId = data.nextId || 1;
    selectedNodeId = nodes.length ? nodes[nodes.length - 1].id : null;
    wireColorMode = data.wireColorMode || "auto";
    const wc = document.getElementById("wire-color-select");
    if (wc) wc.value = wireColorMode;
    const ac = document.getElementById("arduino-code");
    if (ac && typeof data.code === "string") {
      ac.value = data.code;
      updateCodeDiagnosticsUI();
    }
    setLabelsState(data.showLabels ?? true, false);
    setBreadboardState(Boolean(data.hasBreadboard), false);
    evaluateCircuit();
    renderAll();
    showToast("Hızlı kayıt geri yüklendi");
  } catch {
    showToast("Kayıt verisi okunamadı");
  }
}

const { transpileArduinoToAsyncJs, analyzeArduinoCodeLines } = (() => {
const PREC = [["||"],["&&"],["|"],["^"],["&"],["==","!="],["<",">","<=",">="],["<<",">>"],["+","-"],["*","/","%"]];
const BASE = { void:"v", int:"i", long:"i", short:"i", byte:"i", word:"i", size_t:"i", uint8_t:"i", uint16_t:"i", uint32_t:"i", int16_t:"i", int32_t:"i", bool:"i", boolean:"i", float:"f", double:"f", char:"s", String:"s" };
const LCD_METHODS = "init begin backlight noBacklight display noDisplay clear home setCursor print write cursor noCursor blink noBlink scrollDisplayLeft scrollDisplayRight createChar setBacklight";
const QUAL = ["const","static","volatile","unsigned","signed"];
const CONSTS = ["HIGH","LOW","INPUT","OUTPUT","INPUT_PULLUP","A0","A1","A2","A3","A4","A5","LED_BUILTIN","HEX","BIN","DEC","OCT","PI","TWO_PI","HALF_PI","MSBFIRST","LSBFIRST","RISING","FALLING","CHANGE","DHT11","DHT21","DHT22","NULL"];
const API = { sqrt:"f", pow:"f", sin:"f", cos:"f", tan:"f", asin:"f", acos:"f", atan:"f", atan2:"f", log:"f", log10:"f", exp:"f", round:"i", floor:"i", ceil:"i", sq:"?", radians:"f", degrees:"f", isnan:"i", isDigit:"i", isAlpha:"i", isAlphaNumeric:"i", isUpperCase:"i", isLowerCase:"i", isSpace:"i", isPunct:"i", toupper:"s", tolower:"s", lowByte:"i", highByte:"i", bitRead:"i", bit:"i", delayMicroseconds:"v", randomSeed:"v", digitalPinToInterrupt:"i", attachInterrupt:"v", detachInterrupt:"v", noInterrupts:"v", interrupts:"v", yield:"v", analogReference:"v", delay:"v", pinMode:"v", digitalWrite:"v", analogWrite:"v", digitalRead:"i", analogRead:"i", pulseIn:"i", ultrasonicReadCm:"f", servoWrite:"v", tone:"v", noTone:"v", map:"i", millis:"i", micros:"i", min:"?", max:"?", abs:"?", constrain:"?", random:"i" };
const RE = /\/\/.*|\/\*[\s\S]*?\*\/|(\n)|[ \t\r]+|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+')|(0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+\.?\d*|\.\d+)(?:[eE]-?\d+)?)[uUlLfF]*|([A-Za-z_]\w*)|(<<=|>>=|\+\+|--|&&|\|\||<<|>>|[-+*\/%&|^!=<>]=|->|::|[-+*\/%&|^!~=<>?:;,.(){}\[\]#])|(.)/g;

function lex(src) {
  let line = 1; const out = [];
  for (const m of src.matchAll(RE)) {
    const [all, nl, str, num, id, op, bad] = m;
    if (bad) throw { line, message: `Beklenmeyen karakter: ${bad}` };
    const k = str ? "str" : num ? "num" : id ? "id" : op ? "op" : null;
    if (k) out.push({ k, v: num || all, line });
    line += all.split("\n").length - 1;
  }
  return out;
}

function preprocess(src) {
  const macros = {};
  const body = src.replace(/\\\r?\n/g, " ").replace(/^[ \t]*#(.*)$/gm, (_, d) => {
    const m = d.match(/^\s*define\s+(\w+)(\(([^)]*)\))?(.*)$/);
    if (m) macros[m[1]] = { params: m[2] ? m[3].split(",").map((s) => s.trim()) : null, body: lex(m[4]) };
    return "";
  });
  const expand = (toks, seen) => {
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i], mac = t.k === "id" && !seen.has(t.v) && Object.hasOwn(macros, t.v) && macros[t.v];
      if (!mac || (mac.params && toks[i + 1]?.v !== "(")) { out.push(t); continue; }
      let rep = mac.body;
      if (mac.params) {
        const args = [[]]; let depth = 0;
        for (i += 2; i < toks.length && !(depth === 0 && toks[i].v === ")"); i++) {
          const v = toks[i].v;
          if (v === "(") depth++; if (v === ")") depth--;
          if (v === "," && !depth) args.push([]); else args.at(-1).push(toks[i]);
        }
        rep = rep.flatMap((b) => args[mac.params.indexOf(b.v)] || [b]);
      }
      out.push(...expand(rep.map((b) => ({ ...b, line: t.line })), new Set([...seen, t.v])));
    }
    return out;
  };
  return expand(lex(body), new Set());
}

function compile(src) {
  const T = preprocess(src);
  let p = 0, uid = 0;
  const LCD_M = LCD_METHODS.split(" ");
  const types = {
    Servo: { lib: true, fields: {}, methods: { attach: "v", write: "v", read: "i", detach: "v", writeMicroseconds: "v" } },
    LiquidCrystal_I2C: { lib: true, fields: {}, methods: Object.fromEntries(LCD_M.map((m) => [m, "v"])) },
    DHT: { lib: true, fields: {}, methods: { begin: "v", readTemperature: "f", readHumidity: "f" } }
  };
  const alias = new Set(), enumVals = {};
  const funcs = {}, scopes = [{}];
  const peek = (n = 0) => T[p + n]?.v;
  const fail = (message) => { throw { line: (T[p] || T.at(-1))?.line || 1, message }; };
  const next = () => T[p++] || fail("Kod beklenmedik şekilde bitti");
  const eat = (v) => peek() === v && !!++p;
  const need = (v) => eat(v) || fail(`'${v}' bekleniyordu`);
  const isType = (v) => Object.hasOwn(BASE, v) || Object.hasOwn(types, v) || QUAL.includes(v) || alias.has(v) || v === "LiquidCrystal";
  const ident = () => { const t = next(); if (t.k !== "id") { p--; fail("İsim bekleniyordu"); } return t.v; };
  const type = () => {
    let q = false, base;
    while (QUAL.includes(peek())) { q = true; p++; }
    if (peek() === "LiquidCrystal") fail("Paralel LiquidCrystal desteklenmiyor, LiquidCrystal_I2C kullanın");
    if (alias.has(peek())) { p++; base = "int"; }
    else if (Object.hasOwn(BASE, peek()) || Object.hasOwn(types, peek())) base = next().v;
    else if (q) base = "int"; else fail("Tür bekleniyordu");
    while (["int", "long"].includes(peek())) p++;
    return Object.hasOwn(BASE, base) ? BASE[base] : base;
  };
  const lookup = (n) => { for (let i = scopes.length - 1; i >= 0; i--) if (Object.hasOwn(scopes[i], n)) return scopes[i][n]; };
  const scoped = (fn) => { scopes.push({}); const r = fn(); scopes.pop(); return r; };
  const listE = (end) => { const a = []; while (!eat(end)) { a.push(expr()); if (peek() !== end) need(","); } return a; };
  const list = (end) => listE(end).map((x) => x.js);
  const cast = (t, e) => (t === "i" && e.t !== "i" ? (e.t === "s" ? `__ord(${e.js})` : `__int(${e.js})`) : t === "s" && e.t === "i" ? `String.fromCharCode(${e.js})` : e.js);
  const fx = (e) => (e.t === "f" ? `__fmt(${e.js},"f")` : e.js);
  const E = (js, t = "i", extra) => ({ js, t, ...extra });

  function primary() {
    const t = next();
    if (t.k === "num") return E(String(Number(t.v)), /^0[xXbB]/.test(t.v) || !/[.eE]/.test(t.v) ? "i" : "f");
    if (t.k === "str") return E(t.v[0] === "'" ? JSON.stringify(eval(t.v)) : t.v, "s");
    if (t.v === "(") {
      if (isType(peek())) { const ty = type(); need(")"); return E(cast(ty, unary()), ty); }
      const e = expr(); need(")"); return E(`(${e.js})`, e.t, { dims: e.dims });
    }
    const n = t.v;
    if (n === "true" || n === "false") return E(n);
    if (n === "sizeof") { need("("); if (isType(peek())) { type(); need(")"); return E("1"); } const e = expr(); need(")"); return E(e.dims ? `${e.js}.length` : "1"); }
    if (t.k !== "id") { p--; fail(`Beklenmeyen '${n}'`); }
    if (n === "String" && eat("(")) { const a = listE(")"); return E(`String(__fmt(${a[0].js},"${a[0].t}"${a[1] ? `,${a[1].js}` : ""}))`, "s"); }
    if (Object.hasOwn(BASE, n) && eat("(")) { const a = expr(); need(")"); return E(cast(BASE[n], a), BASE[n]); }
    if (n === "Serial") {
      need("."); const m = ident(); need("("); const a = listE(")");
      const SER = { begin: "v", end: "v", flush: "v", setTimeout: "v", print: "v", println: "v", write: "i", available: "i", read: "i", peek: "i", parseInt: "i", parseFloat: "f", readString: "s", readStringUntil: "s" };
      if (!Object.hasOwn(SER, m)) fail(`Serial.${m} desteklenmiyor`);
      const args = m === "print" || m === "println" ? (a.length ? `__fmt(${a[0].js},"${a[0].t}"${a[1] ? `,${a[1].js}` : ""})` : "") : a.map((x) => x.js).join(",");
      return E(`__S.${m}(${args})`, SER[m]);
    }
    if (n === "F" && peek() === "(") { p++; const e = expr(); need(")"); return e; }
    const v = lookup(n);
    if (v) return E(v.member ? `this.u_${n}` : `u_${n}`, v.t, { dims: v.dims, lv: true });
    if (Object.hasOwn(enumVals, n)) return E(String(enumVals[n]));
    if (funcs[n] && peek() !== "(") return E(`u_${n}`);
    if (peek() === "(") {
      p++; const ae = listE(")"), a = ae.map((x) => x.js).join(",");
      if (funcs[n]) return E(`(await ${funcs[n].member ? "this." : ""}u_${n}(${a}))`, funcs[n].t);
      if (types[n]) return E(types[n].lib ? `new __${n}(${a})` : `new u_${n}(${a})`, n);
      if (Object.hasOwn(API, n)) return E(n === "delay" ? `await __delay(${a})` : `__${n}(${a})`, API[n] === "?" ? (ae.every((x) => x.t === "i") ? "i" : "f") : API[n]);
    }
    if (CONSTS.includes(n)) return E(n, n === "PI" || n === "TWO_PI" || n === "HALF_PI" ? "f" : "i");
    p--; fail(`Tanımsız isim: '${n}'`);
  }

  function postfix() {
    let e = primary();
    for (;;) {
      if (eat("[")) {
        const i = expr(); need("]");
        const dims = e.dims > 1 ? e.dims - 1 : 0;
        e = E(`${e.js}[${i.js}]`, e.t, { dims, lv: true });
      } else if (eat(".")) {
        const m = ident(), c = types[e.t];
        if (eat("(")) {
          const ae = listE(")"), a = ae.map((x) => x.js).join(",");
          if (c) {
            if (!Object.hasOwn(c.methods, m)) fail(`'${m}' metodu yok`);
            const la = c.lib && m === "print" && ae.length ? `__fmt(${ae[0].js},"${ae[0].t}"${ae[1] ? `,${ae[1].js}` : ""})` : a;
            e = E(c.lib ? `${e.js}.${m}(${la})` : `(await ${e.js}.u_${m}(${a}))`, c.methods[m]);
          }
          else if (e.t === "s") e = stringMethod(e, m, a);
          else fail("Bu değerin metodu yok");
        } else {
          if (!c || !Object.hasOwn(c.fields, m)) fail(`'${m}' alanı yok`);
          e = E(`${e.js}.u_${m}`, c.fields[m].t, { dims: c.fields[m].dims, lv: true });
        }
      } else if (peek() === "++" || peek() === "--") e = E(e.js + next().v, e.t);
      else return e;
    }
  }

  function stringMethod(e, m, a) {
    const j = e.js, inplace = (f) => E(`(${j} = ${j}.${f}, 0)`);
    switch (m) {
      case "length": return E(`${j}.length`);
      case "toInt": return E(`__int(${j})`);
      case "toFloat": return E(`(Number.parseFloat(${j}) || 0)`, "f");
      case "c_str": return E(j, "s");
      case "charAt": return E(`${j}.charAt(${a})`, "s");
      case "indexOf": return E(`${j}.indexOf(${a})`);
      case "lastIndexOf": return E(`${j}.lastIndexOf(${a})`);
      case "substring": return E(`${j}.substring(${a})`, "s");
      case "equals": return E(`(${j} === ${a})`);
      case "equalsIgnoreCase": return E(`(${j}.toLowerCase() === String(${a}).toLowerCase())`);
      case "startsWith": return E(`(${j}.startsWith(${a}) ? 1 : 0)`);
      case "endsWith": return E(`(${j}.endsWith(${a}) ? 1 : 0)`);
      case "trim": return inplace("trim()");
      case "toUpperCase": return inplace("toUpperCase()");
      case "toLowerCase": return inplace("toLowerCase()");
      case "replace": return inplace(`replaceAll(${a})`);
      case "concat": return E(`(${j} += ${a}, 1)`);
      default: return fail(`String.${m} desteklenmiyor`);
    }
  }

  function unary() {
    if (["!", "-", "+", "~", "++", "--"].includes(peek())) { const o = next().v, e = unary(); return E(`${o} ${e.js}`.replace(/^(\+\+|--) /, "$1"), o === "!" ? "i" : e.t); }
    return postfix();
  }

  function binary(level = 0) {
    if (level === PREC.length) return unary();
    let a = binary(level + 1);
    while (PREC[level].includes(peek())) {
      const o = next().v, b = binary(level + 1);
      const t = level < 8 ? "i" : a.t === "s" || b.t === "s" ? "s" : a.t === "f" || b.t === "f" ? "f" : "i";
      const mix = o === "+" && (a.t === "s" || b.t === "s");
      const js = mix ? `${fx(a)} ${o} ${fx(b)}` : `${a.js} ${o} ${b.js}`;
      a = E(o === "/" && t === "i" ? `__int(${js})` : js, t);
    }
    return a;
  }

  function expr() {
    const a = binary();
    if (eat("?")) { const x = expr(); need(":"); const y = expr(); return E(`${a.js} ? ${x.js} : ${y.js}`, x.t === "f" || y.t === "f" ? "f" : x.t); }
    if (/^([-+*\/%&|^]|<<|>>)?=$/.test(peek() || "")) {
      if (!a.lv) fail("Bu ifadeye atama yapılamaz");
      const o = next().v, b = expr();
      if (a.t === "i" && (o === "/=" || (o !== "=" && b.t === "f"))) return E(`${a.js} = __int(${a.js} ${o.slice(0, -1)} (${b.js}))`, a.t);
      return E(`${a.js} ${o} ${o === "=" ? cast(a.t, b) : b.js}`, a.t);
    }
    return a;
  }

  function init(t) {
    if (!eat("{")) return cast(t, expr());
    const a = []; while (!eat("}")) { a.push(init(t)); if (peek() !== "}") need(","); }
    return types[t] ? `__make(u_${t},[${a}])` : `[${a}]`;
  }

  function declarators(t, member) {
    const out = [];
    do {
      if (peek() === "*" || peek() === "&") fail("İşaretçi ve referans desteklenmiyor");
      const name = ident(), dims = [];
      while (eat("[")) { dims.push(peek() === "]" ? null : expr().js); need("]"); }
      let value;
      if (types[t] && !dims.length && eat("(")) value = types[t].lib ? `new __${t}(${list(")")})` : `new u_${t}(${list(")")})`;
      const isCharText = t === "s" && dims.length && peek() === "=" && T[p + 1]?.k === "str";
      scopes.at(-1)[name] = { t, dims: isCharText ? 0 : dims.length, member };
      if (eat("=")) {
        value = peek() === "{" && !dims.length && !types[t] ? fail("Beklenmeyen '{'") : init(t);
        if (dims.length && !isCharText && dims[0]) value = `__fill(${value},${dims[0]})`;
      } else if (value === undefined) {
        const zero = types[t] ? (types[t].lib ? `new __${t}()` : `new u_${t}()`) : t === "s" ? '""' : "0";
        value = dims.length ? `__array([${dims.map((d) => d ?? 0)}],()=>${zero})` : zero;
      }
      out.push({ name, js: value });
    } while (eat(","));
    return out;
  }

  let inClass = false;
  const stepCall = () => {
    if (inClass || !T[p]) return "";
    const vars = scopes.flatMap((scope) => Object.keys(scope).filter((n) => !scope[n].member).map((n) => `${JSON.stringify(n)}:u_${n}`));
    return `if(window.__dbg)await window.__dbg(${T[p].line},{${vars}});`;
  };
  const block = () => scoped(() => { need("{"); let s = ""; while (!eat("}")) s += stepCall() + statement(); return `{${s}}`; });
  const paren = () => { need("("); const e = expr(); need(")"); return e.js; };
  const loopBody = () => `{await __tick();${statement()}}`;

  function statement() {
    const v = peek();
    if (v === "{") return block();
    if (eat(";")) return ";";
    if (eat("if")) { const c = paren(), a = statement(); return `if(${c})${a}${eat("else") ? ` else ${statement()}` : ""}`; }
    if (eat("while")) { const c = paren(); return `while(${c})${loopBody()}`; }
    if (eat("do")) { const b = loopBody(); need("while"); const c = paren(); need(";"); return `do${b}while(${c});`; }
    if (eat("for")) return scoped(() => {
      need("("); const start = peek() === ";" ? (p++, ";") : statement();
      const c = peek() === ";" ? "" : expr().js; need(";");
      const step = []; while (!eat(")")) { step.push(expr().js); eat(","); }
      return `for(${start}${c};${step})${loopBody()}`;
    });
    if (eat("switch")) { const c = paren(); need("{"); let s = ""; while (!eat("}")) { if (eat("case")) { const e = binary(); need(":"); s += `case ${e.js}:`; } else if (eat("default")) { need(":"); s += "default:"; } else s += statement(); } return `switch(${c}){${s}}`; }
    if (eat("enum")) { enumDef(); return ";"; }
    if (eat("return")) { const e = peek() === ";" ? "" : expr().js; need(";"); return `return ${e};`; }
    if (eat("break") || eat("continue")) { need(";"); return `${v};`; }
    if (isType(v) && peek(1) !== "(") {
      const d = declarators(type()); need(";");
      return `let ${d.map((x) => `u_${x.name}=${x.js}`)};`;
    }
    const e = expr(); need(";"); return `${e.js};`;
  }

  function func(name, t) {
    return scoped(() => {
      const params = [];
      while (!eat(")")) {
        if (peek() === "void" && peek(1) === ")") { p++; continue; }
        const pt = type();
        if (peek() === "*" || peek() === "&") fail("İşaretçi ve referans desteklenmiyor");
        const n = ident(); let dims = 0;
        while (eat("[")) { while (!eat("]")) p++; dims++; }
        scopes.at(-1)[n] = { t: pt, dims };
        params.push(`u_${n}`);
        if (peek() !== ")") need(",");
      }
      if (eat(";")) return null;
      return { params: params.join(","), body: block() };
    });
  }

  function enumDef() {
    eat("class");
    if (peek() !== "{") alias.add(ident());
    need("{");
    let v = 0;
    while (!eat("}")) {
      const id = ident();
      if (eat("=")) { const e = expr(); try { v = Number(Function(`return (${e.js})`)()); } catch { fail("Sabit ifade bekleniyordu"); } }
      enumVals[id] = v++;
      if (peek() !== "}") need(",");
    }
    need(";");
  }

  function classDef() {
    const name = ident();
    const c = (types[name] = { fields: {}, methods: {} });
    need("{");
    for (let i = p, depth = 0; i < T.length && depth >= 0; i++) {
      if (T[i].v === "{") depth++; else if (T[i].v === "}") depth--;
      else if (!depth && T[i].k === "id" && T[i + 1]?.v === "(" && T[i].v !== name) c.methods[T[i].v] = BASE[T[i - 1].v] || T[i - 1].v;
    }
    let inits = "", ctor = null, methods = "";
    const saved = { ...funcs };
    for (const m in c.methods) funcs[m] = { t: c.methods[m], member: true };
    scoped(() => {
      const pending = [];
      while (!eat("}")) {
        if (["public", "private", "protected"].includes(peek())) { p++; need(":"); continue; }
        if (peek() === name && peek(1) === "(") { p += 2; pending.push({ ctor: true, at: p }); skip(); continue; }
        const t = type();
        if (peek(1) === "(") { const m = ident(); p++; pending.push({ m, t, at: p }); skip(); continue; }
        for (const d of declarators(t, true)) { c.fields[d.name] = scopes.at(-1)[d.name]; inits += `this.u_${d.name}=${d.js};`; }
        need(";");
      }
      const end = p;
      for (const f of pending) {
        p = f.at; const r = func(f.m, f.t);
        if (f.ctor) ctor = r; else methods += `async u_${f.m}(${r.params})${r.body}`;
      }
      p = end;
    });
    for (const m in c.methods) delete funcs[m];
    Object.assign(funcs, saved);
    need(";");
    return `class u_${name}{constructor(${ctor?.params || ""}){${inits}${ctor ? ctor.body : ""}}${methods}}`;
  }
  function skip() { while (next().v !== "{"); for (let d = 1; d; ) { const v = next().v; if (v === "{") d++; if (v === "}") d--; } }

  for (let i = 0, d = 0; i < T.length; i++) {
    if (T[i].v === "{") d++; else if (T[i].v === "}") d--;
    else if (!d && Object.hasOwn(BASE, T[i].v) && T[i + 1]?.k === "id" && T[i + 2]?.v === "(") funcs[T[i + 1].v] = { t: BASE[T[i].v] };
  }

  let out = "";
  while (p < T.length) {
    if (eat(";")) continue;
    if (eat("enum")) { enumDef(); continue; }
    if (eat("struct") || eat("class")) { inClass = true; out += classDef(); inClass = false; continue; }
    const t = type();
    if (peek(1) === "(" && !types[t]) {
      const name = ident(); p++;
      const r = func(name, t);
      if (r) out += `async function u_${name}(${r.params})${r.body}`;
    } else { out += `let ${declarators(t).map((x) => `u_${x.name}=${x.js}`)};`; need(";"); }
  }
  for (const n of ["setup", "loop"]) if (!funcs[n]) throw { line: 1, message: `'${n}()' fonksiyonu eksik.` };
  return out;
}

const RUNTIME = `
const HIGH=1,LOW=0,INPUT=0,OUTPUT=1,INPUT_PULLUP=2,A0="A0",A1="A1",A2="A2",A3="A3",A4="A4",A5="A5",LED_BUILTIN=13;
const HEX=16,BIN=2,DEC=10,OCT=8,PI=Math.PI,TWO_PI=Math.PI*2,HALF_PI=Math.PI/2,MSBFIRST=1,LSBFIRST=0,CHANGE=1,FALLING=2,RISING=3,DHT11=11,DHT21=21,DHT22=22,NULL=0;
const __STOP={},__t0=Date.now();let __n=0,__line="";
const __map=map;
const __int=(x)=>Math.trunc(Number.parseFloat(x))||0;
const __ord=(x)=>typeof x==="string"?(x.length?x.charCodeAt(0):0):__int(x);
const __ch=(c)=>typeof c==="number"?String.fromCharCode(c):String(c).charAt(0);
const __tick=async()=>{if(!__isRunning())throw __STOP;if(++__n%500===0)await __delay(1);};
const __millis=()=>Date.now()-__t0,__micros=()=>__millis()*1000;
const __min=Math.min,__max=Math.max,__abs=Math.abs,__constrain=(x,a,b)=>Math.min(b,Math.max(a,x));
const __sqrt=Math.sqrt,__pow=Math.pow,__sin=Math.sin,__cos=Math.cos,__tan=Math.tan,__asin=Math.asin,__acos=Math.acos,__atan=Math.atan,__atan2=Math.atan2,__log=Math.log,__log10=Math.log10,__exp=Math.exp,__floor=Math.floor,__ceil=Math.ceil;
const __round=(x)=>x<0?-Math.round(-x):Math.round(x),__sq=(x)=>x*x,__radians=(d)=>d*Math.PI/180,__degrees=(r)=>r*180/Math.PI,__isnan=(x)=>Number.isNaN(x)?1:0;
const __isDigit=(c)=>/[0-9]/.test(__ch(c))?1:0,__isAlpha=(c)=>/[A-Za-z]/.test(__ch(c))?1:0,__isAlphaNumeric=(c)=>/[A-Za-z0-9]/.test(__ch(c))?1:0;
const __isUpperCase=(c)=>/[A-Z]/.test(__ch(c))?1:0,__isLowerCase=(c)=>/[a-z]/.test(__ch(c))?1:0,__isSpace=(c)=>/\\s/.test(__ch(c))?1:0,__isPunct=(c)=>/[!-\\/:-@\\[-\`{-~]/.test(__ch(c))?1:0;
const __toupper=(c)=>__ch(c).toUpperCase(),__tolower=(c)=>__ch(c).toLowerCase();
const __lowByte=(x)=>x&255,__highByte=(x)=>(x>>8)&255,__bitRead=(x,b)=>(x>>b)&1,__bit=(b)=>1<<b;
const __delayMicroseconds=()=>{},__randomSeed=()=>{},__noInterrupts=()=>{},__interrupts=()=>{},__yield=()=>{},__analogReference=()=>{};
const __digitalPinToInterrupt=(p)=>p;
const __random=(a,b)=>b===undefined?Math.floor(Math.random()*a):a+Math.floor(Math.random()*(b-a));
const __array=(d,z)=>Array.from({length:d[0]},()=>d.length>1?__array(d.slice(1),z):z());
const __fill=(a,n)=>{while(a.length<n)a.push(Array.isArray(a[0])?a[0].map(()=>0):0);return a;};
const __make=(C,v)=>{const o=new C();Object.keys(o).forEach((k,i)=>{if(i<v.length)o[k]=v[i];});return o;};
const __fmt=(v,t,x)=>{
  if(t==="f"){return Number.isNaN(v)?"nan":Number(v).toFixed(x===undefined?2:x);}
  if(t==="i"&&x!==undefined&&x!==10){const n=Math.trunc(Number(v))||0;return (n<0&&n>=-32768?(n&65535):n>>>0).toString(x).toUpperCase();}
  return v;
};
class __Servo{attach(p){this.pin=p;}write(a){this.angle=a;if(this.pin!==undefined)__servoWrite(this.pin,a);}writeMicroseconds(u){this.write((u-544)*180/1856);}read(){return this.angle||0;}detach(){this.pin=undefined;}}
class __LiquidCrystal_I2C{constructor(a,c,r){this.a=a;__ext("lcd",a,"new",[c||16,r||2]);}}
for(const m of "${LCD_METHODS}".split(" "))__LiquidCrystal_I2C.prototype[m]=function(...a){return __ext("lcd",this.a,m,a);};
class __DHT{constructor(p,t){this.p=p;this.t=t;}}
for(const m of ["begin","readTemperature","readHumidity"])__DHT.prototype[m]=function(...a){return __ext("dht",this.p,m,a);};
const __S={begin:__serialBegin,end(){},flush(){},setTimeout(){},
available:()=>__serialRx("available"),read:()=>__serialRx("read"),peek:()=>__serialRx("peek"),
parseInt:()=>__serialRx("parseInt"),parseFloat:()=>__serialRx("parseFloat"),
readString:()=>__serialRx("readString"),readStringUntil:(c)=>__serialRx("readStringUntil",c),
write(v){__line+=typeof v==="number"?String.fromCharCode(v):v;return 1;},
print(v=""){__line+=v;},println(v=""){__serialPrintln(__line+v);__line="";}};
`;

const transpileArduinoToAsyncJs = (code) =>
  `${RUNTIME}try{${compile(code)}
  await u_setup();
  while(__isRunning()){await u_loop();await __delay(25);}
  }catch(e){if(e!==__STOP)throw e;}`;

const analyzeArduinoCodeLines = (code) => {
  try { compile(code); return []; }
  catch (e) { return [{ line: e.line || 1, message: e.line ? e.message : `Derlenemedi: ${e.message}` }]; }
};
return { transpileArduinoToAsyncJs, analyzeArduinoCodeLines };
})();

function getNativeCodeErrorHost() {
  const drawer = document.getElementById("code-drawer");
  const textarea = document.getElementById("arduino-code");
  if (!drawer) return null;

  const oldBadge = document.getElementById("sd-ide-error-badge");
  if (oldBadge) oldBadge.remove();

  const header = drawer.querySelector(".code-header");
  const candidates = Array.from(drawer.querySelectorAll("div, section, aside, pre")).filter((el) => {
    if (el === drawer || el === textarea) return false;
    if (header && header.contains(el)) return false;
    if (el.id === "serial-output" || el.contains(document.getElementById("serial-output"))) return false;
    if (el.querySelector("textarea, input")) return false;
    const tag = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`.toLowerCase();
    return (
      tag.includes("code-error") ||
      tag.includes("syntax-error") ||
      tag.includes("error-panel") ||
      tag.includes("error-box") ||
      tag.includes("hata")
    );
  });

  return candidates[0] || null;
}

function mountCodeDiagnosticsUI() {
  const textarea = document.getElementById("arduino-code");
  const drawer = document.getElementById("code-drawer");
  if (!textarea || !drawer) return null;

  const nativeHost = getNativeCodeErrorHost();
  let container = document.getElementById("sd-ide-diagnostics");

  if (nativeHost) {
    if (container && container !== nativeHost) container.remove();
    container = nativeHost;
  } else if (!container) {
    container = document.createElement("div");
    container.id = "sd-ide-diagnostics";
    textarea.insertAdjacentElement("afterend", container);
  }

  container.classList.remove("hidden");
  container.style.cssText =
    "display:flex !important;flex-direction:column;gap:4px;background:#0a0f1c;border-top:1px solid #1e293b;border-bottom:1px solid #1e293b;padding:6px 10px;max-height:112px;overflow-y:auto;flex-shrink:0;";

  return container;
}

function jumpArduinoEditorToLine(lineNumber) {
  const textarea = document.getElementById("arduino-code");
  const drawer = document.getElementById("code-drawer");
  if (!textarea) return;

  if (drawer && drawer.classList.contains("hidden")) {
    drawer.classList.remove("hidden");
    syncScopeBoxPosition();
    setTimeout(resizeCanvases, 30);
  }

  const lines = textarea.value.split("\n");
  const safeLine = clamp(lineNumber, 1, Math.max(1, lines.length));
  let startPos = 0;
  for (let i = 0; i < safeLine - 1; i++) {
    startPos += lines[i].length + 1;
  }
  const lineLen = lines[safeLine - 1]?.length || 0;
  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 18;

  textarea.focus();
  textarea.setSelectionRange(startPos, startPos + lineLen);
  textarea.scrollTop = Math.max(0, (safeLine - 3) * lineHeight);
}

function updateCodeDiagnosticsUI() {
  const textarea = document.getElementById("arduino-code");
  const box = mountCodeDiagnosticsUI();
  if (!textarea || !box) return;

  const errors = analyzeArduinoCodeLines(textarea.value);

  if (errors.length > 0) {
    textarea.style.boxShadow = "inset 3px 0 0 #ef4444";
    textarea.style.background = "#130a0f";
    box.style.background = "#12090e";
    box.style.borderColor = "rgba(239, 68, 68, 0.35)";
  } else {
    textarea.style.boxShadow = "inset 3px 0 0 #10b981";
    textarea.style.background = "#090e1a";
    box.style.background = "#091218";
    box.style.borderColor = "rgba(16, 185, 129, 0.25)";
  }

  if (errors.length === 0) {
    box.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:600;color:#6ee7b7;">
        <span>✓ Kod sözdizimi temiz</span>
        <span style="font-size:10px;color:#94a3b8;">0 Hata</span>
      </div>
    `;
    return;
  }

  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;font-weight:700;color:#fca5a5;margin-bottom:2px;">
      <span>KOD HATALARI (${errors.length})</span>
      <span style="font-size:9.5px;color:#94a3b8;font-weight:500;">Satıra gitmek için tıkla</span>
    </div>
    ${errors
      .slice(0, 8)
      .map(
        (err) => `
        <button type="button" data-jump-line="${err.line}" style="display:flex;align-items:center;gap:7px;width:100%;text-align:left;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.32);border-radius:5px;padding:4px 8px;color:#fecaca;font-size:11px;cursor:pointer;line-height:1.25;">
          <span style="background:#dc2626;color:#fff;font-weight:800;padding:1px 6px;border-radius:4px;font-size:10px;flex-shrink:0;">Satır ${err.line}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${err.message}</span>
        </button>
      `
      )
      .join("")}
  `;

  box.querySelectorAll("[data-jump-line]").forEach((btn) => {
    btn.addEventListener("click", () => {
      jumpArduinoEditorToLine(Number(btn.dataset.jumpLine));
    });
  });
}

function recordScopeSample() {
  const now = performance.now();
  if (now - scopeLastSampleTime < 65) return;
  scopeLastSampleTime = now;

  const d12 = Number(arduinoState.pins["D12"] || arduinoState.inputReads["D12"] || 0);
  const d11 = Number(arduinoState.pins["D11"] || arduinoState.inputReads["D11"] || 0);
  const a0 = Number(arduinoState.inputReads["A0"] || arduinoState.pins["A0"] || 0);

  scopeSamples.push({ d12, d11, a0 });
  if (scopeSamples.length > 90) scopeSamples.shift();

  const sc = document.getElementById("sd-scope-canvas");
  if (!sc) return;
  const sctx = sc.getContext("2d");
  sctx.clearRect(0, 0, sc.width, sc.height);

  sctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  sctx.lineWidth = 1;
  sctx.beginPath();
  sctx.moveTo(0, sc.height / 2);
  sctx.lineTo(sc.width, sc.height / 2);
  sctx.stroke();

  const drawTrace = (key, color) => {
    if (scopeSamples.length < 2) return;
    sctx.strokeStyle = color;
    sctx.lineWidth = 1.6;
    sctx.beginPath();
    scopeSamples.forEach((pt, i) => {
      const x = (i / (scopeSamples.length - 1)) * sc.width;
      const y = sc.height - 6 - clamp(pt[key], 0, 1) * (sc.height - 12);
      if (i === 0) sctx.moveTo(x, y);
      else sctx.lineTo(x, y);
    });
    sctx.stroke();
  };

  drawTrace("d12", "#f87171");
  drawTrace("d11", "#34d399");
  drawTrace("a0", "#38bdf8");
}

function mountExtraWorkspaceControls() {
  const topbar = document.querySelector(".topbar") || document.querySelector("header");
  if (topbar && !document.getElementById("sd-extra-controls")) {
    const box = document.createElement("div");
    box.id = "sd-extra-controls";
    box.style.cssText = "display:inline-flex;align-items:center;gap:6px;margin-left:6px;flex-wrap:wrap;";
    box.innerHTML = `
      <button type="button" id="sd-speed-btn" class="btn-sm" title="Simülasyon hızı">Hız: 1x</button>
      <button type="button" id="sd-viewmode-btn" class="btn-sm" title="2D/3D görünüm modu">Görünüm: 2D+3D</button>
      <button type="button" id="sd-quicksave-btn" class="btn-sm" title="Tarayıcıya hızlı kaydet">Kaydet</button>
      <button type="button" id="sd-quickload-btn" class="btn-sm" title="Hızlı kaydı yükle">Yükle</button>
    `;
    topbar.appendChild(box);

    box.querySelector("#sd-speed-btn").addEventListener("click", cycleSimSpeed);
    box.querySelector("#sd-viewmode-btn").addEventListener("click", cycleViewMode);
    box.querySelector("#sd-quicksave-btn").addEventListener("click", saveQuickSlot);
    box.querySelector("#sd-quickload-btn").addEventListener("click", loadQuickSlot);
  }

  const wrap = canvas3d?.parentElement || canvas2d?.parentElement;
  if (wrap && !document.getElementById("sd-scope-box")) {
    const scopeBox = document.createElement("div");
    scopeBox.id = "sd-scope-box";
    scopeBox.style.cssText =
      "position:absolute;right:12px;bottom:12px;width:230px;background:rgba(15,23,42,0.88);border:1px solid rgba(148,163,184,0.28);border-radius:8px;padding:6px 8px;z-index:25;backdrop-filter:blur(6px);pointer-events:none;transition:right 0.18s ease;";
    scopeBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;font:700 10px monospace;color:#cbd5e1;margin-bottom:4px;">
        <span>CANLI SİNYAL</span>
        <span>
          <span style="color:#f87171;">D12</span>
          <span style="color:#34d399;">D11</span>
          <span style="color:#38bdf8;">A0</span>
        </span>
      </div>
      <canvas id="sd-scope-canvas" width="214" height="54" style="display:block;width:100%;height:54px;background:rgba(2,6,23,0.65);border-radius:4px;"></canvas>
    `;
    wrap.appendChild(scopeBox);
    syncScopeBoxPosition();
  }

  mountCodeDiagnosticsUI();
  updateCodeDiagnosticsUI();
}

let arduinoState = {
  pins: {},
  inputReads: {},
  servoAngles: {},
  toneFreq: {},
  running: false,
  runToken: 0
};

const presetSelectEl = document.getElementById("preset-select");

function syncPresetSelectValue(presetName = "") {
  if (!presetSelectEl) return;
  const hasOption = Array.from(presetSelectEl.options).some((opt) => opt.value === presetName);
  presetSelectEl.value = hasOption ? presetName : "";
}

function snap(v) {
  return Math.round(v / GRID) * GRID;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function formatResistance(ohm) {
  if (ohm >= 1000) return `${(ohm / 1000).toFixed(ohm % 1000 === 0 ? 0 : 1)}kΩ`;
  return `${ohm}Ω`;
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

function sendSerialInput() {
  const inp = document.getElementById("serial-input");
  const val = inp.value.trim();
  if (!val) return;
  serialQueue.push(val);
  appendSerial(`[TX] ${val}`);
  inp.value = "";
}

document.getElementById("btn-send-serial").addEventListener("click", sendSerialInput);
document.getElementById("serial-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendSerialInput();
  }
});

document.getElementById("btn-clear-serial").addEventListener("click", () => {
  document.getElementById("serial-output").innerHTML = "";
});

function saveHistory() {
  historyStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard, showLabels, selectedNodeId, wireColorMode }));
  if (historyStack.length > 35) historyStack.shift();
  redoStack = [];
}

function resolveWireColor(w) {
  if (w.color && w.color !== "auto") return w.color;
  if (wireColorMode && wireColorMode !== "auto") return wireColorMode;
  const isGnd = w.from.includes("GND") || w.to.includes("GND") || w.from.includes("NEG") || w.to.includes("NEG");
  const isVcc = w.from.includes("5V") || w.to.includes("5V") || w.from.includes("VCC") || w.to.includes("VCC");
  if (isGnd) return "#3b82f6";
  if (isVcc) return "#ef4444";
  return "#22c55e";
}

document.getElementById("wire-color-select").addEventListener("change", (e) => {
  saveHistory();
  wireColorMode = e.target.value;
  if (hoveredWireIndex !== -1 && wires[hoveredWireIndex]) {
    wires[hoveredWireIndex].color = wireColorMode;
  }
  renderAll();
});

function setLabelsState(enabled, record = false) {
  if (record && showLabels !== enabled) saveHistory();
  showLabels = enabled;
  const btn = document.getElementById("btn-toggle-labels");
  if (btn) {
    btn.textContent = showLabels ? "Etiketler: Açık" : "Etiketler: Kapalı";
    btn.classList.toggle("active-toggle", showLabels);
  }
  renderAll();
}

document.getElementById("btn-toggle-labels").addEventListener("click", () => {
  setLabelsState(!showLabels, true);
  showToast(showLabels ? "Pin ve voltaj etiketleri açıldı" : "Pin ve voltaj etiketleri gizlendi");
});

function getTargetNodeForRotation() {
  if (hoveredNodeId !== null) {
    const h = nodes.find((n) => n.id === hoveredNodeId);
    if (h) return h;
  }
  if (selectedNodeId !== null) {
    const s = nodes.find((n) => n.id === selectedNodeId);
    if (s) return s;
  }
  return nodes.length > 0 ? nodes[nodes.length - 1] : null;
}

function rotateTargetNode() {
  const target = getTargetNodeForRotation();
  if (!target) {
    showToast("Döndürülecek bileşen bulunamadı");
    return;
  }
  saveHistory();
  target.rotation = ((target.rotation || 0) + 1) % 4;
  selectedNodeId = target.id;
  renderAll();
  showToast(`Bileşen ${target.rotation * 90}° döndürüldü`);
}

document.getElementById("btn-rotate-node").addEventListener("click", rotateTargetNode);

function cloneSelectedNode() {
  const src = getTargetNodeForRotation();
  if (!src) {
    showToast("Kopyalanacak bileşen seçilmedi");
    return;
  }
  saveHistory();
  const pos = snapToBreadboardHoles(src.x + 40, src.y + 40, src.w, src.h);
  const copy = {
    ...JSON.parse(JSON.stringify(src)),
    id: nextId++,
    x: pos.x,
    y: pos.y,
    powered: false,
    openGround: false,
    burned: false
  };
  nodes.push(copy);
  selectedNodeId = copy.id;
  evaluateCircuit();
  renderAll();
  showToast("Bileşen kopyalandı");
}

document.getElementById("btn-clone-node").addEventListener("click", cloneSelectedNode);

function undo() {
  if (!historyStack.length) return;
  redoStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard, showLabels, selectedNodeId, wireColorMode }));
  const prev = JSON.parse(historyStack.pop());
  nodes = prev.nodes;
  wires = prev.wires;
  nextId = prev.nextId;
  selectedNodeId = prev.selectedNodeId ?? null;
  wireColorMode = prev.wireColorMode ?? "auto";
  document.getElementById("wire-color-select").value = wireColorMode;
  setLabelsState(prev.showLabels ?? true, false);
  setBreadboardState(prev.hasBreadboard, false);
  lastFixReport = null;
  evaluateCircuit();
  renderAll();
  showToast("Geri alındı");
}

function redo() {
  if (!redoStack.length) return;
  historyStack.push(JSON.stringify({ nodes, wires, nextId, hasBreadboard, showLabels, selectedNodeId, wireColorMode }));
  const next = JSON.parse(redoStack.pop());
  nodes = next.nodes;
  wires = next.wires;
  nextId = next.nextId;
  selectedNodeId = next.selectedNodeId ?? null;
  wireColorMode = next.wireColorMode ?? "auto";
  document.getElementById("wire-color-select").value = wireColorMode;
  setLabelsState(next.showLabels ?? true, false);
  setBreadboardState(next.hasBreadboard, false);
  lastFixReport = null;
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
  evaluateCircuit();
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
  syncScopeBoxPosition();
  updateCodeDiagnosticsUI();
  setTimeout(() => {
    updateCodeDiagnosticsUI();
    resizeCanvases();
  }, 40);
});

document.getElementById("btn-close-code").addEventListener("click", () => {
  document.getElementById("code-drawer").classList.add("hidden");
  syncScopeBoxPosition();
  setTimeout(resizeCanvases, 30);
});

function resizeCanvases() {
  const p2 = canvas2d.parentElement;
  const p3 = canvas3d.parentElement;
  canvas2d.width = p2.clientWidth;
  canvas2d.height = p2.clientHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  view3d.width = p3.clientWidth;
  view3d.height = p3.clientHeight;
  canvas3d.width = Math.round(view3d.width * dpr);
  canvas3d.height = Math.round(view3d.height * dpr);
  ctx3d.setTransform(dpr, 0, 0, dpr, 0, 0);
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
  return { x: 88, y: 82, w: 148, h: ARDUINO_PINS.length * 20 + 30 };
}

function getArduinoPinPos(pinName) {
  const idx = ARDUINO_PINS.indexOf(pinName);
  const r = getArduinoRect();
  return { x: r.x + r.w - 4, y: r.y + 20 + idx * 20 };
}

function getBreadboardRect() {
  return { x: 275, y: 66, w: 410, h: 332 };
}

function snapToBreadboardHoles(x, y, w, h) {
  if (!hasBreadboard) return { x: snap(x), y: snap(y) };
  const br = getBreadboardRect();
  const cx = x + w / 2;
  const cy = y + h / 2;

  if (cx < br.x - 10 || cx > br.x + br.w + 10 || cy < br.y - 10 || cy > br.y + br.h + 10) {
    return { x: snap(x), y: snap(y) };
  }

  const colCount = 24;
  const colStep = 15;
  const firstColX = br.x + 36;
  const rawCol = clamp(Math.round((cx - firstColX) / colStep), 0, colCount - 1);
  const snappedCx = firstColX + rawCol * colStep;

  const rowYs = [];
  for (let rIdx = 0; rIdx < 5; rIdx++) {
    rowYs.push(br.y + 52 + rIdx * 14);
    rowYs.push(br.y + br.h / 2 + 22 + rIdx * 14);
  }
  let closestY = rowYs[0];
  let bestDiff = Math.abs(cy - rowYs[0]);
  for (const ry of rowYs) {
    const diff = Math.abs(cy - ry);
    if (diff < bestDiff) {
      bestDiff = diff;
      closestY = ry;
    }
  }

  return {
    x: snappedCx - w / 2,
    y: closestY - h / 2
  };
}

function getBreadboardRailPins() {
  const br = getBreadboardRect();
  const pins = [];
  for (let i = 0; i < 6; i++) {
    const px = br.x + 56 + i * 64;
    pins.push({ id: `BB_VCC_${i}`, rail: "VCC", label: "+5V", x: px, y: br.y + 18 });
    pins.push({ id: `BB_GND_${i}`, rail: "GND", label: "GND", x: px, y: br.y + br.h - 18 });
  }
  return pins;
}

function rotateOffset2D(dx, dy, rot) {
  const r = ((rot || 0) % 4 + 4) % 4;
  if (r === 0) return { dx, dy };
  if (r === 1) return { dx: -dy, dy: dx };
  if (r === 2) return { dx: -dx, dy: -dy };
  return { dx: dy, dy: -dx };
}

function getNodeBounds2D(n) {
  const r = ((n.rotation || 0) % 4 + 4) % 4;
  const cx = n.x + n.w / 2;
  const cy = n.y + n.h / 2;
  const bw = r % 2 === 1 ? n.h : n.w;
  const bh = r % 2 === 1 ? n.w : n.h;
  return {
    left: cx - bw / 2,
    top: cy - bh / 2,
    right: cx + bw / 2,
    bottom: cy + bh / 2,
    w: bw,
    h: bh,
    cx,
    cy
  };
}

function getNodePins(n) {
  let rawPins;
  if (ExtComponents[n.type]) {
    rawPins = ExtComponents[n.type].pins(n);
  } else if (n.type === "BATTERY") {
    rawPins = [
      { key: "VCC", label: "+9V", role: "source", lx: n.w / 2, ly: -n.h / 2 + 16 },
      { key: "GND", label: "-", role: "gnd", lx: n.w / 2, ly: n.h / 2 - 16 }
    ];
  } else if (n.type === "POT") {
    rawPins = [
      { key: "VCC", label: "+", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 14 },
      { key: "GND", label: "-", role: "gnd", lx: -n.w / 2, ly: n.h / 2 - 14 },
      { key: "SIG", label: "SIG", role: "out", lx: n.w / 2, ly: 0 }
    ];
  } else if (n.type === "LDR") {
    rawPins = [
      { key: "VCC", label: "+", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 14 },
      { key: "GND", label: "-", role: "gnd", lx: -n.w / 2, ly: n.h / 2 - 14 },
      { key: "SIG", label: "SIG", role: "out", lx: n.w / 2, ly: 0 }
    ];
  } else if (n.type === "SERVO") {
    rawPins = [
      { key: "SIG", label: "SIG", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 12 },
      { key: "VCC", label: "+", role: "vcc", lx: -n.w / 2, ly: 0 },
      { key: "GND", label: "-", role: "gnd", lx: -n.w / 2, ly: n.h / 2 - 12 }
    ];
  } else if (n.type === "ULTRASONIC") {
    rawPins = [
      { key: "VCC", label: "+", role: "vcc", lx: -n.w / 2, ly: -n.h / 2 + 12 },
      { key: "TRIG", label: "TRIG", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 28 },
      { key: "ECHO", label: "ECHO", role: "out", lx: n.w / 2, ly: -n.h / 2 + 20 },
      { key: "GND", label: "-", role: "gnd", lx: -n.w / 2, ly: n.h / 2 - 12 }
    ];
  } else if (n.type === "RGB_LED") {
    rawPins = [
      { key: "R", label: "R", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 13 },
      { key: "G", label: "G", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 29 },
      { key: "B", label: "B", role: "in", lx: -n.w / 2, ly: -n.h / 2 + 45 },
      { key: "GND", label: "GND", role: "gnd", lx: n.w / 2, ly: 0 }
    ];
  } else if (n.type === "RESISTOR" || n.type === "BUTTON") {
    rawPins = [
      { key: "A", label: "1", role: "bi", lx: -n.w / 2, ly: 0 },
      { key: "B", label: "2", role: "bi", lx: n.w / 2, ly: 0 }
    ];
  } else {
    rawPins = [
      { key: "POS", label: "+", role: "in", lx: -n.w / 2, ly: 0 },
      { key: "NEG", label: "-", role: "gnd", lx: n.w / 2, ly: 0 }
    ];
  }

  const cx = n.x + n.w / 2;
  const cy = n.y + n.h / 2;
  return rawPins.map((rp) => {
    const rotPos = rotateOffset2D(rp.lx, rp.ly, n.rotation || 0);
    return {
      key: rp.key,
      label: rp.label,
      role: rp.role,
      lx: rp.lx,
      ly: rp.ly,
      x: cx + rotPos.dx,
      y: cy + rotPos.dy
    };
  });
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
        lx: np.lx,
        ly: np.ly,
        x: np.x,
        y: np.y
      });
    }
  }
  return list;
}

function getComponentDimensions(type) {
  if (ExtComponents[type]) return { ...ExtComponents[type].dims };
  const isBattery = type === "BATTERY";
  const isTall = type === "RGB_LED" || type === "ULTRASONIC";
  return {
    w: isBattery ? 86 : (type === "ULTRASONIC" ? 112 : 98),
    h: isBattery ? 54 : (isTall ? 60 : 48)
  };
}

function createNode(type, x, y, record = true) {
  if (record) saveHistory();
  const dims = getComponentDimensions(type);
  const pos = snapToBreadboardHoles(x, y, dims.w, dims.h);
  const node = {
    id: nextId++,
    type,
    x: pos.x,
    y: pos.y,
    w: dims.w,
    h: dims.h,
    rotation: 0,
    ohms: type === "RESISTOR" ? 220 : 0,
    pressed: false,
    potValue: 0.7,
    lightLevel: 0.65,
    distanceCm: 28,
    rgb: { r: 0, g: 0, b: 0 },
    powered: false,
    openGround: false,
    signalLevel: 0,
    resistance: 0,
    burned: false,
    servoAngle: -1.2,
    targetAngle: -1.2,
    customAngle: null,
    customFreq: null
  };
  ExtComponents[type]?.init?.(node);
  selectedNodeId = node.id;
  nodes.push(node);
  evaluateCircuit();
  return node;
}

function buildAdjacency(assumeOn = false) {
  const adj = new Map();
  const link = (a, b, res = 0) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push({ to: b, res });
    adj.get(b).push({ to: a, res });
  };
  const linkDir = (a, b, res = 0, extra = {}) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push({ to: b, res, ...extra });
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
      link(`NODE_${n.id}_A`, `NODE_${n.id}_B`, n.ohms || 220);
    } else if (n.type === "BUTTON" && n.pressed) {
      link(`NODE_${n.id}_A`, `NODE_${n.id}_B`, 0);
    } else if (ExtComponents[n.type]?.links) {
      ExtComponents[n.type].links(n, link, linkDir, assumeOn);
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

  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    const state = visited.get(cur);
    if (targetSet.has(cur)) return state;
    const neighbors = adj.get(cur) || [];
    for (const edge of neighbors) {
      if (!visited.has(edge.to)) {
        visited.set(edge.to, {
          res: state.res + edge.res,
          level: state.level * (edge.scale ?? 1),
          voltage: state.voltage === undefined ? undefined : Math.max(0, state.voltage - (edge.drop || 0)),
          sourcePin: state.sourcePin
        });
        queue.push(edge.to);
      }
    }
  }
  return null;
}

let circuitDiagnostics = [];
let diagCollapsed = false;
let declinedFixKeys = new Set();
let lastFixReport = null;

function getDiagnosticIssueKey(item) {
  const fixAction = item.fix ? item.fix.action : "NONE";
  const targetId = item.nodeId ?? item.fix?.pinId ?? item.title;
  return `${item.severity}|${fixAction}|${targetId}|${item.title}`;
}

function getNodeFriendlyName(n) {
  const names = {
    LED_RED: "Kırmızı LED",
    LED_GREEN: "Yeşil LED",
    RGB_LED: "RGB LED",
    RESISTOR: "Direnç",
    BUTTON: "Buton",
    POT: "Potansiyometre",
    SERVO: "Servo Motor",
    BUZZER: "Buzzer",
    BATTERY: "9V Pil",
    ULTRASONIC: "HC-SR04 Sensör",
    LDR: "LDR Işık Sensörü"
  };
  const ext = ExtComponents[n.type];
  return `${ext ? (ext.friendlyName || ext.label) : names[n.type] || n.type} (#${n.id})`;
}

function getPinsConnectedToNode(nodeId) {
  return wires.filter((w) => w.from.startsWith(`NODE_${nodeId}_`) || w.to.startsWith(`NODE_${nodeId}_`));
}

function hasAnyWireOnPin(pinId) {
  return wires.some((w) => w.from === pinId || w.to === pinId);
}

function findAvailableGroundPinId() {
  if (hasBreadboard) {
    for (let i = 0; i < 6; i++) {
      const id = `BB_GND_${i}`;
      if (!hasAnyWireOnPin(id)) return id;
    }
    return "BB_GND_0";
  }
  return "ARD_GND";
}

function focusNodeInWorkspace(nodeId) {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) return;
  selectedNodeId = target.id;
  const b = getNodeBounds2D(target);
  view2d.x = canvas2d.width / 2 - b.cx * view2d.zoom;
  view2d.y = canvas2d.height / 2 - b.cy * view2d.zoom;
  cam.zoom = 1.38;
  renderAll();
  showToast(`${getNodeFriendlyName(target)} odaklandı`);
}

function applyDiagnosticFix(fix, issueTitle) {
  if (!fix) return;
  saveHistory();

  let summaryTitle = issueTitle || "Hata Düzeltildi";
  let summaryDetail = "";

  if (fix.action === "CONNECT_GND") {
    const gndPin = findAvailableGroundPinId();
    const steps = [];
    if (
      hasBreadboard &&
      !wires.some(
        (w) =>
          (w.from === "ARD_GND" && w.to.startsWith("BB_GND_")) ||
          (w.to === "ARD_GND" && w.from.startsWith("BB_GND_"))
      )
    ) {
      wires.push({ from: "ARD_GND", to: "BB_GND_0", color: "#3b82f6" });
      steps.push("Arduino GND pini Breadboard (-) rayına (BB_GND_0) bağlandı");
    }
    wires.push({ from: fix.pinId, to: gndPin, color: "#3b82f6" });
    steps.push(`${fix.pinId} ucu ${gndPin} hattına mavi GND kablosu ile bağlandı`);
    summaryDetail = steps.join(" • ");
    showToast("GND (-) bağlantısı eklendi");
  } else if (fix.action === "LINK_BB_GND") {
    wires.push({ from: "ARD_GND", to: "BB_GND_0", color: "#3b82f6" });
    summaryDetail = "Arduino GND hattından Breadboard alt (-) rayına (BB_GND_0) mavi kablo çekildi.";
    showToast("Breadboard (-) GND rayı bağlandı");
  } else if (fix.action === "LINK_BB_VCC") {
    wires.push({ from: "ARD_5V", to: "BB_VCC_0", color: "#ef4444" });
    summaryDetail = "Arduino 5V hattından Breadboard üst (+) rayına (BB_VCC_0) kırmızı kablo çekildi.";
    showToast("Breadboard (+) 5V rayı bağlandı");
  } else if (fix.action === "SWAP_POLARITY") {
    for (const w of wires) {
      if (w.from === fix.posPin) w.from = fix.negPin;
      else if (w.from === fix.negPin) w.from = fix.posPin;
      if (w.to === fix.posPin) w.to = fix.negPin;
      else if (w.to === fix.negPin) w.to = fix.posPin;
    }
    summaryDetail = `${fix.posPin} ile ${fix.negPin} arasındaki kablo uçları yer değiştirilerek (+ / -) kutuplaması düzeltildi.`;
    showToast("Ters kutup bağlantısı düzeltildi");
  } else if (fix.action === "INSERT_RESISTOR") {
    const n = nodes.find((item) => item.id === fix.nodeId);
    if (n) {
      const posPin = `NODE_${n.id}_POS`;
      const incoming = wires.find((w) => w.from === posPin || w.to === posPin);
      if (incoming) {
        const otherEnd = incoming.from === posPin ? incoming.to : incoming.from;
        wires = wires.filter((w) => w !== incoming);
        const res = createNode("RESISTOR", n.x - 115, n.y, false);
        res.ohms = 220;
        wires.push(
          { from: otherEnd, to: `NODE_${res.id}_A`, color: "auto" },
          { from: `NODE_${res.id}_B`, to: posPin, color: "auto" }
        );
        summaryDetail = `${otherEnd} ile ${posPin} arasına 220Ω seri direnç (#${res.id}) yerleştirilip bağlantılar yeniden kuruldu.`;
        showToast("220Ω koruma direnci eklendi");
      }
    }
  } else if (fix.action === "REMOVE_SHORT") {
    const beforeCount = wires.length;
    wires = wires.filter(
      (w) =>
        !(
          ((w.from.includes("GND") || w.from.includes("NEG")) &&
            (w.to.includes("5V") || w.to.includes("VCC") || w.to.startsWith("ARD_D"))) ||
          ((w.to.includes("GND") || w.to.includes("NEG")) &&
            (w.from.includes("5V") || w.from.includes("VCC") || w.from.startsWith("ARD_D")))
        )
    );
    const removedCount = beforeCount - wires.length;
    summaryDetail = `Doğrudan GND ile güç/sinyal pinini birleştiren ${removedCount} kısa devre kablosu devreden çıkarıldı.`;
    showToast("Kısa devre kablosu temizlendi");
  } else if (fix.action === "RUN_CODE") {
    if (hasBlockingCircuitErrors()) {
      showToast("Hata varken kod çalıştırılamaz!");
      return;
    }
    const started = runArduinoCode();
    if (!started) return;
    summaryDetail = "Arduino simülasyonu başlatıldı, setup() ve loop() blokları çalıştırıldı.";
    lastFixReport = { title: summaryTitle, detail: summaryDetail };
    showToast("Arduino kodu derlendi ve çalıştırıldı");
    evaluateCircuit();
    renderAll();
    return;
  }

  lastFixReport = { title: summaryTitle, detail: summaryDetail };
  evaluateCircuit();
  renderAll();
}

function declineDiagnosticFix(item) {
  const key = getDiagnosticIssueKey(item);
  declinedFixKeys.add(key);
  showToast("Otomatik düzeltme iptal edildi; hata ekranda bırakıldı");
  renderDiagnosticAssistant();
}

function analyzeCircuitDiagnostics(adj, positiveSources, groundSet, shortHit) {
  const issues = [];
  for (const n of nodes) {
    n.diagLevel = null;
    n.diagHint = "";
  }

  if (shortHit && shortHit.res === 0) {
    issues.push({
      severity: "error",
      title: `Kısa Devre (${shortHit.sourcePin} → GND)`,
      desc: "Güç/sinyal ucu direnç veya yük olmadan doğrudan GND hattına bağlı. Bileşenlere zarar verebilir.",
      fix: { action: "REMOVE_SHORT", label: "Kısa Devreyi Temizle" }
    });
  }

  if (hasBreadboard) {
    const usesBbVcc = wires.some((w) => w.from.startsWith("BB_VCC_") || w.to.startsWith("BB_VCC_"));
    const usesBbGnd = wires.some((w) => w.from.startsWith("BB_GND_") || w.to.startsWith("BB_GND_"));
    const hasBbVccFeed = Boolean(findPath(adj, positiveSources, new Set(["BB_VCC_0"])));
    const hasBbGndFeed = Boolean(findPath(adj, [{ id: "BB_GND_0", level: 1, voltage: 0 }], groundSet));

    if (usesBbVcc && !hasBbVccFeed) {
      issues.push({
        severity: "warn",
        title: "Breadboard (+) Rayında Enerji Yok",
        desc: "Breadboard üst (+) rayını kullanıyorsunuz ancak Arduino 5V pinine bağlı değil.",
        fix: { action: "LINK_BB_VCC", label: "5V Hattını Bağla" }
      });
    }
    if (usesBbGnd && !hasBbGndFeed) {
      issues.push({
        severity: "warn",
        title: "Breadboard (-) GND Rayı Boşta",
        desc: "Breadboard alt (-) rayını kullanıyorsunuz ancak Arduino GND pinine bağlı değil.",
        fix: { action: "LINK_BB_GND", label: "GND Hattını Bağla" }
      });
    }
  }

  for (const n of nodes) {
    if (n.type === "BATTERY") continue;
    const nodeWires = getPinsConnectedToNode(n.id);

    if (nodeWires.length === 0) {
      n.diagLevel = "tip";
      n.diagHint = "Hiç kablo bağlı değil";
      issues.push({
        severity: "tip",
        nodeId: n.id,
        title: `${getNodeFriendlyName(n)} Bağlı Değil`,
        desc: "Bu bileşenin pinlerinden Arduino veya Breadboard pinlerine kablo sürükleyerek devreyi tamamlayın."
      });
      continue;
    }

    if (ExtComponents[n.type]) {
      ExtComponents[n.type].diagnose?.(n, { adj, positiveSources, groundSet, findPath }, issues);
      continue;
    }

    if (["LED_RED", "LED_GREEN", "BUZZER"].includes(n.type)) {
      const posPin = `NODE_${n.id}_POS`;
      const negPin = `NODE_${n.id}_NEG`;
      const posToGnd = Boolean(findPath(adj, [{ id: posPin, level: 1, voltage: 0 }], groundSet));
      const negToPos = Boolean(findPath(adj, positiveSources, new Set([negPin])));

      if (posToGnd || negToPos) {
        n.diagLevel = "error";
        n.diagHint = "Ters kutup (+ / -)";
        issues.push({
          severity: "error",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} Ters Bağlanmış`,
          desc: "Anot (+) ve Katot (-) uçları ters bağlanmış. Akım geçmesi için kutupları çevirin.",
          fix: { action: "SWAP_POLARITY", posPin, negPin, label: "Uçları Düzelt" }
        });
        continue;
      }
    }

    if (n.type === "LED_RED" || n.type === "LED_GREEN") {
      if (n.burned) {
        n.diagLevel = "error";
        n.diagHint = "Dirençsiz 9V - Yandı!";
        issues.push({
          severity: "error",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} Yüksek Akımdan Yandı!`,
          desc: "9V kaynağa seri direnç olmadan bağlandı. Araya 220Ω direnç ekleyerek LED'i koruyun.",
          fix: { action: "INSERT_RESISTOR", nodeId: n.id, label: "220Ω Direnç Ekle" }
        });
        continue;
      } else if (n.powered && n.resistance === 0) {
        n.diagLevel = "warn";
        n.diagHint = "Seri direnç önerilir";
        issues.push({
          severity: "warn",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} Dirençsiz Çalışıyor`,
          desc: "5V hatta seri 220Ω direnç olmadan LED ömrü kısalır ve Arduino pini zorlanır.",
          fix: { action: "INSERT_RESISTOR", nodeId: n.id, label: "220Ω Direnç Ekle" }
        });
      }
    }

    if (n.openGround) {
      const gndPin =
        n.type === "SERVO"
          ? `NODE_${n.id}_GND`
          : n.type === "RGB_LED" || n.type === "POT" || n.type === "ULTRASONIC"
          ? `NODE_${n.id}_GND`
          : `NODE_${n.id}_NEG`;
      n.diagLevel = "warn";
      n.diagHint = "GND (-) eksik";
      issues.push({
        severity: "warn",
        nodeId: n.id,
        title: `${getNodeFriendlyName(n)} için GND (-) Eksik`,
        desc: "Pozitif/sinyal sinyali geliyor fakat devre GND hattına dönmediği için bileşen çalışmıyor.",
        fix: { action: "CONNECT_GND", pinId: gndPin, label: "GND Bağla" }
      });
      continue;
    }

    if (["POT", "SERVO", "ULTRASONIC", "LDR"].includes(n.type)) {
      const vccPin = `NODE_${n.id}_VCC`;
      const gndPin = `NODE_${n.id}_GND`;
      const hasVcc = Boolean(findPath(adj, positiveSources, new Set([vccPin])));
      const hasGnd = Boolean(findPath(adj, [{ id: gndPin, level: 1, voltage: 0 }], groundSet));

      if (!hasVcc && hasGnd) {
        n.diagLevel = "warn";
        n.diagHint = "+5V besleme eksik";
        issues.push({
          severity: "warn",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} +5V Beslemesi Eksik`,
          desc: "GND bağlı ancak (+) besleme pini 5V hattına bağlı olmadığı için sensör/motor pasif."
        });
      } else if (hasVcc && !hasGnd) {
        n.diagLevel = "warn";
        n.diagHint = "GND (-) eksik";
        issues.push({
          severity: "warn",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} GND (-) Bağlantısı Eksik`,
          desc: "+5V bağlı ancak devre tamamlanması için GND hattına bağlanmalı.",
          fix: { action: "CONNECT_GND", pinId: gndPin, label: "GND Bağla" }
        });
      }
    }

    if (n.type === "BUTTON") {
      const hasA = hasAnyWireOnPin(`NODE_${n.id}_A`);
      const hasB = hasAnyWireOnPin(`NODE_${n.id}_B`);
      if (hasA !== hasB) {
        n.diagLevel = "warn";
        n.diagHint = "Tek bacak bağlı";
        issues.push({
          severity: "warn",
          nodeId: n.id,
          title: `${getNodeFriendlyName(n)} Tek Ucu Boşta`,
          desc: "Butonun akım iletebilmesi için hem 1 hem 2 numaralı uçlarının devreye bağlı olması gerekir."
        });
      }
    }
  }

  const codeText = document.getElementById("arduino-code")?.value || "";
  const usedCodePins = new Set();
  const pinCallRegex = /\b(?:digitalWrite|analogWrite|digitalRead|servoWrite|tone)\s*\(\s*(?:([A-Za-z_]\w*)|(\d+))/g;
  const varMap = {};
  const varRegex = /\b(?:int|const\s+int|byte|let)\s+([A-Za-z_]\w*)\s*=\s*(\d+|A0)\s*;/g;
  let vm;
  while ((vm = varRegex.exec(codeText)) !== null) {
    varMap[vm[1]] = vm[2].startsWith("A") ? vm[2] : `D${vm[2]}`;
  }
  let pm;
  while ((pm = pinCallRegex.exec(codeText)) !== null) {
    if (pm[2]) usedCodePins.add(`D${pm[2]}`);
    else if (pm[1] && varMap[pm[1]]) usedCodePins.add(varMap[pm[1]]);
  }

  for (const cp of usedCodePins) {
    if (ARDUINO_PINS.includes(cp) && !hasAnyWireOnPin(`ARD_${cp}`)) {
      issues.push({
        severity: "tip",
        title: `Kodda Kullanılan ${cp} Pini Boşta`,
        desc: `Arduino kodunuz ${cp} pinini sürüyor/okuyor ancak şemada ${cp} pinine bağlı kablo yok.`
      });
    }
  }

  const activeKeys = new Set(issues.map(getDiagnosticIssueKey));
  for (const k of Array.from(declinedFixKeys)) {
    if (!activeKeys.has(k)) declinedFixKeys.delete(k);
  }

  circuitDiagnostics = issues;
  renderDiagnosticAssistant();
}

function renderDiagnosticAssistant() {
  const wrap = canvas2d?.parentElement || document.querySelector(".canvas-wrap") || document.body;
  if (!wrap) return;

  let panel = document.getElementById("diag-assistant");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "diag-assistant";
    panel.className = "diag-assistant has-ok";
    wrap.appendChild(panel);
  }

  const errors = circuitDiagnostics.filter((i) => i.severity === "error");
  const warns = circuitDiagnostics.filter((i) => i.severity === "warn");

  panel.classList.remove("has-error", "has-warn", "has-ok");
  if (errors.length > 0) panel.classList.add("has-error");
  else if (warns.length > 0) panel.classList.add("has-warn");
  else panel.classList.add("has-ok");

  panel.classList.toggle("collapsed", diagCollapsed);

  const badgeText =
    errors.length > 0
      ? `${errors.length} Kritik Hata`
      : warns.length > 0
      ? `${warns.length} Uyarı`
      : circuitDiagnostics.length > 0
      ? `${circuitDiagnostics.length} İpucu`
      : "Sorun Yok";

  const itemsToRender =
    circuitDiagnostics.length > 0
      ? circuitDiagnostics.slice(0, 4)
      : [
          {
            severity: "ok",
            title: "Devre Kontrolü Temiz",
            desc: "Kısa devre, ters kutup veya eksik GND hatası algılanmadı."
          }
        ];

  const reportHtml = lastFixReport
    ? `
      <div class="diag-report" id="diag-fix-report">
        <div class="diag-report-head">
          <span>Düzeltme Yapıldı: ${lastFixReport.title}</span>
          <button type="button" class="diag-report-close" id="diag-report-close">✕</button>
        </div>
        <div class="diag-report-body">${lastFixReport.detail}</div>
      </div>
    `
    : "";

  panel.innerHTML = `
    <div class="diag-header">
      <div class="diag-title">
        <span>Akıllı Devre Denetçisi</span>
        <span class="diag-badge">${badgeText}</span>
      </div>
      <button type="button" class="diag-toggle-btn" id="diag-collapse-btn">${diagCollapsed ? "Göster" : "Gizle"}</button>
    </div>
    ${reportHtml}
    <div class="diag-list">
      ${itemsToRender
        .map((item, idx) => {
          const issueKey = getDiagnosticIssueKey(item);
          const isDeclined = declinedFixKeys.has(issueKey);
          const canAskFix = Boolean(item.fix && !isDeclined);

          return `
        <div class="diag-item ${item.severity}">
          <div class="diag-item-title">${item.title}</div>
          <div class="diag-item-desc">${item.desc}</div>
          ${
            canAskFix
              ? `<div class="diag-ask-box">
                  <span class="diag-ask-q">Hata düzeltilsin mi?</span>
                  <div class="diag-item-actions">
                    <button type="button" class="diag-fix-btn" data-fix-idx="${idx}">Evet</button>
                    <button type="button" class="diag-decline-btn" data-decline-idx="${idx}">Hayır</button>
                    ${item.nodeId ? `<button type="button" class="diag-focus-btn" data-focus-node="${item.nodeId}">Göster</button>` : ""}
                  </div>
                </div>`
              : item.fix && isDeclined
              ? `<div class="diag-declined-note">
                  <span>Hayır seçildi — hata ekranda bekliyor (manuel düzeltme).</span>
                  <div class="diag-item-actions">
                    <button type="button" class="diag-reask-btn" data-reask-idx="${idx}">Tekrar Sor</button>
                    ${item.nodeId ? `<button type="button" class="diag-focus-btn" data-focus-node="${item.nodeId}">Göster</button>` : ""}
                  </div>
                </div>`
              : item.nodeId
              ? `<div class="diag-item-actions">
                  <button type="button" class="diag-focus-btn" data-focus-node="${item.nodeId}">Göster</button>
                </div>`
              : ""
          }
        </div>`;
        })
        .join("")}
    </div>
  `;

  panel.querySelector("#diag-collapse-btn")?.addEventListener("click", () => {
    diagCollapsed = !diagCollapsed;
    panel.classList.toggle("collapsed", diagCollapsed);
    panel.querySelector("#diag-collapse-btn").textContent = diagCollapsed ? "Göster" : "Gizle";
  });

  panel.querySelector("#diag-report-close")?.addEventListener("click", () => {
    lastFixReport = null;
    renderDiagnosticAssistant();
  });

  panel.querySelectorAll(".diag-fix-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.fixIdx);
      const item = itemsToRender[idx];
      if (item && item.fix) applyDiagnosticFix(item.fix, item.title);
    });
  });

  panel.querySelectorAll(".diag-decline-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.declineIdx);
      const item = itemsToRender[idx];
      if (item) declineDiagnosticFix(item);
    });
  });

  panel.querySelectorAll(".diag-reask-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.reaskIdx);
      const item = itemsToRender[idx];
      if (item) {
        declinedFixKeys.delete(getDiagnosticIssueKey(item));
        renderDiagnosticAssistant();
      }
    });
  });

  panel.querySelectorAll(".diag-focus-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      focusNodeInWorkspace(Number(btn.dataset.focusNode));
    });
  });
}

function evaluateCircuit() {
  let env = evaluateCircuitPass();
  for (let i = 0; i < 4; i++) {
    let changed = false;
    for (const n of nodes) {
      const ext = ExtComponents[n.type];
      if (ext?.settle && ext.settle(n, env)) changed = true;
    }
    if (!changed) break;
    env = evaluateCircuitPass();
  }
}

function evaluateCircuitPass() {
  const adj = buildAdjacency();

  const positiveSources = [];
  const groundSet = new Set(["ARD_GND"]);

  for (const pName of ARDUINO_PINS) {
    if (pName === "GND" || ANALOG_PINS.includes(pName)) continue;
    const val = arduinoState.pins[pName] || 0;
    if (val > 0.01) {
      positiveSources.push({ id: `ARD_${pName}`, level: val, voltage: 5 * val, sourcePin: pName });
    }
  }

  for (const n of nodes) {
    if (n.type === "BATTERY") {
      positiveSources.push({ id: `NODE_${n.id}_VCC`, level: 1, voltage: 9, sourcePin: "BAT" });
      groundSet.add(`NODE_${n.id}_GND`);
    }
  }

  const shortHit = findPath(adj, positiveSources, groundSet);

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
    } else if (n.type === "LDR") {
      const hasVcc = findPath(adj, positiveSources, new Set([`NODE_${n.id}_VCC`]));
      const hasGnd = findPath(adj, [{ id: `NODE_${n.id}_GND`, level: 1, voltage: 0 }], groundSet);
      n.powered = Boolean(hasVcc && hasGnd);
      n.openGround = Boolean(hasVcc && !hasGnd);
      const lvl = clamp(n.lightLevel ?? 0.65, 0.05, 1);
      n.signalLevel = n.powered ? lvl : 0;
      if (n.powered) {
        positiveSources.push({
          id: `NODE_${n.id}_SIG`,
          level: lvl,
          voltage: hasVcc.voltage * lvl,
          sourcePin: "LDR"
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
  let potentialAdj = null;

  const env = { adj, positiveSources, groundSet, findPath };
  for (const n of nodes) {
    if (n.type === "BATTERY" || n.type === "POT" || n.type === "ULTRASONIC" || n.type === "LDR") continue;

    if (ExtComponents[n.type]) {
      ExtComponents[n.type].evaluate?.(n, env);
      if (n.openGround) openGroundCount++;
      continue;
    }

    if (n.type === "RESISTOR" || n.type === "BUTTON") {
      const hit = findPath(adj, positiveSources, new Set([`NODE_${n.id}_A`, `NODE_${n.id}_B`]));
      n.powered = Boolean(hit);
      n.openGround = false;
      n.signalLevel = hit ? hit.level : 0;
      n.resistance = n.type === "RESISTOR" ? (n.ohms || 220) : 0;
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
    n.openGround = Boolean(posHit && !gndHit &&
      !findPath(potentialAdj ||= buildAdjacency(true), [{ id: gndPin, level: 1, voltage: 0 }], groundSet));
    if (n.openGround) openGroundCount++;

    n.signalLevel = n.powered ? posHit.level * (gndHit.level ?? 1) : 0;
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
  if (shortHit && shortHit.res === 0) {
    pill.textContent = `Kısa Devre: ${shortHit.sourcePin} doğrudan GND'ye bağlı!`;
    pill.classList.add("warn");
  } else if (burnedWarning) {
    pill.textContent = "Uyarı: 9V hatta dirençsiz LED yandı!";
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
  analyzeCircuitDiagnostics(adj, positiveSources, groundSet, shortHit);
  return env;
}

function isPointNearSegment(px, py, x1, y1, x2, y2) {
  const abx = x2 - x1;
  const aby = y2 - y1;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq === 0 ? 0 : clamp(((px - x1) * abx + (py - y1) * aby) / lenSq, 0, 1);
  const cx = x1 + t * abx;
  const cy = y1 + t * aby;
  return Math.hypot(px - cx, py - cy) <= 7;
}

function findHoveredWire(wx, wy, pinMap) {
  for (let i = wires.length - 1; i >= 0; i--) {
    const w = wires[i];
    const p1 = pinMap.get(w.from);
    const p2 = pinMap.get(w.to);
    if (!p1 || !p2) continue;
    if (isPointNearSegment(wx, wy, p1.x, p1.y, p2.x, p2.y)) return i;
  }
  return -1;
}

function drawArduinoBoard2D() {
  const r = getArduinoRect();
  ctx2d.save();

  ctx2d.fillStyle = "#475569";
  ctx2d.fillRect(r.x - 54, r.y + 34, 34, 44);
  ctx2d.fillStyle = "#cbd5e1";
  ctx2d.fillRect(r.x - 20, r.y + 38, 22, 36);

  ctx2d.fillStyle = "#1e293b";
  ctx2d.fillRect(r.x - 10, r.y + r.h - 68, 24, 32);

  ctx2d.fillStyle = "#0284c7";
  ctx2d.strokeStyle = "#38bdf8";
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.roundRect(r.x, r.y, r.w, r.h, 12);
  ctx2d.fill();
  ctx2d.stroke();

  ctx2d.fillStyle = "#e2e8f0";
  ctx2d.beginPath();
  ctx2d.arc(r.x + 18, r.y + 20, 7, 0, Math.PI * 2);
  ctx2d.fill();
  ctx2d.fillStyle = "#ef4444";
  ctx2d.beginPath();
  ctx2d.arc(r.x + 18, r.y + 20, 4, 0, Math.PI * 2);
  ctx2d.fill();

  ctx2d.fillStyle = "#ffffff";
  ctx2d.font = "800 13px system-ui";
  ctx2d.textAlign = "left";
  ctx2d.fillText("ARDUINO", r.x + 34, r.y + 125);
  ctx2d.fillStyle = "#bae6fd";
  ctx2d.font = "700 11px system-ui";
  ctx2d.fillText("UNO R3", r.x + 34, r.y + 141);

  ctx2d.fillStyle = "#0f172a";
  ctx2d.fillRect(r.x + 36, r.y + 165, 68, 22);

  const led13On = (arduinoState.pins["D13"] || 0) > 0.5;
  ctx2d.fillStyle = led13On ? "#fef08a" : "#64748b";
  ctx2d.beginPath();
  ctx2d.arc(r.x + 22, r.y + 84, 4.5, 0, Math.PI * 2);
  ctx2d.fill();

  for (const pinName of ARDUINO_PINS) {
    const p = getArduinoPinPos(pinName);
    const active = (arduinoState.pins[pinName] || 0) > 0.01 || (arduinoState.inputReads[pinName] || 0) > 0.01;

    ctx2d.fillStyle = "#0f172a";
    ctx2d.fillRect(p.x - 14, p.y - 5, 14, 10);

    if (showLabels) {
      ctx2d.fillStyle = "#f8fafc";
      ctx2d.font = "700 9.5px monospace";
      ctx2d.textAlign = "right";
      ctx2d.textBaseline = "middle";
      ctx2d.fillText(pinName, p.x - 18, p.y);
    }

    ctx2d.fillStyle = active ? "#22c55e" : (pinName === "5V" ? "#ef4444" : (pinName === "GND" ? "#94a3b8" : "#facc15"));
    ctx2d.beginPath();
    ctx2d.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
    ctx2d.fill();
  }
  ctx2d.restore();
}

function drawBreadboard2D() {
  if (!hasBreadboard) return;
  const br = getBreadboardRect();
  ctx2d.save();

  ctx2d.fillStyle = "#1e293b";
  ctx2d.strokeStyle = "#475569";
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.roundRect(br.x, br.y, br.w, br.h, 10);
  ctx2d.fill();
  ctx2d.stroke();

  ctx2d.fillStyle = "#0f172a";
  ctx2d.fillRect(br.x + 14, br.y + br.h / 2 - 7, br.w - 28, 14);

  ctx2d.strokeStyle = "#ef4444";
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.moveTo(br.x + 28, br.y + 28);
  ctx2d.lineTo(br.x + br.w - 28, br.y + 28);
  ctx2d.stroke();

  ctx2d.strokeStyle = "#3b82f6";
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.moveTo(br.x + 28, br.y + br.h - 28);
  ctx2d.lineTo(br.x + br.w - 28, br.y + br.h - 28);
  ctx2d.stroke();

  if (showLabels) {
    ctx2d.fillStyle = "#f87171";
    ctx2d.font = "800 10px monospace";
    ctx2d.textAlign = "center";
    ctx2d.fillText("+", br.x + 16, br.y + 18);
    ctx2d.fillText("+", br.x + br.w - 16, br.y + 18);

    ctx2d.fillStyle = "#60a5fa";
    ctx2d.fillText("-", br.x + 16, br.y + br.h - 18);
    ctx2d.fillText("-", br.x + br.w - 16, br.y + br.h - 18);

    const rowLettersTop = ["j", "i", "h", "g", "f"];
    const rowLettersBot = ["e", "d", "c", "b", "a"];
    ctx2d.fillStyle = "#94a3b8";
    ctx2d.font = "700 8.5px monospace";
    rowLettersTop.forEach((ch, idx) => {
      const ry = br.y + 52 + idx * 14;
      ctx2d.fillText(ch, br.x + 18, ry);
      ctx2d.fillText(ch, br.x + br.w - 18, ry);
    });
    rowLettersBot.forEach((ch, idx) => {
      const ry = br.y + br.h / 2 + 22 + idx * 14;
      ctx2d.fillText(ch, br.x + 18, ry);
      ctx2d.fillText(ch, br.x + br.w - 18, ry);
    });
  }

  ctx2d.fillStyle = "#94a3b8";
  for (let col = 0; col < 24; col++) {
    const hx = br.x + 36 + col * 15;
    for (let rIdx = 0; rIdx < 5; rIdx++) {
      const topY = br.y + 52 + rIdx * 14;
      const botY = br.y + br.h / 2 + 22 + rIdx * 14;
      ctx2d.fillRect(hx - 1.2, topY - 1.2, 2.4, 2.4);
      ctx2d.fillRect(hx - 1.2, botY - 1.2, 2.4, 2.4);
    }
  }

  for (const bp of getBreadboardRailPins()) {
    ctx2d.fillStyle = bp.rail === "VCC" ? "#ef4444" : "#3b82f6";
    ctx2d.beginPath();
    ctx2d.arc(bp.x, bp.y, 4.5, 0, Math.PI * 2);
    ctx2d.fill();
  }
  ctx2d.restore();
}

function drawNodeOverlay2D(n, b) {
  if (n.diagLevel === "error" || n.diagLevel === "warn") {
    ctx2d.save();
    const pulse = 0.55 + 0.35 * Math.sin(Date.now() / 220);
    ctx2d.strokeStyle = n.diagLevel === "error"
      ? `rgba(239, 68, 68, ${pulse.toFixed(2)})`
      : `rgba(245, 158, 11, ${pulse.toFixed(2)})`;
    ctx2d.lineWidth = 2.2;
    ctx2d.setLineDash([4, 3]);
    ctx2d.beginPath();
    ctx2d.roundRect(b.left - 5, b.top - 5, b.w + 10, b.h + 10, 9);
    ctx2d.stroke();

    if (showLabels && n.diagHint) {
      ctx2d.setLineDash([]);
      ctx2d.font = "700 9px system-ui";
      const tw = ctx2d.measureText(n.diagHint).width + 10;
      ctx2d.fillStyle = n.diagLevel === "error" ? "rgba(153, 27, 27, 0.95)" : "rgba(146, 64, 14, 0.95)";
      ctx2d.beginPath();
      ctx2d.roundRect(b.cx - tw / 2, b.bottom + 7, tw, 15, 4);
      ctx2d.fill();
      ctx2d.fillStyle = "#fef2f2";
      ctx2d.textAlign = "center";
      ctx2d.textBaseline = "middle";
      ctx2d.fillText(n.diagHint, b.cx, b.bottom + 14.5);
    }
    ctx2d.restore();
  }

  for (const np of getNodePins(n)) {
    const isGnd = np.role === "gnd";
    const isSrc = np.role === "source" || np.role === "vcc" || np.role === "in";
    ctx2d.fillStyle = isGnd ? "#60a5fa" : (isSrc ? "#f87171" : "#facc15");
    ctx2d.beginPath();
    ctx2d.arc(np.x, np.y, 4.6, 0, Math.PI * 2);
    ctx2d.fill();

    if (showLabels) {
      ctx2d.fillStyle = "#cbd5e1";
      ctx2d.font = "700 8.5px monospace";
      ctx2d.textAlign = np.x <= b.cx ? "left" : "right";
      ctx2d.fillText(np.label, np.x <= b.cx ? np.x + 7 : np.x - 7, np.y);
    }
  }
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

  ctx2d.fillStyle = "rgba(148, 163, 184, 0.14)";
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
    const strokeCol = isHov ? "#f87171" : resolveWireColor(w);

    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.moveTo(p1.x, p1.y);
    ctx2d.lineTo(p2.x, p2.y);
    ctx2d.strokeStyle = "rgba(0, 0, 0, 0.35)";
    ctx2d.lineWidth = isHov ? 6 : 4.2;
    ctx2d.lineCap = "round";
    ctx2d.stroke();

    ctx2d.beginPath();
    ctx2d.moveTo(p1.x, p1.y);
    ctx2d.lineTo(p2.x, p2.y);
    ctx2d.strokeStyle = strokeCol;
    ctx2d.lineWidth = isHov ? 3.8 : 2.3;
    ctx2d.lineCap = "round";
    ctx2d.stroke();
    ctx2d.restore();
  });

  if (paletteDropPreview) {
    ctx2d.save();
    ctx2d.setLineDash([6, 4]);
    ctx2d.strokeStyle = "#10b981";
    ctx2d.fillStyle = "rgba(16, 185, 129, 0.14)";
    ctx2d.lineWidth = 2;
    ctx2d.beginPath();
    ctx2d.roundRect(paletteDropPreview.x, paletteDropPreview.y, paletteDropPreview.w, paletteDropPreview.h, 8);
    ctx2d.fill();
    ctx2d.stroke();
    ctx2d.restore();
  }

  if (wiringFrom) {
    const targetPt = snapTarget ? { x: snapTarget.x, y: snapTarget.y } : mouseWorld2d;
    ctx2d.save();
    ctx2d.setLineDash([5, 4]);
    ctx2d.beginPath();
    ctx2d.moveTo(wiringFrom.x, wiringFrom.y);
    ctx2d.lineTo(targetPt.x, targetPt.y);
    ctx2d.strokeStyle = snapTarget ? "#22c55e" : "#facc15";
    ctx2d.lineWidth = 2.5;
    ctx2d.stroke();
    ctx2d.restore();
  }

  for (const n of nodes) {
    const isSelected = selectedNodeId === n.id;
    const b = getNodeBounds2D(n);
    const rotRad = (((n.rotation || 0) % 4) * Math.PI) / 2;

    const extDef = ExtComponents[n.type];
    if (extDef) {
      ctx2d.save();
      ctx2d.translate(b.cx, b.cy);
      ctx2d.rotate(rotRad);
      extDef.draw2D(ctx2d, n, { w: n.w, h: n.h, selected: isSelected, labels: showLabels });
      ctx2d.restore();
      drawNodeOverlay2D(n, b);
      continue;
    }

    ctx2d.save();
    ctx2d.translate(b.cx, b.cy);
    ctx2d.rotate(rotRad);

    const isResistor = n.type === "RESISTOR";
    const isLed = n.type === "LED_RED" || n.type === "LED_GREEN";
    const isRgb = n.type === "RGB_LED";
    const isButton = n.type === "BUTTON";
    const isPot = n.type === "POT";
    const isLdr = n.type === "LDR";
    const isServo = n.type === "SERVO";
    const isBuzzer = n.type === "BUZZER";
    const isUltrasonic = n.type === "ULTRASONIC";
    const isBattery = n.type === "BATTERY";

    const nodePins = getNodePins(n);

    ctx2d.save();
    for (const p of nodePins) {
      let sx = 0;
      let sy = 0;
      if (isResistor) {
        sx = p.lx < 0 ? -18 : 18;
        sy = 0;
      } else if (isLed) {
        sx = p.lx < 0 ? -11 : 11;
        sy = 0;
      } else if (isRgb) {
        sx = p.lx < 0 ? -13 : 13;
        sy = p.ly * 0.45;
      } else if (isButton) {
        sx = p.lx < 0 ? -17 : 17;
        sy = 0;
      } else if (isLdr) {
        sx = p.lx < 0 ? -18 : 18;
        sy = p.ly * 0.5;
      } else if (isPot) {
        sx = p.lx < 0 ? -19 : 19;
        sy = p.ly * 0.5;
      } else if (isServo) {
        sx = -22;
        sy = p.ly * 0.5;
      } else if (isBuzzer) {
        sx = p.lx < 0 ? -16 : 16;
        sy = 0;
      } else if (isUltrasonic) {
        sx = p.lx < 0 ? -24 : 24;
        sy = p.ly * 0.55;
      } else if (isBattery) {
        sx = 22;
        sy = p.ly;
      }

      if (isServo) {
        ctx2d.strokeStyle = p.key === "SIG" ? "#f97316" : p.key === "VCC" ? "#ef4444" : "#3b82f6";
        ctx2d.lineWidth = 2.6;
      } else {
        ctx2d.strokeStyle = "#cbd5e1";
        ctx2d.lineWidth = 2.3;
      }
      ctx2d.lineCap = "round";
      ctx2d.beginPath();
      ctx2d.moveTo(sx, sy);
      ctx2d.lineTo(p.lx, p.ly);
      ctx2d.stroke();
    }
    ctx2d.restore();

    if (isResistor) {
      ctx2d.fillStyle = "#fde68a";
      ctx2d.strokeStyle = "#b45309";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-18, -8, 36, 16, 6);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "#ef4444";
      ctx2d.fillRect(-10, -8, 3, 16);
      ctx2d.fillRect(-3, -8, 3, 16);
      ctx2d.fillStyle = "#92400e";
      ctx2d.fillRect(4, -8, 3, 16);
      ctx2d.fillStyle = "#eab308";
      ctx2d.fillRect(11, -8, 3, 16);
    } else if (isLed) {
      const isRed = n.type === "LED_RED";
      const on = n.powered && !n.burned;
      const baseFill = n.burned
        ? "#475569"
        : isRed
        ? on
          ? "#ef4444"
          : "#991b1b"
        : on
        ? "#10b981"
        : "#065f46";

      if (on) {
        ctx2d.save();
        ctx2d.fillStyle = isRed ? "rgba(239, 68, 68, 0.25)" : "rgba(16, 185, 129, 0.25)";
        ctx2d.beginPath();
        ctx2d.arc(0, -2, 22, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.restore();
      }

      ctx2d.fillStyle = baseFill;
      ctx2d.strokeStyle = n.burned ? "#1e293b" : isRed ? "#f87171" : "#34d399";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.arc(0, -1, 10.5, Math.PI, 0);
      ctx2d.lineTo(12, 6);
      ctx2d.lineTo(-12, 6);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx2d.beginPath();
      ctx2d.ellipse(-3.5, -5.5, 2.2, 4.5, -0.25, 0, Math.PI * 2);
      ctx2d.fill();
    } else if (isRgb) {
      const { r, g, b: bl } = n.rgb;
      if (n.powered) {
        ctx2d.save();
        ctx2d.fillStyle = `rgba(${r}, ${g}, ${bl}, 0.28)`;
        ctx2d.beginPath();
        ctx2d.arc(0, -2, 26, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.restore();
      }

      ctx2d.fillStyle = n.powered ? `rgb(${r}, ${g}, ${bl})` : "#334155";
      ctx2d.strokeStyle = n.powered ? "#f8fafc" : "#64748b";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.arc(0, -1, 13, Math.PI, 0);
      ctx2d.lineTo(15, 8);
      ctx2d.lineTo(-15, 8);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "rgba(255, 255, 255, 0.42)";
      ctx2d.beginPath();
      ctx2d.ellipse(-4.5, -6, 2.5, 5, -0.25, 0, Math.PI * 2);
      ctx2d.fill();
    } else if (isButton) {
      ctx2d.fillStyle = "#334155";
      ctx2d.strokeStyle = isSelected ? "#38bdf8" : "#64748b";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-17, -17, 34, 34, 6);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "#94a3b8";
      for (const [rx, ry] of [[-12, -12], [12, -12], [-12, 12], [12, 12]]) {
        ctx2d.beginPath();
        ctx2d.arc(rx, ry, 2, 0, Math.PI * 2);
        ctx2d.fill();
      }

      ctx2d.fillStyle = n.pressed ? "#10b981" : "#ef4444";
      ctx2d.strokeStyle = n.pressed ? "#6ee7b7" : "#fca5a5";
      ctx2d.lineWidth = 1.4;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, n.pressed ? 8.2 : 9.5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
    } else if (isLdr) {
      const pct = Math.round((n.lightLevel ?? 0.65) * 100);
      ctx2d.fillStyle = "#0f766e";
      ctx2d.strokeStyle = isSelected ? "#5eead4" : "#2dd4bf";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-18, -17, 36, 34, 7);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = `rgba(250, 204, 21, ${0.25 + (pct / 100) * 0.65})`;
      ctx2d.strokeStyle = "#fde047";
      ctx2d.lineWidth = 1.4;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 11, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
    } else if (isPot) {
      ctx2d.fillStyle = "#0284c7";
      ctx2d.strokeStyle = isSelected ? "#7dd3fc" : "#38bdf8";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-19, -19, 38, 38, 7);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "#e2e8f0";
      ctx2d.strokeStyle = "#475569";
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 12.5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();

      const ang = -2.2 + n.potValue * 4.4;
      ctx2d.strokeStyle = "#0f172a";
      ctx2d.lineWidth = 2.6;
      ctx2d.lineCap = "round";
      ctx2d.beginPath();
      ctx2d.moveTo(0, 0);
      ctx2d.lineTo(Math.cos(ang) * 9.5, Math.sin(ang) * 9.5);
      ctx2d.stroke();
    } else if (isServo) {
      ctx2d.fillStyle = "#1d4ed8";
      ctx2d.fillRect(-26, -15, 52, 30);

      ctx2d.fillStyle = "#2563eb";
      ctx2d.strokeStyle = isSelected ? "#7dd3fc" : "#60a5fa";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-22, -14, 44, 28, 5);
      ctx2d.fill();
      ctx2d.stroke();

      const hubX = 8;
      ctx2d.save();
      ctx2d.translate(hubX, 0);
      ctx2d.rotate(n.servoAngle || 0);
      ctx2d.fillStyle = "#f8fafc";
      ctx2d.strokeStyle = "#334155";
      ctx2d.lineWidth = 1.2;
      ctx2d.beginPath();
      ctx2d.roundRect(-4, -3.5, 22, 7, 3.5);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.restore();

      ctx2d.fillStyle = "#e2e8f0";
      ctx2d.beginPath();
      ctx2d.arc(hubX, 0, 5.5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.fillStyle = "#475569";
      ctx2d.beginPath();
      ctx2d.arc(hubX, 0, 2, 0, Math.PI * 2);
      ctx2d.fill();
    } else if (isBuzzer) {
      ctx2d.fillStyle = "#1e293b";
      ctx2d.strokeStyle = n.powered ? "#38bdf8" : isSelected ? "#7dd3fc" : "#64748b";
      ctx2d.lineWidth = 1.8;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 17, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.strokeStyle = "#334155";
      ctx2d.lineWidth = 1.2;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 11.5, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.fillStyle = n.powered ? "#38bdf8" : "#cbd5e1";
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 4.2, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.fillStyle = "#f87171";
      ctx2d.font = "800 9px monospace";
      ctx2d.fillText("+", -10, -8);
    } else if (isUltrasonic) {
      ctx2d.fillStyle = "#0891b2";
      ctx2d.strokeStyle = isSelected ? "#7dd3fc" : "#22d3ee";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-24, -18, 48, 36, 6);
      ctx2d.fill();
      ctx2d.stroke();

      for (const ex of [-11, 11]) {
        ctx2d.fillStyle = "#e2e8f0";
        ctx2d.strokeStyle = "#475569";
        ctx2d.lineWidth = 1.4;
        ctx2d.beginPath();
        ctx2d.arc(ex, 0, 8.5, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.stroke();

        ctx2d.fillStyle = "#1e293b";
        ctx2d.beginPath();
        ctx2d.arc(ex, 0, 4.5, 0, Math.PI * 2);
        ctx2d.fill();
      }
    } else if (isBattery) {
      ctx2d.fillStyle = "#1e293b";
      ctx2d.strokeStyle = isSelected ? "#38bdf8" : "#64748b";
      ctx2d.lineWidth = 1.6;
      ctx2d.beginPath();
      ctx2d.roundRect(-22, -20, 44, 40, 6);
      ctx2d.fill();
      ctx2d.stroke();

      ctx2d.fillStyle = "#f59e0b";
      ctx2d.beginPath();
      ctx2d.roundRect(8, -20, 14, 40, [0, 6, 6, 0]);
      ctx2d.fill();

      ctx2d.fillStyle = "#ef4444";
      ctx2d.fillRect(22, -14, 5, 6);
      ctx2d.fillStyle = "#3b82f6";
      ctx2d.fillRect(22, 8, 5, 6);
    }

    ctx2d.fillStyle = "#f8fafc";
    ctx2d.font = "700 10px system-ui";
    ctx2d.textAlign = "center";
    ctx2d.textBaseline = "middle";

    const pwmPct = Math.round(n.signalLevel * 100);
    const titles = {
      BATTERY: "9V",
      BUTTON: n.pressed ? "BUTON [ON]" : "BUTON [OFF]",
      POT: showLabels ? `POT [%${Math.round(n.potValue * 100)}]` : "POT",
      LDR: showLabels ? `LDR [%${Math.round((n.lightLevel ?? 0.65) * 100)}]` : "LDR",
      RESISTOR: showLabels ? `${formatResistance(n.ohms || 220)}` : "",
      LED_RED: n.burned ? "LED [YANDI]" : showLabels && n.powered ? `KIRMIZI [%${pwmPct}]` : "KIRMIZI LED",
      LED_GREEN: n.burned ? "LED [YANDI]" : showLabels && n.powered ? `YEŞİL [%${pwmPct}]` : "YEŞİL LED",
      SERVO: "SERVO SG90",
      BUZZER: n.powered ? "BUZZER [SES]" : "BUZZER",
      ULTRASONIC: showLabels ? `HC-SR04 [${n.distanceCm}cm]` : "HC-SR04",
      RGB_LED: showLabels && n.powered ? `RGB (${n.rgb.r},${n.rgb.g},${n.rgb.b})` : "RGB LED"
    };

    if (titles[n.type]) {
      let labelY = 0;
      if (isResistor) labelY = -17;
      else if (isLed) labelY = -20;
      else if (isRgb) labelY = -23;
      else if (isButton) labelY = -25;
      else if (isPot) labelY = -27;
      else if (isLdr) labelY = -25;
      else if (isServo) labelY = -23;
      else if (isBuzzer) labelY = -25;
      else if (isUltrasonic) labelY = -26;
      else if (isBattery) labelY = -2;

      if (isBattery) {
        ctx2d.fillStyle = "#f8fafc";
        ctx2d.font = "800 11px system-ui";
        ctx2d.fillText("9V", -6, 0);
      } else {
        ctx2d.fillText(titles[n.type], 0, labelY);
      }
    }

    ctx2d.restore();

    drawNodeOverlay2D(n, b);
  }

  const activePin = snapTarget || hoveredPin;
  if (activePin) {
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.arc(activePin.x, activePin.y, 8.5, 0, Math.PI * 2);
    ctx2d.fillStyle = "rgba(16, 185, 129, 0.25)";
    ctx2d.fill();
    ctx2d.strokeStyle = "#10b981";
    ctx2d.lineWidth = 1.5;
    ctx2d.stroke();
    ctx2d.restore();
  }

  ctx2d.restore();
}

function updateProbe2D(sx, sy) {
  const probe = document.getElementById("probe-2d");
  if (!probe || isPanning2D || wiringFrom) {
    probe?.classList.add("hidden");
    return;
  }

  let info = null;
  if (hoveredPin) {
    if (hoveredPin.owner === "arduino") {
      const pName = hoveredPin.pinName;
      const v = ((arduinoState.pins[pName] || arduinoState.inputReads[pName] || 0) * 5).toFixed(2);
      info = `${pName} • ${v}V`;
    } else if (hoveredPin.owner === "bb") {
      info = `${hoveredPin.label} Rayı • ${hoveredPin.rail === "VCC" ? "5.00V" : "0.00V"}`;
    } else if (hoveredPin.owner === "node") {
      const n = nodes.find((item) => item.id === hoveredPin.nodeId);
      const v = n ? ((n.type === "BATTERY" ? 9 : 5) * (n.signalLevel || (n.powered ? 1 : 0))).toFixed(2) : "0.00";
      info = `Pin ${hoveredPin.label} • ${v}V`;
    }
  } else if (hoveredNodeId !== null) {
    const n = nodes.find((item) => item.id === hoveredNodeId);
    if (n) {
      const extra = n.type === "RESISTOR" ? ` • ${formatResistance(n.ohms || 220)}` : (n.resistance ? ` • Hat: ${formatResistance(n.resistance)}` : "");
      info = `${n.type}${extra} • ${n.powered ? "Aktif" : "Pasif"}`;
    }
  } else if (hoveredWireIndex !== -1 && wires[hoveredWireIndex]) {
    const w = wires[hoveredWireIndex];
    const isGnd = w.from.includes("GND") || w.to.includes("GND") || w.from.includes("NEG") || w.to.includes("NEG");
    info = `Kablo: ${isGnd ? "0.00V (GND)" : "Sinyal/Güç Hattı"} • Silmek için tıkla`;
  }

  if (info) {
    probe.textContent = info;
    probe.style.left = `${sx + 14}px`;
    probe.style.top = `${sy + 14}px`;
    probe.classList.remove("hidden");
  } else {
    probe.classList.add("hidden");
  }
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
    sx: view3d.width / 2 + rx * scale + (cam.panX || 0),
    sy: view3d.height / 2 + ry * scale + (cam.panY || 0),
    depth,
    scale
  };
}

function draw3DPolygon(pts, fill, stroke = "rgba(15, 23, 42, 0.3)", shade = 0) {
  ctx3d.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx3d.moveTo(p.sx, p.sy) : ctx3d.lineTo(p.sx, p.sy)));
  ctx3d.closePath();
  ctx3d.fillStyle = fill;
  ctx3d.fill();
  if (shade) {
    ctx3d.fillStyle = shade > 0 ? `rgba(255,255,255,${shade})` : `rgba(2,6,23,${-shade})`;
    ctx3d.fill();
  }
  if (stroke) {
    ctx3d.strokeStyle = stroke;
    ctx3d.lineWidth = 1;
    ctx3d.stroke();
  }
}

function rotatePointXZ(dx, dz, rotSteps) {
  const r = ((rotSteps || 0) % 4 + 4) % 4;
  if (r === 0) return { dx, dz };
  if (r === 1) return { dx: -dz, dz: dx };
  if (r === 2) return { dx: -dx, dz: -dz };
  return { dx: dz, dz: -dx };
}

function draw3DBox(cx, cy, cz, w, h, d, colors, rotSteps = 0) {
  const hw = w / 2;
  const hd = d / 2;
  const corners = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd]
  ].map(([lx, lz]) => rotatePointXZ(lx, lz, rotSteps));

  const v = [
    project3D(cx + corners[0].dx, cy, cz + corners[0].dz),
    project3D(cx + corners[1].dx, cy, cz + corners[1].dz),
    project3D(cx + corners[2].dx, cy, cz + corners[2].dz),
    project3D(cx + corners[3].dx, cy, cz + corners[3].dz),
    project3D(cx + corners[0].dx, cy - h, cz + corners[0].dz),
    project3D(cx + corners[1].dx, cy - h, cz + corners[1].dz),
    project3D(cx + corners[2].dx, cy - h, cz + corners[2].dz),
    project3D(cx + corners[3].dx, cy - h, cz + corners[3].dz)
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
    .forEach((f) => {
      let shade = 0.1;
      if (f.idx[0] !== 4) {
        const [a, b] = [v[f.idx[0]], v[f.idx[1]]];
        const tilt = (b.sy - a.sy) / (Math.hypot(b.sx - a.sx, b.sy - a.sy) || 1);
        shade = -0.14 - 0.14 * tilt;
      }
      draw3DPolygon(f.idx.map((i) => v[i]), f.color, undefined, shade);
    });

  return v;
}

function draw3DShadow(cx, cz, w, d, rotSteps = 0) {
  for (const k of [0.72, 0.6, 0.5]) {
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => {
      const r = rotatePointXZ(x * w * k, z * d * k, rotSteps);
      return project3D(cx + r.dx + 4, -0.2, cz + r.dz + 4);
    });
    draw3DPolygon(pts, "rgba(2, 6, 23, 0.14)", null);
  }
}

function draw3DBackdrop() {
  const { width: w, height: h } = view3d;
  const bg = ctx3d.createRadialGradient(w / 2, h * 0.4, 20, w / 2, h / 2, Math.max(w, h) * 0.8);
  bg.addColorStop(0, "#1e2f4d");
  bg.addColorStop(1, "#050a15");
  ctx3d.fillStyle = bg;
  ctx3d.fillRect(0, 0, w, h);
  ctx3d.lineWidth = 1;
  for (let i = -8; i <= 8; i++) {
    ctx3d.strokeStyle = `rgba(125, 211, 252, ${0.16 - Math.abs(i) * 0.016})`;
    for (const [x1, z1, x2, z2] of [[i * 50, -400, i * 50, 400], [-400, i * 50, 400, i * 50]]) {
      const p = project3D(x1, 15, z1), q = project3D(x2, 15, z2);
      ctx3d.beginPath();
      ctx3d.moveTo(p.sx, p.sy);
      ctx3d.lineTo(q.sx, q.sy);
      ctx3d.stroke();
    }
  }
}

function draw3DDome(cx, cz, color) {
  const base = project3D(cx, -10, cz), top = project3D(cx, -21, cz);
  const r = 6.5 * base.scale;
  ctx3d.save();
  ctx3d.fillStyle = color;
  ctx3d.beginPath();
  ctx3d.ellipse(base.sx, base.sy, r, r * 0.45, 0, 0, Math.PI);
  ctx3d.arc(top.sx, top.sy, r, Math.PI, Math.PI * 2);
  ctx3d.closePath();
  ctx3d.fill();
  const gloss = ctx3d.createRadialGradient(top.sx - r * 0.4, top.sy - r * 0.4, 0, top.sx, top.sy, r * 1.8);
  gloss.addColorStop(0, "rgba(255,255,255,0.8)");
  gloss.addColorStop(0.35, "rgba(255,255,255,0.1)");
  gloss.addColorStop(1, "rgba(2,6,23,0.45)");
  ctx3d.fillStyle = gloss;
  ctx3d.fill();
  ctx3d.restore();
}

function draw3DPinLegs(cx, cz, spanX, legHeight, rotSteps = 0) {
  const halfSpan = spanX / 2;
  for (const ox of [-halfSpan, halfSpan]) {
    const r = rotatePointXZ(ox, 0, rotSteps);
    draw3DBox(cx + r.dx, 0, cz + r.dz, 2.2, legHeight, 2.2, {
      top: "#f8fafc",
      front: "#cbd5e1",
      side: "#94a3b8"
    }, rotSteps);
  }
}

function draw3DLabelBadge(sx, sy, text) {
  if (!showLabels) return;
  ctx3d.save();
  ctx3d.font = "700 9.5px system-ui";
  const tw = ctx3d.measureText(text).width + 11;
  ctx3d.fillStyle = "rgba(15, 23, 42, 0.9)";
  ctx3d.strokeStyle = "rgba(125, 211, 252, 0.45)";
  ctx3d.lineWidth = 1;
  ctx3d.beginPath();
  ctx3d.roundRect(sx - tw / 2, sy - 16, tw, 15, 4);
  ctx3d.fill();
  ctx3d.stroke();
  ctx3d.fillStyle = "#f8fafc";
  ctx3d.textAlign = "center";
  ctx3d.textBaseline = "middle";
  ctx3d.fillText(text, sx, sy - 8.5);
  ctx3d.restore();
}

function draw3DWorkbench() {
  draw3DBox(25, 14, 0, 440, 8, 270, {
    top: "#1e293b",
    front: "#172033",
    side: "#0f172a"
  });

  const ax = -125;
  draw3DShadow(ax, 0, 118, 152);
  draw3DBox(ax, 6, 0, 114, 6, 148, {
    top: "#0284c7",
    front: "#0369a1",
    side: "#075985"
  });

  draw3DBox(ax - 32, 0, -66, 22, 15, 25, {
    top: "#cbd5e1",
    front: "#94a3b8",
    side: "#64748b"
  });

  draw3DBox(ax + 32, 0, -64, 18, 13, 21, {
    top: "#334155",
    front: "#1e293b",
    side: "#0f172a"
  });

  draw3DBox(ax + 8, 0, 12, 18, 5, 54, {
    top: "#334155",
    front: "#1e293b",
    side: "#0f172a"
  });

  draw3DBox(ax + 48, 0, 0, 8, 10, 130, {
    top: "#1e293b",
    front: "#0f172a",
    side: "#020617"
  });
  draw3DBox(ax - 48, 0, 10, 8, 10, 106, {
    top: "#1e293b",
    front: "#0f172a",
    side: "#020617"
  });

  draw3DBox(ax + 12, 0, -34, 6, 3.5, 6, {
    top: "#4ade80",
    front: "#22c55e",
    side: "#15803d"
  });

  const led13On = (arduinoState.pins["D13"] || 0) > 0.5;
  draw3DBox(ax - 12, 0, -24, 7, 4, 7, {
    top: led13On ? "#fef08a" : "#64748b",
    front: led13On ? "#facc15" : "#475569",
    side: led13On ? "#eab308" : "#334155"
  });

  if (led13On) {
    const g = project3D(ax - 12, -5, -24);
    const grad = ctx3d.createRadialGradient(g.sx, g.sy, 1, g.sx, g.sy, 24 * g.scale);
    grad.addColorStop(0, "rgba(250, 204, 21, 0.9)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx3d.fillStyle = grad;
    ctx3d.beginPath();
    ctx3d.arc(g.sx, g.sy, 24 * g.scale, 0, Math.PI * 2);
    ctx3d.fill();
  }

  draw3DBoardDetails(ax);

  if (hasBreadboard) {
    const bx = 95;
    draw3DShadow(bx, 0, 214, 178);
    draw3DBox(bx, 6, 0, 210, 6, 174, {
      top: "#e2e8f0",
      front: "#cbd5e1",
      side: "#94a3b8"
    });

    const pRed1 = project3D(bx - 96, -0.3, -76);
    const pRed2 = project3D(bx + 96, -0.3, -76);
    ctx3d.strokeStyle = "#ef4444";
    ctx3d.lineWidth = 2.4 * pRed1.scale;
    ctx3d.beginPath();
    ctx3d.moveTo(pRed1.sx, pRed1.sy);
    ctx3d.lineTo(pRed2.sx, pRed2.sy);
    ctx3d.stroke();

    const pBlue1 = project3D(bx - 96, -0.3, 76);
    const pBlue2 = project3D(bx + 96, -0.3, 76);
    ctx3d.strokeStyle = "#3b82f6";
    ctx3d.lineWidth = 2.4 * pBlue1.scale;
    ctx3d.beginPath();
    ctx3d.moveTo(pBlue1.sx, pBlue1.sy);
    ctx3d.lineTo(pBlue2.sx, pBlue2.sy);
    ctx3d.stroke();

    ctx3d.fillStyle = "#334155";
    for (let gx = bx - 84; gx <= bx + 84; gx += 14) {
      for (let gz = -56; gz <= 56; gz += 14) {
        if (Math.abs(gz) < 8) continue;
        const hole = project3D(gx, -0.3, gz);
        ctx3d.fillRect(hole.sx - 1.3 * hole.scale, hole.sy - 1.3 * hole.scale, 2.6 * hole.scale, 2.6 * hole.scale);
      }
    }
  }
}

function draw3DText(x, z, text, size, color = "#e0f2fe", align = "center") {
  const o = project3D(x, -0.4, z), ax = project3D(x + 10, -0.4, z), az = project3D(x, -0.4, z - 10);
  ctx3d.save();
  ctx3d.transform((ax.sx - o.sx) / 10, (ax.sy - o.sy) / 10, (az.sx - o.sx) / 10, (az.sy - o.sy) / 10, o.sx, o.sy);
  ctx3d.font = `700 ${size}px system-ui`;
  ctx3d.textAlign = align;
  ctx3d.textBaseline = "middle";
  ctx3d.fillStyle = color;
  ctx3d.fillText(text, 0, 0);
  ctx3d.restore();
}

function draw3DBoardDetails(ax) {
  for (const [x, z] of [[-52, -69], [40, -69], [-52, 69], [40, 69]]) {
    const h = project3D(ax + x, -0.4, z);
    ctx3d.beginPath();
    ctx3d.arc(h.sx, h.sy, 3 * h.scale, 0, Math.PI * 2);
    ctx3d.fillStyle = "#0f172a";
    ctx3d.fill();
    ctx3d.lineWidth = 1.4 * h.scale;
    ctx3d.strokeStyle = "#fbbf24";
    ctx3d.stroke();
  }
  for (let z = -10; z <= 34; z += 5.5) {
    for (const x of [-3, 19]) draw3DBox(ax + x, 0, z, 4, 1.5, 2, { top: "#e2e8f0", front: "#94a3b8", side: "#64748b" });
  }
  draw3DText(ax - 14, 58, "ARDUINO", 13);
  draw3DText(ax - 14, 44, "UNO", 11);
  draw3DText(ax - 12, -15, "L", 7);
  ARDUINO_PINS.forEach((name) => {
    const pin = get3DPinPoint("ARD_" + name);
    draw3DText(pin.x - 7, pin.z, name, 6, "#f8fafc", "right");
  });
}

function map2Dto3DCoords(n) {
  const b = getNodeBounds2D(n);
  const normX = clamp((b.cx - 280) / 410, 0, 1);
  const normZ = clamp((b.cy - 80) / 320, 0, 1);
  return {
    x: 5 + normX * 185,
    z: -74 + normZ * 148
  };
}

function map3DTo2DCoords(sx, sy) {
  const xRatio = clamp((sx - view3d.width * 0.25) / Math.max(120, view3d.width * 0.5), 0, 1);
  const yRatio = clamp((sy - view3d.height * 0.2) / Math.max(120, view3d.height * 0.6), 0, 1);
  return {
    x: 295 + xRatio * 320,
    y: 90 + yRatio * 240
  };
}

function get3DPinPoint(pinId) {
  if (pinId.startsWith("ARD_")) {
    const pName = pinId.replace("ARD_", "");
    const idx = ARDUINO_PINS.indexOf(pName);
    return { x: -77, y: -10, z: -60 + idx * Math.min(8.5, 124 / (ARDUINO_PINS.length - 1)) };
  }
  if (pinId.startsWith("BB_VCC_")) {
    const idx = Number(pinId.replace("BB_VCC_", ""));
    return { x: 20 + idx * 30, y: -1, z: -76 };
  }
  if (pinId.startsWith("BB_GND_")) {
    const idx = Number(pinId.replace("BB_GND_", ""));
    return { x: 20 + idx * 30, y: -1, z: 76 };
  }
  const parts = pinId.split("_");
  const nodeId = Number(parts[1]);
  const pinKey = parts[2];
  const n = nodes.find((item) => item.id === nodeId);
  if (!n) return null;

  const c = map2Dto3DCoords(n);
  const matchedPin = getNodePins(n).find((p) => p.key === pinKey);
  const rawLx = matchedPin ? (matchedPin.lx / Math.max(1, n.w / 2)) * 9 : 0;
  const rawLz = matchedPin ? (matchedPin.ly / Math.max(1, n.h / 2)) * 8 : 0;
  const rot = rotatePointXZ(rawLx, rawLz, n.rotation || 0);

  return { x: c.x + rot.dx, y: -2, z: c.z + rot.dz };
}

function draw3DScene() {
  ctx3d.clearRect(0, 0, view3d.width, view3d.height);
  screenHitTargets3D = [];

  draw3DBackdrop();
  draw3DWorkbench();

  wires.forEach((w, idx) => {
    const p1 = get3DPinPoint(w.from);
    const p2 = get3DPinPoint(w.to);
    if (!p1 || !p2) return;

    const sProj = project3D(p1.x, p1.y, p1.z);
    const eProj = project3D(p2.x, p2.y, p2.z);
    const lift = 26 + (idx % 4) * 7 + Math.min(20, Math.hypot(p2.x - p1.x, p2.z - p1.z) * 0.1);
    const mProj = project3D((p1.x + p2.x) / 2, -lift, (p1.z + p2.z) / 2);

    ctx3d.save();
    ctx3d.beginPath();
    ctx3d.moveTo(sProj.sx, sProj.sy);
    ctx3d.quadraticCurveTo(mProj.sx, mProj.sy, eProj.sx, eProj.sy);
    ctx3d.lineCap = "round";
    const k = mProj.scale;
    for (const [color, width] of [["rgba(2,6,23,0.6)", 5], [resolveWireColor(w), 3.4], ["rgba(255,255,255,0.35)", 1]]) {
      ctx3d.strokeStyle = color;
      ctx3d.lineWidth = width * k;
      ctx3d.stroke();
    }
    ctx3d.fillStyle = "#0f172a";
    for (const end of [sProj, eProj]) ctx3d.fillRect(end.sx - 2.5 * k, end.sy - 4 * k, 5 * k, 6 * k);
    ctx3d.restore();
  });

  const sortedNodes = nodes
    .map((n) => {
      const c = map2Dto3DCoords(n);
      const p = project3D(c.x, 0, c.z);
      return { node: n, c, depth: p.depth, centerProj: p };
    })
    .sort((a, b) => b.depth - a.depth);

  for (const item of sortedNodes) {
    const { node: n, c, centerProj } = item;
    const rot = n.rotation || 0;

    if (ExtComponents[n.type]) {
      ExtComponents[n.type].draw3D(ctx3d, n, { c, rot, centerProj });
      continue;
    }

    if (n.type === "BATTERY") {
      draw3DShadow(c.x, c.z, 32, 20, rot);
      draw3DBox(c.x, 0, c.z, 30, 40, 18, { top: "#f59e0b", front: "#1e293b", side: "#0f172a" }, rot);
      const pPlus = rotatePointXZ(-7, 0, rot);
      const pMinus = rotatePointXZ(7, 0, rot);
      draw3DBox(c.x + pPlus.dx, -40, c.z + pPlus.dz, 5, 5, 5, { top: "#ef4444", front: "#dc2626", side: "#b91c1c" }, rot);
      draw3DBox(c.x + pMinus.dx, -40, c.z + pMinus.dz, 5, 5, 5, { top: "#3b82f6", front: "#2563eb", side: "#1d4ed8" }, rot);
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 26, "9V");
      screenHitTargets3D.push({ id: n.id, label: "9V Pil (+9V / GND)", sx: centerProj.sx, sy: centerProj.sy - 16, r: 22 });
    } else if (n.type === "BUTTON") {
      draw3DShadow(c.x, c.z, 22, 22, rot);
      draw3DPinLegs(c.x, c.z, 14, 4, rot);
      draw3DBox(c.x, -3, c.z, 20, 8, 20, { top: "#475569", front: "#334155", side: "#1e293b" }, rot);
      const capH = n.pressed ? 3 : 9;
      draw3DBox(c.x, -11, c.z, 11, capH, 11, {
        top: n.pressed ? "#34d399" : "#f87171",
        front: n.pressed ? "#10b981" : "#ef4444",
        side: n.pressed ? "#059669" : "#dc2626"
      }, rot);
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 18, n.pressed ? "BTN:ON" : "BTN:OFF");
      screenHitTargets3D.push({ id: n.id, label: `Buton (${n.pressed ? "Basılı" : "Açık"}) - Tıkla`, sx: centerProj.sx, sy: centerProj.sy - 10, r: 22 });
    } else if (n.type === "LDR") {
      const pct = Math.round((n.lightLevel ?? 0.65) * 100);
      draw3DShadow(c.x, c.z, 22, 22, rot);
      draw3DPinLegs(c.x, c.z, 14, 4, rot);
      draw3DBox(c.x, -3, c.z, 20, 7, 20, { top: "#2dd4bf", front: "#0f766e", side: "#115e59" }, rot);
      draw3DBox(c.x, -10, c.z, 12, 4, 12, { top: "#fde047", front: "#facc15", side: "#eab308" }, rot);
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 19, `LDR %${pct}`);
      screenHitTargets3D.push({ id: n.id, label: `LDR Işık Sensörü (%${pct}) - Işık değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 11, r: 22 });
    } else if (n.type === "POT") {
      draw3DShadow(c.x, c.z, 22, 22, rot);
      draw3DPinLegs(c.x, c.z, 14, 4, rot);
      draw3DBox(c.x, -3, c.z, 20, 8, 20, { top: "#38bdf8", front: "#0284c7", side: "#0369a1" }, rot);
      draw3DBox(c.x, -11, c.z, 12, 12, 12, { top: "#e2e8f0", front: "#cbd5e1", side: "#94a3b8" }, rot);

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

      draw3DLabelBadge(centerProj.sx, centerProj.sy - 20, `%${Math.round(n.potValue * 100)}`);
      screenHitTargets3D.push({ id: n.id, label: `Potansiyometre (%${Math.round(n.potValue * 100)}) - Çevirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 12, r: 24 });
    } else if (n.type === "RESISTOR") {
      const ohmLabel = formatResistance(n.ohms || 220);
      draw3DShadow(c.x, c.z, 26, 10, rot);
      draw3DPinLegs(c.x, c.z, 26, 7, rot);
      draw3DBox(c.x, -6, c.z, 26, 2.2, 2.2, { top: "#f1f5f9", front: "#cbd5e1", side: "#94a3b8" }, rot);
      draw3DBox(c.x, -4, c.z, 15, 7, 7, { top: "#fde68a", front: "#f59e0b", side: "#b45309" }, rot);
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 14, ohmLabel);
      screenHitTargets3D.push({ id: n.id, label: `${ohmLabel} Direnç - Değer değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 6, r: 18 });
    } else if (n.type === "LED_RED" || n.type === "LED_GREEN") {
      const isRed = n.type === "LED_RED";
      const on = n.powered && !n.burned;
      const intensity = clamp(n.signalLevel, 0.12, 1);
      const topCol = n.burned ? "#475569" : (on ? (isRed ? "#ff4d4d" : "#34d399") : (isRed ? "#991b1b" : "#065f46"));
      const sideCol = n.burned ? "#1e293b" : (on ? (isRed ? "#ef4444" : "#10b981") : (isRed ? "#7f1d1d" : "#064e3b"));

      draw3DShadow(c.x, c.z, 14, 14, rot);
      draw3DPinLegs(c.x, c.z, 14, 7, rot);
      draw3DBox(c.x, -7, c.z, 12, 3, 12, { top: "#94a3b8", front: "#64748b", side: "#475569" }, rot);
      draw3DDome(c.x, c.z, topCol);

      const pwmVal = Math.round(n.signalLevel * 255);
      const statusText = n.burned ? "YANDI" : (on ? `PWM:${pwmVal}/255` : (n.openGround ? "GND Eksik" : "KAPALI"));
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 22, on ? `${(n.signalLevel * 5).toFixed(1)}V` : (n.openGround ? "!GND" : "0V"));
      screenHitTargets3D.push({ id: n.id, label: `${isRed ? "Kırmızı" : "Yeşil"} LED [${statusText}]`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 20 });

      if (on) {
        const glow = project3D(c.x, -18, c.z);
        const radius = (14 + intensity * 26) * glow.scale;
        const grad = ctx3d.createRadialGradient(glow.sx, glow.sy, 2, glow.sx, glow.sy, radius);
        grad.addColorStop(0, isRed ? `rgba(248, 113, 113, ${0.22 + intensity * 0.65})` : `rgba(52, 211, 153, ${0.22 + intensity * 0.65})`);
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
      const maxChannel = Math.max(r, g, b) / 255;
      const topCol = n.powered ? `rgb(${r}, ${g}, ${b})` : "#475569";
      const sideCol = n.powered ? `rgba(${Math.round(r * 0.75)}, ${Math.round(g * 0.75)}, ${Math.round(b * 0.75)}, 0.95)` : "#334155";

      draw3DShadow(c.x, c.z, 16, 16, rot);
      draw3DPinLegs(c.x, c.z, 16, 7, rot);
      draw3DBox(c.x, -7, c.z, 14, 3, 14, { top: "#94a3b8", front: "#64748b", side: "#475569" }, rot);
      draw3DBox(c.x, -10, c.z, 12, 16, 12, { top: topCol, front: sideCol, side: sideCol }, rot);

      const desc = n.openGround ? "GND Eksik" : (n.powered ? `RGB(${r},${g},${b})` : "Kapalı");
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 24, n.powered ? `${r},${g},${b}` : "RGB");
      screenHitTargets3D.push({ id: n.id, label: `RGB LED [${desc}]`, sx: centerProj.sx, sy: centerProj.sy - 15, r: 22 });

      if (n.powered) {
        const glow = project3D(c.x, -19, c.z);
        const radius = (16 + maxChannel * 18) * glow.scale;
        const grad = ctx3d.createRadialGradient(glow.sx, glow.sy, 2, glow.sx, glow.sy, radius);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.25 + maxChannel * 0.65})`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx3d.fillStyle = grad;
        ctx3d.beginPath();
        ctx3d.arc(glow.sx, glow.sy, radius, 0, Math.PI * 2);
        ctx3d.fill();
      }
    } else if (n.type === "ULTRASONIC") {
      draw3DShadow(c.x, c.z, 34, 18, rot);
      draw3DBox(c.x, 0, c.z, 32, 16, 14, { top: "#22d3ee", front: "#0891b2", side: "#0e7490" }, rot);
      const eLeft = rotatePointXZ(-8, 0, rot);
      const eRight = rotatePointXZ(8, 0, rot);
      draw3DBox(c.x + eLeft.dx, -16, c.z + eLeft.dz, 11, 10, 11, { top: "#e2e8f0", front: "#cbd5e1", side: "#94a3b8" }, rot);
      draw3DBox(c.x + eRight.dx, -16, c.z + eRight.dz, 11, 10, 11, { top: "#e2e8f0", front: "#cbd5e1", side: "#94a3b8" }, rot);

      if (n.powered) {
        const wavePt = project3D(c.x, -21, c.z - 12);
        ctx3d.save();
        ctx3d.strokeStyle = "rgba(56, 189, 248, 0.85)";
        ctx3d.lineWidth = 1.6;
        ctx3d.beginPath();
        ctx3d.arc(wavePt.sx, wavePt.sy, 9 * wavePt.scale, Math.PI * 1.15, Math.PI * 1.85);
        ctx3d.stroke();
        ctx3d.restore();
      }

      draw3DLabelBadge(centerProj.sx, centerProj.sy - 24, `${n.distanceCm}cm`);
      screenHitTargets3D.push({ id: n.id, label: `HC-SR04 (${n.distanceCm} cm) - Mesafe değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 24 });
    } else if (n.type === "SERVO") {
      draw3DShadow(c.x, c.z, 30, 18, rot);
      draw3DBox(c.x, 0, c.z, 28, 22, 16, { top: "#3b82f6", front: "#2563eb", side: "#1d4ed8" }, rot);
      const hubOffset = rotatePointXZ(6, 0, rot);
      const hub = project3D(c.x + hubOffset.dx, -24, c.z + hubOffset.dz);
      const armLen = 20;
      const tipX = c.x + hubOffset.dx + Math.cos(n.servoAngle) * armLen;
      const tipZ = c.z + hubOffset.dz + Math.sin(n.servoAngle) * armLen;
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
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 24, n.powered ? `${deg}°` : "SERVO");
      screenHitTargets3D.push({ id: n.id, label: `Servo SG90 (${n.powered ? deg + "°" : "GND/Sinyal Yok"})`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 22 });
    } else if (n.type === "BUZZER") {
      draw3DShadow(c.x, c.z, 20, 20, rot);
      draw3DPinLegs(c.x, c.z, 14, 4, rot);
      draw3DBox(c.x, -3, c.z, 18, 13, 18, { top: "#334155", front: "#1e293b", side: "#0f172a" }, rot);
      draw3DBox(c.x, -16, c.z, 8, 2, 8, { top: "#cbd5e1", front: "#94a3b8", side: "#64748b" }, rot);
      draw3DLabelBadge(centerProj.sx, centerProj.sy - 20, n.powered ? "SES" : "BUZ");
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
    ctx3d.strokeStyle = `rgba(56, 189, 248, ${sw.life * 0.8})`;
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
    ctx3d.fillStyle = `rgba(148, 163, 184, ${p.life * 0.55})`;
    ctx3d.beginPath();
    ctx3d.arc(proj.sx, proj.sy, (1 - p.life) * 14 + 4, 0, Math.PI * 2);
    ctx3d.fill();
  }
}

let renderQueued = false;
function renderAll() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    draw2D();
    draw3DScene();
    recordScopeSample();
  });
}

function animationLoop() {
  const needsRedraw =
    smokeParticles.length > 0 ||
    soundWaves.length > 0 ||
    arduinoState.running ||
    nodes.some((n) => n.diagLevel === "error" || n.diagLevel === "warn") ||
    nodes.some((n) => (n.type === "BUZZER" && n.powered) || (n.type === "SERVO" && Math.abs(n.servoAngle - n.targetAngle) > 0.01));

  for (const n of nodes) {
    if (n.type === "SERVO" && Math.abs(n.servoAngle - n.targetAngle) > 0.01) {
      n.servoAngle += (n.targetAngle - n.servoAngle) * 0.14;
    }
  }
  if (needsRedraw) renderAll();
  requestAnimationFrame(animationLoop);
}

function stepLdrLight(node) {
  const levels = [0.15, 0.45, 0.75, 0.95];
  const cur = node.lightLevel ?? 0.65;
  const nextIdx = (levels.findIndex((v) => Math.abs(v - cur) < 0.08) + 1) % levels.length;
  node.lightLevel = levels[nextIdx];
  showToast(`LDR Işık Seviyesi: %${Math.round(node.lightLevel * 100)}`);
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

function stepResistorOhms(node) {
  const cur = node.ohms || 220;
  const nextIdx = (RESISTOR_STEPS.findIndex((v) => v === cur) + 1) % RESISTOR_STEPS.length;
  node.ohms = RESISTOR_STEPS[nextIdx];
  showToast(`Direnç Değeri: ${formatResistance(node.ohms)}`);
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
    const b = getNodeBounds2D(n);
    if (wPos.x >= b.left && wPos.x <= b.right && wPos.y >= b.top && wPos.y <= b.bottom) {
      selectedNodeId = n.id;
      draggingNode = n;
      hasMoved = false;
      dragOffset = { x: wPos.x - n.x, y: wPos.y - n.y };
      renderAll();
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
    updateProbe2D(sx, sy);
    renderAll();
    return;
  }

  mouseWorld2d = screenToWorld2D(sx, sy);

  if (draggingNode) {
    if (!hasMoved) saveHistory();
    hasMoved = true;
    const pos = snapToBreadboardHoles(mouseWorld2d.x - dragOffset.x, mouseWorld2d.y - dragOffset.y, draggingNode.w, draggingNode.h);
    draggingNode.x = pos.x;
    draggingNode.y = pos.y;
    updateProbe2D(sx, sy);
    renderAll();
    return;
  }

  if (wiringFrom) {
    const candidate = findPinNear(mouseWorld2d.x, mouseWorld2d.y, 18);
    snapTarget = candidate && candidate.id !== wiringFrom.id ? candidate : null;
    updateProbe2D(sx, sy);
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
      const b = getNodeBounds2D(n);
      if (mouseWorld2d.x >= b.left && mouseWorld2d.x <= b.right && mouseWorld2d.y >= b.top && mouseWorld2d.y <= b.bottom) {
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

  updateProbe2D(sx, sy);

  if ((hoveredPin ? hoveredPin.id : null) !== prevPin || hoveredNodeId !== prevNode || hoveredWireIndex !== prevWire) {
    renderAll();
  }
});

canvas2d.addEventListener("mouseleave", () => {
  document.getElementById("probe-2d")?.classList.add("hidden");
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
    } else if (draggingNode.type === "LDR") {
      stepLdrLight(draggingNode);
      evaluateCircuit();
    } else if (draggingNode.type === "POT") {
      stepPotentiometer(draggingNode);
      evaluateCircuit();
    } else if (draggingNode.type === "ULTRASONIC") {
      stepUltrasonicDistance(draggingNode);
      evaluateCircuit();
    } else if (draggingNode.type === "RESISTOR") {
      saveHistory();
      stepResistorOhms(draggingNode);
      evaluateCircuit();
    } else if (ExtComponents[draggingNode.type]?.onClick) {
      ExtComponents[draggingNode.type].onClick(draggingNode);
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
        wires.push({ from: wiringFrom.id, to: target.id, color: wireColorMode });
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
    const b = getNodeBounds2D(n);
    if (wPos.x >= b.left && wPos.x <= b.right && wPos.y >= b.top && wPos.y <= b.bottom) {
      saveHistory();
      wires = wires.filter((w) => !w.from.startsWith(`NODE_${n.id}_`) && !w.to.startsWith(`NODE_${n.id}_`));
      if (selectedNodeId === n.id) selectedNodeId = null;
      nodes.splice(i, 1);
      hoveredNodeId = null;
      hoveredPin = null;
      evaluateCircuit();
      renderAll();
      return;
    }
  }
});

document.querySelectorAll(".tool-btn").forEach((btn) => {
  btn.addEventListener("dragstart", (e) => {
    paletteDragType = btn.dataset.type;
    btn.classList.add("dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData("text/plain", paletteDragType);
    }
  });

  btn.addEventListener("dragend", () => {
    btn.classList.remove("dragging");
    paletteDragType = null;
    paletteDropPreview = null;
    canvas2d.classList.remove("drop-active");
    canvas3d.classList.remove("drop-active");
    renderAll();
  });
});

canvas2d.addEventListener("dragover", (e) => {
  const type = paletteDragType || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
  if (!type) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  canvas2d.classList.add("drop-active");

  const rect = canvas2d.getBoundingClientRect();
  const wPos = screenToWorld2D(e.clientX - rect.left, e.clientY - rect.top);
  const dims = getComponentDimensions(type);
  const pos = snapToBreadboardHoles(wPos.x - dims.w / 2, wPos.y - dims.h / 2, dims.w, dims.h);
  paletteDropPreview = {
    type,
    x: pos.x,
    y: pos.y,
    w: dims.w,
    h: dims.h
  };
  renderAll();
});

canvas2d.addEventListener("dragleave", (e) => {
  if (!canvas2d.contains(e.relatedTarget)) {
    paletteDropPreview = null;
    canvas2d.classList.remove("drop-active");
    renderAll();
  }
});

canvas2d.addEventListener("drop", (e) => {
  e.preventDefault();
  const type = paletteDragType || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
  canvas2d.classList.remove("drop-active");
  paletteDropPreview = null;
  paletteDragType = null;

  if (!type) return;
  const rect = canvas2d.getBoundingClientRect();
  const wPos = screenToWorld2D(e.clientX - rect.left, e.clientY - rect.top);
  const dims = getComponentDimensions(type);
  createNode(type, wPos.x - dims.w / 2, wPos.y - dims.h / 2, true);
  renderAll();
  showToast("Bileşen 2D şemaya eklendi");
});

canvas3d.addEventListener("dragover", (e) => {
  const type = paletteDragType || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
  if (!type) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  canvas3d.classList.add("drop-active");
});

canvas3d.addEventListener("dragleave", (e) => {
  if (!canvas3d.contains(e.relatedTarget)) {
    canvas3d.classList.remove("drop-active");
  }
});

canvas3d.addEventListener("drop", (e) => {
  e.preventDefault();
  const type = paletteDragType || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
  canvas3d.classList.remove("drop-active");
  paletteDragType = null;
  paletteDropPreview = null;

  if (!type) return;
  const rect = canvas3d.getBoundingClientRect();
  const pt2d = map3DTo2DCoords(e.clientX - rect.left, e.clientY - rect.top);
  const dims = getComponentDimensions(type);
  createNode(type, pt2d.x - dims.w / 2, pt2d.y - dims.h / 2, true);
  renderAll();
  showToast("Bileşen 3D sahneye eklendi");
});

canvas3d.addEventListener("mousedown", (e) => {
  if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown)) {
    e.preventDefault();
    isPanning3D = true;
    isOrbiting = false;
    panStart3D = { x: e.clientX - (cam.panX || 0), y: e.clientY - (cam.panY || 0) };
    canvas3d.style.cursor = "grabbing";
    return;
  }

  if (e.button !== 0) return;
  isOrbiting = true;
  orbitMoved = false;
  orbitStart = { x: e.clientX, y: e.clientY };
});

canvas3d.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

canvas3d.addEventListener("mousemove", (e) => {
  const rect = canvas3d.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const tip = document.getElementById("tooltip-3d");

  if (!isOrbiting && !isPanning3D) {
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
    canvas3d.style.cursor = spaceDown ? "grab" : "default";
  } else {
    tip.classList.add("hidden");
  }
});

window.addEventListener("mousemove", (e) => {
  if (isPanning3D) {
    cam.panX = e.clientX - panStart3D.x;
    cam.panY = e.clientY - panStart3D.y;
    renderAll();
    return;
  }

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
  if (isPanning3D) {
    isPanning3D = false;
    canvas3d.style.cursor = spaceDown ? "grab" : "default";
    return;
  }

  if (isOrbiting && !orbitMoved) {
    const rect = canvas3d.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    for (const hit of screenHitTargets3D) {
      if (Math.hypot(sx - hit.sx, sy - hit.sy) <= hit.r) {
        const targetNode = nodes.find((n) => n.id === hit.id);
        if (targetNode) {
          selectedNodeId = targetNode.id;
          if (targetNode.type === "BUTTON") targetNode.pressed = !targetNode.pressed;
          if (targetNode.type === "LDR") stepLdrLight(targetNode);
          if (targetNode.type === "POT") stepPotentiometer(targetNode);
          if (targetNode.type === "ULTRASONIC") stepUltrasonicDistance(targetNode);
          if (targetNode.type === "RESISTOR") {
            saveHistory();
            stepResistorOhms(targetNode);
          }
          ExtComponents[targetNode.type]?.onClick?.(targetNode);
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

document.getElementById("btn-cam-3d").addEventListener("click", () => {
  cam = { yaw: 0.44, pitch: 0.56, zoom: 1.02, panX: 0, panY: 0 };
  renderAll();
  showToast("3D izometrik kamera");
});

document.getElementById("btn-cam-top").addEventListener("click", () => {
  cam = { yaw: 0, pitch: 1.34, zoom: 1.06, panX: 0, panY: 0 };
  renderAll();
  showToast("3D üstten görünüm");
});

document.getElementById("btn-cam-focus").addEventListener("click", () => {
  const target = getTargetNodeForRotation();
  if (!target) {
    showToast("Odaklanacak bileşen bulunamadı");
    return;
  }
  selectedNodeId = target.id;
  cam.zoom = 1.45;
  renderAll();
  showToast("Seçili bileşene odaklanıldı");
});

document.getElementById("btn-reset-view").addEventListener("click", () => {
  view2d = { x: 0, y: 0, zoom: 1 };
  cam = { yaw: 0.44, pitch: 0.56, zoom: 1.02, panX: 0, panY: 0 };
  renderAll();
});

function stopArduinoCode() {
  lastFixReport = null;
  ArduinoDevices.reset();
  arduinoState.running = false;
  arduinoState.runToken++;
  serialQueue = [];
  document.getElementById("mcu-status-dot").classList.remove("active");
  initArduinoPins();
  evaluateCircuit();
  renderAll();
}

function getActiveUltrasonicCm() {
  const activeSensor = nodes.find((n) => n.type === "ULTRASONIC" && n.powered);
  return activeSensor ? activeSensor.distanceCm : 0;
}

function hasBlockingCircuitErrors() {
  return circuitDiagnostics.some((item) => item.severity === "error" || item.severity === "warn");
}

const ARDUINO_API_KEYS = [
  "__isRunning", "__delay", "__pinMode", "__serialBegin", "__serialRx", "__serialPrintln",
  "__digitalWrite", "__analogWrite", "__digitalRead", "__analogRead", "__pulseIn", "__ultrasonicReadCm",
  "__servoWrite", "__tone", "__noTone", "__attachInterrupt", "__detachInterrupt", "__ext", "map"
];

function serialRx(op, arg) {
  const text = serialQueue.map((l) => l + "\n").join("");
  const take = (n) => { const rest = text.slice(n); serialQueue = rest ? rest.split("\n").slice(0, -1) : []; };
  switch (op) {
    case "available": return text.length;
    case "peek": return text.length ? text.charCodeAt(0) : -1;
    case "read": if (!text.length) return -1; take(1); return text.charCodeAt(0);
    case "parseInt":
    case "parseFloat": {
      const m = /-?\d+(?:\.\d+)?/.exec(text);
      if (!m) return 0;
      take(m.index + m[0].length);
      return op === "parseInt" ? Math.trunc(Number(m[0])) : Number(m[0]);
    }
    case "readStringUntil": {
      const term = typeof arg === "number" ? String.fromCharCode(arg) : String(arg ?? "\n");
      const i = text.indexOf(term);
      const out = i < 0 ? text : text.slice(0, i);
      take(i < 0 ? text.length : i + term.length);
      return out.replace(/\n$/, "");
    }
    default: take(text.length); return text.replace(/\n$/, "");
  }
}

function runArduinoCode() {
  updateCodeDiagnosticsUI();

  if (hasBlockingCircuitErrors()) {
    showToast("Devrede hata varken kod çalıştırılamaz! Önce hataları giderin.");
    appendSerial("ENGEL: Devrede kritik hata veya uyarı mevcut. Kod çalıştırılmadı.");
    diagCollapsed = false;
    renderDiagnosticAssistant();
    return false;
  }

  const rawCode = document.getElementById("arduino-code").value;
  const lineErrors = analyzeArduinoCodeLines(rawCode);
  if (lineErrors.length > 0) {
    const firstErr = lineErrors[0];
    const msg = `Satır ${firstErr.line}: ${firstErr.message}`;
    updateCodeDiagnosticsUI();
    showToast(msg);
    jumpArduinoEditorToLine(firstErr.line);
    stopArduinoCode();
    return false;
  }

  let jsCode;
  let runner;
  try {
    jsCode = transpileArduinoToAsyncJs(rawCode);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    runner = new AsyncFunction(...ARDUINO_API_KEYS, jsCode);
  } catch (err) {
    updateCodeDiagnosticsUI();
    showToast(`Derleme hatası: ${err.message}`);
    stopArduinoCode();
    return false;
  }

  stopArduinoCode();
  const token = ++arduinoState.runToken;
  arduinoState.running = true;
  document.getElementById("mcu-status-dot").classList.add("active");
  evaluateCircuit();
  renderAll();

  const interruptTimers = new Map();
  const resolvePin = (p) => (typeof p === "string" ? p.toUpperCase() : `D${p}`);
  const isRunning = () => arduinoState.running && arduinoState.runToken === token;

  const runtimeApi = {
    __isRunning: isRunning,
    __delay: (ms) => new Promise((r) => setTimeout(r, Math.min(5000, Math.max(10, (Number(ms) || 10) / simSpeed)))),
    __pinMode: () => {},
    __serialBegin: (baud) => appendSerial(`Serial başlatıldı (${baud} baud)`),
    __serialRx: serialRx,
    __serialPrintln: (val) => appendSerial(String(val)),
    __digitalWrite: (p, val) => {
      if (!isRunning()) return;
      const k = resolvePin(p), v = val ? 1 : 0;
      if (arduinoState.pins[k] === v) return;
      arduinoState.pins[k] = v;
      evaluateCircuit();
      renderAll();
    },
    __analogWrite: (p, pwmVal) => {
      if (!isRunning()) return;
      const ratio = clamp((Number(pwmVal) || 0) / 255, 0, 1);
      const k = resolvePin(p);
      if (arduinoState.pins[k] === ratio) return;
      arduinoState.pins[k] = ratio;
      evaluateCircuit();
      renderAll();
    },
    __digitalRead: (p) => {
      const k = resolvePin(p);
      return (arduinoState.inputReads[k] || 0) > 0.5 ? 1 : 0;
    },
    __analogRead: (p) => {
      const k = typeof p === "number" && p >= 0 && p <= 5 ? `A${p}` : resolvePin(p);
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
    __tone: (p, freq, duration) => {
      if (!isRunning()) return;
      const k = resolvePin(p);
      arduinoState.pins[k] = 1;
      arduinoState.toneFreq[k] = Number(freq) || 440;
      evaluateCircuit();
      renderAll();
      if (duration > 0) {
        setTimeout(() => {
          if (!isRunning() || arduinoState.toneFreq[k] !== (Number(freq) || 440)) return;
          runtimeApi.__noTone(p);
        }, Math.max(10, Number(duration) / simSpeed));
      }
    },
    __attachInterrupt: (p, fn, mode) => {
      const k = resolvePin(p);
      const read = () => ((arduinoState.inputReads[k] || 0) > 0.5 ? 1 : 0);
      let last = read();
      const timer = setInterval(() => {
        if (!isRunning()) { clearInterval(timer); return; }
        const cur = read();
        if (cur === last) return;
        const rising = cur > last;
        last = cur;
        if (mode === 1 || (mode === 3 && rising) || (mode === 2 && !rising) || mode === 0 && !cur) Promise.resolve(fn()).catch(() => {});
      }, 15);
      interruptTimers.set(k, timer);
    },
    __detachInterrupt: (p) => {
      const k = resolvePin(p);
      clearInterval(interruptTimers.get(k));
      interruptTimers.delete(k);
    },
    __ext: (kind, key, op, args) => ArduinoDevices.call(kind, key, op, args || [], { isRunning }),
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

  runner(...ARDUINO_API_KEYS.map((k) => runtimeApi[k])).catch((err) => {
    if (!isRunning()) return;
    appendSerial(`Çalışma Hatası: ${err.message}`);
    showToast(`Çalışma hatası: ${err.message}`);
    stopArduinoCode();
  });

  return true;
}

document.getElementById("btn-run-code").addEventListener("click", () => {
  const started = runArduinoCode();
  if (started) {
    showToast("Arduino kodu derlendi ve çalıştırıldı");
  }
});

document.getElementById("btn-stop-code").addEventListener("click", () => {
  stopArduinoCode();
  showToast("Arduino durduruldu");
});

document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !["TEXTAREA", "INPUT"].includes(document.activeElement.tagName)) {
    spaceDown = true;
    canvas2d.style.cursor = "grab";
    if (!isOrbiting && !isPanning3D) canvas3d.style.cursor = "grab";
  }

  if (["TEXTAREA", "INPUT"].includes(document.activeElement.tagName)) return;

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
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
    e.preventDefault();
    cloneSelectedNode();
    return;
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "r") {
    e.preventDefault();
    rotateTargetNode();
    return;
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "l") {
    e.preventDefault();
    setLabelsState(!showLabels, true);
    showToast(showLabels ? "Pin ve voltaj etiketleri açıldı" : "Pin ve voltaj etiketleri gizlendi");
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

});

document.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceDown = false;
    canvas2d.style.cursor = "default";
    if (!isPanning3D) canvas3d.style.cursor = "default";
  }
  if (e.key === "Shift") sdKeyBuffer = "";
});

document.getElementById("btn-clear").addEventListener("click", () => {
  saveHistory();
  stopArduinoCode();
  nodes = [];
  wires = [];
  nextId = 1;
  selectedNodeId = null;
  smokeParticles = [];
  soundWaves = [];
  hoveredWireIndex = -1;
  syncPresetSelectValue("");
  evaluateCircuit();
  renderAll();
});

document.getElementById("btn-export-json").addEventListener("click", () => {
  const payload = JSON.stringify({
    engine: "SD-Core",
    signature: `0x${SD_ENGINE_SIG.toString(16).toUpperCase()}`,
    hasBreadboard,
    showLabels,
    wireColorMode,
    code: document.getElementById("arduino-code").value,
    nodes,
    wires,
    nextId
  }, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "protolab-3d-v3.0.json";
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
      selectedNodeId = nodes.length ? nodes[nodes.length - 1].id : null;
      wireColorMode = data.wireColorMode || "auto";
      document.getElementById("wire-color-select").value = wireColorMode;
      if (data.code) {
        document.getElementById("arduino-code").value = data.code;
        updateCodeDiagnosticsUI();
      }
      setLabelsState(data.showLabels ?? true, false);
      setBreadboardState(Boolean(data.hasBreadboard), false);
      syncPresetSelectValue("");
      showToast("Proje yüklendi");
    } catch {
      showToast("Geçersiz JSON dosyası");
    }
  };
  reader.readAsText(file);
  e.target.value = "";
});

const sketch = (globals, setup, loop) => `${globals}void setup() {\n  Serial.begin(9600);\n${setup}}\n\nvoid loop() {\n${loop}}\n`;
const out = (...pins) => pins.map((p) => `  pinMode(${p}, OUTPUT);\n`).join("");
const DISTANCE = `  digitalWrite(7, HIGH);\n  delay(10);\n  digitalWrite(7, LOW);\n  int mesafe = pulseIn(6, HIGH) / 58;\n`;
const SONAR = "+>0.VCC ->0.GND D7>0.TRIG 0.ECHO>D6";
const led = (pin, r) => `D${pin}>${r}.A ${r}.B>${r + 1}.POS ${r + 1}.NEG>-`;
const PRESETS = {
  "bos": { parts: [], wires: "", code: "void setup()\n{\n\n}\n\nvoid loop()\n{\n\n}\n" },
  "arduino-blink": { parts: [["RESISTOR",0,1],["LED_RED",1,1]], wires: led(13, 0),
    code: sketch("", out(13), "  digitalWrite(13, HIGH);\n  delay(500);\n  digitalWrite(13, LOW);\n  delay(500);\n") },
  "traffic": { parts: [["RGB_LED",1,1]], wires: "D11>0.R D10>0.G ->0.GND",
    code: sketch("void isik(int k, int y, int sure) {\n  digitalWrite(11, k);\n  digitalWrite(10, y);\n  delay(sure);\n}\n\n", out(11, 10), "  isik(HIGH, LOW, 3000);\n  isik(HIGH, HIGH, 1000);\n  isik(LOW, HIGH, 3000);\n  isik(HIGH, HIGH, 1000);\n") },
  "arduino-button": { parts: [["BUTTON",0,0],["RESISTOR",0,2],["LED_GREEN",1,2]], wires: "+>0.A 0.B>D2 " + led(12, 1),
    code: sketch("", out(12), "  digitalWrite(12, digitalRead(2));\n  delay(50);\n") },
  "arduino-pot-servo": { parts: [["POT",0,0],["SERVO",0,2]], wires: "+>0.VCC ->0.GND 0.SIG>A0 D9>1.SIG +>1.VCC ->1.GND",
    code: sketch("#include <Servo.h>\nServo kol;\n\n", "  kol.attach(9);\n", "  int aci = map(analogRead(A0), 0, 1023, 0, 180);\n  kol.write(aci);\n  Serial.println(aci);\n  delay(150);\n") },
  "motor-speed": { parts: [["POT",0,0],["MOTOR",1,2]], wires: "+>0.VCC ->0.GND 0.SIG>A0 D9>1.POS 1.NEG>-",
    code: sketch("", out(9), "  int hiz = analogRead(A0) / 4;\n  analogWrite(9, hiz);\n  Serial.println(hiz);\n  delay(100);\n") },
  "temp-fan": { parts: [["TMP36",0,0],["MOTOR",2,0],["RESISTOR",0,2],["LED_RED",1,2]], wires: "+>0.VCC ->0.GND 0.SIG>A0 D9>1.POS 1.NEG>- " + led(12, 2),
    code: sketch("const float ESIK = 30.0;\n\n", out(9, 12), "  float derece = (analogRead(A0) * 5.0 / 1023.0 - 0.5) * 100.0;\n  bool sicak = derece > ESIK;\n  digitalWrite(9, sicak);\n  digitalWrite(12, sicak);\n  Serial.println(derece);\n  delay(300);\n") },
  "night-lamp": { parts: [["LDR",0,0],["RESISTOR",0,2],["LED_GREEN",1,2]], wires: "+>0.VCC ->0.GND 0.SIG>A0 " + led(12, 1),
    code: sketch("", out(12), "  int isik = analogRead(A0);\n  digitalWrite(12, isik < 400);\n  Serial.println(isik);\n  delay(200);\n") },
  "arduino-pwm-rgb": { parts: [["RGB_LED",1,1]], wires: "D11>0.R D10>0.G D9>0.B ->0.GND",
    code: sketch("int adim = 0;\n\n", out(11, 10, 9), "  analogWrite(11, adim);\n  analogWrite(10, (adim + 85) % 256);\n  analogWrite(9, (adim + 170) % 256);\n  adim = (adim + 15) % 256;\n  delay(150);\n") },
  "arduino-hcsr04-alarm": { parts: [["ULTRASONIC",0,0],["BUZZER",2,0],["RESISTOR",0,2],["LED_RED",1,2]], wires: SONAR + " D8>1.POS 1.NEG>- " + led(12, 2),
    code: sketch("", out(7, 8, 12) + "  pinMode(6, INPUT);\n", DISTANCE + "  if (mesafe < 30) {\n    digitalWrite(12, HIGH);\n    tone(8, 1000);\n  } else {\n    digitalWrite(12, LOW);\n    noTone(8);\n  }\n  Serial.println(mesafe);\n  delay(200);\n") },
  "arduino-servo-gate": { parts: [["ULTRASONIC",0,0],["SERVO",2,0],["RESISTOR",0,1],["LED_RED",1,1],["RESISTOR",0,2],["LED_GREEN",1,2]], wires: `${SONAR} D9>1.SIG +>1.VCC ->1.GND ${led(12, 2)} ${led(11, 4)}`,
    code: sketch("#include <Servo.h>\nServo bariyer;\n\n", out(7, 12, 11) + "  pinMode(6, INPUT);\n  bariyer.attach(9);\n", DISTANCE + "  bool arac = mesafe < 45;\n  bariyer.write(arac ? 90 : 0);\n  digitalWrite(11, arac);\n  digitalWrite(12, !arac);\n  Serial.println(mesafe);\n  delay(200);\n") },
  "diode-led": { parts: [[ "RESISTOR",0,1],["DIODE",1,1],["LED_RED",2,1]], wires: "D13>0.A 0.B>1.A 1.K>2.POS 2.NEG>-",
    code: sketch("// Diyot akımı yalnızca A -> K yönünde geçirir. Diyotu döndürmek için R tuşunu deneyin.\n", out(13), "  digitalWrite(13, HIGH);\n  delay(500);\n  digitalWrite(13, LOW);\n  delay(500);\n") },
  "npn-motor": { parts: [["POT",0,0],["RESISTOR",0,2],["NPN",1,2],["MOTOR",2,0]], wires: "+>0.VCC ->0.GND 0.SIG>A0 D9>1.A 1.B>2.B +>3.POS 3.NEG>2.C 2.E>-",
    code: sketch("// Motor, Arduino pininden değil transistör üzerinden sürülür.\n", out(9), "  int hiz = analogRead(A0) / 4;\n  analogWrite(9, hiz);\n  Serial.println(hiz);\n  delay(100);\n") },
  "relay-lamp": { parts: [["BUTTON",0,0],["RELAY",1,0],["RESISTOR",0,2],["LED_GREEN",1,2]], wires: "+>0.A 0.B>D2 +>1.VCC ->1.GND D8>1.IN +>1.COM 1.NO>2.A 2.B>3.POS 3.NEG>-",
    code: sketch("", out(8) + "  pinMode(2, INPUT);\n", "  digitalWrite(8, digitalRead(2));\n  delay(20);\n") },
  "lcd-hello": { parts: [["LCD_I2C",0,0]], wires: "+>0.VCC ->0.GND A4>0.SDA A5>0.SCL",
    code: "#include <Wire.h>\n#include <LiquidCrystal_I2C.h>\n\nLiquidCrystal_I2C lcd(0x27, 16, 2);\nint sayac = 0;\n\nvoid setup() {\n  lcd.init();\n  lcd.backlight();\n  lcd.setCursor(0, 0);\n  lcd.print(\"ProtoLab 3D\");\n}\n\nvoid loop() {\n  lcd.setCursor(0, 1);\n  lcd.print(\"Sayac: \");\n  lcd.print(sayac++);\n  delay(500);\n}\n" },
  "dht-lcd": { parts: [["DHT11",0,0],["LCD_I2C",1,1]], wires: "+>0.VCC ->0.GND D2>0.DATA +>1.VCC ->1.GND A4>1.SDA A5>1.SCL",
    code: "#include <LiquidCrystal_I2C.h>\n#include <DHT.h>\n\nLiquidCrystal_I2C lcd(0x27, 16, 2);\nDHT dht(2, DHT11);\n\nvoid setup() {\n  Serial.begin(9600);\n  lcd.init();\n  lcd.backlight();\n  dht.begin();\n}\n\nvoid loop() {\n  float t = dht.readTemperature();\n  float h = dht.readHumidity();\n  lcd.setCursor(0, 0);\n  lcd.print(\"Sicaklik: \");\n  lcd.print(t, 0);\n  lcd.print(\"C \");\n  lcd.setCursor(0, 1);\n  lcd.print(\"Nem: %\");\n  lcd.print(h, 0);\n  lcd.print(\"  \");\n  Serial.println(t);\n  delay(1000);\n}\n" },
  "battery-circuit": { parts: [["BATTERY",0,1],["BUTTON",1,0],["RESISTOR",1,2],["LED_RED",2,2]], wires: "0.VCC>1.A 1.B>2.A 2.B>3.POS 3.NEG>0.GND",
    code: sketch("", "", "") }
};

function loadPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  stopArduinoCode();
  document.getElementById("serial-output").innerHTML = "";
  nodes = [];
  wires = [];
  nextId = 1;
  selectedNodeId = null;
  smokeParticles = [];
  soundWaves = [];
  hoveredWireIndex = -1;
  view2d = { x: 0, y: 0, zoom: 1 };
  cam.panX = 0;
  cam.panY = 0;

  const useBoard = name !== "battery-circuit";
  setBreadboardState(useBoard, false);
  const parts = preset.parts.map(([type, col, row]) => createNode(type, 295 + col * 130, 95 + row * 85, false));

  const rail = { "+": 0, "-": 0 };
  const pin = (end) => {
    if (end in rail) return `BB_${end === "+" ? "VCC" : "GND"}_${rail[end]++ % 6}`;
    const [i, key] = end.split(".");
    if (key) return `NODE_${parts[i].id}_${key}`;
    return `ARD_${end}`;
  };
  if (useBoard && preset.wires) wires.push({ from: "ARD_5V", to: "BB_VCC_0", color: "auto" }, { from: "ARD_GND", to: "BB_GND_0", color: "auto" });
  for (const w of preset.wires.split(" ").filter(Boolean)) {
    const [from, to] = w.split(">");
    wires.push({ from: pin(from), to: pin(to), color: "auto" });
  }

  document.getElementById("arduino-code").value = preset.code;
  updateCodeDiagnosticsUI();
  evaluateCircuit();
  syncPresetSelectValue(name);
  renderAll();
}

presetSelectEl?.addEventListener("change", (e) => {
  const chosen = e.target.value;
  if (!chosen) return;
  loadPreset(chosen);
  syncPresetSelectValue(chosen);
});

document.getElementById("arduino-code")?.addEventListener("input", () => {
  updateCodeDiagnosticsUI();
  evaluateCircuit();
});

let activePanelDrag = null;

function mountResizablePanels() {
  const workspace = document.querySelector(".workspace");
  const drawer = document.getElementById("code-drawer");
  const p2 = canvas2d?.parentElement;
  const p3 = canvas3d?.parentElement;

  if (drawer && !drawer.querySelector("#sd-code-resizer")) {
    const codeHandle = document.createElement("div");
    codeHandle.id = "sd-code-resizer";
    codeHandle.style.cssText =
      "position:absolute;left:0;top:0;bottom:0;width:6px;cursor:ew-resize;z-index:40;background:transparent;transition:background 0.15s ease;";
    codeHandle.addEventListener("mouseenter", () => {
      codeHandle.style.background = "rgba(16, 185, 129, 0.45)";
    });
    codeHandle.addEventListener("mouseleave", () => {
      if (!activePanelDrag) codeHandle.style.background = "transparent";
    });
    drawer.appendChild(codeHandle);

    codeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      activePanelDrag = {
        type: "code",
        startX: e.clientX,
        startWidth: drawer.getBoundingClientRect().width
      };
      document.body.style.cursor = "ew-resize";
      document.body.style.userSelect = "none";
    });
  }

  if (workspace && p2 && p3 && !document.getElementById("sd-split-resizer")) {
    const splitHandle = document.createElement("div");
    splitHandle.id = "sd-split-resizer";
    splitHandle.style.cssText =
      "width:6px;flex:0 0 6px;cursor:col-resize;background:rgba(148,163,184,0.16);z-index:30;transition:background 0.15s ease;";
    splitHandle.addEventListener("mouseenter", () => {
      splitHandle.style.background = "rgba(56, 189, 248, 0.55)";
    });
    splitHandle.addEventListener("mouseleave", () => {
      if (!activePanelDrag || activePanelDrag.type !== "split") {
        splitHandle.style.background = "rgba(148,163,184,0.16)";
      }
    });

    p2.insertAdjacentElement("afterend", splitHandle);

    splitHandle.addEventListener("mousedown", (e) => {
      if (viewMode !== "split") return;
      e.preventDefault();
      const rect = workspace.getBoundingClientRect();
      activePanelDrag = {
        type: "split",
        left: rect.left,
        width: rect.width
      };
      splitHandle.style.background = "rgba(56, 189, 248, 0.75)";
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    });
  }
}

window.addEventListener("mousemove", (e) => {
  if (!activePanelDrag) return;

  if (activePanelDrag.type === "code") {
    const drawer = document.getElementById("code-drawer");
    if (!drawer) return;
    const delta = activePanelDrag.startX - e.clientX;
    const nextW = clamp(activePanelDrag.startWidth + delta, 250, Math.min(760, window.innerWidth * 0.65));
    drawer.style.width = `${Math.round(nextW)}px`;
    drawer.style.flex = `0 0 ${Math.round(nextW)}px`;
    syncScopeBoxPosition();
    resizeCanvases();
  } else if (activePanelDrag.type === "split") {
    const p2 = canvas2d?.parentElement;
    const p3 = canvas3d?.parentElement;
    if (!p2 || !p3) return;
    const relX = e.clientX - activePanelDrag.left;
    const ratio = clamp(relX / Math.max(200, activePanelDrag.width), 0.22, 0.78);
    const leftPct = (ratio * 100).toFixed(2);
    const rightPct = ((1 - ratio) * 100).toFixed(2);
    p2.style.flex = `0 0 calc(${leftPct}% - 3px)`;
    p3.style.flex = `0 0 calc(${rightPct}% - 3px)`;
    resizeCanvases();
  }
});

window.addEventListener("mouseup", () => {
  if (!activePanelDrag) return;
  const splitHandle = document.getElementById("sd-split-resizer");
  const codeHandle = document.getElementById("sd-code-resizer");
  if (splitHandle) splitHandle.style.background = "rgba(148,163,184,0.16)";
  if (codeHandle) codeHandle.style.background = "transparent";
  activePanelDrag = null;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  syncScopeBoxPosition();
  resizeCanvases();
});

const _origCycleViewMode = cycleViewMode;
cycleViewMode = function () {
  _origCycleViewMode();
  const p2 = canvas2d?.parentElement;
  const p3 = canvas3d?.parentElement;
  const splitHandle = document.getElementById("sd-split-resizer");
  if (splitHandle) {
    splitHandle.style.display = viewMode === "split" ? "block" : "none";
  }
  if (viewMode === "split" && p2 && p3) {
    p2.style.flex = "1 1 50%";
    p3.style.flex = "1 1 50%";
  }
  resizeCanvases();
};

verifyEngineSignature();
mountExtraWorkspaceControls();
mountResizablePanels();
resizeCanvases();
loadPreset("bos");
requestAnimationFrame(animationLoop);

;

(() => {
const KEY = "protolab3d_autosave_v1";
const codeBox = document.getElementById("arduino-code");
const snapshot = () => JSON.stringify({ nodes, wires, nextId, hasBreadboard, showLabels, wireColorMode, code: codeBox.value });

function restore(text) {
  const d = JSON.parse(text);
  if (!Array.isArray(d.nodes) || !Array.isArray(d.wires) || JSON.stringify([d.nodes, d.wires, d.nextId]).includes("<")) throw new Error("Geçersiz kayıt");
  stopArduinoCode();
  saveHistory();
  nodes = d.nodes; wires = d.wires; nextId = d.nextId || 1;
  selectedNodeId = null;
  wireColorMode = d.wireColorMode || "auto";
  document.getElementById("wire-color-select").value = wireColorMode;
  codeBox.value = String(d.code || "");
  setLabelsState(d.showLabels ?? true, false);
  setBreadboardState(Boolean(d.hasBreadboard), false);
  updateCodeDiagnosticsUI();
  evaluateCircuit();
  renderAll();
}

const toB64 = (s) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""));
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

try {
  const shared = location.hash.startsWith("#d=");
  if (shared && confirm("Paylaşılan devre açılsın mı? Kodu çalıştırmadan önce okuyun.")) {
    restore(fromB64(location.hash.slice(3)));
    history.replaceState(null, "", location.pathname);
    showToast("Paylaşılan devre yüklendi");
  }
} catch {
  showToast("Kayıt okunamadı");
}

let last = "";
const autosave = () => {
  if (!nodes.length) return;
  const now = snapshot();
  if (now === last) return;
  try { localStorage.setItem(KEY, now); last = now; } catch {}
};
setInterval(autosave, 2000);
window.addEventListener("beforeunload", autosave);

const share = document.createElement("button");
share.type = "button";
share.textContent = "Link Kopyala";
share.onclick = async () => {
  const url = `${location.href.split("#")[0]}#d=${toB64(snapshot())}`;
  try { await navigator.clipboard.writeText(url); showToast("Link kopyalandı"); }
  catch { prompt("Linki kopyalayın:", url); }
};
document.querySelector(".actions").appendChild(share);

const MINE = "protolab3d_devrelerim_v1";
const select = document.getElementById("preset-select");
const readMine = () => { try { return JSON.parse(localStorage.getItem(MINE)) || {}; } catch { return {}; } };
const writeMine = (all) => { try { localStorage.setItem(MINE, JSON.stringify(all)); return true; } catch { showToast("Kaydedilemedi"); return false; } };
const group = document.createElement("optgroup");
group.label = "Devrelerim";
const remove = document.createElement("button");
remove.type = "button";
remove.textContent = "Devreyi Sil";
remove.style.display = "none";

function listMine(selected = "") {
  group.textContent = "";
  Object.keys(readMine()).forEach((name) => group.appendChild(new Option(name, "my:" + name)));
  if (group.children.length) select.appendChild(group); else group.remove();
  select.value = selected;
  remove.style.display = selected.startsWith("my:") ? "" : "none";
}

const save = document.createElement("button");
save.type = "button";
save.textContent = "Devremi Kaydet";
save.onclick = () => {
  if (!nodes.length) return showToast("Önce devreye bileşen ekleyin");
  const current = select.value.startsWith("my:") ? select.value.slice(3) : "";
  const name = prompt("Devrenin adı:", current)?.trim();
  if (!name) return;
  const all = readMine();
  if (Object.hasOwn(all, name) && !confirm(`"${name}" üzerine yazılsın mı?`)) return;
  all[name] = snapshot();
  if (!writeMine(all)) return;
  listMine("my:" + name);
  showToast(`"${name}" kaydedildi`);
};

remove.onclick = () => {
  const name = select.value.slice(3);
  if (!confirm(`"${name}" silinsin mi?`)) return;
  const all = readMine();
  delete all[name];
  if (writeMine(all)) listMine();
};

const builtIn = loadPreset;
window.loadPreset = (name) => {
  remove.style.display = name.startsWith("my:") ? "" : "none";
  if (!name.startsWith("my:")) return builtIn(name);
  try {
    restore(readMine()[name.slice(3)]);
    document.getElementById("serial-output").textContent = "";
    select.value = name;
  } catch {
    showToast("Devre açılamadı");
  }
};
select.after(save, remove);
listMine();

let previous = null;
try { previous = localStorage.getItem(KEY); } catch {}
if (previous) {
  select.add(new Option("Son Çalışmam", "son"), 1);
  const loadOther = loadPreset;
  window.loadPreset = (name) => {
    if (name !== "son") return loadOther(name);
    remove.style.display = "none";
    try {
      restore(previous);
      select.value = "son";
    } catch {
      showToast("Kayıt okunamadı");
    }
  };
}

const values = [];
const plot = document.createElement("canvas");
plot.width = 300; plot.height = 70;
plot.style.cssText = "width:100%;height:70px;flex:none;display:none";
document.getElementById("serial-output").before(plot);
const g = plot.getContext("2d");

function draw() {
  plot.style.display = values.length > 1 ? "block" : "none";
  g.clearRect(0, 0, plot.width, plot.height);
  if (values.length < 2) return;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  g.strokeStyle = "#10b981";
  g.lineWidth = 1.5;
  g.beginPath();
  values.forEach((v, i) => g.lineTo((i / 99) * plot.width, 60 - ((v - min) / span) * 48));
  g.stroke();
  g.fillStyle = "#94a3b8";
  g.font = "10px sans-serif";
  g.fillText(`en az ${min}   en çok ${max}   son ${values.at(-1)}`, 4, 9);
}

const originalAppend = appendSerial;
window.appendSerial = (text) => {
  originalAppend(text);
  if (/^(\[|Serial |ENGEL|Çalışma)/.test(text)) return;
  const m = String(text).match(/(-?\d+(?:\.\d+)?)\s*(?:cm|%)?\s*$/);
  if (!m) return;
  values.push(Number(m[1]));
  if (values.length > 100) values.shift();
  draw();
};
document.getElementById("btn-clear-serial").addEventListener("click", () => { values.length = 0; draw(); });
})();

;

(() => {
const base = { createNode, stepLdrLight, updateAudioEngine, draw2D, draw3DScene, getNodeFriendlyName };
const tempOf = (n) => Math.round((n.lightLevel ?? 0.15) * 500 - 50);

window.createNode = (type, x, y, record = true) => {
  if (type !== "MOTOR" && type !== "TMP36") return base.createNode(type, x, y, record);
  const n = base.createNode(type === "MOTOR" ? "BUZZER" : "LDR", x, y, record);
  if (type === "MOTOR") n.motor = true;
  else { n.tmp = true; n.lightLevel = 0.15; }
  evaluateCircuit();
  renderAll();
  return n;
};

window.stepLdrLight = (n) => {
  if (!n.tmp) return base.stepLdrLight(n);
  saveHistory();
  const steps = [0, 25, 40, 60, 80];
  const t = steps.find((s) => s > tempOf(n)) ?? steps[0];
  n.lightLevel = (t + 50) / 500;
  evaluateCircuit();
  renderAll();
  showToast(`TMP36 sıcaklık: ${t} °C`);
};

window.getNodeFriendlyName = (n) => (n.motor ? "DC Motor" : n.tmp ? "TMP36 Sıcaklık Sensörü" : base.getNodeFriendlyName(n));

function quiet(fn) {
  const on = nodes.filter((n) => n.motor && n.powered);
  on.forEach((n) => (n.powered = false));
  try { fn(); } finally { on.forEach((n) => (n.powered = true)); }
}
window.updateAudioEngine = () => quiet(base.updateAudioEngine);

let angle = 0;
function fan(g, x, y, r) {
  g.fillStyle = "#38bdf8";
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.ellipse(x + Math.cos(angle + i * 2.09) * r / 2, y + Math.sin(angle + i * 2.09) * r / 2, r / 2, r / 5, angle + i * 2.09, 0, Math.PI * 2);
    g.fill();
  }
}
function tag(g, x, y, text) {
  g.font = "700 10px system-ui";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#0f172a";
  g.fillRect(x - 46, y - 8, 92, 16);
  g.fillStyle = "#f8fafc";
  g.fillText(text, x, y);
}
const label = (n) => (n.motor ? `MOTOR %${n.powered ? Math.round(n.signalLevel * 100) : 0}` : `TMP36 ${tempOf(n)}°C`);

window.draw2D = () => {
  for (const n of nodes) if (n.motor && n.powered) angle += 0.1 + n.signalLevel * 0.5;
  quiet(base.draw2D);
  ctx2d.save();
  ctx2d.translate(view2d.x, view2d.y);
  ctx2d.scale(view2d.zoom, view2d.zoom);
  for (const n of nodes) {
    if (!n.motor && !n.tmp) continue;
    const b = getNodeBounds2D(n);
    if (n.motor) fan(ctx2d, b.cx, b.cy, 18);
    tag(ctx2d, b.cx, b.cy - 26, label(n));
  }
  ctx2d.restore();
};

window.draw3DScene = () => {
  quiet(base.draw3DScene);
  for (const n of nodes) {
    if (!n.motor && !n.tmp) continue;
    const c = map2Dto3DCoords(n);
    const p = project3D(c.x, -20, c.z);
    if (n.motor) fan(ctx3d, p.sx, p.sy, 22);
    tag(ctx3d, p.sx, p.sy - 20, label(n));
  }
};

renderAll();
})();

(() => {
const nodeKey = (n, k) => `NODE_${n.id}_${k}`;
const ground = (n, k) => [{ id: nodeKey(n, k), level: 1, voltage: 0 }];

function txt(g, s, x, y, size, color, align = "center", weight = 700) {
  g.font = `${weight} ${size}px system-ui`;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "middle";
  g.fillText(s, x, y);
}
function lead(g, x1, y1, x2, y2, color = "#cbd5e1") {
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}
const outline = (info, active, idle = "#64748b") => (info.selected ? "#38bdf8" : active || idle);

function powerDiagnose(n, env, issues, vccKey = "VCC", gndKey = "GND") {
  const hasVcc = Boolean(env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, vccKey)])));
  const hasGnd = Boolean(env.findPath(env.adj, ground(n, gndKey), env.groundSet));
  const name = getNodeFriendlyName(n);
  if (!hasVcc && hasGnd) {
    n.diagLevel = "warn";
    n.diagHint = "+5V besleme eksik";
    issues.push({ severity: "warn", nodeId: n.id, title: `${name} +5V Beslemesi Eksik`, desc: "GND bağlı ancak VCC pini 5V hattına bağlı değil." });
  } else if (hasVcc && !hasGnd) {
    n.diagLevel = "warn";
    n.diagHint = "GND (-) eksik";
    issues.push({
      severity: "warn", nodeId: n.id, title: `${name} GND (-) Bağlantısı Eksik`,
      desc: "+5V bağlı ancak devrenin tamamlanması için GND hattına bağlanmalı.",
      fix: { action: "CONNECT_GND", pinId: nodeKey(n, gndKey), label: "GND Bağla" }
    });
  }
}

function evalPowered(n, env, vccKey = "VCC", gndKey = "GND") {
  const hasVcc = env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, vccKey)]));
  const hasGnd = env.findPath(env.adj, ground(n, gndKey), env.groundSet);
  n.powered = Boolean(hasVcc && hasGnd);
  n.openGround = Boolean(hasVcc && !hasGnd);
  return { hasVcc, hasGnd };
}

registerComponent({
  type: "DIODE",
  label: "Diyot 1N4007",
  dims: { w: 84, h: 36 },
  pins: (n) => [
    { key: "A", label: "A", role: "bi", lx: -n.w / 2, ly: 0 },
    { key: "K", label: "K", role: "bi", lx: n.w / 2, ly: 0 }
  ],
  links: (n, link, linkDir) => linkDir(nodeKey(n, "A"), nodeKey(n, "K"), 0, { drop: 0.7 }),
  evaluate(n, env) {
    const pos = env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, "A")]));
    const kPin = nodeKey(n, "K");
    const kWired = wires.some((w) => w.from === kPin || w.to === kPin);
    n.powered = Boolean(pos && kWired);
    n.signalLevel = n.powered ? pos.level : 0;
    n.openGround = false;
    n.reversed = !pos && Boolean(env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, "K")])));
  },
  diagnose(n, env, issues) {
    if (n.reversed) {
      n.diagLevel = "tip";
      n.diagHint = "Ters yönde: akım geçmez";
      issues.push({
        severity: "tip", nodeId: n.id, title: `${getNodeFriendlyName(n)} Ters Bağlı`,
        desc: "Pozitif gerilim katot (K) ucuna geliyor; diyot bu yönde akımı keser. Anot (A) tarafını pozitife bağlayın."
      });
    }
  },
  draw2D(g, n, i) {
    const col = n.reversed ? "#ef4444" : outline(i, n.powered ? "#22c55e" : null);
    lead(g, -42, 0, -22, 0);
    lead(g, 22, 0, 42, 0);
    g.fillStyle = "#111827";
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-22, -8, 44, 16, 4);
    g.fill();
    g.stroke();
    g.fillStyle = "#e5e7eb";
    g.fillRect(12, -7, 6, 14);
    txt(g, "1N4007", -4, 0, 7.5, "#94a3b8");
    g.strokeStyle = n.powered ? "#4ade80" : "#94a3b8";
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(-6, 12); g.lineTo(-6, 26); g.lineTo(6, 19); g.closePath();
    g.moveTo(6, 12); g.lineTo(6, 26);
    g.stroke();
    if (n.powered) txt(g, "İLETİMDE", 0, -17, 8.5, "#4ade80");
    else if (n.reversed) txt(g, "TERS: BLOKE", 0, -17, 8.5, "#f87171");
  },
  draw3D(g, n, { c, rot, centerProj }) {
    draw3DShadow(c.x, c.z, 24, 10, rot);
    draw3DPinLegs(c.x, c.z, 26, 3, rot);
    draw3DBox(c.x, -3, c.z, 20, 6, 7, { top: "#374151", front: "#111827", side: "#030712" }, rot);
    const band = rotatePointXZ(6, 0, rot);
    draw3DBox(c.x + band.dx, -3.2, c.z + band.dz, 3, 6.4, 7.2, { top: "#f3f4f6", front: "#e5e7eb", side: "#9ca3af" }, rot);
    draw3DLabelBadge(centerProj.sx, centerProj.sy - 14, n.powered ? "DİYOT: İLETİM" : n.reversed ? "DİYOT: TERS" : "DİYOT");
    screenHitTargets3D.push({ id: n.id, label: `Diyot 1N4007 (${n.powered ? "iletimde" : n.reversed ? "ters bağlı" : "boşta"})`, sx: centerProj.sx, sy: centerProj.sy - 6, r: 16 });
  }
});

registerComponent({
  type: "NPN",
  label: "NPN Transistör 2N2222",
  dims: { w: 76, h: 64 },
  pins: (n) => [
    { key: "B", label: "B", role: "in", lx: -n.w / 2, ly: 0 },
    { key: "C", label: "C", role: "bi", lx: n.w / 2, ly: -20 },
    { key: "E", label: "E", role: "bi", lx: n.w / 2, ly: 20 }
  ],
  init(n) { n.on = false; n.drive = 0; },
  links: (n, link, linkDir, assumeOn) => {
    if (n.on || assumeOn) linkDir(nodeKey(n, "C"), nodeKey(n, "E"), 0, { drop: 0.2, scale: n.drive || 1 });
  },
  settle(n, env) {
    const base = env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, "B")]));
    const on = Boolean(base && base.level > 0.04);
    const drive = on ? base.level : 0;
    const changed = on !== Boolean(n.on) || Math.abs(drive - (n.drive || 0)) > 0.01;
    n.on = on;
    n.drive = drive;
    n.baseRes = base ? base.res : 0;
    return changed;
  },
  evaluate(n) {
    n.powered = Boolean(n.on);
    n.signalLevel = n.drive || 0;
    n.openGround = false;
  },
  diagnose(n, env, issues) {
    if (n.on && n.baseRes < 100) {
      n.diagLevel = "tip";
      n.diagHint = "Taban direnci yok";
      issues.push({
        severity: "tip", nodeId: n.id, title: `${getNodeFriendlyName(n)} Taban Direnci Yok`,
        desc: "Transistörün tabanı (B) pine dirençsiz bağlı. Gerçek devrede 1 kΩ civarı bir direnç gerekir, aksi halde baz akımı aşırı olur."
      });
    }
  },
  draw2D(g, n, i) {
    const col = outline(i, n.on ? "#22c55e" : null);
    lead(g, -38, 0, -8, 0);
    lead(g, 10, -17, 10, -20, "#cbd5e1");
    lead(g, 10, -20, 38, -20);
    lead(g, 10, 17, 10, 20);
    lead(g, 10, 20, 38, 20);
    g.fillStyle = "#0f172a";
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, 24, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = n.on ? "#4ade80" : "#e2e8f0";
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(-8, -13); g.lineTo(-8, 13);
    g.moveTo(-8, -6); g.lineTo(10, -17);
    g.moveTo(-8, 6); g.lineTo(10, 17);
    g.stroke();
    g.fillStyle = g.strokeStyle;
    g.beginPath();
    g.moveTo(10, 17); g.lineTo(2, 15); g.lineTo(7, 9); g.closePath();
    g.fill();
    txt(g, "2N2222", 0, 38, 8, "#94a3b8");
    txt(g, n.on ? `AÇIK %${Math.round((n.drive || 0) * 100)}` : "KAPALI", 0, -38, 8.5, n.on ? "#4ade80" : "#94a3b8");
  },
  draw3D(g, n, { c, rot, centerProj }) {
    draw3DShadow(c.x, c.z, 14, 12, rot);
    draw3DPinLegs(c.x, c.z, 10, 4, rot);
    draw3DBox(c.x, -4, c.z, 12, 8, 10, { top: n.on ? "#14532d" : "#1f2937", front: "#111827", side: "#030712" }, rot);
    draw3DLabelBadge(centerProj.sx, centerProj.sy - 16, n.on ? `NPN: AÇIK %${Math.round((n.drive || 0) * 100)}` : "NPN: KAPALI");
    screenHitTargets3D.push({ id: n.id, label: `NPN Transistör 2N2222 (${n.on ? "iletimde" : "kapalı"})`, sx: centerProj.sx, sy: centerProj.sy - 8, r: 16 });
  }
});

registerComponent({
  type: "RELAY",
  label: "Röle Modülü (5V)",
  dims: { w: 120, h: 84 },
  pins: (n) => [
    { key: "VCC", label: "VCC", role: "vcc", lx: -n.w / 2, ly: -26 },
    { key: "GND", label: "GND", role: "gnd", lx: -n.w / 2, ly: 0 },
    { key: "IN", label: "IN", role: "in", lx: -n.w / 2, ly: 26 },
    { key: "NC", label: "NC", role: "bi", lx: n.w / 2, ly: -26 },
    { key: "COM", label: "COM", role: "bi", lx: n.w / 2, ly: 0 },
    { key: "NO", label: "NO", role: "bi", lx: n.w / 2, ly: 26 }
  ],
  init(n) { n.on = false; n.coil = false; },
  links: (n, link, linkDir, assumeOn) => {
    if (assumeOn) { link(nodeKey(n, "COM"), nodeKey(n, "NO"), 0); link(nodeKey(n, "COM"), nodeKey(n, "NC"), 0); }
    else link(nodeKey(n, "COM"), nodeKey(n, n.on ? "NO" : "NC"), 0);
  },
  settle(n, env) {
    const vcc = env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, "VCC")]));
    const gnd = env.findPath(env.adj, ground(n, "GND"), env.groundSet);
    const sig = env.findPath(env.adj, env.positiveSources, new Set([nodeKey(n, "IN")]));
    const coil = Boolean(vcc && gnd);
    const on = coil && Boolean(sig && sig.level > 0.5);
    const changed = on !== Boolean(n.on) || coil !== Boolean(n.coil);
    n.on = on;
    n.coil = coil;
    return changed;
  },
  evaluate(n, env) {
    const r = evalPowered(n, env);
    n.powered = Boolean(n.coil);
    n.signalLevel = n.on ? 1 : 0;
    return r;
  },
  diagnose: (n, env, issues) => powerDiagnose(n, env, issues),
  draw2D(g, n, i) {
    const col = outline(i, n.on ? "#22c55e" : null);
    for (const [y] of [[-26], [0], [26]]) {
      lead(g, -60, y, -48, y);
      lead(g, 48, y, 60, y);
    }
    g.fillStyle = "#1d4ed8";
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-48, -38, 96, 76, 6);
    g.fill();
    g.stroke();
    g.fillStyle = "#0f172a";
    g.fillRect(-36, -26, 34, 22);
    g.strokeStyle = "#94a3b8";
    g.lineWidth = 1.2;
    g.beginPath();
    for (let k = 0; k < 4; k++) { g.moveTo(-34 + k * 8, -24); g.lineTo(-34 + k * 8, -6); }
    g.stroke();
    g.strokeStyle = "#fde68a";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(34, 0);
    g.lineTo(18, n.on ? 18 : -18);
    g.stroke();
    g.fillStyle = "#e2e8f0";
    for (const y of [-18, 18]) { g.beginPath(); g.arc(18, y, 2.6, 0, Math.PI * 2); g.fill(); }
    g.beginPath(); g.arc(34, 0, 3.2, 0, Math.PI * 2); g.fill();
    g.fillStyle = n.on ? "#4ade80" : n.coil ? "#fbbf24" : "#475569";
    g.beginPath(); g.arc(-40, 30, 3.4, 0, Math.PI * 2); g.fill();
    txt(g, "RÖLE 5V", -18, 24, 8.5, "#bfdbfe");
    txt(g, n.on ? "ÇEKTİ (COM→NO)" : "BIRAKTI (COM→NC)", 0, -46, 8.5, n.on ? "#4ade80" : "#94a3b8");
  },
  draw3D(g, n, { c, rot, centerProj }) {
    draw3DShadow(c.x, c.z, 50, 36, rot);
    draw3DBox(c.x, -9, c.z, 46, 18, 32, { top: "#2563eb", front: "#1d4ed8", side: "#1e3a8a" }, rot);
    draw3DBox(c.x - 8, -20, c.z, 20, 8, 18, { top: "#0f172a", front: "#0b1220", side: "#020617" }, rot);
    const led = rotatePointXZ(14, 10, rot);
    draw3DBox(c.x + led.dx, -19, c.z + led.dz, 5, 3, 5, n.on
      ? { top: "#bbf7d0", front: "#4ade80", side: "#16a34a" }
      : { top: "#64748b", front: "#475569", side: "#334155" }, rot);
    draw3DLabelBadge(centerProj.sx, centerProj.sy - 28, n.on ? "RÖLE: ÇEKTİ" : "RÖLE: BIRAKTI");
    screenHitTargets3D.push({ id: n.id, label: `Röle Modülü (${n.on ? "çekti: COM→NO" : "bıraktı: COM→NC"})`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 28 });
  }
});

const LCD_COLS_MEM = 40;
const newLcd = (cols = 16, rows = 2) => ({
  cols, rows, buf: Array.from({ length: 4 }, () => " ".repeat(LCD_COLS_MEM)),
  cx: 0, cy: 0, light: true, on: true, cursor: false, blink: false, shift: 0, inited: false
});
const lcdRows = (n) => {
  const l = n.lcd || newLcd();
  return Array.from({ length: l.rows }, (_, r) => {
    const mem = l.buf[r];
    return Array.from({ length: l.cols }, (_, c) => mem[(c + l.shift) % LCD_COLS_MEM]).join("");
  });
};

registerComponent({
  type: "LCD_I2C",
  label: "I2C LCD 16x2",
  dims: { w: 164, h: 76 },
  pins: (n) => [
    { key: "GND", label: "GND", role: "gnd", lx: -n.w / 2, ly: -27 },
    { key: "VCC", label: "VCC", role: "vcc", lx: -n.w / 2, ly: -9 },
    { key: "SDA", label: "SDA", role: "in", lx: -n.w / 2, ly: 9 },
    { key: "SCL", label: "SCL", role: "in", lx: -n.w / 2, ly: 27 }
  ],
  rows: lcdRows,
  init(n) { n.addr = 0x27; n.lcd = newLcd(); },
  evaluate(n, env) {
    evalPowered(n, env);
    n.sdaOk = Boolean(env.findPath(env.adj, ground(n, "SDA"), new Set(["ARD_A4"])));
    n.sclOk = Boolean(env.findPath(env.adj, ground(n, "SCL"), new Set(["ARD_A5"])));
    n.i2cOk = Boolean(n.powered && n.sdaOk && n.sclOk);
  },
  diagnose(n, env, issues) {
    powerDiagnose(n, env, issues);
    if (n.powered && !(n.sdaOk && n.sclOk) && !n.diagLevel) {
      n.diagLevel = "tip";
      n.diagHint = "SDA→A4, SCL→A5";
      issues.push({
        severity: "tip", nodeId: n.id, title: `${getNodeFriendlyName(n)} I2C Hattı Eksik`,
        desc: "Ekranın SDA pinini Arduino A4'e, SCL pinini A5'e bağlayın; aksi halde kod ekrana yazamaz."
      });
    }
  },
  onClick(n) {
    n.addr = n.addr === 0x27 ? 0x3f : 0x27;
    showToast(`LCD I2C adresi: 0x${n.addr.toString(16).toUpperCase()}`);
  },
  draw2D(g, n, i) {
    const l = n.lcd || (n.lcd = newLcd());
    const lit = n.powered && l.light && l.on;
    lead(g, -82, -27, -70, -27); lead(g, -82, -9, -70, -9); lead(g, -82, 9, -70, 9); lead(g, -82, 27, -70, 27);
    g.fillStyle = "#14532d";
    g.strokeStyle = outline(i, n.i2cOk ? "#22c55e" : null);
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-70, -36, 150, 72, 6);
    g.fill();
    g.stroke();
    const gx = -62, gy = -26, gw = 134, gh = 44;
    g.fillStyle = lit ? "#a3e635" : n.powered ? "#3f5f2a" : "#1f2937";
    g.fillRect(gx, gy, gw, gh);
    if (n.powered && l.on) {
      const rows = lcdRows(n);
      const cw = gw / l.cols, rh = gh / l.rows;
      if (!l.inited) {
        g.fillStyle = "rgba(6, 40, 6, 0.45)";
        for (let c = 0; c < l.cols; c++) g.fillRect(gx + c * cw + 1, gy + 2, cw - 2, rh - 4);
      } else {
        g.fillStyle = "#052e16";
        g.font = `700 ${Math.min(rh - 2, cw * 1.25).toFixed(1)}px monospace`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        rows.forEach((row, r) => {
          for (let c = 0; c < row.length; c++) if (row[c] !== " ") g.fillText(row[c], gx + c * cw + cw / 2, gy + r * rh + rh / 2 + 0.5);
        });
        if (l.cursor || l.blink) {
          const cx = l.cx - l.shift;
          if (cx >= 0 && cx < l.cols && l.cy < l.rows) {
            g.fillStyle = "rgba(5, 46, 22, 0.8)";
            g.fillRect(gx + cx * cw + 1, gy + (l.cy + 1) * rh - 3, cw - 2, 2);
          }
        }
      }
    }
    txt(g, `I2C 0x${(n.addr || 0x27).toString(16).toUpperCase()}`, 0, 28, 8, "#bbf7d0");
    txt(g, n.powered ? (n.i2cOk ? "I2C BAĞLI" : "I2C EKSİK") : "GÜÇ YOK", 48, 28, 7.5, n.i2cOk ? "#4ade80" : "#fbbf24");
  },
  draw3D(g, n, { c, rot, centerProj }) {
    const l = n.lcd || (n.lcd = newLcd());
    const lit = n.powered && l.light && l.on;
    draw3DShadow(c.x, c.z, 72, 36, rot);
    draw3DBox(c.x, -4, c.z, 68, 8, 32, { top: "#166534", front: "#14532d", side: "#052e16" }, rot);
    draw3DBox(c.x, -9, c.z, 58, 3, 20, { top: lit ? "#bef264" : n.powered ? "#4d7c0f" : "#1f2937", front: "#365314", side: "#1a2e05" }, rot);
    if (n.powered && l.on && l.inited) {
      const rows = lcdRows(n);
      const p = project3D(c.x, -11, c.z);
      g.save();
      g.fillStyle = "#052e16";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = `700 ${Math.max(6, 8.4 * p.scale)}px monospace`;
      rows.forEach((row, r) => g.fillText(row, p.sx, p.sy + (r - (rows.length - 1) / 2) * 10 * p.scale));
      g.restore();
    }
    draw3DLabelBadge(centerProj.sx, centerProj.sy - 26, `LCD 0x${(n.addr || 0x27).toString(16).toUpperCase()}`);
    screenHitTargets3D.push({ id: n.id, label: `I2C LCD 16x2 (adres 0x${(n.addr || 0x27).toString(16).toUpperCase()}) - Adresi değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 12, r: 34 });
  }
});

const DHT_PRESETS = [[20, 40], [25, 50], [30, 65], [38, 80]];
registerComponent({
  type: "DHT11",
  label: "DHT11 Sıcaklık/Nem",
  dims: { w: 70, h: 56 },
  pins: (n) => [
    { key: "VCC", label: "+", role: "vcc", lx: -n.w / 2, ly: -16 },
    { key: "DATA", label: "DATA", role: "out", lx: -n.w / 2, ly: 0 },
    { key: "GND", label: "-", role: "gnd", lx: -n.w / 2, ly: 16 }
  ],
  init(n) { n.temp = 25; n.hum = 50; },
  evaluate: (n, env) => evalPowered(n, env),
  diagnose: (n, env, issues) => powerDiagnose(n, env, issues),
  onClick(n) {
    const idx = (DHT_PRESETS.findIndex(([t]) => t === n.temp) + 1) % DHT_PRESETS.length;
    [n.temp, n.hum] = DHT_PRESETS[idx];
    showToast(`DHT11: ${n.temp} °C, %${n.hum} nem`);
  },
  draw2D(g, n, i) {
    lead(g, -35, -16, -20, -16); lead(g, -35, 0, -20, 0); lead(g, -35, 16, -20, 16);
    g.fillStyle = "#0ea5e9";
    g.strokeStyle = outline(i, n.powered ? "#22c55e" : null);
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-20, -26, 44, 52, 5);
    g.fill();
    g.stroke();
    g.fillStyle = "rgba(7, 89, 133, 0.85)";
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { g.beginPath(); g.arc(-10 + c * 8, -17 + r * 6, 1.6, 0, Math.PI * 2); g.fill(); }
    txt(g, "DHT11", 2, 6, 8.5, "#f0f9ff");
    txt(g, n.powered ? `${n.temp}°C %${n.hum}` : "GÜÇ YOK", 2, 17, 8, n.powered ? "#fef9c3" : "#fecaca");
  },
  draw3D(g, n, { c, rot, centerProj }) {
    draw3DShadow(c.x, c.z, 24, 16, rot);
    draw3DPinLegs(c.x, c.z, 14, 5, rot);
    draw3DBox(c.x, -11, c.z, 20, 22, 12, { top: "#38bdf8", front: "#0ea5e9", side: "#0369a1" }, rot);
    draw3DLabelBadge(centerProj.sx, centerProj.sy - 28, `DHT11 ${n.temp}°C %${n.hum}`);
    screenHitTargets3D.push({ id: n.id, label: `DHT11 (${n.temp} °C, %${n.hum} nem) - Değeri değiştirmek için tıkla`, sx: centerProj.sx, sy: centerProj.sy - 14, r: 22 });
  }
});

const scheduleRedraw = (() => {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; renderAll(); });
  };
})();

const warned = new Set();
const warnOnce = (msg) => {
  if (warned.has(msg)) return;
  warned.add(msg);
  appendSerial(msg);
};

ArduinoDevices.register("lcd", {
  reset() {
    warned.clear();
    for (const n of nodes) if (n.type === "LCD_I2C") n.lcd = newLcd();
    scheduleRedraw();
  },
  call(addr, op, args) {
    const n = nodes.find((x) => x.type === "LCD_I2C" && (x.addr || 0x27) === addr);
    const hex = `0x${Number(addr).toString(16).toUpperCase()}`;
    if (!n) { warnOnce(`[LCD] ${hex} adresli I2C ekran şemada yok (ekrana tıklayarak adresi 0x27 / 0x3F arasında değiştirin)`); return 0; }
    if (!n.i2cOk) { warnOnce("[LCD] Ekran çalışmıyor: VCC/GND ve SDA→A4, SCL→A5 bağlantılarını kontrol edin"); return 0; }
    const l = n.lcd || (n.lcd = newLcd());
    const put = (ch) => {
      if (l.cy >= 0 && l.cy < l.rows && l.cx >= 0 && l.cx < LCD_COLS_MEM) l.buf[l.cy] = l.buf[l.cy].slice(0, l.cx) + ch + l.buf[l.cy].slice(l.cx + 1);
      l.cx++;
    };
    switch (op) {
      case "new": l.cols = Math.min(20, Number(args[0]) || 16); l.rows = Math.min(4, Number(args[1]) || 2); break;
      case "init": l.inited = true; break;
      case "begin": l.inited = true; if (args.length >= 2) { l.cols = Math.min(20, Number(args[0]) || 16); l.rows = Math.min(4, Number(args[1]) || 2); } break;
      case "backlight": l.light = true; break;
      case "noBacklight": l.light = false; break;
      case "setBacklight": l.light = Boolean(args[0]); break;
      case "display": l.on = true; break;
      case "noDisplay": l.on = false; break;
      case "clear": l.buf = l.buf.map(() => " ".repeat(LCD_COLS_MEM)); l.cx = 0; l.cy = 0; l.shift = 0; break;
      case "home": l.cx = 0; l.cy = 0; l.shift = 0; break;
      case "setCursor": l.cx = Number(args[0]) || 0; l.cy = Number(args[1]) || 0; break;
      case "print": for (const ch of String(args[0] ?? "")) put(ch); break;
      case "write": put(typeof args[0] === "number" ? String.fromCharCode(args[0]) : String(args[0] ?? "").charAt(0)); break;
      case "cursor": l.cursor = true; break;
      case "noCursor": l.cursor = false; break;
      case "blink": l.blink = true; break;
      case "noBlink": l.blink = false; break;
      case "scrollDisplayLeft": l.shift = (l.shift + 1) % LCD_COLS_MEM; break;
      case "scrollDisplayRight": l.shift = (l.shift + LCD_COLS_MEM - 1) % LCD_COLS_MEM; break;
      default: break;
    }
    scheduleRedraw();
    return 0;
  }
});

ArduinoDevices.register("dht", {
  reset() { warned.clear(); },
  call(pin, op) {
    if (op === "begin") return 0;
    const adj = buildAdjacency();
    const n = nodes.find((x) => x.type === "DHT11" && x.powered &&
      findPath(adj, ground(x, "DATA"), new Set([`ARD_D${pin}`])));
    if (!n) { warnOnce(`[DHT11] D${pin} pininde çalışan sensör bulunamadı (VCC, GND ve DATA→D${pin} bağlantılarını kontrol edin)`); return NaN; }
    return op === "readHumidity" ? n.hum : n.temp;
  }
});
})();

(() => {
  const palette = document.querySelector(".palette");
  const header = palette.querySelector(".palette-header");
  const buttons = [...palette.querySelectorAll(".tool-btn")];
  const KEY = "protolab3d_panel_kapali_v1";
  const GROUPS = {
    "Işık, Ses ve Ekran": ["LED_RED", "LED_GREEN", "RGB_LED", "BUZZER", "LCD_I2C"],
    "Sensörler": ["ULTRASONIC", "LDR", "TMP36", "DHT11"],
    "Devre Elemanları": ["RESISTOR", "BUTTON", "POT", "DIODE", "NPN"],
    "Motor ve Güç": ["SERVO", "MOTOR", "RELAY", "BATTERY"]
  };
  let closed = [];
  try { closed = JSON.parse(localStorage.getItem(KEY)) || []; } catch {}

  const search = document.createElement("input");
  search.type = "search";
  search.className = "palette-search";
  search.placeholder = "Bileşen ara...";
  header.after(search);

  const known = Object.values(GROUPS).flat();
  const others = buttons.map((b) => b.dataset.type).filter((t) => !known.includes(t));
  if (others.length) GROUPS["Diğer"] = others;

  let anchor = search;
  const sections = Object.entries(GROUPS).map(([title, types]) => {
    const box = document.createElement("details");
    box.className = "palette-group";
    box.open = !closed.includes(title);
    const summary = document.createElement("summary");
    summary.textContent = title;
    const grid = document.createElement("div");
    grid.className = "palette-grid";
    types.forEach((type) => {
      const btn = buttons.find((b) => b.dataset.type === type);
      if (!btn) return;
      btn.title = btn.textContent.trim();
      grid.appendChild(btn);
    });
    box.append(summary, grid);
    anchor.after(box);
    anchor = box;
    summary.addEventListener("click", () => {
      if (search.value) return;
      closed = box.open ? [...closed, title] : closed.filter((t) => t !== title);
      try { localStorage.setItem(KEY, JSON.stringify(closed)); } catch {}
    });
    return { title, box, grid };
  });

  const plain = (t) => t.toLocaleLowerCase("tr").replace(/ı/g, "i");
  search.addEventListener("input", () => {
    const q = plain(search.value.trim());
    for (const { title, box, grid } of sections) {
      let found = 0;
      for (const btn of grid.children) {
        const match = plain(btn.title + " " + btn.dataset.type).includes(q);
        btn.style.display = match ? "" : "none";
        if (match) found++;
      }
      box.style.display = found ? "" : "none";
      box.open = q ? true : !closed.includes(title);
    }
  });
})();

(() => {
  const box = document.getElementById("arduino-code");
  const gutter = document.getElementById("ide-line-gutter");
  box.wrap = "off";
  const numbers = () => {
    const count = box.value.split("\n").length;
    gutter.textContent = Array.from({ length: count + 2 }, (_, i) => (i < count ? i + 1 : "")).join("\n");
    gutter.scrollTop = box.scrollTop;
  };
  box.addEventListener("input", numbers);
  box.addEventListener("scroll", () => (gutter.scrollTop = box.scrollTop));
  const diagnose = updateCodeDiagnosticsUI;
  window.updateCodeDiagnosticsUI = () => { diagnose(); numbers(); };
  numbers();

  const actions = document.querySelector(".actions");
  const byId = (id) => document.getElementById(id);
  const menu = (title, items) => {
    const details = document.createElement("details");
    details.className = "menu";
    const summary = document.createElement("summary");
    summary.textContent = title;
    const list = document.createElement("div");
    list.append(...items.filter(Boolean));
    details.append(summary, list);
    return details;
  };
  const share = [...actions.querySelectorAll("button")].find((b) => b.textContent === "Link Kopyala");
  const edit = menu("Düzenle", ["btn-rotate-node", "btn-clone-node", "btn-clear"].map(byId));
  const view = menu("Görünüm", ["sd-viewmode-btn", "btn-toggle-bb", "btn-toggle-labels", "btn-cam-3d", "btn-cam-top", "btn-cam-focus", "btn-reset-view"].map(byId));
  const file = menu("Dosya", [byId("sd-quicksave-btn"), byId("sd-quickload-btn"), byId("btn-export-json"), byId("btn-import-json"), share]);
  actions.append(byId("btn-undo"), byId("btn-redo"), edit, view, file, byId("btn-audio"), byId("sd-speed-btn"), byId("btn-toggle-code"));
  byId("sd-extra-controls")?.remove();

  const closeMenus = (except) => actions.querySelectorAll(".menu[open]").forEach((m) => m !== except && (m.open = false));
  document.addEventListener("click", (e) => closeMenus(e.target.closest("summary")?.parentElement));
  document.addEventListener("keydown", (e) => e.key === "Escape" && closeMenus());
  resizeCanvases();
})();
(() => {
  const KEY = "protolab3d_panel_gizli_v1";
  const palette = document.querySelector(".palette");
  const button = document.createElement("button");
  button.type = "button";
  button.id = "palette-toggle";

  const apply = (hidden) => {
    palette.classList.toggle("collapsed", hidden);
    button.textContent = hidden ? "»" : "«";
    button.title = hidden ? "Bileşenleri göster" : "Bileşenleri gizle";
    button.setAttribute("aria-expanded", String(!hidden));
    resizeCanvases();
  };
  button.addEventListener("click", () => {
    const hidden = !palette.classList.contains("collapsed");
    try { localStorage.setItem(KEY, hidden ? "1" : ""); } catch {}
    apply(hidden);
  });

  palette.querySelector(".palette-header").append(button);
  let saved = false;
  try { saved = localStorage.getItem(KEY) === "1"; } catch {}
  apply(saved);
})();

(() => {
  const panel = document.createElement("div");
  panel.id = "sensor-panel";
  panel.hidden = true;
  document.body.appendChild(panel);
  let current = null;

  const close = () => { panel.hidden = true; current = null; };

  function open(node, title, sliders) {
    saveHistory();
    current = node;
    panel.textContent = "";
    const head = document.createElement("div");
    head.className = "sensor-head";
    const name = document.createElement("strong");
    name.textContent = title;
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "✕";
    x.onclick = close;
    head.append(name, x);
    panel.append(head);

    for (const s of sliders) {
      const label = document.createElement("label");
      const text = document.createElement("span");
      const input = document.createElement("input");
      input.type = "range";
      input.min = s.min;
      input.max = s.max;
      input.value = Math.round(s.get());
      const show = () => (text.textContent = `${s.label}: ${input.value} ${s.unit}`);
      input.oninput = () => {
        if (!nodes.includes(node)) return close();
        s.set(Number(input.value));
        show();
        evaluateCircuit();
        renderAll();
      };
      show();
      label.append(text, input);
      panel.append(label);
    }
    panel.hidden = false;
  }

  window.stepUltrasonicDistance = (n) => open(n, "HC-SR04", [
    { label: "Mesafe", unit: "cm", min: 2, max: 200, get: () => n.distanceCm, set: (v) => (n.distanceCm = v) }
  ]);

  window.stepLdrLight = (n) => open(n, n.tmp ? "TMP36" : "LDR", [n.tmp
    ? { label: "Sıcaklık", unit: "°C", min: -20, max: 100, get: () => n.lightLevel * 500 - 50, set: (v) => (n.lightLevel = (v + 50) / 500) }
    : { label: "Işık", unit: "%", min: 5, max: 100, get: () => n.lightLevel * 100, set: (v) => (n.lightLevel = v / 100) }
  ]);

  ExtComponents.DHT11.onClick = (n) => open(n, "DHT11", [
    { label: "Sıcaklık", unit: "°C", min: 0, max: 50, get: () => n.temp, set: (v) => (n.temp = v) },
    { label: "Nem", unit: "%", min: 20, max: 90, get: () => n.hum, set: (v) => (n.hum = v) }
  ]);

  setInterval(() => current && !nodes.includes(current) && close(), 300);
  document.addEventListener("keydown", (e) => e.key === "Escape" && close());
})();
(() => {
  const LIBRARY = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";
  const SHARED = ["id", "type", "x", "y", "w", "h", "rotation", "ohms", "potValue", "lightLevel", "distanceCm", "temp", "hum", "addr", "motor", "tmp"];
  const codeBox = document.getElementById("arduino-code");
  const members = new Map();
  let peer = null, isHost = false, hostLink = null, myName = "", roster = [], canEdit = true;
  let ready = false, synced = "", pending = null, dragging = false;

  const button = document.createElement("button");
  button.type = "button";
  document.querySelector(".actions").append(button);
  const panel = document.createElement("div");
  panel.id = "room-panel";
  panel.hidden = true;
  document.body.append(panel);

  const pick = (node) => Object.fromEntries(SHARED.filter((k) => node[k] !== undefined).map((k) => [k, node[k]]));
  const current = () => JSON.stringify({ nodes: nodes.map(pick), wires, nextId, hasBreadboard, code: codeBox.value });
  const fresh = () => ({ rotation: 0, pressed: false, rgb: { r: 0, g: 0, b: 0 }, powered: false, openGround: false, signalLevel: 0, resistance: 0, burned: false, servoAngle: -1.2, targetAngle: -1.2, customAngle: null, customFreq: null });
  const cleanName = (text) => String(text ?? "").trim().slice(0, 20) || "İsimsiz";

  function el(tag, text, onclick) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (onclick) { node.type = "button"; node.onclick = onclick; }
    return node;
  }

  function render() {
    button.textContent = peer ? `Oturum (${roster.length || 1})` : "Birlikte Çalış";
    panel.textContent = "";
    if (!peer) { panel.hidden = true; return; }
    panel.append(el("strong", "Ortak Oturum"), el("button", "✕", () => (panel.hidden = true)));
    for (const user of roster) {
      const row = el("div", "");
      row.append(el("span", `${user.name}${user.host ? " (oturum sahibi)" : ""}${user.edit ? "" : " · izliyor"}`));
      const member = members.get(user.id);
      if (isHost && member) {
        row.append(
          el("button", member.edit ? "Sadece izlesin" : "Düzenleyebilsin", () => setEdit(member, !member.edit)),
          el("button", "Çıkar", () => kick(member, "Oturumdan çıkarıldın"))
        );
      }
      panel.append(row);
    }
    if (isHost) {
      for (const member of members.values()) {
        if (member.approved) continue;
        const row = el("div", "");
        row.append(el("span", `${member.name} katılmak istiyor`), el("button", "Kabul et", () => approve(member)), el("button", "Reddet", () => kick(member, "Katılma isteğin reddedildi")));
        panel.append(row);
      }
      panel.append(el("button", "Linki kopyala", copyLink), el("button", "Oturumu bitir", () => leave("Oturum bitirildi")));
    } else {
      panel.append(el("button", "Oturumdan ayrıl", () => leave("Oturumdan ayrıldın")));
    }
  }

  async function copyLink() {
    const url = `${location.href.split("#")[0]}#room=${peer.id}`;
    try { await navigator.clipboard.writeText(url); showToast("Oda linki kopyalandı"); }
    catch { prompt("Oda linkini gönder:", url); }
  }

  const approved = () => [...members.values()].filter((m) => m.approved);
  const send = (member, message) => member.link.open && member.link.send(message);
  const broadcast = (message, except) => approved().forEach((m) => m !== except && send(m, message));

  function publishRoster() {
    roster = [{ id: "host", name: myName, host: true, edit: true }, ...approved().map((m) => ({ id: m.link.peer, name: m.name, edit: m.edit }))];
    broadcast({ type: "users", users: roster });
    render();
  }

  function approve(member) {
    member.approved = true;
    send(member, { type: "welcome", edit: member.edit });
    send(member, { type: "state", state: current() });
    publishRoster();
    showToast(`${member.name} katıldı`);
  }

  function setEdit(member, edit) {
    member.edit = edit;
    send(member, { type: "role", edit });
    send(member, { type: "state", state: current() });
    publishRoster();
  }

  function drop(member) {
    if (!members.delete(member.link.peer)) return;
    if (member.approved) showToast(`${member.name} ayrıldı`);
    publishRoster();
  }

  function kick(member, reason) {
    send(member, { type: "kick", reason });
    member.approved = false;
    members.delete(member.link.peer);
    setTimeout(() => member.link.close(), 300);
    publishRoster();
  }

  function apply(text) {
    const d = JSON.parse(text);
    if (!Array.isArray(d.nodes) || !Array.isArray(d.wires) || JSON.stringify([d.nodes, d.wires, d.nextId]).includes("<")) return;
    const old = new Map(nodes.map((n) => [n.id, n]));
    nodes = d.nodes.map((remote) => {
      const mine = old.get(remote.id);
      if (mine && mine.type === remote.type) return Object.assign(mine, pick(remote));
      const node = fresh();
      ExtComponents[remote.type]?.init?.(node);
      return Object.assign(node, pick(remote));
    });
    wires = d.wires;
    nextId = Number(d.nextId) || 1;
    if (!nodes.some((n) => n.id === selectedNodeId)) selectedNodeId = null;
    if (Boolean(d.hasBreadboard) !== hasBreadboard) setBreadboardState(Boolean(d.hasBreadboard), false);
    const code = String(d.code ?? "");
    if (codeBox.value !== code) {
      const { selectionStart, selectionEnd, scrollTop } = codeBox;
      codeBox.value = code;
      codeBox.setSelectionRange(selectionStart, selectionEnd);
      codeBox.scrollTop = scrollTop;
      updateCodeDiagnosticsUI();
    }
    evaluateCircuit();
    renderAll();
    synced = current();
  }

  function receiveState(text, from) {
    if (dragging) { pending = [text, from]; return; }
    try { apply(text); } catch { return; }
    ready = true;
    if (isHost) broadcast({ type: "state", state: text }, from);
  }

  function fromGuest(member, message) {
    if (message?.type === "hello" && !member.approved) {
      member.name = cleanName(message.name);
      members.set(member.link.peer, member);
      panel.hidden = false;
      render();
      showToast(`${member.name} katılmak istiyor`);
    } else if (message?.type === "state" && member.approved) {
      if (member.edit) receiveState(message.state, member);
      else send(member, { type: "state", state: current() });
    }
  }

  function fromHost(message) {
    if (message?.type === "welcome" || message?.type === "role") {
      canEdit = Boolean(message.edit);
      codeBox.readOnly = !canEdit;
      showToast(canEdit ? "Oturumdasın, düzenleyebilirsin" : "Sadece izleme modundasın");
    } else if (message?.type === "state") {
      receiveState(message.state);
    } else if (message?.type === "users") {
      const before = new Map(roster.map((u) => [u.id, u.name]));
      roster = message.users;
      if (before.size) {
        for (const u of roster) if (!before.delete(u.id)) showToast(`${u.name} katıldı`);
        before.forEach((name) => showToast(`${name} ayrıldı`));
      }
      render();
    } else if (message?.type === "kick") {
      leave(message.reason);
    }
  }

  function leave(message) {
    const old = peer;
    peer = null;
    hostLink = null;
    members.clear();
    roster = [];
    ready = false;
    pending = null;
    canEdit = true;
    codeBox.readOnly = false;
    setTimeout(() => old?.destroy(), 100);
    history.replaceState(null, "", location.pathname);
    render();
    showToast(message);
  }

  const loadLibrary = () => window.Peer ? Promise.resolve() : new Promise((resolve, reject) => {
    const tag = el("script", "");
    tag.src = LIBRARY;
    tag.onload = resolve;
    tag.onerror = () => { tag.remove(); reject(); };
    document.head.append(tag);
  });

  async function start(room) {
    if (peer) return;
    const answer = prompt("Oturumda görünecek adın:", "");
    if (answer === null) return;
    myName = cleanName(answer);
    try { await loadLibrary(); } catch { return showToast("Bağlantı kütüphanesi yüklenemedi"); }
    isHost = !room;
    peer = new window.Peer();
    render();
    peer.on("open", () => {
      if (isHost) {
        ready = true;
        synced = current();
        history.replaceState(null, "", `${location.pathname}#room=${peer.id}`);
        panel.hidden = false;
        publishRoster();
        return copyLink();
      }
      hostLink = peer.connect(room, { reliable: true });
      hostLink.on("open", () => {
        hostLink.send({ type: "hello", name: myName });
        showToast("Oturum sahibinin onayı bekleniyor");
      });
      hostLink.on("data", fromHost);
      hostLink.on("close", () => peer && leave("Oturum sona erdi"));
    });
    peer.on("connection", (link) => {
      if (!isHost) return link.close();
      const member = { link, name: "", approved: false, edit: true };
      link.on("data", (message) => fromGuest(member, message));
      link.on("close", () => drop(member));
    });
    peer.on("error", (e) => leave(e.type === "peer-unavailable" ? "Oda bulunamadı" : "Bağlantı kurulamadı"));
  }

  button.addEventListener("click", () => {
    if (!peer) return start();
    panel.hidden = !panel.hidden;
  });
  window.addEventListener("pagehide", () => peer?.destroy());
  window.addEventListener("pointerdown", () => (dragging = true), true);
  window.addEventListener("pointerup", () => {
    dragging = false;
    if (pending) setTimeout(() => { const next = pending; pending = null; if (next) receiveState(...next); });
  }, true);
  window.addEventListener("pointercancel", () => (dragging = false), true);

  setInterval(() => {
    if (!peer || !ready || dragging || pending) return;
    const now = current();
    if (now === synced) return;
    if (isHost) {
      synced = now;
      broadcast({ type: "state", state: now });
    } else if (canEdit) {
      synced = now;
      if (hostLink?.open) hostLink.send({ type: "state", state: now });
    } else {
      apply(synced);
    }
  }, 500);

  render();
  const room = location.hash.match(/^#room=([\w-]+)$/)?.[1];
  if (room) start(room);
})();

(() => {
  const codeBox = document.getElementById("arduino-code");
  const actions = document.querySelector(".code-actions");
  const makeButton = (parent, text, onclick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.onclick = onclick;
    parent.append(b);
    return b;
  };

  const vars = document.createElement("pre");
  vars.id = "debug-vars";
  vars.hidden = true;
  document.querySelector(".ide-editor-shell").after(vars);
  let paused = false, advance = false;

  function reset() {
    paused = advance = false;
    window.__dbg = null;
    vars.hidden = true;
  }

  async function hook(line, values) {
    if (!paused) return;
    const lines = codeBox.value.split("\n");
    const start = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    codeBox.focus({ preventScroll: true });
    codeBox.setSelectionRange(start, start + (lines[line - 1] || "").length);
    codeBox.scrollTop = Math.max(0, (line - 5) * 19);
    vars.hidden = false;
    vars.textContent = [`Sıradaki satır: ${line}`, ...Object.entries(values).map(([k, v]) => `${k} = ${JSON.stringify(v)}`)].join("\n");
    while (paused && !advance && arduinoState.running) await new Promise((r) => setTimeout(r, 50));
    advance = false;
  }

  const step = makeButton(actions, "Adım ⏭", () => {
    if (arduinoState.running && paused) return void (advance = true);
    paused = true;
    window.__dbg = hook;
    if (!arduinoState.running) document.getElementById("btn-run-code").click();
  });
  const resume = makeButton(actions, "Devam", () => {
    paused = false;
    vars.hidden = true;
  });
  step.className = resume.className = "debug-btn";
  actions.prepend(step, resume);
  document.getElementById("btn-stop-code").addEventListener("click", reset);

  const dialog = document.createElement("dialog");
  dialog.id = "report-dialog";
  document.body.append(dialog);

  const pinName = (id) => {
    if (id.startsWith("ARD_")) return `Arduino ${id.slice(4)}`;
    const rail = id.match(/^BB_(VCC|GND)_/);
    if (rail) return `Breadboard ${rail[1] === "VCC" ? "+" : "-"} hattı`;
    const node = nodes.find((n) => id.startsWith(`NODE_${n.id}_`));
    return node ? `${partName(node)} ${id.slice(`NODE_${node.id}_`.length)}` : id;
  };
  const partName = (n) => `${getNodeFriendlyName(n)}${n.type === "RESISTOR" && n.ohms ? ` (${n.ohms}Ω)` : ""}`;

  function report() {
    const counts = {};
    for (const n of nodes) {
      const name = partName(n).replace(/ \(#\d+\)/, "");
      counts[name] = (counts[name] || 0) + 1;
    }
    const parts = ["1 × Arduino UNO", ...(hasBreadboard ? ["1 × Breadboard"] : []), ...Object.entries(counts).map(([name, c]) => `${c} × ${name}`), `${wires.length} × Jumper kablo`];
    const links = wires.map((w, i) => `${i + 1}. ${pinName(w.from)} → ${pinName(w.to)}`);
    return `MALZEME LİSTESİ\n${parts.join("\n")}\n\nBAĞLANTILAR\n${links.join("\n") || "Henüz kablo yok"}`;
  }

  async function copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(done);
    } catch {
      showToast("Kopyalanamadı, metni seçip kopyalayın");
    }
  }

  function show(title, text, done) {
    dialog.textContent = "";
    const heading = document.createElement("strong");
    heading.textContent = title;
    const area = document.createElement("textarea");
    area.readOnly = true;
    area.value = text;
    dialog.append(heading, area);
    makeButton(dialog, "Kopyala", () => copy(area.value, done));
    makeButton(dialog, "Kapat", () => dialog.close());
    dialog.showModal();
  }

  const AI_URL = "https://protolab-ai.salihduzenli.workers.dev";

  const context = () => [
    report(),
    `DEVRE UYARILARI\n${circuitDiagnostics.filter((d) => d.severity === "error" || d.severity === "warn").map((d) => d.title).join("\n") || "Yok"}`,
    `KOD HATALARI\n${analyzeArduinoCodeLines(codeBox.value).map((e) => `Satır ${e.line}: ${e.message}`).join("\n") || "Yok"}`,
    `KOD\n${codeBox.value}`,
    `SERİ PORT (son kısım)\n${document.getElementById("serial-output").innerText.slice(-600) || "Boş"}`
  ].join("\n\n");

  const chat = document.createElement("div");
  chat.id = "ai-chat";
  chat.hidden = true;
  document.body.append(chat);
  const title = document.createElement("strong");
  title.textContent = "Yapay Zekâ Yardımcısı";
  chat.append(title);
  makeButton(chat, "✕", () => (chat.hidden = true));
  const log = document.createElement("div");
  log.className = "ai-log";
  const input = document.createElement("input");
  input.maxLength = 500;
  input.placeholder = "Devren veya kodun hakkında sor...";
  chat.append(log, input);
  const sendButton = makeButton(chat, "Gönder", ask);
  input.addEventListener("keydown", (e) => e.key === "Enter" && ask());

  function say(who, text) {
    const line = document.createElement("div");
    line.className = who;
    line.textContent = text;
    log.append(line);
    log.scrollTop = log.scrollHeight;
    return line;
  }

  function format(box, text) {
    box.textContent = "";
    text.split("```").forEach((part, i) => {
      if (i % 2 === 0) {
        if (part.trim()) box.append(part.trim());
        return;
      }
      const code = part.replace(/^[\w+]*\n/, "").trimEnd();
      const block = document.createElement("pre");
      block.textContent = code;
      box.append(block);
      makeButton(box, "Kopyala", () => copy(code, "Kod kopyalandı"));
      makeButton(box, "Editöre Aktar", () => {
        if (codeBox.readOnly) return showToast("Sadece izleme modundasın");
        if (codeBox.value.trim() && !confirm("Editördeki kod değiştirilsin mi?")) return;
        stopArduinoCode();
        codeBox.value = code;
        updateCodeDiagnosticsUI();
      });
    });
  }

  async function ask() {
    const question = input.value.trim();
    if (!question || sendButton.disabled) return;
    if (!AI_URL) return void say("ai", "Yardımcı henüz bağlanmadı.");
    say("me", question);
    input.value = "";
    sendButton.disabled = true;
    const answer = say("ai", "Düşünüyor...");
    try {
      const response = await fetch(AI_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: context(), question })
      });
      const data = await response.json();
      format(answer, data.answer || data.error || "Cevap alınamadı.");
      if (data.remaining !== undefined) title.textContent = `Yapay Zekâ Yardımcısı · ${data.remaining} hak`;
    } catch {
      answer.textContent = "Bağlantı kurulamadı.";
    }
    sendButton.disabled = false;
    log.scrollTop = log.scrollHeight;
  }

  const top = document.querySelector(".actions");
  makeButton(top, "Malzeme Listesi", () => show("Malzeme ve bağlantı listesi", report(), "Liste kopyalandı"));
  makeButton(top, "Yapay Zekâ", () => {
    chat.hidden = !chat.hidden;
    if (!chat.hidden) input.focus();
  });
})();
