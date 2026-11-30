// Solvo · app personal para salir de las deudas y controlar el mes.
// Los datos base llegan cifrados (datos.enc.json). Lo que se apunta en el móvil se guarda cifrado en localStorage.
"use strict";

/* ============================== utilidades ============================== */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function eur(n, dec = 2) {
  const neg = n < 0; n = Math.abs(Number(n) || 0);
  const [e, d] = n.toFixed(dec).split(".");
  const miles = e.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return (neg ? "−" : "") + miles + (dec ? "," + d : "") + " €";
}
const eur0 = (n) => eur(Math.round(n), 0);
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const MES_C = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const hoyISO = () => { const d = new Date(); return iso(d); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fecha = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const mesDe = (s) => s.slice(0, 7);
const fCorta = (s) => { const d = fecha(s); return `${d.getDate()} ${MES_C[d.getMonth()]}`; };
const fLarga = (s) => { const d = fecha(s); return `${DIAS[d.getDay()]} ${d.getDate()} de ${MESES[d.getMonth()]}`; };
const nombreMes = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MESES[m - 1]} ${y}`; };
const uid = () => Math.random().toString(36).slice(2, 10);
function toast(msg) { document.querySelectorAll(".toast").forEach((t) => t.remove()); const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2500); }
const b64 = { enc: (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }, dec: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) };

/* ============================== cifrado ============================== */
const ITER = 600000;
async function derivar(pass, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}
async function descifrar(key, sobre) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64.dec(sobre.iv) }, key, b64.dec(sobre.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function cifrar(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, iv: b64.enc(iv), ct: b64.enc(ct) };
}

/* ============================== estado ============================== */
const LOCAL_KEY = "solvo.local.v1";
let BASE = null, KEY = null, DEV = false;
// Lo apuntado en el móvil usa su propia llave (misma contraseña, sal fija): no cambia aunque se vuelva a cifrar datos.enc.json
const SAL_LOCAL = new TextEncoder().encode("solvo·datos-del-movil·v1");
let KEY_L = null, PRF_K = null, SAL_DATOS = null;
let L = { hechos: {}, gastos: [], ed: { deudas: {}, presupuesto: {} }, nuevas: [], saldadas: {}, extras: [], bancos: [], saldos: {}, vistos: {}, enlazados: {}, reglasCat: {}, reales: {} };

async function guardar() {
  if (DEV) { sessionStorage.setItem(LOCAL_KEY, JSON.stringify(L)); return; }
  localStorage.setItem(LOCAL_KEY, JSON.stringify(await cifrar(KEY_L, L)));
}
async function cargarLocal() {
  const raw = DEV ? sessionStorage.getItem(LOCAL_KEY) : localStorage.getItem(LOCAL_KEY);
  if (!raw) return;
  const obj = JSON.parse(raw);
  if (DEV) { L = Object.assign(L, obj); return; }
  let data = null, antiguo = false;
  try { data = await descifrar(KEY_L, obj); } catch { try { data = await descifrar(KEY, obj); antiguo = true; } catch { /* ilegible */ } }
  if (!data) { localStorage.setItem(LOCAL_KEY + ".ilegible", raw); localStorage.removeItem(LOCAL_KEY); setTimeout(() => toast("No se ha podido leer lo apuntado antes en este móvil"), 600); return; }
  L = Object.assign(L, data);
  if (antiguo) await guardar(); // se pasa a la llave nueva
}

const presu = () => {
  const p = structuredClone(BASE.presupuesto), e = L.ed.presupuesto || {};
  for (const k of ["nomina", "diaCobro", "cuotaDeudas", "colchonMensual", "colchonMeta"]) if (e[k] != null) p[k] = e[k];
  if (e.limites) Object.assign(p.limites, e.limites);
  if (e.fijos) p.fijos = p.fijos.map((f) => (e.fijos[f.id] != null ? { ...f, importe: e.fijos[f.id] } : f));
  return p;
};
/* «Tu mes» va de cobro a cobro: empieza el día que entra la nómina (o el día de cobro previsto si aún no ha llegado) */
const diasMes = (y, m) => new Date(y, m + 1, 0).getDate();
// Día del mes m (0-11) en que empieza el ciclo siguiente: el de la nómina si llegó hasta 6 días antes del previsto
function diaInicio(y, m) {
  const C = Math.min(presu().diaCobro || 1, diasMes(y, m));
  if (C <= 1) return 1;
  const pre = `${y}-${String(m + 1).padStart(2, "0")}-`;
  const dias = L.gastos.filter((g) => g.tipo === "ingreso" && !g.revisar && /n[oó]mina/i.test(g.nota || "") && g.fecha.startsWith(pre)).map((g) => +g.fecha.slice(8)).filter((d) => d >= C - 6 && d < C);
  return dias.length ? Math.min(...dias) : C;
}
function cicloDe(s) {
  const d = fecha(s), D = diaInicio(d.getFullYear(), d.getMonth());
  if (D > 1 && d.getDate() >= D) { const n = new Date(d.getFullYear(), d.getMonth() + 1, 1); return iso(n).slice(0, 7); }
  return mesDe(s);
}
function limitesCiclo(ym) {
  const [y, m] = ym.split("-").map(Number);
  if ((presu().diaCobro || 1) <= 1) return [new Date(y, m - 1, 1), new Date(y, m, 0)];
  const a = new Date(y, m - 2, 1), b = new Date(y, m - 1, 1);
  return [new Date(y, m - 2, diaInicio(a.getFullYear(), a.getMonth())), new Date(y, m - 1, diaInicio(b.getFullYear(), b.getMonth()) - 1)];
}
function rangoCiclo(ym) {
  if ((presu().diaCobro || 1) <= 1) return nombreMes(ym);
  const [ini, fin] = limitesCiclo(ym);
  return `${ini.getDate()} ${MES_C[ini.getMonth()]} – ${fin.getDate()} ${MES_C[fin.getMonth()]}`;
}
const deudas = () => [...BASE.deudas, ...L.nuevas].map((d) => ({ ...d, ...(L.ed.deudas[d.id] || {}) }));
const deuda = (id) => deudas().find((d) => d.id === id);
// Con un plan del simulador en uso, los pagos futuros del plan original se sustituyen por los suyos (lo ya pagado se queda)
const hechoDe = (p) => (L.hechos[p.id] != null ? !!L.hechos[p.id] : !!p.hecho);
const pagos = () => [...(L.planSim ? BASE.pagos.filter((p) => p.fecha < L.planSim.desde || hechoDe(p)) : BASE.pagos), ...L.extras, ...(L.planSim ? L.planSim.pagos : [])].map((p) => ({ ...p, importe: L.reales && L.reales[p.id] != null ? L.reales[p.id] : p.importe, hecho: L.hechos[p.id] != null ? !!L.hechos[p.id] : !!p.hecho })).sort((a, b) => a.fecha.localeCompare(b.fecha));
const pagosDe = (id) => pagos().filter((p) => p.deuda === id);
const cat = (id) => BASE.categorias.find((c) => c.id === id) || { id, nombre: id, icono: "•" };
// Categorías añadidas el 30/11/2026 (decisión de Antonio): van antes de «Otros»
const CATS_EXTRA = [{ id: "fuera", nombre: "Comida fuera" }, { id: "drogueria", nombre: "Droguería" }, { id: "amigos", nombre: "Amigos y familia" }];
function completarBase() {
  for (const c of CATS_EXTRA) if (!BASE.categorias.some((x) => x.id === c.id)) {
    const i = BASE.categorias.findIndex((x) => x.id === "otros"); BASE.categorias.splice(i < 0 ? BASE.categorias.length : i, 0, c);
  }
}

function resumen() {
  const ps = pagos();
  const pagado = ps.filter((p) => p.hecho).reduce((s, p) => s + p.importe, 0);
  const pendiente = ps.filter((p) => !p.hecho).reduce((s, p) => s + p.importe, 0);
  const vivas = deudas().filter((d) => !L.saldadas[d.id]);
  const reclaman = vivas.reduce((s, d) => s + (d.reclaman || 0), 0);
  const capital = vivas.reduce((s, d) => s + (d.capital || 0), 0);
  return { pagado, pendiente, total: pagado + pendiente, reclaman, capital, vivas };
}
function mesActual(ym = cicloDe(hoyISO())) {
  const p = presu();
  const g = L.gastos.filter((x) => cicloDe(x.fecha) === ym);
  const ingresos = g.filter((x) => x.tipo === "ingreso" && !x.revisar).reduce((s, x) => s + x.importe, 0); // lo dudoso cuenta al confirmarlo
  const gastado = g.filter((x) => x.tipo === "gasto").reduce((s, x) => s + x.importe, 0);
  const colchon = g.filter((x) => x.tipo === "colchon").reduce((s, x) => s + x.importe, 0);
  const deudasMes = pagos().filter((x) => cicloDe(x.fecha) === ym).reduce((s, x) => s + x.importe, 0);
  const base = ingresos || p.nomina;
  const fijos = p.fijos.reduce((s, f) => s + f.importe, 0);
  const fijosApuntados = g.filter((x) => x.fijo).reduce((s, x) => s + x.importe, 0);
  const comprometido = fijos - fijosApuntados + deudasMes + Math.max(0, p.colchonMensual - colchon);
  const quedan = base - gastado - colchon - comprometido;
  const porCat = {};
  g.filter((x) => x.tipo === "gasto").forEach((x) => { porCat[x.cat] = (porCat[x.cat] || 0) + x.importe; });
  return { ym, ingresos, base, gastado, colchon, deudasMes, fijos, fijosApuntados, comprometido, quedan, porCat, g, p };
}
// Dinero real: lo que hay en los bancos menos lo que falta por pagar en este mes de cobro
function dineroReal(m = mesActual()) {
  const uids = L.bancos.flatMap((b) => b.cuentas.map((c) => c.uid));
  if (!uids.length || !uids.some((u) => L.saldos[u])) return null;
  const saldo = uids.reduce((s, u) => s + (L.saldos[u] ? L.saldos[u].saldo : 0), 0);
  const [ini, fin] = limitesCiclo(m.ym), hoy = fecha(hoyISO());
  const fechaFijo = (f) => {
    let d = new Date(ini.getFullYear(), ini.getMonth(), Math.min(f.dia || 1, diasMes(ini.getFullYear(), ini.getMonth())));
    if (d < ini) d = new Date(ini.getFullYear(), ini.getMonth() + 1, Math.min(f.dia || 1, diasMes(ini.getFullYear(), ini.getMonth() + 1)));
    return iso(d);
  };
  const falta = [
    ...m.p.fijos.filter((f) => !m.g.some((x) => x.fijo === f.id)).map((f) => ({ fecha: fechaFijo(f), nombre: f.nombre, importe: f.importe, fijo: f.id })),
    ...pagos().filter((x) => cicloDe(x.fecha) === m.ym && !x.hecho).map((x) => ({ fecha: x.fecha, nombre: x.concepto, importe: x.importe, pago: x.id, deuda: x.deuda })),
  ].sort((a, b) => a.fecha.localeCompare(b.fecha));
  let q = saldo; falta.forEach((x) => { q -= x.importe; x.queda = q; });
  const totalFalta = falta.reduce((s, x) => s + x.importe, 0), disponible = saldo - totalFalta;
  const dias = Math.max(1, Math.round((fin - hoy) / 86400000) + 1);
  const diaADia = m.g.filter((x) => x.tipo === "gasto" && !x.fijo).reduce((s, x) => s + x.importe, 0);
  return { saldo, falta, totalFalta, disponible, dias, alDia: Math.max(0, disponible) / dias, fin, diaADia };
}
const colchonTotal = () => L.gastos.filter((x) => x.tipo === "colchon").reduce((s, x) => s + x.importe, 0);
function semanaComida() {
  const hoy = new Date(); const lunes = new Date(hoy); lunes.setDate(hoy.getDate() - ((hoy.getDay() + 6) % 7)); lunes.setHours(0, 0, 0, 0);
  const gastado = L.gastos.filter((x) => x.tipo === "gasto" && x.cat === "comida" && fecha(x.fecha) >= lunes).reduce((s, x) => s + x.importe, 0);
  return { limite: presu().limites.comida / 4, gastado };
}

/* ============================== iconos ============================== */
const svgL = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICAT = {
  comida: '<path d="M4 9h16l-1.5 10a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7z"/><path d="M8 9l4-5 4 5M9.5 13v4M14.5 13v4"/>',
  transporte: '<path d="M5 17v-5l2.2-5.2A1.5 1.5 0 0 1 8.6 6h6.8a1.5 1.5 0 0 1 1.4.8L19 12v5"/><path d="M3.5 17h17M5 12h14M6.5 17v2M17.5 17v2"/>',
  casa: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  gimnasio: '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
  ocio: '<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/><path d="M14 8v1.5M14 11.25v1.5M14 14.5V16"/>',
  ropa: '<path d="M9 4 4 7l2 4 2-1v10h8V10l2 1 2-4-5-3a3 3 0 0 1-6 0z"/>',
  salud: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  deudas: '<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M9 13h7M9 17h4"/>',
  otros: '<circle cx="6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18" cy="12" r="1.3" fill="currentColor"/>',
  ingreso: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  colchon: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  fuera: '<path d="M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10M17 3c-1.7 0-3 2.2-3 5s1.3 4 3 4v9"/>',
  drogueria: '<path d="M9 3h6M10 3v3l-3 3v10a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V9l-3-3V3"/><path d="M7 13h10"/>',
  amigos: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20a6 6 0 0 1 12 0M15 20a5 5 0 0 1 6-4.6"/>',
  prestamo: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 20h14"/>',
};
const icoCat = (id) => svgL(ICAT[id] || ICAT.otros);
const IC = {
  inicio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  gastos: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h4"/></svg>',
  deudas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M9 13h7M9 17h4"/></svg>',
  calendario: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  face: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 16a3.5 3.5 0 0 0 5 0"/></svg>',
  candado: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
  sumar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  hecho: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  balanza: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M7 20h10M5 7h14M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0z"/></svg>',
  mas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/></svg>',
};
/* ============================== navegación ============================== */
const IC2 = {
  hoy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10.2 12 3.5l8.5 6.7V19a1.5 1.5 0 0 1-1.5 1.5h-4v-6h-6v6H5A1.5 1.5 0 0 1 3.5 19z"/></svg>',
  movimientos: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v14M3.5 14.5 7 18l3.5-3.5M17 20V6M13.5 9.5 17 6l3.5 3.5"/></svg>',
  plan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4M8 14l2 2 4-4"/></svg>',
  mas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="5.5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>',
  mas_: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  lupa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
  filtro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9.5 6 6 6-6 6"/></svg>',
  chevI: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 6-6 6 6 6"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m6 12.5 4 4 8-9"/></svg>',
  banco: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9 12 4l8.5 5M5 9v9M9.5 9v9M14.5 9v9M19 9v9M3.5 20.5h17"/></svg>',
  euro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M17.5 6.5A7 7 0 1 0 17.5 17.5M4 10.5h9M4 13.5h9"/></svg>',
  libro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.5A2 2 0 0 1 6.5 3.5H19v15H6.5a2 2 0 0 0-2 2z"/><path d="M4.5 20.5V5.5M8.5 8h7"/></svg>',
  escudo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 19 6v5.5c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6z"/></svg>',
  nube: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.6A3.8 3.8 0 0 1 17.5 18.5z"/><path d="M12 11v5M9.8 13.8 12 16l2.2-2.2"/></svg>',
  balanza: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M7 20h10M5 7h14M5 7l-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0z"/></svg>',
  aviso: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 21 19.5H3z"/><path d="M12 10v4.5M12 17.2v.3"/></svg>',
};
function tabs(activa) {
  const t = [["hoy", "Hoy"], ["movimientos", "Movimientos"], ["plan", "Plan"], ["mas", "Más"]];
  return `<nav class="tabs" aria-label="Secciones"><div class="in">${t.map(([id, n]) => `<a href="#${id}" class="${activa === id ? "on" : ""}" ${activa === id ? 'aria-current="page"' : ""}>${IC2[id]}<span>${n}</span></a>`).join("")}</div></nav>`;
}
const navGrande = (titulo, derecha = "") => `<header class="nav"><h1>${titulo}</h1><div class="nav-acc">${derecha}</div></header>`;
const navAtras = (href, texto, titulo = "") => `<header class="nav-atras"><a href="${href}">${IC2.chevI}<span>${texto}</span></a>${titulo ? `<b>${titulo}</b>` : ""}</header>`;
const seccion = (titulo, enlace, cuerpo) => `<section class="sec"><div class="sec-h"><h2>${titulo}</h2>${enlace || ""}</div>${cuerpo}</section>`;
const grupo = (filas, extra = "") => `<div class="grupo ${extra}">${filas}</div>`;

/* ============================== logos ============================== */
const COLORES = [];
function colorDe() { return "var(--fill)"; }
const inicial = (n) => (String(n || "?").trim()[0] || "?").toUpperCase();
const imgTile = (src, extra = "") => `<span class="ico img ${extra}" aria-hidden="true"><img src="${src}" alt="" loading="lazy" decoding="async"></span>`;
function logoKey(texto) {
  const t = normal(texto); if (!t || !BASE.logoReglas) return null;
  for (const [re, k] of BASE.logoReglas) if (new RegExp(re).test(t) && BASE.logos[k]) return k;
  return null;
}
// Logo de una deuda, una cerrada o un banco; si no hay, inicial en gris
function logo(id, nombre, ok = false, extra = "") {
  const d = BASE && [...BASE.deudas, ...L.nuevas, ...BASE.cerradas].find((x) => x.id === id);
  const k = (d && d.logo) || logoKey(`${id} ${nombre}`);
  const badge = ok ? `<i class="ico-ok">${IC2.ok}</i>` : "";
  if (k && BASE.logos[k]) return `<span class="ico img ${extra}" aria-hidden="true"><img src="${BASE.logos[k]}" alt="" decoding="async">${badge}</span>`;
  return `<span class="ico mono ${extra}" aria-hidden="true">${esc(inicial(nombre))}${badge}</span>`;
}
function logoMov(x, extra = "") {
  const k = x.origen === "banco" || x.original ? logoKey(`${x.original || ""} ${x.nota || ""}`) : logoKey(x.nota || "");
  if (k) return imgTile(BASE.logos[k], extra);
  const glifo = x.tipo === "gasto" ? x.cat : x.tipo;
  return `<span class="ico cat ${extra}" aria-hidden="true">${icoCat(glifo)}</span>`;
}
// Nombre limpio: la marca si la reconocemos, o el nombre de la persona con mayúsculas
const MARCAS = { lidl: "Lidl", mercadona: "Mercadona", dia: "Dia", carrefour: "Carrefour", alcampo: "Alcampo", ahorramas: "Ahorramas", primaprix: "Primaprix", primor: "Primor", spotify: "Spotify", uber: "Uber", zara: "Zara", pullandbear: "Pull&Bear", bershka: "Bershka", primark: "Primark", decathlon: "Decathlon", starbucks: "Starbucks", repsol: "Repsol", cepsa: "Cepsa", crtm: "Transporte de Madrid", emt: "EMT Madrid", cabify: "Cabify", paypal: "PayPal", amazon: "Amazon", netflix: "Netflix", glovo: "Glovo", justeat: "Just Eat", mcdonalds: "McDonald's", burgerking: "Burger King", telepizza: "Telepizza", ikea: "IKEA", vodafone: "Vodafone", movistar: "Movistar", orange: "Orange", endesa: "Endesa", iberdrola: "Iberdrola", apple: "Apple", google: "Google", facebook: "Meta", cloudflare: "Cloudflare", wetaca: "Wetaca", tiktok: "TikTok", revolut: "Revolut", imagin: "imagin" };
const PEQ = new Set(["de", "del", "la", "las", "los", "y", "e", "el"]);
const mayus = (s) => String(s).toLowerCase().split(/\s+/).filter(Boolean).map((w, i) => (i && PEQ.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
function nombreMov(x) {
  if (x.origen !== "banco" || x.nombrePropio || !x.original) return x.nota || nombreCat(x);
  if (x.nota === "Nómina" || x.nota === "Préstamo recibido" || x.fijo) return x.nota;
  const t = normal(x.original), k = logoKey(x.original);
  if (k === "uber") return /eats/.test(t) ? "Uber Eats" : "Uber";
  if (k && MARCAS[k] && k !== "bizum") return MARCAS[k];
  if (esAPersona(t)) { const n = (x.nota || "").replace(/bizum (de|a)\s*/i, "").replace(/\s*·.*$/, "").replace(/enviada desde revolut.*$/i, "").trim(); if (n) return mayus(n); }
  return mayus(x.nota || "");
}
const bancoDe = (g) => { const u = String(g.banco || "").split("|")[0]; const b = L.bancos.find((b) => b.cuentas.some((c) => c.uid === u)); return b ? b.banco : ""; };

/* ============================== piezas ============================== */
const DIAS_C = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const fDia = (s) => { const d = fecha(s); return `${DIAS_C[d.getDay()]} ${d.getDate()} ${MES_C[d.getMonth()]}`; };
function cuando(s) {
  const dias = Math.round((fecha(s) - fecha(hoyISO())) / 86400000);
  if (dias < 0) return ["neg", "vencido"];
  if (dias === 0) return ["acento", "hoy"];
  if (dias === 1) return ["", "mañana"];
  if (dias < 31) return ["", `en ${dias} días`];
  const d = fecha(s); return ["", `${MES_C[d.getMonth()]} ${d.getFullYear()}`];
}
function tituloDia(s) {
  const dias = Math.round((fecha(hoyISO()) - fecha(s)) / 86400000);
  if (dias === 0) return "Hoy"; if (dias === 1) return "Ayer";
  const d = fecha(s); const n = DIAS[d.getDay()]; return `${n.charAt(0).toUpperCase() + n.slice(1)}, ${d.getDate()} ${MES_C[d.getMonth()]}`;
}
function heroCifra(n) { const [e, d] = eur(n).replace(" €", "").split(","); return `${e}<small>,${d} €</small>`; }
const importe = (x) => x.tipo === "gasto" ? `−${eur(x.importe)}` : `+${eur(x.importe)}`;
const nombreCat = (x) => x.tipo === "gasto" ? cat(x.cat).nombre : x.tipo === "ingreso" ? "Ingreso" : x.tipo === "prestamo" ? "Préstamo recibido · no cuenta" : "Ahorro";
function filaMov(x) {
  const sub = [x.revisar ? '<em class="rev">Por revisar</em>' : "", esc(nombreCat(x)), x.origen === "banco" && bancoDe(x) ? esc(bancoDe(x)) : ""].filter(Boolean).join(" · ");
  return `<button class="fila" data-mov="${x.id}">${logoMov(x)}<span class="txt"><b>${esc(nombreMov(x))}</b><small>${sub}</small></span><span class="der"><b class="${x.tipo === "ingreso" ? "pos" : x.tipo === "prestamo" ? "apag" : ""}">${importe(x)}</b></span></button>`;
}
function filaPago(p, attr = "data-pagar") {
  const d = deuda(p.deuda), [cc, ct] = p.hecho ? ["", "Pagado"] : cuando(p.fecha);
  return `<button class="fila ${p.hecho ? "hecho" : ""}" ${attr}="${p.id}">${logo(p.deuda, d ? d.nombre : p.concepto, p.hecho)}<span class="txt"><b>${esc(p.concepto)}</b><small>${fDia(p.fecha)}${p.nota ? " · " + esc(p.nota) : ""}</small></span><span class="der"><b>${eur(p.importe)}</b><small class="${cc}">${ct}</small></span></button>`;
}
function filaFalta(x) {
  const [cc, ct] = cuando(x.fecha), attr = x.pago ? `data-pagar="${x.pago}"` : `data-fijo="${x.fijo}"`;
  const ic = x.pago ? logo(x.deuda, x.nombre) : `<span class="ico cat" aria-hidden="true">${icoCat(presu().fijos.find((f) => f.id === x.fijo)?.cat || "casa")}</span>`;
  return `<button class="fila" ${attr}>${ic}<span class="txt"><b>${esc(x.nombre)}</b><small class="${cc}">${cc ? ct : fDia(x.fecha)}</small></span><span class="der"><b>−${eur(x.importe)}</b><small class="${x.queda < 0 ? "neg" : ""}">quedan ${eur(x.queda)}</small></span></button>`;
}
const filaNav = (href, ico, titulo, sub = "", der = "") => `<a class="fila nav-f" href="${href}">${ico ? `<span class="ico sis">${ico}</span>` : ""}<span class="txt"><b>${titulo}</b>${sub ? `<small>${sub}</small>` : ""}</span><span class="der">${der}</span><span class="chev">${IC2.chev}</span></a>`;
const filaKV = (k, v, cls = "") => `<div class="fila kv"><span class="txt"><b>${k}</b></span><span class="der"><b class="${cls}">${v}</b></span></div>`;
const vacio = (titulo, texto) => `<div class="vacio"><b>${titulo}</b><p>${texto}</p></div>`;

/* ============================== Hoy ============================== */
function avisos() {
  const out = [];
  pagos().filter((p) => !p.hecho && p.fecha < hoyISO()).forEach((p) => out.push({ t: `Pago vencido · ${p.concepto}`, s: `${eur(p.importe)} · era el ${fCorta(p.fecha)}`, a: `data-pagar="${p.id}"` }));
  L.bancos.forEach((b) => { const dias = Math.ceil((new Date(b.valido_hasta) - Date.now()) / 86400000); if (dias < 15) out.push({ t: `Renueva el permiso de ${b.banco}`, s: dias > 0 ? `Caduca en ${dias} días` : "Ha caducado", h: "#mas/bancos" }); });
  if (L.pendiente) out.push({ t: "Conexión con el banco a medias", s: "Toca para terminarla", h: "#mas/bancos" });
  return out;
}
function vHoy() {
  const m = mesActual(), dr = dineroReal(m), rev = L.gastos.filter((x) => x.revisar).sort((a, b) => b.fecha.localeCompare(a.fecha));
  const valor = dr ? dr.disponible : m.quedan;
  const movs = [...L.gastos].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado - a.creado).slice(0, 5);
  const av = avisos();
  const [, fin] = limitesCiclo(m.ym);
  return `<div class="vista">
    ${navGrande("Hoy", `<button class="nav-btn" data-accion="nuevo-gasto" aria-label="Apuntar un gasto">${IC2.mas_}</button>`)}
    <section class="hero" data-accion="desglose" role="button" tabindex="0" aria-label="Ver cómo se calcula">
      <p class="hero-k">${dr ? "Puedes gastar" : "Te queda este mes"}</p>
      <p class="hero-v ${valor < 0 ? "neg" : ""}" data-contar="${valor.toFixed(2)}">${heroCifra(valor)}</p>
      <p class="hero-s">hasta el ${fin.getDate()} ${MES_C[fin.getMonth()]}${dr ? ` · ${eur(dr.alDia)} al día` : ""}</p>
    </section>
    ${dr ? `<div class="par"><div><span>Tienes</span><b>${eur(dr.saldo)}</b></div><div><span>Falta por pagar</span><b>${eur(dr.totalFalta)}</b></div></div>
      <p class="sello-act">${actualizando ? '<i class="spin"></i>Actualizando…' : `Actualizado ${hace(L.horaSync)} · desliza hacia abajo para actualizar`}</p>`
      : grupo(filaNav("#mas/bancos", IC2.banco, "Conecta tus bancos", "Para ver lo que puedes gastar de verdad"))}
    ${av.length ? seccion("Avisos", "", grupo(av.map((x) => x.a ? `<button class="fila" ${x.a}><span class="ico sis neg">${IC2.aviso}</span><span class="txt"><b>${esc(x.t)}</b><small>${esc(x.s)}</small></span></button>` : filaNav(x.h, IC2.aviso, esc(x.t), esc(x.s))).join(""))) : ""}
    ${seccion("Últimos movimientos", `<a href="#movimientos">Ver todos</a>`, movs.length ? grupo(movs.map(filaMov).join("")) : vacio("Sin movimientos", "Cuando conectes tus bancos o apuntes un gasto, aparecerán aquí"))}
    ${dr ? seccion("Lo que falta por pagar", `<a href="#plan">Plan</a>`, dr.falta.length ? grupo(dr.falta.map(filaFalta).join("")) : vacio("Nada pendiente", "Este mes ya está todo pagado")) : ""}
    ${rev.length ? seccion(`Por revisar <span class="cuenta">${rev.length}</span>`, `<a href="#movimientos" data-accion="filtro-revisar">Revisar</a>`, grupo(rev.slice(0, 3).map(filaMov).join(""))) : ""}
  </div>`;
}

/* ============================== Movimientos ============================== */
let movCiclo = null, movBusca = "", movF = { tipo: "todo", cat: null, banco: null, revisar: false };
function ciclosDisponibles() {
  const set = new Set(L.gastos.map((g) => cicloDe(g.fecha))); set.add(cicloDe(hoyISO()));
  return [...set].sort();
}
function filtrarMov(ym) {
  const q = normal(movBusca.trim()), num = parseFloat(movBusca.replace(",", "."));
  return L.gastos.filter((g) => {
    if (!q && cicloDe(g.fecha) !== ym) return false; // al buscar, se busca en todos los meses
    if (movF.tipo === "gastos" && g.tipo !== "gasto") return false;
    if (movF.tipo === "ingresos" && g.tipo === "gasto") return false;
    if (movF.cat && g.cat !== movF.cat) return false;
    if (movF.banco && normal(bancoDe(g)) !== movF.banco) return false;
    if (movF.revisar && !g.revisar) return false;
    if (q) { const t = normal(`${g.nota} ${g.original || ""} ${cat(g.cat).nombre}`); if (!t.includes(q) && !(num && Math.abs(g.importe - num) < 0.01)) return false; }
    return true;
  }).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado - a.creado);
}
function grafico(ym) {
  const g = L.gastos.filter((x) => x.tipo === "gasto" && cicloDe(x.fecha) === ym);
  const prev = ciclosDisponibles().filter((c) => c < ym).pop();
  const gp = prev ? L.gastos.filter((x) => x.tipo === "gasto" && cicloDe(x.fecha) === prev) : [];
  const suma = (xs) => xs.reduce((s, x) => s + x.importe, 0), total = suma(g);
  if (!total) return "";
  const por = {}; g.forEach((x) => (por[x.cat] = (por[x.cat] || 0) + x.importe));
  const porP = {}; gp.forEach((x) => (porP[x.cat] = (porP[x.cat] || 0) + x.importe));
  const orden = Object.entries(por).sort((a, b) => b[1] - a[1]);
  const tonos = [1, 0.72, 0.52, 0.38, 0.26, 0.18];
  return `<div class="graf">
    <div class="graf-cab"><div><span>Gastado</span><b>${eur(total)}</b></div>${prev ? `<div class="r"><span>Mes anterior</span><b>${eur(suma(gp))}</b></div>` : ""}</div>
    <div class="graf-barra">${orden.map(([c, v], i) => `<i style="flex:${v};opacity:${tonos[Math.min(i, 5)]}"></i>`).join("")}</div>
    <div class="graf-leyenda">${orden.map(([c, v], i) => { const d = porP[c] != null ? v - porP[c] : null;
      return `<button class="graf-fila ${movF.cat === c ? "on" : ""}" data-accion="filtro-cat" data-id="${c}"><i style="opacity:${tonos[Math.min(i, 5)]}"></i><span>${esc(cat(c).nombre)}</span><b>${eur(v)}</b><small class="${d > 0.5 ? "neg" : d < -0.5 ? "pos" : ""}">${d == null ? "nuevo" : Math.abs(d) < 0.5 ? "igual" : `${d > 0 ? "+" : "−"}${eur0(Math.abs(d))}`}</small></button>`; }).join("")}</div></div>`;
}
function listaMov(ym) {
  const xs = filtrarMov(ym);
  if (!xs.length) return vacio(movBusca ? "Sin resultados" : "Nada este mes", movBusca ? `No hay movimientos con «${esc(movBusca)}»` : "Aquí saldrán los movimientos de tus bancos y lo que apuntes a mano");
  const dias = {}; xs.forEach((x) => (dias[x.fecha] ||= []).push(x));
  return Object.entries(dias).map(([d, ys]) => { const neto = ys.reduce((s, y) => s + (y.tipo === "gasto" ? -y.importe : y.tipo === "ingreso" ? y.importe : 0), 0);
    return `<section class="dia"><div class="dia-h"><span>${tituloDia(d)}</span><span class="num">${neto ? (neto < 0 ? "−" : "+") + eur(Math.abs(neto)) : ""}</span></div>${grupo(ys.map(filaMov).join(""))}</section>`; }).join("");
}
function vMovimientos() {
  const ciclos = ciclosDisponibles(); if (!movCiclo || !ciclos.includes(movCiclo)) movCiclo = ciclos[ciclos.length - 1];
  const i = ciclos.indexOf(movCiclo), [ini] = limitesCiclo(movCiclo);
  const nRev = L.gastos.filter((g) => g.revisar).length;
  const fil = [movF.tipo !== "todo" ? [movF.tipo === "gastos" ? "Solo gastos" : "Solo ingresos", "tipo"] : null, movF.cat ? [cat(movF.cat).nombre, "cat"] : null, movF.banco ? [movF.banco === "revolut" ? "Revolut" : movF.banco, "banco"] : null, movF.revisar ? ["Por revisar", "revisar"] : null].filter(Boolean);
  return `<div class="vista">
    ${navGrande("Movimientos", `<button class="nav-btn ${fil.length ? "on" : ""}" data-accion="filtros" aria-label="Filtros">${IC2.filtro}</button><button class="nav-btn" data-accion="nuevo-gasto" aria-label="Apuntar un gasto">${IC2.mas_}</button>`)}
    <label class="buscar">${IC2.lupa}<input id="buscar" type="search" placeholder="Buscar en todos los meses" value="${esc(movBusca)}" autocomplete="off" enterkeyhint="search"></label>
    ${fil.length ? `<div class="tokens">${fil.map(([t, k]) => `<button class="token" data-accion="quitar-filtro" data-id="${k}">${esc(t)}<span aria-hidden="true">×</span></button>`).join("")}</div>` : ""}
    ${nRev && !movF.revisar ? `<button class="aviso-rev" data-accion="filtro-revisar"><b>${nRev}</b> ${nRev === 1 ? "movimiento por revisar" : "movimientos por revisar"}<span class="chev">${IC2.chev}</span></button>` : ""}
    <div id="mov-cuerpo">
      ${movBusca ? "" : `<div class="mes-sel"><button data-accion="mes-ant" ${i <= 0 ? "disabled" : ""} aria-label="Mes anterior">${IC2.chevI}</button><div><b>${MESES[(ini.getMonth() + 1) % 12].replace(/^./, (c) => c.toUpperCase())}</b><small>${rangoCiclo(movCiclo)}</small></div><button data-accion="mes-sig" ${i >= ciclos.length - 1 ? "disabled" : ""} aria-label="Mes siguiente">${IC2.chev}</button></div>
      ${i <= 0 && L.bancos.length && !L.historial ? `<button class="aviso-rev" data-accion="historial">Traer los 3 meses anteriores de tus bancos<span class="chev">${IC2.chev}</span></button>` : ""}
      ${grafico(movCiclo)}`}
      <div id="lista-mov">${listaMov(movCiclo)}</div>
    </div>
  </div>`;
}
function hojaFiltros() {
  const cats = BASE.categorias.filter((c) => L.gastos.some((g) => g.cat === c.id));
  const bancos = [...new Set(L.bancos.map((b) => normal(b.banco)))];
  abrirHoja(`<div class="hoja-cab"><b>Filtros</b><button class="txt-btn" data-accion="cerrar-hoja">Listo</button></div>
    <div class="seg ancho" role="tablist">${[["todo", "Todo"], ["gastos", "Gastos"], ["ingresos", "Ingresos"]].map(([k, n]) => `<button data-f-tipo="${k}" class="${movF.tipo === k ? "on" : ""}">${n}</button>`).join("")}</div>
    <p class="hoja-sec">Categoría</p><div class="chips">${[["", "Todas"], ...cats.map((c) => [c.id, c.nombre])].map(([k, n]) => `<button data-f-cat="${k}" class="${(movF.cat || "") === k ? "on" : ""}">${esc(n)}</button>`).join("")}</div>
    ${bancos.length > 1 ? `<p class="hoja-sec">Banco</p><div class="chips">${[["", "Todos"], ...bancos.map((b) => [b, b === "revolut" ? "Revolut" : b])].map(([k, n]) => `<button data-f-banco="${k}" class="${(movF.banco || "") === k ? "on" : ""}">${esc(n)}</button>`).join("")}</div>` : ""}
    ${grupo(`<label class="fila kv"><span class="txt"><b>Solo por revisar</b></span><input type="checkbox" class="switch" id="f-rev" ${movF.revisar ? "checked" : ""}></label>`, "en-hoja")}
    <button class="btn sec" data-accion="limpiar-filtros">Quitar filtros</button>`, (h) => {
    h.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.fTipo != null) movF.tipo = b.dataset.fTipo;
      else if (b.dataset.fCat != null) movF.cat = b.dataset.fCat || null;
      else if (b.dataset.fBanco != null) movF.banco = b.dataset.fBanco || null;
      else return;
      b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); render();
    });
    $("#f-rev", h).onchange = (e) => { movF.revisar = e.target.checked; render(); };
  });
}

/* ============================== Plan ============================== */
function vPlan(seg = "pagos") {
  const r = resumen(), pct = r.total ? Math.round((r.pagado / r.total) * 100) : 0;
  const segs = [["pagos", "Pagos"], ["deudas", "Deudas"], ["juicios", "Juicios"], ["simular", "Simular"]];
  let cuerpo = "";
  if (seg === "simular") cuerpo = vSimular();
  else if (seg === "pagos") {
    const ps = pagos(), pend = ps.filter((p) => !p.hecho), hechos = ps.filter((p) => p.hecho).reverse();
    const meses = {}; pend.forEach((p) => (meses[mesDe(p.fecha)] ||= []).push(p));
    const fin = Object.keys(meses).pop();
    cuerpo = `${Object.entries(meses).map(([ym, xs]) => `<section class="dia"><div class="dia-h"><span>${nombreMes(ym).replace(/^./, (c) => c.toUpperCase())}</span><span class="num">${eur(xs.reduce((s, p) => s + p.importe, 0))}</span></div>${grupo(xs.map((p) => filaPago(p)).join(""))}</section>`).join("") || vacio("Todo pagado", "No queda ningún pago en el plan")}
      ${fin ? `<p class="pie">El plan termina en ${nombreMes(fin)}</p>` : ""}
      ${hechos.length ? `<details class="plegable"><summary>Pagados · ${hechos.length}</summary>${grupo(hechos.map((p) => filaPago(p)).join(""))}</details>` : ""}`;
  } else if (seg === "deudas") {
    const tipos = [["juicio", "En el juzgado"], ["curso", "En curso"], ["vencida", "Vencidas"], ["pequena", "Pequeñas"], ["servicio", "Servicios"], ["dudosa", "Por confirmar"]];
    const ds = deudas();
    cuerpo = tipos.map(([t, n]) => { const xs = ds.filter((d) => d.tipo === t && !L.saldadas[d.id]); return xs.length ? `<section class="dia"><div class="dia-h"><span>${n}</span><span class="num">${xs.length}</span></div>${grupo(xs.map(filaDeuda).join(""))}</section>` : ""; }).join("")
      + (() => { const xs = [...ds.filter((d) => L.saldadas[d.id]).map((d) => ({ id: d.id, nombre: d.nombre, detalle: `Saldada el ${fCorta(L.saldadas[d.id])}` })), ...BASE.cerradas];
        return xs.length ? `<section class="dia"><div class="dia-h"><span>Cerradas</span><span class="num">${xs.length}</span></div>${grupo(xs.map((c) => `<div class="fila">${logo(c.id, c.nombre, true)}<span class="txt"><b>${esc(c.nombre)}</b><small>${esc(c.detalle)}</small></span></div>`).join(""))}</section>` : ""; })()
      + `<button class="btn sec" data-accion="nueva-deuda">Añadir una deuda</button>`;
  } else {
    cuerpo = BASE.juicios.map((j) => `<section class="dia"><div class="dia-h"><span>${esc(j.numero)} · ${esc(j.juzgado)}</span><span>${esc(j.estado)}</span></div>
      ${grupo(`<a class="fila" href="#plan/deuda/${j.deuda}">${logo(j.deuda, j.nombre)}<span class="txt"><b>${esc(j.nombre)}</b><small>Reclaman <s class="tachado">${eur0(j.reclaman)}</s> · reconoces ${j.reconocido != null ? eur0(j.reconocido) : "—"}</small></span><span class="chev">${IC2.chev}</span></a>
        <div class="fila bloque"><span class="txt"><small>Ahora</small><p>${esc(j.siguiente)}</p></span></div>
        <div class="fila bloque"><ol class="hitos">${j.hitos.map(([f, t]) => `<li><span>${fCorta(f)}</span>${esc(t)}</li>`).join("")}</ol></div>`)}</section>`).join("")
      + `<a class="btn sec" href="https://seujudicial.justicia.gencat.cat/SJC/AppJava" target="_blank" rel="noopener">Abrir Mi carpeta judicial</a>`;
  }
  return `<div class="vista">
    ${navGrande("Plan")}
    ${seg === "simular" ? "" : `<section class="hero chico"><p class="hero-k">Te queda por pagar</p><p class="hero-v">${heroCifra(r.pendiente)}</p>
      <div class="prog" role="img" aria-label="${pct} % pagado"><i style="width:${pct}%"></i></div>
      <p class="hero-s">${pct} % pagado · reclaman <s class="tachado">${eur0(r.reclaman)}</s></p></section>`}
    <div class="seg ancho" role="tablist">${segs.map(([k, n]) => `<a role="tab" href="#plan/${k}" class="${seg === k ? "on" : ""}" aria-selected="${seg === k}">${n}</a>`).join("")}</div>
    ${cuerpo}
  </div>`;
}
const TIPO_TXT = { juicio: "En el juzgado", curso: "En curso", pequena: "Pequeña", vencida: "Vencida", servicio: "Servicio", dudosa: "Por confirmar" };
function filaDeuda(d) {
  const ps = pagosDe(d.id), plan = ps.reduce((s, p) => s + p.importe, 0) || d.plan || 0, prox = ps.find((p) => !p.hecho), recl = d.reclaman || 0;
  return `<a class="fila" href="#plan/deuda/${d.id}">${logo(d.id, d.nombre)}<span class="txt"><b>${esc(d.nombre)}</b><small>${prox ? `Próximo pago ${fCorta(prox.fecha)}` : d.plan == null ? "Sin fecha aún" : esc(TIPO_TXT[d.tipo] || "")}</small></span><span class="der"><b>${d.plan != null ? eur0(plan) : "—"}</b>${recl > (d.plan ?? recl) ? `<small><s class="tachado">${eur0(recl)}</s></small>` : ""}</span><span class="chev">${IC2.chev}</span></a>`;
}
function vDeuda(id) {
  const d = deuda(id); if (!d) return vPlan("deudas");
  const ps = pagosDe(id), hechos = ps.filter((p) => p.hecho).reduce((s, p) => s + p.importe, 0), plan = ps.reduce((s, p) => s + p.importe, 0);
  const j = BASE.juicios.find((x) => x.deuda === id);
  return `<div class="vista">
    ${navAtras("#plan/deudas", "Plan")}
    <div class="det-cab">${logo(id, d.nombre, !!L.saldadas[id], "grande")}<h1>${esc(d.nombre)}</h1><p>${esc(d.origen)}</p></div>
    ${grupo(filaKV("Te prestaron", d.capital != null ? eur(d.capital) : "Por confirmar") + filaKV("Reclaman", `<s class="tachado">${eur(d.reclaman || 0)}</s>`) + filaKV("Vas a pagar", d.plan != null ? eur(plan || d.plan) : "—", "acento") + (plan ? `<div class="fila bloque"><span class="txt"><small>Pagado ${eur(hechos)} de ${eur(plan)}</small><div class="prog"><i style="width:${(hechos / plan) * 100}%"></i></div></span></div>` : ""))}
    ${j ? seccion("Juicio", "", grupo(`<a class="fila" href="#plan/juicios"><span class="ico sis">${IC2.balanza}</span><span class="txt"><b>${esc(j.numero)} · ${esc(j.juzgado)}</b><small>${esc(j.siguiente)}</small></span><span class="chev">${IC2.chev}</span></a>`)) : ""}
    ${ps.length ? seccion("Pagos del plan", "", grupo(ps.map((p) => filaPago(p)).join(""))) : ""}
    ${seccion("Situación", "", grupo(`<div class="fila bloque"><p>${esc(d.situacion || "—")}</p></div>`))}
    ${seccion("Qué hacer", "", grupo(`<div class="fila bloque"><p>${esc(d.queHacer || "—")}</p></div>${d.riesgo ? `<div class="fila bloque"><span class="txt"><small>Riesgo</small><p>${esc(d.riesgo)}</p></span></div>` : ""}${d.contacto ? `<div class="fila bloque"><span class="txt"><small>Contacto</small><p>${esc(d.contacto)}</p></span></div>` : ""}`))}
    ${grupo(`<button class="fila accion" data-accion="pago-extra" data-id="${id}">Apuntar un pago</button><button class="fila accion" data-accion="editar-deuda" data-id="${id}">Editar cifras y notas</button>${L.saldadas[id] ? `<button class="fila accion neg" data-accion="reabrir" data-id="${id}">Quitar «saldada»</button>` : `<button class="fila accion" data-accion="saldar" data-id="${id}">Marcar como saldada</button>`}`, "acciones")}
  </div>`;
}

/* ============================== Simulador ============================== */
// Plan › Simular: cambias lo que aportas, tus ingresos y gastos, extras y lo que pagas a cada deuda, y ves al momento cuándo terminas.
// Los datos de cada deuda vienen cifrados (BASE); aquí no hay nombres de acreedores.
const ymMas = (ym, n) => { const [y, m] = ym.split("-").map(Number); return iso(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const simIni = () => ymMas(cicloDe(hoyISO()), 1); // el mes de cobro siguiente al actual
const r2 = (n) => Math.round(n * 100) / 100;
const FORMAS = [["unico", "Pago único"], ["plazos", "A plazos"], ["cuota", "Cuota fija"], ["fecha", "Fecha fija"]];
const MODOS = [["justo", "Lo justo"], ["negociado", "Negociado"], ["reclaman", "Lo que piden"]];
const RANGO_TIPO = { curso: 0, servicio: 1, juicio: 2, pequena: 3, dudosa: 4, vencida: 5 };
let simAbierta = null;
function simCfg() {
  const p = presu(), s = L.sim || {};
  return {
    aport: s.aport ?? p.cuotaDeudas ?? 300, nomina: s.nomina ?? p.nomina, otros: s.otros ?? 0,
    fijos: s.fijos ?? p.fijos.reduce((t, f) => t + f.importe, 0), diario: s.diario ?? Object.values(p.limites).reduce((t, v) => t + v, 0),
    paga: s.paga ?? 0, pagaPct: s.pagaPct ?? 50, extras: s.extras || [], deudas: s.deudas || {}, orden: s.orden || [],
  };
}
const simGuardar = async (cambios) => { L.sim = { ...(L.sim || {}), ...cambios }; await guardar(); };
const justoDe = (d) => d.plan ?? d.capital ?? d.reclaman ?? 0;
// Lo que queda de cada deuda desde el primer mes del simulador, con su forma de pago por defecto
function simDeudas(cfg) {
  const ini = simIni(), ps = pagos();
  const xs = deudas().filter((d) => !L.saldadas[d.id]).map((d) => {
    const o = cfg.deudas[d.id] || {};
    const modo = o.modo || (d.plan != null || d.capital != null ? "justo" : "reclaman");
    const obj = modo === "negociado" && o.negociado != null ? o.negociado : modo === "reclaman" ? (d.reclaman ?? justoDe(d)) : justoDe(d);
    const suyos = ps.filter((p) => p.deuda === d.id);
    const hecho = suyos.filter((p) => p.hecho || p.fecha < ini).reduce((t, p) => t + p.importe, 0);
    const futuros = BASE.pagos.filter((p) => p.deuda === d.id && p.fecha >= ini);
    const iguales = futuros.length >= 3 && futuros.every((p) => p.importe === futuros[0].importe);
    const rest = Math.max(0, r2(obj - hecho));
    const unaFecha = d.tipo === "servicio" && futuros.length === 1 && Math.abs(futuros[0].importe - rest) < 0.01;
    const forma = o.forma || (d.tipo === "curso" || unaFecha ? "fecha" : iguales ? "cuota" : rest <= 250 ? "unico" : "plazos");
    const dia = futuros.length && forma !== "unico" && forma !== "plazos" ? +futuros[0].fecha.slice(8) : 5;
    return { d, o, modo, obj, hecho, rest, forma, dia, cuota: o.cuota ?? (iguales ? futuros[0].importe : Math.min(100, rest)), ym: o.ym || (futuros[0] ? mesDe(futuros[0].fecha) : ini), desde: o.desde || ini, fuera: !!o.fuera };
  });
  const pos = (x) => { const i = cfg.orden.indexOf(x.d.id); return i < 0 ? 1e6 + (RANGO_TIPO[x.d.tipo] ?? 9) * 1e5 + x.rest : i; };
  return xs.sort((a, b) => pos(a) - pos(b));
}
function simular(cfg, aport = cfg.aport) {
  const ini = simIni(), todas = simDeudas(cfg), items = todas.filter((x) => !x.fuera && x.rest > 0.005).map((x) => ({ ...x, q: x.rest }));
  const meses = []; let ym = ini, carry = 0, pagado = 0;
  for (let i = 0; i < 120 && items.some((x) => x.q > 0.005); i++, ym = ymMas(ym, 1)) {
    const mm = +ym.slice(5);
    const extra = r2(cfg.extras.filter((e) => e.ym === ym).reduce((t, e) => t + e.importe, 0) + (mm === 6 || mm === 12 ? (cfg.paga * cfg.pagaPct) / 100 : 0));
    let disp = r2(aport + extra + carry); carry = 0;
    const ps = [];
    const pagar = (x, imp, nota) => { imp = r2(imp); if (imp <= 0) return; x.q = r2(x.q - imp); ps.push({ x, imp, nota, fin: x.q <= 0.005 }); disp = r2(disp - imp); pagado = r2(pagado + imp); };
    for (const x of items) if (x.q > 0.005 && x.forma === "fecha" && x.ym <= ym) pagar(x, x.q, "Fecha fija");
    for (const x of items) if (x.q > 0.005 && x.forma === "cuota" && x.desde <= ym) pagar(x, Math.min(x.cuota, x.q), "Cuota");
    for (const x of items) {
      if (x.q <= 0.005 || x.forma === "fecha" || x.forma === "cuota" || disp <= 0.005) continue;
      if (x.forma === "unico") { if (disp + 0.005 >= x.q) pagar(x, x.q, "Pago único"); else break; } // se guarda para juntarlo
      else pagar(x, Math.min(disp, x.q), x.q - Math.min(disp, x.q) <= 0.005 ? "Último pago" : "Plazo");
    }
    const quedan = items.some((x) => x.q > 0.005), falta = disp < -0.005 ? -disp : 0;
    if (disp > 0.005 && quedan) carry = disp;
    meses.push({ ym, ps, extra, guardado: carry, falta, sobra: !quedan && disp > 0.005 ? disp : 0 });
  }
  const ok = !items.some((x) => x.q > 0.005);
  const conPagos = meses.filter((m) => m.ps.length);
  return { meses, ok, fin: ok && conPagos.length ? conPagos[conPagos.length - 1].ym : null, pagado, todas, items };
}
const sobraMes = (cfg) => r2(cfg.nomina + cfg.otros - cfg.fijos - cfg.diario);
const finTxt = (s) => (s.fin ? nombreMes(s.fin) : "No terminas");
function simHero(cfg, s) {
  const recl = s.todas.filter((x) => !x.fuera).reduce((t, x) => t + (x.d.reclaman ?? x.obj), 0);
  const total = s.todas.filter((x) => !x.fuera).reduce((t, x) => t + x.rest, 0);
  const libre = r2(sobraMes(cfg) - cfg.aport), meses = s.fin ? s.meses.findIndex((m) => m.ym === s.fin) + 1 : 0;
  return `<section class="hero chico"><p class="hero-k">${s.fin ? "Terminas en" : "Con esta aportación"}</p><p class="hero-v sim-fin">${esc(finTxt(s)).replace(/^./, (c) => c.toUpperCase())}</p>
    <p class="hero-s">${s.fin ? `${meses} ${meses === 1 ? "mes" : "meses"} · ` : ""}pagas ${eur0(total)} · reclaman <s class="tachado">${eur0(recl)}</s></p></section>
    ${grupo(filaKV("Para deudas cada mes", eur0(cfg.aport)) + filaKV("Para ti y tus proyectos", `${eur0(libre)} al mes`, libre < 0 ? "neg" : "acento"))}`;
}
function simComparar(cfg) {
  const sobra = sobraMes(cfg);
  const vs = [...new Set([150, 200, 250, 300, 350, 400, 500, 600].concat(cfg.aport))].sort((a, b) => a - b);
  return `<div class="sim-comp">${vs.map((v) => { const s = simular(cfg, v); return `<button data-accion="sim-aport" data-id="${v}" class="${v === cfg.aport ? "on" : ""}"><b class="num">${eur0(v)}</b><span>${s.fin ? `${MES_C[+s.fin.slice(5) - 1]} ${s.fin.slice(2, 4)}` : "—"}</span>${v > sobra ? `<i>no te llega</i>` : ""}</button>`; }).join("")}</div>
    <p class="pie">Cuándo terminas según lo que apartes al mes. Toca una cifra para probarla. Con tus cifras te sobran ${eur0(sobra)} al mes</p>`;
}
function simMeses(s) {
  if (!s.meses.length) return vacio("Nada que pagar", "Con estas cifras no queda ninguna deuda");
  return s.meses.map((m) => {
    const tot = m.ps.reduce((t, p) => t + p.imp, 0);
    const filas = m.ps.map((p) => `<div class="fila">${logo(p.x.d.id, p.x.d.nombre)}<span class="txt"><b>${esc(p.x.d.nombre)}</b><small>${esc(p.nota)}${p.fin && p.nota !== "Pago único" ? " · queda saldada" : ""}</small></span><span class="der"><b class="num">${eur(p.imp)}</b></span></div>`).join("")
      + (m.guardado > 0.005 ? `<div class="fila kv"><span class="txt"><b class="apag">Se guarda para el mes siguiente</b></span><span class="der"><b class="num apag">${eur(m.guardado)}</b></span></div>` : "")
      + (m.falta > 0.005 ? `<div class="fila kv"><span class="txt"><b class="neg">Este mes no llega: faltan</b></span><span class="der"><b class="num neg">${eur(m.falta)}</b></span></div>` : "")
      + (m.sobra > 0.005 ? `<div class="fila kv"><span class="txt"><b class="acento">Te sobra este mes</b></span><span class="der"><b class="num acento">${eur(m.sobra)}</b></span></div>` : "");
    return `<section class="dia"><div class="dia-h"><span>${nombreMes(m.ym).replace(/^./, (c) => c.toUpperCase())}${m.extra ? ` · extra ${eur0(m.extra)}` : ""}</span><span class="num">${eur(tot)}</span></div>${grupo(filas || `<div class="fila kv"><span class="txt"><b class="apag">Sin pagos este mes</b></span></div>`)}</section>`;
  }).join("");
}
const simResultados = (cfg, s) => `${seccion("Si cambias lo que apartas", "", simComparar(cfg))}${seccion("Mes a mes", "", simMeses(s))}`;
function vSimular() {
  const cfg = simCfg(), s = simular(cfg), sobra = sobraMes(cfg);
  const campo = (k, label, v) => `<label class="fila kv campo-f"><span class="txt"><b>${label}</b></span><input class="num" data-sim="${k}" inputmode="decimal" value="${String(v).replace(".", ",")}"></label>`;
  const max = Math.max(600, Math.ceil(Math.max(sobra, cfg.aport) / 50) * 50);
  const filaD = (x, i) => `<button class="fila${x.fuera ? " hecho" : ""}" data-accion="sim-deuda" data-id="${x.d.id}">${logo(x.d.id, x.d.nombre, x.rest <= 0.005)}<span class="txt"><b>${i + 1}. ${esc(x.d.nombre)}</b><small>${x.fuera ? "Fuera del plan" : x.rest <= 0.005 ? "Ya pagada" : `${MODOS.find((m) => m[0] === x.modo)[1]} · ${FORMAS.find((f) => f[0] === x.forma)[1]}${x.forma === "cuota" ? ` de ${eur0(x.cuota)}` : x.forma === "fecha" ? ` · ${nombreMes(x.ym)}` : ""}`}</small></span><span class="der"><b class="num">${eur0(x.rest)}</b>${(x.d.reclaman ?? 0) > x.obj + 0.5 ? `<small><s class="tachado">${eur0(x.d.reclaman)}</s></small>` : ""}</span><span class="chev">${IC2.chev}</span></button>`;
  const ex = cfg.extras.slice().sort((a, b) => a.ym.localeCompare(b.ym));
  return `<div id="sim-hero">${simHero(cfg, s)}</div>
    <div class="sim-slider"><input type="range" id="sim-rango" min="0" max="${max}" step="10" value="${cfg.aport}" style="--pct:${Math.min(100, (cfg.aport / max) * 100)}%" aria-label="Lo que apartas cada mes para deudas"><div class="sim-escala"><span>0 €</span><span>${eur0(max)}</span></div></div>
    ${L.planSim ? `<p class="pie">Usas un plan del simulador desde el ${fCorta(L.planSim.creado)}: ${eur0(L.planSim.aport)} al mes, terminas en ${nombreMes(L.planSim.fin)}</p>` : ""}
    <button class="btn verde" data-accion="sim-usar">Usar este plan</button>
    <div id="sim-res">${simResultados(cfg, s)}</div>
    ${seccion("Tu mes", "", grupo(campo("nomina", "Nómina", cfg.nomina) + campo("otros", "Otros ingresos", cfg.otros) + campo("fijos", "Gastos fijos", cfg.fijos) + campo("diario", "Día a día", cfg.diario) + filaKV("Te sobra cada mes", eur(sobra), sobra < 0 ? "neg" : "acento")))}
    <p class="pie">Fijos: piso, garaje, casa y gimnasio. Día a día: la suma de tus límites de comida, transporte, ocio y demás</p>
    ${seccion("Pagas extra", "", grupo(campo("paga", "Cada paga (jun. y dic.)", cfg.paga) + campo("pagaPct", "% que va a deudas", cfg.pagaPct)))}
    <p class="pie">Si no sabes si tienes pagas extra, déjalo en 0</p>
    ${seccion("Extras puntuales", `<button data-accion="sim-extra">Añadir</button>`, ex.length ? grupo(ex.map((e) => `<button class="fila" data-accion="sim-extra" data-id="${e.id}"><span class="txt"><b>${esc(e.nota || "Extra")}</b><small>${nombreMes(e.ym)}</small></span><span class="der"><b class="num ${e.importe < 0 ? "neg" : ""}">${e.importe < 0 ? "−" : "+"}${eur0(Math.abs(e.importe))}</b></span><span class="chev">${IC2.chev}</span></button>`).join("")) : `<p class="pie">Un dinero que entra un mes concreto (o uno que sale, en negativo) para ver cuánto adelanta</p>`)}
    ${seccion("Cada deuda", "", grupo(s.todas.map(filaD).join("")))}
    <p class="pie">El número es el orden en que se pagan. Toca una deuda para cambiar cuánto pagas, cómo y su orden</p>
    <button class="btn sec" data-accion="sim-reset">Volver a las cifras de partida</button>
    ${L.planSim ? `<button class="btn peligro" data-accion="sim-quitar">Dejar de usar el plan del simulador</button>` : ""}`;
}
function simRefrescar() {
  const cfg = simCfg(), s = simular(cfg);
  const h = $("#sim-hero"), r = $("#sim-res"); if (!h || !r) return;
  h.innerHTML = simHero(cfg, s); r.innerHTML = simResultados(cfg, s);
}
function hojaSimDeuda(id) {
  const cfg = simCfg(), xs = simDeudas(cfg), i = xs.findIndex((x) => x.d.id === id), x = xs[i]; if (!x) return;
  let modo = x.modo, forma = x.forma;
  const n = (v) => (v == null ? "" : String(r2(v)).replace(".", ","));
  abrirHoja(`<div class="hoja-cab"><b>${esc(x.d.nombre)}</b><button data-accion="cerrar-hoja" class="acento">Cerrar</button></div>
    <p class="meta">Recibiste ${x.d.capital != null ? eur(x.d.capital) : "— (no consta)"} · reclaman ${eur(x.d.reclaman ?? 0)}${x.hecho ? ` · ya pagado ${eur(x.hecho)}` : ""}</p>
    <p class="sim-sub">Cuánto pagas</p><div class="seg" id="h-modo">${MODOS.map(([k, t]) => `<button data-m="${k}" class="${modo === k ? "on" : ""}">${t}</button>`).join("")}</div>
    <div id="h-neg"><label class="lbl" for="h-negv">Importe negociado</label><input class="campo num" id="h-negv" inputmode="decimal" value="${n(x.o.negociado ?? justoDe(x.d))}"></div>
    <p class="meta" id="h-modo-txt"></p>
    <p class="sim-sub">Cómo lo pagas</p><div class="seg" id="h-forma">${FORMAS.map(([k, t]) => `<button data-f="${k}" class="${forma === k ? "on" : ""}">${t}</button>`).join("")}</div>
    <div id="h-cuota"><label class="lbl" for="h-cuotav">Cuota al mes</label><input class="campo num" id="h-cuotav" inputmode="decimal" value="${n(x.cuota)}"><label class="lbl" for="h-desde">Desde</label><input class="campo" type="month" id="h-desde" value="${x.desde}"></div>
    <div id="h-fecha"><label class="lbl" for="h-ym">Mes en que se paga entero</label><input class="campo" type="month" id="h-ym" value="${x.ym}"></div>
    <p class="meta" id="h-forma-txt"></p>
    <div class="grupo" style="margin-top:14px"><label class="fila kv"><span class="txt"><b>Incluir en el plan</b></span><input type="checkbox" class="switch" id="h-dentro" ${x.fuera ? "" : "checked"}></label></div>
    <div class="duo"><button class="btn sec" id="h-sube" ${i === 0 ? "disabled" : ""}>Pagar antes</button><button class="btn sec" id="h-baja" ${i === xs.length - 1 ? "disabled" : ""}>Pagar después</button></div>
    <button class="btn verde" id="h-ok">Aplicar</button>`, (h) => {
    const TXT_M = { justo: `Lo que recibiste menos lo pagado: ${eur(justoDe(x.d))}. Es lo que suele mandar pagar un juez si hay usura`, negociado: "Lo que acuerdes con ellos por escrito", reclaman: `Todo lo que piden: ${eur(x.d.reclaman ?? 0)}` };
    const TXT_F = { unico: "Se guarda dinero hasta poder pagarlo de una vez (lo normal en una quita)", plazos: "Se paga con lo que quede cada mes hasta terminar", cuota: "La misma cantidad cada mes, como un acuerdo de plazos", fecha: "Se paga entero en un mes concreto, pase lo que pase" };
    const pinta = () => {
      $("#h-neg", h).hidden = modo !== "negociado"; $("#h-cuota", h).hidden = forma !== "cuota"; $("#h-fecha", h).hidden = forma !== "fecha";
      $("#h-modo-txt", h).textContent = TXT_M[modo]; $("#h-forma-txt", h).textContent = TXT_F[forma];
      h.querySelectorAll("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === modo)); h.querySelectorAll("[data-f]").forEach((b) => b.classList.toggle("on", b.dataset.f === forma));
    };
    const num = (s) => { const v = parseFloat(String(s).replace(/\./g, "").replace(",", ".")); return isNaN(v) ? null : v; };
    const mover = async (paso) => {
      const orden = xs.map((y) => y.d.id), j = i + paso; [orden[i], orden[j]] = [orden[j], orden[i]];
      await simGuardar({ orden }); cerrarHoja(); render(); hojaSimDeuda(id);
    };
    h.addEventListener("click", async (e) => {
      const m = e.target.closest("[data-m]")?.dataset.m, f = e.target.closest("[data-f]")?.dataset.f;
      if (m) { modo = m; pinta(); } if (f) { forma = f; pinta(); }
      if (e.target.id === "h-sube") mover(-1);
      if (e.target.id === "h-baja") mover(1);
      if (e.target.id === "h-ok") {
        const o = { modo, forma, fuera: !$("#h-dentro", h).checked };
        if (modo === "negociado") o.negociado = num($("#h-negv", h).value) ?? justoDe(x.d);
        if (forma === "cuota") { o.cuota = num($("#h-cuotav", h).value) || 50; o.desde = $("#h-desde", h).value || simIni(); }
        if (forma === "fecha") o.ym = $("#h-ym", h).value || simIni();
        await simGuardar({ deudas: { ...cfg.deudas, [id]: o } }); cerrarHoja(); render(); toast("Cambiado en el simulador");
      }
    });
    pinta();
  });
}
function hojaSimExtra(id) {
  const cfg = simCfg(), e0 = cfg.extras.find((e) => e.id === id) || { ym: simIni(), importe: "", nota: "" };
  abrirHoja(`<div class="hoja-cab"><b>${id ? "Extra" : "Nuevo extra"}</b><button data-accion="cerrar-hoja" class="acento">Cerrar</button></div>
    <p class="meta">Pon un importe en negativo si es un dinero que sale (por ejemplo, devolver un anticipo de nómina)</p>
    <label class="lbl" for="x-que">Qué es</label><input class="campo" id="x-que" maxlength="40" placeholder="Paga extra, un proyecto, anticipo…" value="${esc(e0.nota)}">
    <div class="duo"><div><label class="lbl" for="x-mes">Mes</label><input class="campo" type="month" id="x-mes" value="${e0.ym}"></div><div><label class="lbl" for="x-imp">Importe</label><input class="campo num" id="x-imp" inputmode="decimal" placeholder="0" value="${e0.importe === "" ? "" : String(e0.importe).replace(".", ",")}"></div></div>
    <button class="btn verde" id="x-ok">Guardar</button>${id ? `<button class="btn peligro" id="x-borrar">Quitar este extra</button>` : ""}`, (h) => {
    $("#x-ok", h).onclick = async () => {
      const v = parseFloat($("#x-imp", h).value.replace(/\./g, "").replace(",", ".").replace("−", "-")); if (isNaN(v) || !v) return toast("Pon un importe");
      const nuevo = { id: id || uid(), ym: $("#x-mes", h).value || simIni(), importe: v, nota: $("#x-que", h).value.trim() };
      await simGuardar({ extras: [...cfg.extras.filter((e) => e.id !== nuevo.id), nuevo] }); cerrarHoja(); render();
    };
    if (id) $("#x-borrar", h).onclick = async () => { await simGuardar({ extras: cfg.extras.filter((e) => e.id !== id) }); cerrarHoja(); render(); };
  });
}
// «Usar este plan»: el calendario de Pagos, lo que falta por pagar y los avisos pasan a seguir este escenario
async function simUsar() {
  const cfg = simCfg(), s = simular(cfg), desde = simIni();
  if (!s.ok) return toast("Con esta aportación no terminas: sube lo que apartas");
  const falta = s.meses.find((m) => m.falta > 0.005);
  if (falta && !confirm(`En ${nombreMes(falta.ym)} no llega el dinero (faltan ${eur(falta.falta)}). ¿Usar el plan igualmente?`)) return;
  const nuevos = [];
  for (const m of s.meses) for (const p of m.ps) {
    const [y, mm] = m.ym.split("-").map(Number), dia = Math.min(p.x.dia || 5, diasMes(y, mm - 1));
    nuevos.push({ id: "s" + uid(), fecha: `${m.ym}-${String(dia).padStart(2, "0")}`, deuda: p.x.d.id, concepto: p.x.d.nombre, importe: p.imp, nota: p.fin && p.nota !== "Pago único" ? `${p.nota} · último` : p.nota });
  }
  const viejos = (L.planSim ? L.planSim.pagos : []).filter((p) => p.fecha < desde || hechoDe(p));
  L.planSim = { creado: hoyISO(), desde, aport: cfg.aport, fin: s.fin, pagos: [...viejos, ...nuevos] };
  L.ed.presupuesto = { ...(L.ed.presupuesto || {}), cuotaDeudas: cfg.aport };
  await guardar(); location.hash = "#plan/pagos"; toast(`Plan nuevo: terminas en ${nombreMes(s.fin)}`);
}

/* ============================== Más ============================== */
function vMas(sub) {
  if (sub === "presupuesto") return vPresupuesto();
  if (sub === "reglas") return vReglas();
  if (sub === "ajustes") return vAjustes();
  if (sub === "bancos") return vBancos();
  if (sub === "juicios") return vPlan("juicios");
  return `<div class="vista">${navGrande("Más")}
    ${grupo(filaNav("#mas/bancos", IC2.banco, "Bancos", L.bancos.length ? `${L.bancos.map((b) => b.banco).join(" y ")} · ${hace(L.horaSync)}` : "Sin conectar") + filaNav("#mas/presupuesto", IC2.euro, "Presupuesto", "Nómina, gastos fijos y límites"))}
    ${grupo(filaNav("#mas/reglas", IC2.libro, "Reglas y «qué hago si…»", "Cartas, llamadas y ofertas") + filaNav("#plan/juicios", IC2.balanza, "Juicios", `${BASE.juicios.length} procedimientos`))}
    ${grupo(filaNav("#mas/ajustes", IC2.escudo, "Face ID y copia de seguridad", faceGuardado() ? "Face ID activado" : "Face ID desactivado") + `<button class="fila nav-f" data-accion="bloquear"><span class="ico sis">${IC.candado}</span><span class="txt"><b>Bloquear ahora</b></span></button>`)}
    <p class="pie">Solvo · datos del ${fCorta(BASE.actualizado)} · lo que apuntas se guarda cifrado en este iPhone</p></div>`;
}
function vPresupuesto() {
  const p = presu(), libre = p.nomina - p.fijos.reduce((s, f) => s + f.importe, 0) - p.cuotaDeudas - p.colchonMensual;
  const campo = (attr, label, v) => `<label class="fila kv campo-f"><span class="txt"><b>${label}</b></span><input class="num" ${attr} inputmode="decimal" value="${String(v).replace(".", ",")}"></label>`;
  return `<div class="vista">${navAtras("#mas", "Más")}<h1 class="titulo-sub">Presupuesto</h1>
    ${grupo(filaKV("Libre para el día a día", eur(libre), "acento"))}<p class="pie">Nómina menos fijos, deudas y colchón</p>
    ${seccion("Cada mes", "", grupo(campo('data-presu="nomina"', "Nómina", p.nomina) + campo('data-presu="diaCobro"', "Día de cobro", p.diaCobro) + campo('data-presu="cuotaDeudas"', "A deudas", p.cuotaDeudas) + campo('data-presu="colchonMensual"', "Al colchón", p.colchonMensual)))}
    ${seccion("Gastos fijos", "", grupo(p.fijos.map((f) => campo(`data-fijo-ed="${f.id}"`, esc(f.nombre), f.importe)).join("")))}
    ${seccion("Límites por categoría", "", grupo(Object.entries(p.limites).map(([k, v]) => campo(`data-limite="${k}"`, esc(cat(k).nombre), v)).join("")))}
    <button class="btn verde" data-accion="guardar-presu">Guardar</button></div>`;
}
function vReglas() {
  return `<div class="vista">${navAtras("#mas", "Más")}<h1 class="titulo-sub">Reglas</h1>
    ${grupo(BASE.reglas.map((r, i) => `<div class="fila bloque regla-n"><span class="n">${i + 1}</span><p>${esc(r)}</p></div>`).join(""))}
    ${seccion("Qué hago si…", "", grupo(BASE.situaciones.map((s) => `<details class="fila plegable-f"><summary>${esc(s.titulo)}<span class="chev">${IC2.chev}</span></summary><ol>${s.pasos.map((p) => `<li>${esc(p)}</li>`).join("")}</ol></details>`).join("")))}</div>`;
}
function vAjustes() {
  return `<div class="vista">${navAtras("#mas", "Más")}<h1 class="titulo-sub">Seguridad y copia</h1>
    ${seccion("Face ID", "", grupo(faceGuardado() ? `<div class="fila kv"><span class="txt"><b>Face ID</b></span><span class="der"><b class="acento">Activado</b></span></div><button class="fila accion neg" data-accion="quitar-face">Desactivar Face ID</button>` : `<button class="fila accion" data-accion="activar-face">Activar Face ID</button>`))}
    <p class="pie">${faceGuardado() ? "La contraseña sigue sirviendo por si Face ID falla" : "Necesita iOS 18 o posterior"}</p>
    ${seccion("Copia de seguridad", "", grupo(`<button class="fila accion" data-accion="exportar">Exportar copia</button><label class="fila accion">Importar copia<input type="file" accept=".json,application/json" data-accion="importar" hidden></label>`))}
    <p class="pie">Lo que apuntas se guarda cifrado solo en este iPhone. Guarda una copia en iCloud de vez en cuando</p>
    ${grupo(`<button class="fila accion neg" data-accion="borrar">Borrar los datos de este iPhone</button>`)}
    <p class="pie">Solvo · ${DEV ? "modo de prueba" : "datos cifrados"}</p></div>`;
}
function vBancos() {
  const listo = !!(BASE.banco && BASE.banco.url), disp = bancosDisp();
  const cuentas = L.bancos.flatMap((b) => b.cuentas.map((c) => ({ b, c })));
  const total = cuentas.reduce((s, { c }) => s + (L.saldos[c.uid] ? L.saldos[c.uid].saldo : 0), 0);
  return `<div class="vista">${navAtras("#mas", "Más")}<h1 class="titulo-sub">Bancos</h1>
    ${!listo ? grupo(`<div class="fila bloque"><p>Falta terminar la conexión con los bancos</p></div>`) : ""}
    ${cuentas.length ? `<section class="hero chico"><p class="hero-k">En tus cuentas</p><p class="hero-v">${heroCifra(total)}</p><p class="hero-s">${actualizando ? "Actualizando…" : `Actualizado ${hace(L.horaSync)}`}</p></section>
      ${grupo(cuentas.map(({ b, c }) => { const dias = Math.ceil((new Date(b.valido_hasta) - Date.now()) / 86400000);
        return `<div class="fila">${logo(normal(b.banco), b.banco)}<span class="txt"><b>${esc(b.banco)}</b><small class="${dias < 15 ? "neg" : ""}">${esc(ibanCorto(c.iban))} · ${dias > 0 ? `permiso ${dias} días` : "permiso caducado"}</small></span><span class="der"><b>${L.saldos[c.uid] ? eur(L.saldos[c.uid].saldo) : "—"}</b></span></div>`; }).join(""))}` : ""}
    ${listo ? grupo(`${cuentas.length ? `<button class="fila accion" data-accion="actualizar-bancos">${actualizando ? "Actualizando…" : "Actualizar ahora"}</button>` : ""}${Object.entries(disp).map(([k, n]) => `<button class="fila accion" data-accion="conectar-banco" data-id="${k}">${L.bancos.some((b) => normal(b.banco) === normal(n)) ? `Renovar el permiso de ${esc(n)}` : `Conectar ${esc(n)}`}</button>`).join("")}${cuentas.length ? `<button class="fila accion" data-accion="historial">${L.historial ? `Volver a traer los últimos 3 meses` : "Traer los últimos 3 meses"}</button>` : ""}${L.pendiente ? `<button class="fila accion" data-accion="recoger-banco">Terminar la conexión pendiente</button>` : ""}`) : ""}
    <p class="pie">Solo lectura: Solvo ve saldos y movimientos, nunca puede pagar. Los movimientos se apuntan solos y lo dudoso queda por revisar. El permiso dura 180 días</p>
    ${L.bancos.length ? grupo(`<button class="fila accion" data-accion="diagnostico">Enviar diagnóstico a Claude</button><button class="fila accion neg" data-accion="quitar-bancos">Desconectar los bancos</button>`) : ""}</div>`;
}

/* ============================== hojas nuevas ============================== */
function hojaDesglose() {
  const m = mesActual(), p = m.p, dr = dineroReal(m);
  const variables = m.gastado - m.fijosApuntados, colchonLinea = m.colchon + Math.max(0, p.colchonMensual - m.colchon);
  const ingresosOk = m.g.filter((x) => x.tipo === "ingreso" && !x.revisar);
  const cuotas = pagos().filter((x) => cicloDe(x.fecha) === m.ym);
  const porCat = {}; m.g.filter((x) => x.tipo === "gasto" && !x.fijo).forEach((x) => { porCat[x.cat] = (porCat[x.cat] || 0) + x.importe; });
  const linea = (t, v, filas) => `<div class="fila kv"><span class="txt"><b>${t}</b></span><span class="der"><b>${v}</b></span></div>${filas.map(([a, b]) => `<div class="fila kv sub"><span class="txt"><small>${a}</small></span><span class="der"><small>${b}</small></span></div>`).join("")}`;
  abrirHoja(`<div class="hoja-cab"><b>Así sale la cifra</b><button class="txt-btn" data-accion="cerrar-hoja">Listo</button></div>
    ${dr ? `<p class="hoja-sec">Con el dinero de tus cuentas</p>${grupo(
      linea("Tienes", eur(dr.saldo), [...L.bancos.flatMap((b) => b.cuentas.map((c) => [esc(b.banco), L.saldos[c.uid] ? eur(L.saldos[c.uid].saldo) : "—"]))])
      + linea("Falta por pagar", `−${eur(dr.totalFalta)}`, dr.falta.map((x) => [`${esc(x.nombre)} · ${fCorta(x.fecha)}`, eur(x.importe)]))
      + `<div class="fila kv total"><span class="txt"><b>Puedes gastar</b></span><span class="der"><b class="${dr.disponible < 0 ? "neg" : "acento"}">${eur(dr.disponible)}</b></span></div>`, "en-hoja")}
      <p class="pie">${eur(dr.alDia)} al día durante ${dr.dias} días · actualizado ${hace(L.horaSync)}</p>` : ""}
    <p class="hoja-sec">Presupuesto del mes · ${rangoCiclo(m.ym)}</p>${grupo(
      linea("Entra", `+${eur(m.base)}`, ingresosOk.length ? ingresosOk.map((x) => [`${esc(x.nota || "Ingreso")} · ${fCorta(x.fecha)}`, eur(x.importe)]) : [["Nómina prevista", eur(p.nomina)]])
      + linea("Gastos fijos", `−${eur(m.fijos)}`, p.fijos.map((f) => [`${esc(f.nombre)}${m.g.some((x) => x.fijo === f.id) ? " · pagado" : ""}`, eur(f.importe)]))
      + linea("Cuotas de deudas", `−${eur(m.deudasMes)}`, cuotas.map((x) => [`${esc(x.concepto)}${x.hecho ? " · pagado" : ""}`, eur(x.importe)]))
      + (colchonLinea ? linea("Colchón", `−${eur(colchonLinea)}`, []) : "")
      + linea("Día a día", `−${eur(variables)}`, Object.entries(porCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => [esc(cat(c).nombre), eur(v)]))
      + `<div class="fila kv total"><span class="txt"><b>Resultado</b></span><span class="der"><b class="${m.quedan < 0 ? "neg" : "acento"}">${eur(m.quedan)}</b></span></div>`, "en-hoja")}`);
}
function hojaMov(g) {
  let c = g.cat || "otros";
  const esGasto = g.tipo === "gasto", cats = BASE.categorias.filter((x) => x.id !== "deudas" || g.cat === "deudas");
  abrirHoja(`<div class="hoja-cab"><span></span><button class="txt-btn" data-accion="cerrar-hoja">Cerrar</button></div>
    <div class="det-cab">${logoMov(g, "grande")}<h1>${esc(nombreMov(g))}</h1><p class="det-imp ${g.tipo === "ingreso" ? "pos" : ""}">${importe(g)}</p><p>${tituloDia(g.fecha)}${bancoDe(g) ? ` · ${esc(bancoDe(g))}` : ""}</p></div>
    ${g.original ? grupo(`<div class="fila bloque"><span class="txt"><small>Texto del banco</small><p>${esc(g.original)}</p></span></div>`, "en-hoja") : ""}
    ${esGasto ? `<p class="hoja-sec">Categoría</p><div class="cats" id="cats">${cats.map((x) => `<button class="cat ${c === x.id ? "on" : ""}" data-cat="${x.id}"><span>${icoCat(x.id)}</span>${esc(x.nombre)}</button>`).join("")}</div>` : `<p class="hoja-sec">Tipo</p>`}
    ${grupo(`<label class="fila kv campo-f"><span class="txt"><b>Nombre</b></span><input id="nota" value="${esc(nombreMov(g))}" maxlength="60"></label>`, "en-hoja")}
    ${g.origen === "banco" ? `<p class="pie">Lo que elijas se recordará para todos los movimientos iguales, también los anteriores</p>` : ""}
    <button class="btn verde" id="guardar">${g.revisar ? "Confirmar" : "Guardar"}</button>
    ${grupo(`${!esGasto ? `<button class="fila accion" id="es-prestamo">${g.tipo === "prestamo" ? "Sí cuenta como ingreso" : "Es dinero prestado: no cuenta"}</button>` : ""}<button class="fila accion" id="es-traspaso">Es un traspaso entre mis cuentas</button><button class="fila accion neg" id="borrar-mov">Borrar</button>`, "en-hoja")}`, (h) => {
    h.addEventListener("click", async (e) => {
      const ct = e.target.closest("[data-cat]")?.dataset.cat;
      if (ct) { c = ct; h.querySelectorAll("[data-cat]").forEach((b) => b.classList.toggle("on", b.dataset.cat === ct)); return; }
      const id = e.target.closest("button")?.id;
      if (id === "guardar") {
        const nn = $("#nota", h).value.trim(); if (nn && nn !== nombreMov(g)) Object.assign(g, { nota: nn, nombrePropio: true });
        Object.assign(g, { revisar: false, confirmado: true }); if (esGasto) g.cat = c;
        if (g.origen === "banco" && g.original) aprender(g.original, esGasto ? c : g.tipo === "ingreso" ? "ingreso" : "prestamo", g.id);
        await guardar(); cerrarHoja(); render(); toast("Guardado");
      }
      if (id === "es-prestamo") {
        const aPrestamo = g.tipo !== "prestamo"; Object.assign(g, { tipo: aPrestamo ? "prestamo" : "ingreso", revisar: false, confirmado: true });
        if (g.original) aprender(g.original, aPrestamo ? "prestamo" : "ingreso", g.id);
        await guardar(); cerrarHoja(); render(); toast(aPrestamo ? "Préstamo recibido: no cuenta como ingreso" : "Cuenta como ingreso");
      }
      if (id === "es-traspaso") { L.gastos = L.gastos.filter((x) => x.id !== g.id); await guardar(); cerrarHoja(); render(); toast("Quitado: era un traspaso"); }
      if (id === "borrar-mov") { L.gastos = L.gastos.filter((x) => x.id !== g.id); await guardar(); cerrarHoja(); render(); toast("Borrado"); }
    });
  });
}
function hojaPagar(p) {
  const d = deuda(p.deuda);
  abrirHoja(`<div class="hoja-cab"><span></span><button class="txt-btn" data-accion="cerrar-hoja">Cerrar</button></div>
    <div class="det-cab">${logo(p.deuda, d ? d.nombre : p.concepto, p.hecho, "grande")}<h1>${esc(p.concepto)}</h1><p class="det-imp">${eur(p.importe)}</p><p>${p.hecho ? "Pagado" : `${fLarga(p.fecha)} · ${cuando(p.fecha)[1]}`}</p></div>
    ${p.nota ? grupo(`<div class="fila bloque"><p>${esc(p.nota)}</p></div>`, "en-hoja") : ""}
    ${d && d.queHacer ? grupo(`<div class="fila bloque"><span class="txt"><small>Qué hacer</small><p>${esc(d.queHacer)}</p></span></div>`, "en-hoja") : ""}
    <button class="btn ${p.hecho ? "sec" : "verde"}" id="ok">${p.hecho ? "Desmarcar: no está pagado" : "Ya lo he pagado"}</button>
    ${d ? `<a class="btn sec" href="#plan/deuda/${d.id}">Ver la deuda</a>` : ""}`, (h) => {
    $("#ok", h).onclick = async () => { cerrarHoja(); await marcarPago(p); };
  });
}

/* ============================== deslizar para actualizar ============================== */
const ptr = { y0: null, dy: 0 };
document.addEventListener("touchstart", (e) => {
  ptr.y0 = BASE && L.bancos.length && !document.querySelector(".hoja") && window.scrollY <= 0 ? e.touches[0].clientY : null; ptr.dy = 0;
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (ptr.y0 == null) return;
  ptr.dy = Math.max(0, e.touches[0].clientY - ptr.y0);
  const el = $("#ptr"); if (!el) return;
  el.style.opacity = Math.min(1, ptr.dy / 80); el.style.transform = `translate(-50%, ${Math.min(ptr.dy, 110) * 0.45}px) rotate(${ptr.dy * 3}deg)`;
  el.classList.toggle("listo", ptr.dy > 80);
}, { passive: true });
document.addEventListener("touchend", () => {
  if (ptr.y0 == null) return;
  const el = $("#ptr"), lanzar = ptr.dy > 80; ptr.y0 = null;
  if (el) { el.style.opacity = ""; el.style.transform = ""; el.classList.remove("listo"); }
  if (lanzar) { navigator.vibrate?.(8); actualizarBancos(); }
});

let modoInicio = "mes", filtroDeudas = "todas";

async function marcarPago(p) {
  L.hechos[p.id] = !p.hecho; await guardar();
  if (p.hecho) { render(); toast("Desmarcado"); return; }
  const pend = pagosDe(p.deuda).filter((x) => !x.hecho);
  if (!pend.length && deuda(p.deuda) && !L.saldadas[p.deuda]) { L.saldadas[p.deuda] = hoyISO(); await guardar(); render(); sello(); return; }
  render(); exito();
}
function exito() {
  const s = document.createElement("div"); s.className = "exito"; s.setAttribute("role", "status"); s.setAttribute("aria-label", "Pago marcado");
  s.innerHTML = '<div><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>';
  document.body.append(s); setTimeout(() => s.remove(), 1050);
}
/* Momento clave: la cifra grande cuenta hasta su valor */
let ultimaCifra = null;
function animarCifras() {
  const el = document.querySelector("[data-contar]"); if (!el) return;
  const fin = parseFloat(el.dataset.contar), ini = ultimaCifra ?? 0; ultimaCifra = fin;
  if (ini === fin || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const t0 = performance.now(), dur = 750, ease = (t) => 1 - Math.pow(1 - t, 3);
  const paso = (t) => { const k = Math.max(0, Math.min(1, (t - t0) / dur)); el.innerHTML = heroCifra(ini + (fin - ini) * ease(k)); if (k < 1) requestAnimationFrame(paso); };
  el.innerHTML = heroCifra(ini); requestAnimationFrame(paso);
}

/* ============================== bancos (solo lectura) ============================== */
// Categorías por comercio. Son marcas genéricas: los nombres de tus deudas van en los datos cifrados (deuda.claves).
const REGLAS_BASE = [
  ["fuera", /glovo|just ?eat|uber.{0,6}eats|eats pending|mcdonald|burger|kfc|telepizza|domino|pizza|kebab|restaura|cafeteri|\bcafe\b|\bbar\b|taberna|starbucks|montaditos|five guys|sushi|kubo|bakery|pasteleri|take ?away|wetaca/],
  ["comida", /mercadona|lidl|carrefour|carref|\bdia\b|aldi|alcampo|eroski|consum|ahorramas|hipercor|supermerc|\bsuper\b|alimentacion|fruteri|panaderi|carniceri/],
  ["transporte", /repsol|cepsa|galp|\bbp\b|shell|petronor|ballenoil|plenoil|gasolin|petrol|renfe|\bmetro\b|\bemt\b|crtm|cabify|\buber\b|ubr\*|bolt|free ?now|blablacar|parking|aparcam|autopista|peaje|alsa|avanza|iryo|ouigo/],
  ["casa", /alquiler|ikea|leroy|bricomart|endesa|iberdrola|naturgy|holaluz|canal de isabel|aqualia|movistar|vodafone|orange|\bdigi\b|yoigo|pepephone|masmovil|lowi/],
  ["gimnasio", /fitness|gimnas|\bgym\b|basic ?fit|mcfit|altafit|anytime/],
  ["ocio", /netflix|spotify|\bhbo\b|disney|prime video|amazon prime|dazn|\bcine|yelmo|cinesa|kinepolis|steam|playstation|xbox|nintendo|ticketmaster|entradas/],
  ["ropa", /zara|primark|h&m|pull ?(&|and) ?be|bershka|stradivarius|mango|decathlon|nike|adidas|shein|zalando|jd sports|foot ?locker|springfield|lefties/],
  ["salud", /farmacia|parafarm|clinica|dental|dentist|optica|hospital|fisio/],
  ["drogueria", /primaprix|primor|druni|clarel|sephora|perfumeri|lavander|lavaelipa/],
];
// Bizum o transferencia a una persona → «Amigos y familia» (decisión de Antonio: cuentan normal)
const esAPersona = (t) => /bizum|enviada desde revolut|payment from|transferencia a /.test(t);
const normal = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const palabra = (t, w) => !!w && ` ${t.replace(/[^a-z0-9& ]/g, " ")} `.includes(` ${normal(w)} `);
const distDias = (a, b) => Math.abs((fecha(a) - fecha(b)) / 86400000);
const claveComercio = (s) => normal(s).replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 2).join(" ");
const tituloMov = (m) => { const s = (m.contraparte || m.texto || "Movimiento").replace(/\s+/g, " ").trim().slice(0, 40).toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
const bancosDisp = () => (BASE.banco && BASE.banco.bancos) || {};
const ibanCorto = (s) => (s ? `···· ${String(s).replace(/\s/g, "").slice(-4)}` : "");
function hace(isoStr) {
  if (!isoStr) return "nunca";
  const min = Math.round((Date.now() - new Date(isoStr)) / 60000);
  if (min < 2) return "ahora mismo"; if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60); if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24); return d === 1 ? "ayer" : `hace ${d} días`;
}
const inicioCiclo = (ym = cicloDe(hoyISO())) => iso(limitesCiclo(ym)[0]);
// Pago del plan: mismo importe y fecha cercana, o casi el mismo importe (±3 %) si además coincide el nombre
function pagoDelPlan(imp, fechaMov, t, ignorar = null) {
  return pagos().find((p) => {
    if ((L.enlazados[p.id] && L.enlazados[p.id] !== ignorar) || distDias(p.fecha, fechaMov) > 10) return false;
    const nombre = (deuda(p.deuda) && deudaCoincide(deuda(p.deuda), t)) || palabra(t, normal(p.concepto).split(/[^a-z0-9]+/)[0]);
    const exacto = Math.abs(p.importe - imp) < 0.011, casi = Math.abs(p.importe - imp) <= Math.max(1, p.importe * 0.03);
    return (exacto && (nombre || distDias(p.fecha, fechaMov) <= 2)) || (casi && nombre);
  });
}
// Gasto fijo: mismo importe; si es pequeño (< 60 €) además tiene que coincidir el nombre o la categoría
function fijoDe(imp, fechaMov, t, ignorarId = null) {
  const ciclo = cicloDe(fechaMov);
  return presu().fijos.find((f) => {
    if (Math.abs(f.importe - imp) >= 0.011 || L.gastos.some((g) => g.id !== ignorarId && g.fijo === f.id && cicloDe(g.fecha) === ciclo)) return false;
    if (f.importe >= 60) return true;
    const re = (REGLAS_BASE.find(([c]) => c === f.cat) || [])[1];
    return normal(f.nombre).split(/[^a-z0-9]+/).some((w) => w.length > 3 && palabra(t, w)) || (re && re.test(t));
  });
}
const deudaCoincide = (d, t) => (d.claves || [normal(d.nombre).split(/[^a-z0-9]+/)[0]]).some((c) => palabra(t, c));
// Dinero que entra: préstamo recibido (no cuenta), nómina, de una persona (cuenta) o dudoso (por revisar)
function claseIngreso(texto, imp) {
  const t = normal(texto), k = claveComercio(texto), r = L.reglasCat[k];
  if (r === "prestamo" || (!r && /fintech|prestamo|credito|financ|\bloan\b/.test(t))) return { tipo: "prestamo", nota: "Préstamo recibido", revisar: false };
  if (/nomina|salario|payroll/.test(t) || imp >= presu().nomina * 0.8) return { tipo: "ingreso", nota: "Nómina", revisar: false };
  if (r === "ingreso" || esAPersona(t)) return { tipo: "ingreso", revisar: false };
  return { tipo: "ingreso", revisar: true };
}
function sugerirCat(texto) {
  const t = normal(texto), k = claveComercio(texto);
  if (k && L.reglasCat[k]) return { cat: L.reglasCat[k], seguro: true };
  if (deudas().some((d) => deudaCoincide(d, t))) return { cat: "deudas", seguro: false };
  if (esAPersona(t)) return { cat: "amigos", seguro: true };
  for (const [c, re] of REGLAS_BASE) if (re.test(t)) return { cat: c, seguro: true };
  return { cat: "otros", seguro: false };
}

function importarMovimientos(cuentas, opciones = {}) {
  const corte = inicioCiclo(); // lo anterior al mes actual entra sin «por revisar» si se trae como historial
  const propias = new Set(L.bancos.flatMap((b) => b.cuentas.map((c) => normal(c.iban).replace(/\s/g, ""))).filter(Boolean));
  const yo = normal(BASE.persona.nombre).split(/\s+/).filter((w) => w.length > 3);
  const todos = cuentas.flatMap((c) => (c.movimientos || []).map((m) => ({ ...m, cuenta: c.uid })));
  const res = { nuevos: 0, pagos: 0, revisar: 0, traspasos: 0 };
  for (const m of todos) {
    if ((m.estado && m.estado !== "BOOK") || !m.fecha || !m.importe) continue; // los pendientes llegarán confirmados
    const clave = `${m.cuenta}|${m.id || `${m.fecha}|${m.importe}|${normal(m.contraparte + m.texto).slice(0, 40)}`}`;
    if (L.vistos[clave]) continue;
    L.vistos[clave] = hoyISO();
    const texto = `${m.contraparte} ${m.texto}`.trim(), t = normal(texto), imp = Math.round(Math.abs(m.importe) * 100) / 100, gasto = m.importe < 0;
    // 1) Traspaso entre tus propias cuentas: no es gasto ni ingreso
    const ibanOtro = normal(m.iban_contraparte).replace(/\s/g, ""), cp = normal(m.contraparte);
    const aMiNombre = yo.length >= 2 && yo.filter((w) => cp.includes(w)).length >= 2;
    const espejo = todos.some((o) => o !== m && o.cuenta !== m.cuenta && Math.abs(o.importe + m.importe) < 0.005 && distDias(o.fecha, m.fecha) <= 3);
    if ((ibanOtro && propias.has(ibanOtro)) || aMiNombre || espejo || mencionaOtroBanco(clave, texto)) { res.traspasos++; continue; }
    // 2) Ya lo apuntaste a mano: se enlaza, no se duplica
    const manual = L.gastos.find((g) => g.origen !== "banco" && g.tipo === (gasto ? "gasto" : "ingreso") && Math.abs(g.importe - imp) < 0.011 && distDias(g.fecha, m.fecha) <= 3);
    if (manual) { manual.origen = "banco"; manual.banco = clave; continue; }
    if (gasto) {
      // 3) Pago del plan de deudas: se marca como hecho
      const p = pagoDelPlan(imp, m.fecha, t);
      if (p) { L.enlazados[p.id] = clave; L.hechos[p.id] = true; if (Math.abs(p.importe - imp) >= 0.01) L.reales[p.id] = imp; res.pagos++; continue; }
      // 4) Gasto fijo (piso, garaje…) o categoría por comercio
      const f = fijoDe(imp, m.fecha, t);
      const s = f ? { cat: f.cat, seguro: true } : sugerirCat(texto);
      const revG = !s.seguro && !(opciones.historial && m.fecha < corte);
      L.gastos.push({ id: "b" + uid(), tipo: "gasto", cat: s.cat, importe: imp, nota: f ? f.nombre : tituloMov(m), fecha: m.fecha, creado: Date.now(), fijo: f ? f.id : null, origen: "banco", banco: clave, original: texto.slice(0, 140), revisar: revG });
      res.nuevos++; if (revG) res.revisar++;
    } else {
      const c = claseIngreso(texto, imp);
      const revI = c.revisar && !(opciones.historial && m.fecha < corte);
      L.gastos.push({ id: "b" + uid(), tipo: c.tipo, cat: null, importe: imp, nota: c.nota || tituloMov(m), fecha: m.fecha, creado: Date.now(), origen: "banco", banco: clave, original: texto.slice(0, 140), revisar: revI });
      res.nuevos++; if (revI) res.revisar++;
    }
  }
  return res;
}

async function llamarBanco(ruta, datos) {
  const cfg = BASE.banco;
  if (!cfg || !cfg.url || !cfg.acceso) throw new Error("Falta terminar la conexión con los bancos");
  let r;
  try {
    r = await fetch(cfg.url.replace(/\/$/, "") + ruta, { method: "POST", headers: { Authorization: `Bearer ${cfg.acceso}`, "Content-Type": "application/json" }, body: JSON.stringify(datos || {}) });
  } catch { throw new Error("Sin conexión con el banco. Prueba en un momento"); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? "La llave de los bancos no coincide" : "El banco no ha respondido. Prueba en un momento");
  return j;
}
async function conectarBanco(banco) {
  const nombre = bancosDisp()[banco] || banco;
  let r;
  try { r = await llamarBanco("/inicio", { banco }); } catch (e) { toast(e.message); return; }
  L.pendiente = { state: r.state, banco, desde: Date.now() }; await guardar();
  abrirHoja(`<div class="hoja-pago">${logo(banco, nombre, false, "grande")}
    <h2 style="font:650 22px/1.25 var(--sans);letter-spacing:-0.02em">Autoriza en ${esc(nombre)}</h2>
    <p class="texto">Se abrirá ${esc(nombre)}. Entra, confirma y, cuando veas «Banco conectado», vuelve a Solvo. Solo das permiso para leer saldos y movimientos durante 180 días, nunca para pagar</p>
    <a class="btn verde" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir ${esc(nombre)}</a>
    <button class="btn sec" data-accion="recoger-banco">Ya he vuelto</button></div>`);
}
async function recogerBanco(silencioso = false) {
  if (!L.pendiente) return;
  if (Date.now() - L.pendiente.desde > 3600000) { delete L.pendiente; await guardar(); return; }
  let r;
  try { r = await llamarBanco("/recoger", { state: L.pendiente.state }); } catch (e) { if (!silencioso) toast(e.message); return; }
  if (!r.sesion) { if (!silencioso) toast("El banco aún no ha dado el permiso"); return; }
  const s = r.sesion; delete L.pendiente;
  L.bancos = L.bancos.filter((b) => normal(b.banco) !== normal(s.banco)).concat({ ...s, conectado: hoyISO() });
  await guardar(); cerrarHoja(); toast(`${s.banco} conectado`); await actualizarBancos();
}
let actualizando = false;
// Historial: trae los últimos 3 meses una vez (decisión de Antonio); lo viejo no llena «Por revisar»
async function traerHistorial(silencioso = false) {
  if (actualizando || !L.bancos.length) return;
  actualizando = true; render();
  try {
    const cuentas = L.bancos.flatMap((b) => b.cuentas.map((c) => c.uid));
    const desde = iso(new Date(Date.now() - 90 * 86400000));
    const r = await llamarBanco("/movimientos", { cuentas, desde });
    const res = importarMovimientos(r.cuentas || [], { historial: true });
    (r.cuentas || []).forEach((c) => { if (c.saldo != null) L.saldos[c.uid] = { saldo: c.saldo, hora: r.hora }; });
    const fallos = (r.cuentas || []).filter((c) => c.error).length;
    if (!fallos) L.historial = desde;
    await guardar();
    if (fallos) toast("Un banco no ha dado el historial. Prueba en Más › Bancos");
    else if (!silencioso || res.nuevos) toast(`Historial traído: ${res.nuevos} movimientos desde el ${fCorta(desde)}`);
  } catch (e) { if (!silencioso) toast(e.message); }
  finally { actualizando = false; render(); }
}
async function actualizarBancos(silencioso = false) {
  if (actualizando || !L.bancos.length) return;
  actualizando = true; render();
  try {
    const cuentas = L.bancos.flatMap((b) => b.cuentas.map((c) => c.uid));
    const desde = iso(new Date(fecha(L.ultimaSync || inicioCiclo()).getTime() - (L.ultimaSync ? 5 : 7) * 86400000));
    const r = await llamarBanco("/movimientos", { cuentas, desde });
    const res = importarMovimientos(r.cuentas || []);
    (r.cuentas || []).forEach((c) => { if (c.saldo != null) L.saldos[c.uid] = { saldo: c.saldo, hora: r.hora }; });
    const sinPermiso = (r.cuentas || []).filter((c) => c.error === "permiso").length, fallos = (r.cuentas || []).filter((c) => c.error && c.error !== "permiso").length;
    if (!fallos && !sinPermiso) { L.ultimaSync = hoyISO(); L.horaSync = r.hora; }
    await guardar();
    if (sinPermiso) toast("Un banco pide renovar el permiso: Más › Bancos");
    else if (fallos) toast("Un banco no ha respondido. Prueba en un momento");
    else if (!silencioso || res.nuevos || res.pagos) {
      const partes = [res.nuevos && `${res.nuevos} nuevos`, res.pagos && `${res.pagos} pagos del plan`, res.revisar && `${res.revisar} por revisar`].filter(Boolean);
      toast(partes.length ? partes.join(" · ") : "Todo al día");
    }
  } catch (e) { if (!silencioso) toast(e.message); }
  finally { actualizando = false; render(); }
}

/* ============================== desglose del mes y diagnóstico ============================== */
// Llave pública del Mac (la privada no sale de solvo/privado/secretos)
const PUB_DIAG = "MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAwe/Qx7eGgcabBGL2lHgv9dDQO2u7TdCXIXV+GbunRVabLeusuqmHJZNBgd04PJi3kGBUek9N3PJIgH7oQ0ShE4eMQdon8rQvrg9kkXQVv8n2LWkjgBgZfAJBVcWLNpJrNfOVxFGjB+t/+EUt9dWo2DPtaGfBLnMzWJTpYXQvGC0Y1frXz63tf81X4b6h0n4GEuDZD7FcUj+oTQW8i8Qa2iYPLHB4lcRrdJ8dKArZIOMhPgTkOnXBg3sfTUdV8Q9OlvrLKUVafP/4UHG11NufoNIb+gBa5AU3fnnmuGTIXES3+5OmSDI2uBrFFbP9QtJDqEMJoIKEKEAmPAVi9CbtbZXYmr/hqW6e7qFG2DNUJfuAxispS5W7yffwi/vi0I7sy5ZiJAM6iEXW8WIpAsTKCYjcpmJbDOzWrmYtDoUL5torYXjbTWYHis/GBGDUSVe3rNFvjZdyefOxL5knbwinQfJCCP54FlprZkXo00vdv8CNc+sLRlR154N3lbas4rPfAgMBAAE=";
async function enviarDiagnostico() {
  toast("Preparando el diagnóstico…");
  try {
    const m = mesActual();
    let crudo = null;
    try { crudo = await llamarBanco("/movimientos", { cuentas: L.bancos.flatMap((b) => b.cuentas.map((c) => c.uid)), desde: iso(new Date(fecha(inicioCiclo()).getTime() - 30 * 86400000)) }); } catch (e) { crudo = { error: e.message }; }
    const datos = { version: 4, hora: new Date().toISOString(), ciclo: m.ym, rango: rangoCiclo(m.ym),
      calculo: { base: m.base, ingresos: m.ingresos, gastado: m.gastado, colchon: m.colchon, deudasMes: m.deudasMes, fijos: m.fijos, fijosApuntados: m.fijosApuntados, comprometido: m.comprometido, quedan: m.quedan },
      gastos: L.gastos, hechos: L.hechos, enlazados: L.enlazados, extras: L.extras, saldadas: L.saldadas, presupuesto: L.ed.presupuesto, reglasCat: L.reglasCat,
      bancos: L.bancos.map((b) => ({ banco: b.banco, valido_hasta: b.valido_hasta, cuentas: b.cuentas.map((c) => ({ uid: c.uid, iban: ibanCorto(c.iban), nombre: c.nombre })) })),
      saldos: L.saldos, ultimaSync: L.ultimaSync, horaSync: L.horaSync, vistos: Object.keys(L.vistos).length, crudo };
    const pub = await crypto.subtle.importKey("spki", b64.dec(PUB_DIAG), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
    const iv = azar(12), ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(datos)));
    const ek = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, await crypto.subtle.exportKey("raw", k));
    await llamarBanco("/diagnostico", { c: JSON.stringify({ ek: b64.enc(ek), iv: b64.enc(iv), ct: b64.enc(ct) }) });
    cerrarHoja(); toast("Diagnóstico enviado");
  } catch (e) { toast("No se ha podido enviar: " + (e.message || "error")); }
}

// Traspaso: el movimiento menciona otro de tus bancos (p. ej. «REVOLUT» en imagin) o es una recarga
function mencionaOtroBanco(clave, texto) {
  const uidCuenta = String(clave || "").split("|")[0];
  const propio = L.bancos.find((b) => b.cuentas.some((c) => c.uid === uidCuenta));
  const t = normal(texto);
  return L.bancos.filter((b) => b !== propio).some((b) => { const n = normal(b.banco); return n && t.includes(n); }) || /top.?up|recarga.*revolut|revolut.*recarga/.test(t);
}
// Una sola vez: quita los traspasos que entraron como gasto o ingreso antes de esta regla
async function repasarV4() {
  if (L.rev4) return;
  if (L.ed.presupuesto.colchonMensual == null) L.ed.presupuesto.colchonMensual = 0; // sin colchón hasta acabar las deudas
  let n = 0;
  for (const g of L.gastos) {
    if (g.origen !== "banco" || g.confirmado || g.original == null) continue;
    if (g.tipo === "gasto" && !g.fijo) { const s = sugerirCat(g.original); if (s.cat !== g.cat || !s.seguro !== !!g.revisar) { g.cat = s.cat; g.revisar = !s.seguro; n++; } }
    if (g.tipo === "ingreso" || g.tipo === "prestamo") { const c = claseIngreso(g.original, g.importe); if (c.tipo !== g.tipo || c.revisar !== !!g.revisar) { Object.assign(g, { tipo: c.tipo, revisar: c.revisar }); if (c.nota) g.nota = c.nota; n++; } }
  }
  L.rev4 = true; await guardar(); render();
  if (n) toast(`${n} movimientos recolocados con las categorías nuevas`);
}
async function repasarReglas() {
  if (L.rev3 || !L.bancos.length) return;
  let cambios = 0;
  for (const g of [...L.gastos]) {
    if (g.origen !== "banco" || g.original == null || g.tipo !== "gasto") continue;
    const t = normal(g.original);
    if (g.fijo && !fijoDe(g.importe, g.fecha, t, g.id)) { const s = sugerirCat(g.original); Object.assign(g, { fijo: null, cat: s.cat, revisar: !s.seguro, nota: tituloMov({ contraparte: g.original }) }); cambios++; }
    const p = pagoDelPlan(g.importe, g.fecha, t, g.banco);
    if (p) { L.gastos = L.gastos.filter((x) => x !== g); L.enlazados[p.id] = g.banco; L.hechos[p.id] = true; if (Math.abs(p.importe - g.importe) >= 0.01) L.reales[p.id] = g.importe; cambios++; }
  }
  L.rev3 = true; await guardar();
  if (cambios) { render(); toast(`${cambios} movimientos corregidos con las reglas nuevas`); }
}
async function repasarTraspasos() {
  if (L.rev2 || !L.bancos.length) return;
  const antes = L.gastos.length;
  L.gastos = L.gastos.filter((g) => !(g.origen === "banco" && g.original != null && mencionaOtroBanco(g.banco, g.original)));
  L.rev2 = true; await guardar();
  const n = antes - L.gastos.length; if (n) { render(); toast(`${n} traspasos entre tus cuentas ya no cuentan como gasto`); }
}

/* ============================== hojas ============================== */
function abrirHoja(html, alAbrir) {
  cerrarHoja();
  const v = document.createElement("div"); v.className = "velo"; v.onclick = cerrarHoja;
  const h = document.createElement("div"); h.className = "hoja"; h.setAttribute("role", "dialog"); h.setAttribute("aria-modal", "true");
  h.innerHTML = `<div class="asa"></div>${html}`;
  document.body.append(v, h); alAbrir?.(h);
}
function cerrarHoja() { document.querySelectorAll(".velo,.hoja").forEach((e) => e.remove()); }

// Recordar y corregir todo: la regla vale para el futuro y para los movimientos anteriores del mismo comercio o persona
function aprender(original, valor, idActual) {
  const k = claveComercio(original); if (!k || !valor) return;
  L.reglasCat[k] = valor;
  for (const g of L.gastos) {
    if (g.id === idActual || g.origen !== "banco" || claveComercio(g.original || "") !== k) continue;
    if (valor === "prestamo") Object.assign(g, { tipo: "prestamo", nota: "Préstamo recibido", revisar: false });
    else if (valor === "ingreso") { if (g.tipo !== "gasto") Object.assign(g, { tipo: "ingreso", revisar: false }); }
    else if (g.tipo === "gasto" && !g.fijo) Object.assign(g, { cat: valor, revisar: false });
  }
}
function hojaGasto(pre = {}) {
  let tipo = pre.tipo || "gasto", c = pre.cat || "comida", cifra = pre.importe ? String(pre.importe).replace(".", ",") : "";
  const cats = BASE.categorias.filter((x) => x.id !== "deudas");
  abrirHoja(`<div class="segmento" role="tablist">${[["gasto", "Gasto"], ["ingreso", "Ingreso"], ["colchon", "Colchón"]].map(([id, n]) => `<button data-tipo="${id}" class="${tipo === id ? "on" : ""}">${n}</button>`).join("")}</div>
    <p class="importe-grande num" id="cifra">0<small> €</small></p>
    <div class="cats" id="cats">${cats.map((x) => `<button class="cat ${c === x.id ? "on" : ""}" data-cat="${x.id}"><span>${icoCat(x.id)}</span>${esc(x.nombre)}</button>`).join("")}</div>
    <input class="campo" id="nota" placeholder="Nota (opcional): Mercadona, gasolina…" maxlength="60" value="${esc(pre.nota || "")}">${pre.original ? `<p class="meta" style="margin:8px 2px 0">En el banco: ${esc(pre.original)}</p>` : ""}
    <div class="teclado" style="margin-top:12px">${["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "⌫"].map((k) => `<button data-k="${k}" aria-label="${k === "⌫" ? "Borrar" : k}">${k}</button>`).join("")}</div>
    <div class="fila" style="margin-top:12px"><input class="campo" type="date" id="fecha" value="${pre.fecha || hoyISO()}" style="flex:1"></div>
    <button class="btn verde" id="guardar" disabled>Guardar</button>`, (h) => {
    const pinta = () => {
      $("#cifra", h).innerHTML = `${cifra || "0"}<small> €</small>`;
      $("#guardar", h).disabled = !(parseFloat(cifra.replace(",", ".")) > 0);
      $("#cats", h).style.display = tipo === "gasto" ? "" : "none";
    };
    h.addEventListener("click", async (e) => {
      const k = e.target.closest("[data-k]")?.dataset.k, t = e.target.closest("[data-tipo]")?.dataset.tipo, ct = e.target.closest("[data-cat]")?.dataset.cat;
      if (k) { if (k === "⌫") cifra = cifra.slice(0, -1); else if (k === ",") { if (!cifra.includes(",")) cifra = (cifra || "0") + ","; } else if (!/,\d\d$/.test(cifra) && cifra.length < 8) cifra += k; pinta(); }
      if (t) { tipo = t; h.querySelectorAll("[data-tipo]").forEach((b) => b.classList.toggle("on", b.dataset.tipo === t)); pinta(); }
      if (ct) { c = ct; h.querySelectorAll("[data-cat]").forEach((b) => b.classList.toggle("on", b.dataset.cat === ct)); }
      if (e.target.id === "guardar") {
        const importe = Math.round(parseFloat(cifra.replace(",", ".")) * 100) / 100;
        const g = { ...pre, id: pre.id || uid(), tipo, cat: tipo === "gasto" ? c : null, importe, nota: $("#nota", h).value.trim(), fecha: $("#fecha", h).value || hoyISO(), creado: pre.creado || Date.now(), fijo: pre.fijo || null, revisar: false };
        g.confirmado = true;
        if (pre.origen === "banco" && pre.original) aprender(pre.original, tipo === "gasto" ? c : tipo === "ingreso" ? "ingreso" : null, g.id);
        L.gastos = L.gastos.filter((x) => x.id !== g.id).concat(g);
        await guardar(); cerrarHoja(); render(); toast(tipo === "ingreso" ? "Ingreso apuntado" : tipo === "colchon" ? "Al colchón" : "Gasto apuntado");
      }
      if (e.target.id === "es-prestamo") { const g = L.gastos.find((x) => x.id === pre.id); if (g) Object.assign(g, { tipo: "prestamo", nota: "Préstamo recibido", revisar: false, confirmado: true }); aprender(pre.original, "prestamo", pre.id); await guardar(); cerrarHoja(); render(); toast("Apuntado como préstamo: no cuenta como ingreso"); }
      if (e.target.id === "es-traspaso") { L.gastos = L.gastos.filter((x) => x.id !== pre.id); await guardar(); cerrarHoja(); render(); toast("Quitado: era un traspaso"); }
      if (e.target.id === "borrar-mov") { L.gastos = L.gastos.filter((x) => x.id !== pre.id); await guardar(); cerrarHoja(); render(); toast("Borrado"); }
    });
    if (pre.id) $("#guardar", h).insertAdjacentHTML("afterend", `${pre.origen === "banco" && pre.tipo !== "gasto" && pre.tipo !== "prestamo" ? '<button class="btn sec" id="es-prestamo">Es dinero prestado: no cuenta</button>' : ""}${pre.origen === "banco" ? '<button class="btn sec" id="es-traspaso">No cuenta: es un traspaso entre mis cuentas</button>' : ""}<button class="btn peligro" id="borrar-mov">Borrar este movimiento</button>`);
    pinta();
  });
}
function hojaPagoExtra(id) {
  const d = deuda(id);
  abrirHoja(`<p class="eti">Apuntar un pago</p><h2 style="font: 650 28px/1.1 var(--sans);letter-spacing:-0.025em;margin:6px 0 4px">${esc(d.nombre)}</h2><p class="meta">Para pagos fuera del calendario: quitas, adelantos o pagos parciales.</p>
    <label class="lbl" for="x-imp">Importe</label><input class="campo num" id="x-imp" inputmode="decimal" placeholder="0,00">
    <label class="lbl" for="x-fecha">Fecha</label><input class="campo" id="x-fecha" type="date" value="${hoyISO()}">
    <label class="lbl" for="x-nota">Nota</label><input class="campo" id="x-nota" placeholder="Acuerdo, justificante…">
    <button class="btn verde" id="ok">Guardar pago</button>`, (h) => {
    $("#ok", h).onclick = async () => {
      const imp = parseFloat($("#x-imp", h).value.replace(",", ".")); if (!(imp > 0)) return toast("Pon un importe");
      L.extras.push({ id: "x" + uid(), fecha: $("#x-fecha", h).value || hoyISO(), deuda: id, concepto: `${d.nombre} · pago extra`, importe: imp, nota: $("#x-nota", h).value.trim(), hecho: true });
      await guardar(); cerrarHoja(); render(); toast("Pago apuntado");
    };
  });
}
function hojaEditarDeuda(id) {
  const d = id ? deuda(id) : { nombre: "", origen: "", capital: null, reclaman: null, plan: null, situacion: "", queHacer: "", contacto: "", tipo: "vencida" };
  const n = (v) => (v == null ? "" : String(v).replace(".", ","));
  abrirHoja(`<p class="eti">${id ? "Editar" : "Nueva deuda"}</p><h2 style="font: 650 28px/1.1 var(--sans);letter-spacing:-0.025em;margin:6px 0 4px">${esc(d.nombre || "Añadir deuda")}</h2>
    ${id ? "" : `<label class="lbl" for="e-nombre">Empresa</label><input class="campo" id="e-nombre" placeholder="Nombre">`}
    <label class="lbl" for="e-origen">Origen</label><input class="campo" id="e-origen" value="${esc(d.origen)}">
    <div class="duo"><div><label class="lbl" for="e-cap">Recibiste</label><input class="campo num" id="e-cap" inputmode="decimal" value="${n(d.capital)}"></div><div><label class="lbl" for="e-rec">Reclaman</label><input class="campo num" id="e-rec" inputmode="decimal" value="${n(d.reclaman)}"></div></div>
    <label class="lbl" for="e-plan">Vas a pagar</label><input class="campo num" id="e-plan" inputmode="decimal" value="${n(d.plan)}">
    <label class="lbl" for="e-tipo">Tipo</label><select class="campo" id="e-tipo">${Object.entries(TIPO_CHIP).map(([k, [, t]]) => `<option value="${k}" ${d.tipo === k ? "selected" : ""}>${t}</option>`).join("")}</select>
    <label class="lbl" for="e-sit">Situación</label><textarea class="campo" id="e-sit">${esc(d.situacion)}</textarea>
    <label class="lbl" for="e-que">Qué hacer</label><textarea class="campo" id="e-que">${esc(d.queHacer)}</textarea>
    <label class="lbl" for="e-con">Contacto</label><input class="campo" id="e-con" value="${esc(d.contacto)}">
    <button class="btn verde" id="ok">Guardar</button>`, (h) => {
    const num = (s) => { const v = parseFloat(String(s).replace(/\./g, "").replace(",", ".")); return isNaN(v) ? null : v; };
    $("#ok", h).onclick = async () => {
      const cambios = { origen: $("#e-origen", h).value, capital: num($("#e-cap", h).value), reclaman: num($("#e-rec", h).value), plan: num($("#e-plan", h).value), tipo: $("#e-tipo", h).value, situacion: $("#e-sit", h).value, queHacer: $("#e-que", h).value, contacto: $("#e-con", h).value };
      if (id) L.ed.deudas[id] = { ...(L.ed.deudas[id] || {}), ...cambios };
      else { const nombre = $("#e-nombre", h).value.trim(); if (!nombre) return toast("Pon el nombre"); L.nuevas.push({ id: "n" + uid(), nombre, fechaDato: fCorta(hoyISO()), ...cambios }); }
      await guardar(); cerrarHoja(); render(); toast("Guardado");
    };
  });
}

/* ============================== router y eventos ============================== */
function render(entrada = false) {
  const [r0, sub, sub2] = (location.hash.slice(1) || "hoy").split("/");
  const alias = { inicio: "hoy", gastos: "movimientos", deudas: "plan", calendario: "plan" };
  const ruta = alias[r0] || r0;
  let html;
  if (ruta === "movimientos") html = vMovimientos();
  else if (ruta === "plan") html = r0 === "deudas" && sub ? vDeuda(sub) : sub === "deuda" ? vDeuda(sub2) : vPlan(r0 === "deudas" ? "deudas" : ["pagos", "deudas", "juicios", "simular"].includes(sub) ? sub : "pagos");
  else if (ruta === "mas") html = vMas(sub);
  else html = vHoy();
  const activa = ["hoy", "movimientos", "plan", "mas"].includes(ruta) ? ruta : "hoy";
  $("#app").classList.toggle("quieto", !entrada);
  $("#app").innerHTML = html + tabs(activa) + `<div id="ptr" class="ptr ${actualizando ? "girando" : ""}" aria-hidden="true"></div>`;
  animarCifras();
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-accion],[data-pago],[data-pagar],[data-modo],[data-filtro],[data-fijo],[data-mov]"); if (!t || !BASE) return;
  if (t.dataset.modo) { modoInicio = t.dataset.modo; render(); return; }
  if (t.dataset.pagar) { hojaPagar(pagos().find((x) => x.id === t.dataset.pagar)); return; }
  if (t.dataset.filtro) { filtroDeudas = t.dataset.filtro; render(); return; }
  if (t.dataset.pago) { await marcarPago(pagos().find((x) => x.id === t.dataset.pago)); return; }
  if (t.dataset.fijo) { const f = presu().fijos.find((x) => x.id === t.dataset.fijo); hojaGasto({ tipo: "gasto", cat: f.cat, importe: f.importe, nota: f.nombre, fijo: f.id }); return; }
  if (t.dataset.mov) { const g = L.gastos.find((x) => x.id === t.dataset.mov); if (g.origen === "banco") hojaMov(g); else hojaGasto(g); return; }
  const a = t.dataset.accion, id = t.dataset.id;
  if (a === "activar-face") { cerrarHoja(); activarFace(); return; }
  if (a === "no-face") { try { localStorage.setItem(FACE + ".no", "1"); } catch {} cerrarHoja(); return; }
  if (a === "quitar-face") { localStorage.removeItem(FACE); render(); toast("Face ID desactivado"); return; }
  if (a === "nuevo-gasto") hojaGasto();
  if (a === "cerrar-hoja") cerrarHoja();
  if (a === "filtros") hojaFiltros();
  if (a === "filtro-revisar") { movF = { tipo: "todo", cat: null, banco: null, revisar: true }; movBusca = ""; if (location.hash !== "#movimientos") location.hash = "#movimientos"; else render(); }
  if (a === "filtro-cat") { movF.cat = movF.cat === id ? null : id; render(); }
  if (a === "quitar-filtro") { if (id === "tipo") movF.tipo = "todo"; else if (id === "revisar") movF.revisar = false; else movF[id] = null; render(); }
  if (a === "limpiar-filtros") { movF = { tipo: "todo", cat: null, banco: null, revisar: false }; cerrarHoja(); render(); }
  if (a === "mes-ant" || a === "mes-sig") { const cs = ciclosDisponibles(), i = cs.indexOf(movCiclo); movCiclo = cs[Math.max(0, Math.min(cs.length - 1, i + (a === "mes-ant" ? -1 : 1)))]; render(); }
  if (a === "desglose") hojaDesglose();
  if (a === "diagnostico") enviarDiagnostico();
  if (a === "conectar-banco") conectarBanco(id);
  if (a === "recoger-banco") recogerBanco();
  if (a === "actualizar-bancos") actualizarBancos();
  if (a === "historial") traerHistorial();
  if (a === "quitar-bancos" && confirm("Se quitará el permiso para leer tus bancos. Lo ya apuntado se queda. ¿Seguro?")) {
    for (const b of L.bancos) await llamarBanco("/desconectar", { session_id: b.session_id }).catch(() => null);
    L.bancos = []; L.saldos = {}; await guardar(); render(); toast("Bancos desconectados");
  }
  if (a === "pagar-siguiente") { const p = pagos().find((x) => !x.hecho); if (p) hojaPagar(p); else toast("No queda nada pendiente"); }
  if (a === "pago-extra") hojaPagoExtra(id);
  if (a === "editar-deuda") hojaEditarDeuda(id);
  if (a === "nueva-deuda") hojaEditarDeuda(null);
  if (a === "saldar") { L.saldadas[id] = hoyISO(); await guardar(); sello(); render(); }
  if (a === "reabrir") { delete L.saldadas[id]; await guardar(); render(); }
  if (a === "guardar-presu") {
    const num = (s) => parseFloat(String(s).replace(/\./g, "").replace(",", "."));
    const e2 = { limites: {}, fijos: {} };
    document.querySelectorAll("[data-presu]").forEach((i) => { const v = num(i.value); if (!isNaN(v)) e2[i.dataset.presu] = v; });
    document.querySelectorAll("[data-limite]").forEach((i) => { const v = num(i.value); if (!isNaN(v)) e2.limites[i.dataset.limite] = v; });
    document.querySelectorAll("[data-fijo-ed]").forEach((i) => { const v = num(i.value); if (!isNaN(v)) e2.fijos[i.dataset.fijoEd] = v; });
    L.ed.presupuesto = e2; await guardar(); render(); toast("Presupuesto guardado");
  }
  if (a === "bloquear") bloquear();
  if (a === "sim-aport") { await simGuardar({ aport: +id }); render(); }
  if (a === "sim-deuda") hojaSimDeuda(id);
  if (a === "sim-extra") hojaSimExtra(id);
  if (a === "sim-usar") simUsar();
  if (a === "sim-reset" && confirm("Se borran los cambios del simulador y vuelve a las cifras de partida. El plan en uso no cambia. ¿Seguro?")) { delete L.sim; await guardar(); render(); }
  if (a === "sim-quitar" && confirm("Vuelve el calendario de pagos original. Lo que ya marcaste como pagado se queda. ¿Seguro?")) {
    const hechos = L.planSim.pagos.filter((p) => hechoDe(p)); // lo pagado con el plan del simulador pasa a pagos sueltos
    L.extras.push(...hechos.map((p) => ({ ...p, hecho: true }))); L.planSim = null; await guardar(); render(); toast("Plan original de nuevo");
  }
  if (a === "exportar") {
    const sobre = DEV ? L : await cifrar(KEY_L, L);
    const blob = new Blob([JSON.stringify({ solvo: 1, fecha: hoyISO(), datos: sobre })], { type: "application/json" });
    const url = URL.createObjectURL(blob), aEl = document.createElement("a"); aEl.href = url; aEl.download = `solvo-copia-${hoyISO()}.json`; aEl.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  if (a === "borrar") { if (confirm("Se borrarán los gastos y pagos apuntados en este iPhone. ¿Seguro?")) { localStorage.removeItem(LOCAL_KEY); sessionStorage.removeItem(LOCAL_KEY); location.reload(); } }
});
let simEspera = null;
document.addEventListener("input", (e) => {
  if (e.target.id === "sim-rango") { // se mueve en vivo sin redibujar el control; se guarda al soltar
    L.sim = { ...(L.sim || {}), aport: +e.target.value }; e.target.style.setProperty("--pct", `${(e.target.value / e.target.max) * 100}%`); simRefrescar();
    clearTimeout(simEspera); simEspera = setTimeout(() => guardar(), 600); return;
  }
  if (e.target.id !== "buscar") return;
  movBusca = e.target.value;
  const tmp = document.createElement("div"); tmp.innerHTML = vMovimientos();
  $("#mov-cuerpo").replaceWith(tmp.querySelector("#mov-cuerpo"));
});
document.addEventListener("change", async (e) => {
  if (e.target.dataset.sim) {
    const v = parseFloat(String(e.target.value).replace(/\./g, "").replace(",", "."));
    if (!isNaN(v)) { await simGuardar({ [e.target.dataset.sim]: v }); render(); }
    return;
  }
  if (e.target.dataset.accion !== "importar" || !e.target.files[0]) return;
  try {
    const obj = JSON.parse(await e.target.files[0].text());
    L = Object.assign(L, DEV ? obj.datos : await descifrar(KEY_L, obj.datos).catch(() => descifrar(KEY, obj.datos))); await guardar(); render(); toast("Copia importada");
  } catch { toast("No se pudo leer la copia"); }
});
function sello() { const s = document.createElement("div"); s.className = "sello"; s.innerHTML = "<span>Saldada</span>"; document.body.append(s); setTimeout(() => s.remove(), 1000); }
window.addEventListener("hashchange", () => { cerrarHoja(); render(true); window.scrollTo(0, 0); });

/* ============================== bloqueo ============================== */
let ocultoDesde = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) ocultoDesde = Date.now();
  else if (BASE && !DEV && Date.now() - ocultoDesde > 30000) bloquear();
  else if (BASE && L.pendiente) recogerBanco(true);
  else if (BASE && L.bancos.length && (!L.horaSync || Date.now() - new Date(L.horaSync) > 120000)) actualizarBancos(true);
});
function trasAbrir() {
  repasarTraspasos().then(repasarReglas).then(repasarV4);
  if (L.pendiente) recogerBanco(true);
  else if (L.bancos.length) actualizarBancos(true).then(() => { if (!L.historial) traerHistorial(); }); // al abrir, siempre; el historial, una vez
}
function bloquear() { ultimaCifra = null; BASE = null; KEY = null; KEY_L = null; PRF_K = null; cerrarHoja(); pantallaBloqueo(); }

/* ---------- Face ID: passkey del iPhone con la extensión PRF ----------
   Face ID desbloquea una llave que solo existe en el llavero del iPhone; con ella se abren las dos llaves de Solvo,
   que se guardan envueltas en este móvil. La contraseña no se guarda en ningún sitio. */
const FACE = "solvo.faceid.v1";
const faceGuardado = () => { try { return JSON.parse(localStorage.getItem(FACE) || "null"); } catch { return null; } };
const azar = (n) => crypto.getRandomValues(new Uint8Array(n));
const importarAes = (raw, extraible = true) => crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, extraible, ["encrypt", "decrypt"]);
async function prfDe(credId, sal) {
  const cred = await navigator.credentials.get({ publicKey: { challenge: azar(32), rpId: location.hostname, allowCredentials: [{ type: "public-key", id: credId }], userVerification: "required", timeout: 60000, extensions: { prf: { eval: { first: sal } } } } });
  const out = cred.getClientExtensionResults().prf?.results?.first;
  if (!out) { const e = new Error("sin-prf"); e.name = "SinPrf"; throw e; }
  return importarAes(out, false);
}
async function guardarFace(idB64, salB64, k, salDatos) {
  const raw = new Uint8Array(64);
  raw.set(new Uint8Array(await crypto.subtle.exportKey("raw", KEY)), 0);
  raw.set(new Uint8Array(await crypto.subtle.exportKey("raw", KEY_L)), 32);
  const iv = azar(12), ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, raw);
  localStorage.setItem(FACE, JSON.stringify({ id: idB64, sal: salB64, iv: b64.enc(iv), ct: b64.enc(ct), sd: salDatos }));
}
async function activarFace() {
  if (!window.PublicKeyCredential || !KEY || !KEY_L) { toast("Este móvil no permite Face ID en apps web"); return; }
  try {
    const sal = azar(32);
    const cred = await navigator.credentials.create({ publicKey: {
      rp: { name: "Solvo", id: location.hostname }, user: { id: azar(16), name: "Solvo", displayName: "Solvo" },
      challenge: azar(32), pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      timeout: 60000, extensions: { prf: { eval: { first: sal } } } } });
    const ext = cred.getClientExtensionResults().prf;
    if (ext && ext.enabled === false) { toast("Face ID necesita iOS 18 o posterior"); return; }
    const out = ext?.results?.first;
    const k = out ? await importarAes(out, false) : await prfDe(new Uint8Array(cred.rawId), sal);
    await guardarFace(b64.enc(cred.rawId), b64.enc(sal), k, SAL_DATOS);
    render(); toast("Face ID activado");
  } catch (e) {
    if (e && e.name === "NotAllowedError") return; // cancelado
    toast(e && e.name === "SinPrf" ? "Face ID necesita iOS 18 o posterior" : "No se ha podido activar Face ID");
  }
}
function ofrecerFace() {
  abrirHoja(`<div class="hoja-pago"><span class="logo grande" style="background:var(--saldado);color:var(--saldado-ink)">${IC.face}</span>
    <h2 style="font:650 22px/1.25 var(--sans);letter-spacing:-0.02em">¿Abrir Solvo con Face ID?</h2>
    <p class="texto">La próxima vez entrarás con tu cara, sin escribir la contraseña. Tu contraseña no se guarda: Face ID abre una llave que solo está en tu iPhone</p>
    <button class="btn verde" data-accion="activar-face">${IC.face} Activar Face ID</button>
    <button class="btn sec" data-accion="no-face">Ahora no</button></div>`);
}
async function abrirCon(kDatos, kLocal, sobre) {
  BASE = await descifrar(kDatos, sobre); completarBase(); // si la llave no vale, falla aquí
  KEY = kDatos; KEY_L = kLocal; SAL_DATOS = sobre.salt;
  await cargarLocal(); render(true); trasAbrir();
}
const leerSobre = async () => (await fetch("datos.enc.json", { cache: "no-cache" })).json();
let entrandoFace = false;
async function entrarFace() {
  const f = faceGuardado(); if (!f || entrandoFace) return;
  entrandoFace = true;
  try {
    const k = await prfDe(b64.dec(f.id), b64.dec(f.sal));
    const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64.dec(f.iv) }, k, b64.dec(f.ct)));
    const sobre = await leerSobre();
    if (sobre.salt !== f.sd) { PRF_K = k; pantallaBloqueo("Tus datos se han actualizado: escribe la contraseña una vez y Face ID seguirá funcionando", false); return; }
    await abrirCon(await importarAes(raw.slice(0, 32)), await importarAes(raw.slice(32, 64)), sobre);
  } catch (e) {
    if (e && e.name === "NotAllowedError") return; // cancelado o sin gesto: queda el botón
    const err = $("#err"); if (err) err.textContent = "Face ID no ha funcionado. Escribe la contraseña";
  } finally { entrandoFace = false; }
}
function pantallaBloqueo(msg = "", autoFace = true) {
  const f = !!faceGuardado();
  $("#app").innerHTML = `<form class="bloqueo vista" id="f-bloqueo" autocomplete="off">
    <p class="marca">Solvo<i>.</i></p><p class="sub">Tu plan para salir de las deudas</p>
    ${f ? `<button type="button" class="btn verde face" id="face">${IC.face}<span>Entrar con Face ID</span></button><p class="o-con">o con tu contraseña</p>` : ""}
    <label class="lbl" for="pass">Contraseña</label><input class="campo" id="pass" type="password" autocomplete="current-password" required>
    <button class="btn ${f ? "sec" : "verde"}" id="entrar">Abrir</button><p class="error" id="err">${esc(msg)}</p></form>`;
  if (f) { $("#face").onclick = entrarFace; if (autoFace && !msg) setTimeout(entrarFace, 120); }
  if (!f || msg) setTimeout(() => $("#pass")?.focus(), 50);
  $("#f-bloqueo").onsubmit = async (e) => {
    e.preventDefault(); const b = $("#entrar"); b.disabled = true; b.textContent = "Abriendo…";
    try {
      const sobre = await leerSobre(), pass = $("#pass").value;
      const [kd, kl] = await Promise.all([derivar(pass, b64.dec(sobre.salt)), derivar(pass, SAL_LOCAL)]);
      await abrirCon(kd, kl, sobre);
    } catch { KEY = null; KEY_L = null; pantallaBloqueo("Contraseña incorrecta o sin conexión la primera vez", false); return; }
    const fg = faceGuardado();
    if (fg && PRF_K) { await guardarFace(fg.id, fg.sal, PRF_K, SAL_DATOS).catch(() => null); PRF_K = null; }
    else if (!fg && window.PublicKeyCredential && !localStorage.getItem(FACE + ".no")) setTimeout(ofrecerFace, 500);
  };
}

function avisoVersion() {
  if (document.querySelector(".nueva-version")) return;
  const b = document.createElement("button");
  b.className = "nueva-version"; b.type = "button"; b.textContent = "Nueva versión de Solvo · Actualizar";
  b.onclick = () => { b.textContent = "Actualizando…"; location.reload(); };
  document.body.append(b);
}

/* ============================== arranque ============================== */
(async () => {
  // Versiones nuevas: se buscan al volver a la app y cada 30 min; si llega una, sale el botón «Actualizar»
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    const habia = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (habia) avisoVersion(); });
    navigator.serviceWorker.register("sw.js").then((reg) => {
      const mirar = () => reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (!document.hidden) mirar(); });
      setInterval(mirar, 30 * 60000);
    }).catch(() => {});
  }
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (local && new URLSearchParams(location.search).has("dev")) {
    DEV = true; BASE = await (await fetch("../privado/datos.json")).json(); completarBase();
    if (new URLSearchParams(location.search).has("ejemplo")) L.gastos = (await (await fetch("../privado/ejemplo-gastos.json")).json());
    else await cargarLocal();
    render(true); return;
  }
  pantallaBloqueo();
})();
