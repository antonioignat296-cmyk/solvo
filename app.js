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
const pagos = () => [...BASE.pagos, ...L.extras].map((p) => ({ ...p, importe: L.reales && L.reales[p.id] != null ? L.reales[p.id] : p.importe, hecho: L.hechos[p.id] != null ? !!L.hechos[p.id] : !!p.hecho })).sort((a, b) => a.fecha.localeCompare(b.fecha));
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
function tabs(activa) {
  const t = [["inicio", "Inicio"], ["gastos", "Gastos"], ["deudas", "Deudas"], ["calendario", "Calendario"], ["mas", "Más"]];
  return `<nav class="tabs" aria-label="Secciones"><div class="in">${t.map(([id, n]) => `<a href="#${id}" class="${activa === id ? "on" : ""}" aria-current="${activa === id ? "page" : "false"}">${IC[id]}<span>${n}</span></a>`).join("")}</div></nav>`;
}

/* ============================== vistas ============================== */
/* ---------- piezas del estilo C ---------- */
const COLORES = ["#3D7BFF", "#E5533D", "#8A5CF6", "#14A876", "#E8892B", "#D9467C", "#2AA7B8", "#B8932A", "#5E6AD2", "#C0504D", "#3F9A4C", "#9B59B6", "#1F8FCF", "#A2643A", "#6B7C8F"];
function colorDe(id) { const d = BASE && [...BASE.deudas, ...L.nuevas].find((x) => x.id === id); if (d && d.color) return d.color; let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORES[h % COLORES.length]; }
const inicial = (n) => (String(n || "?").trim()[0] || "?").toUpperCase();
const logo = (id, nombre, ok = false, extra = "") => `<span class="logo ${ok ? "ok" : ""} ${extra}" style="background:${colorDe(id)}" aria-hidden="true">${ok ? "✓" : esc(inicial(nombre))}</span>`;
const DIAS_C = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const fDia = (s) => { const d = fecha(s); return `${DIAS_C[d.getDay()]} ${d.getDate()} ${MES_C[d.getMonth()]}`; };
function cuando(s) {
  const dias = Math.round((fecha(s) - fecha(hoyISO())) / 86400000);
  if (dias < 0) return ["aviso", "vencido"];
  if (dias === 0) return ["aviso", "hoy"];
  if (dias === 1) return ["", "mañana"];
  if (dias < 31) return ["", `en ${dias} días`];
  const d = fecha(s); return ["", `${MES_C[d.getMonth()]} ${d.getFullYear()}`];
}
function heroCifra(n) { const [e, d] = eur(n).replace(" €", "").split(","); return `${e}<small>,${d} €</small>`; }
function filaPago(p, attr = "data-pago") {
  const d = deuda(p.deuda), venc = !p.hecho && p.fecha < hoyISO(), [cc, ct] = p.hecho ? ["", "pagado"] : cuando(p.fecha);
  return `<button class="fila-c ${p.hecho ? "hecho" : ""} ${venc ? "vencido" : ""}" ${attr}="${p.id}">${logo(p.deuda, d ? d.nombre : p.concepto, p.hecho)}<span class="txt"><b>${esc(p.concepto)}</b><small>${venc ? "Vencido · " : ""}${fDia(p.fecha)}${p.nota ? " · " + esc(p.nota) : ""}</small></span><span class="im">${eur(p.importe)}<small class="${cc}">${ct}</small></span></button>`;
}
function filaMov(x) {
  const nom = x.nota || (x.tipo === "ingreso" ? "Ingreso" : x.tipo === "colchon" ? "Al colchón" : x.tipo === "prestamo" ? "Préstamo recibido" : cat(x.cat).nombre);
  const sub = `${x.revisar ? "Por revisar · " : ""}${x.tipo === "gasto" ? cat(x.cat).nombre : x.tipo === "ingreso" ? "Ingreso" : x.tipo === "prestamo" ? "Préstamo recibido: no cuenta" : "Ahorro"} · ${fDia(x.fecha)}`;
  return `<button class="fila-c" data-mov="${x.id}"><span class="logo cat-ico" aria-hidden="true">${icoCat(x.tipo === "gasto" ? x.cat : x.tipo)}</span><span class="txt"><b>${esc(nom)}</b><small${x.revisar ? ' style="color:var(--aviso)"' : ""}>${esc(sub)}</small></span><span class="im"${x.tipo === "ingreso" ? ' style="color:var(--saldado)"' : x.tipo === "prestamo" ? ' style="color:var(--paper-3)"' : ""}>${x.tipo === "ingreso" || x.tipo === "prestamo" ? "+" : "−"}${eur(x.importe)}</span></button>`;
}
function tarjetaComida() {
  const sem = semanaComida(), r = sem.limite ? sem.gastado / sem.limite : 0;
  const col = r > 1 ? "var(--inflado)" : r > 0.8 ? "var(--aviso)" : "var(--saldado)";
  return `<div class="card"><div class="fila"><p style="font:650 26px/1.1 var(--sans);letter-spacing:-0.03em" class="num">${eur0(sem.gastado)} <span class="meta" style="font:400 14px var(--sans);letter-spacing:0">de ${eur0(sem.limite)}</span></p>
    <span class="chip ${r > 1 ? "inflado" : r > 0.8 ? "aviso" : "saldado"}">${r > 1 ? "Te has pasado" : `Quedan ${eur0(sem.limite - sem.gastado)}`}</span></div>
    <div class="barra" style="height:6px;margin-top:12px"><i style="width:${Math.min(100, r * 100)}%;background:${col}"></i></div></div>`;
}

function filaFalta(x) {
  const [cc, ct] = cuando(x.fecha), attr = x.pago ? `data-pagar="${x.pago}"` : `data-fijo="${x.fijo}"`;
  const lg = x.pago ? logo(x.deuda, x.nombre) : `<span class="logo cat-ico" aria-hidden="true">${icoCat(presu().fijos.find((f) => f.id === x.fijo)?.cat || "casa")}</span>`;
  return `<button class="fila-c falta" ${attr}>${lg}<span class="txt"><b>${esc(x.nombre)}</b><small${cc ? ' style="color:var(--aviso)"' : ""}>${cc ? ct : fDia(x.fecha)}</small></span><span class="im">−${eur(x.importe)}<small${x.queda < 0 ? ' class="tachado" style="text-decoration:none"' : ""}>queda ${eur(x.queda)}</small></span></button>`;
}
let modoInicio = "mes";
function vInicio() {
  const r = resumen(), m = mesActual(), pend = pagos().filter((p) => !p.hecho);
  const pct = r.total ? Math.round((r.pagado / r.total) * 100) : 0;
  const juz = BASE.juicios.filter((j) => j.estado !== "Cerrado");
  const esMes = modoInicio === "mes", dr = esMes ? dineroReal(m) : null, valor = esMes ? (dr ? dr.disponible : m.quedan) : r.pendiente;
  const ini = BASE.persona.nombre.split(" ").slice(0, 2).map((x) => x[0]).join("");
  const movs = [...m.g].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado - a.creado).slice(0, 4);
  const cerradas = [...BASE.cerradas, ...deudas().filter((d) => L.saldadas[d.id]).map((d) => ({ nombre: d.nombre, detalle: `Saldada el ${fCorta(L.saldadas[d.id])}` }))];
  return `<div class="vista">
    <div class="topbar"><a class="avatar" href="#mas" aria-label="Más opciones">${esc(ini)}</a>
      <div class="conmuta" role="tablist" aria-label="Qué cifra ver">
        <button role="tab" data-modo="mes" class="${esMes ? "on" : ""}" aria-selected="${esMes}">Mes</button>
        <button role="tab" data-modo="deudas" class="${esMes ? "" : "on"}" aria-selected="${!esMes}">Deudas</button></div>
      <button class="avatar" data-accion="bloquear" aria-label="Bloquear la app">${IC.candado}</button></div>
    <section class="hero-c">
      <p class="lbl-h">${esMes ? (dr ? `Te queda para gastar · hasta el ${dr.fin.getDate()} ${MES_C[dr.fin.getMonth()]}` : `Te queda este mes · ${rangoCiclo(m.ym)}`) : "Te queda por pagar"}</p>
      <p class="cifra-c ${valor < 0 ? "neg" : ""}" data-contar="${valor.toFixed(2)}" ${esMes ? 'data-accion="desglose" role="button" tabindex="0" aria-label="Ver el cálculo"' : ""}>${heroCifra(valor)}</p>
      <p class="sub">${esMes && dr ? `Tienes ${eur(dr.saldo)} · faltan ${eur(dr.totalFalta)}</p><p class="sub" style="margin-top:2px">Este mes llevas ${eur(dr.diaADia)} del día a día` : esMes ? `${m.g.filter((x) => x.tipo === "ingreso" && !x.revisar).length > 1 ? "Ingresos" : "Nómina"} ${eur0(m.base)}${m.ingresos ? "" : " prevista"} · ya restados fijos, cuotas y colchón` : `Reclaman <span class="tachado">${eur0(r.reclaman)}</span> · ${pct} % pagado`}</p>
      ${dr ? `<p class="aldia">${eur(dr.alDia)} al día · ${dr.dias} días</p>` : ""}
      ${esMes ? `<div><button class="sync" data-accion="desglose" style="margin-right:6px">Ver el cálculo</button>` : "<div>"}
      ${L.bancos.length ? `<button class="sync" data-accion="actualizar-bancos">${actualizando ? "Actualizando bancos…" : `Bancos · ${hace(L.horaSync)} · Actualizar`}</button>` : ""}</div>
    </section>
    <nav class="accesos" aria-label="Acciones rápidas">
      <button class="acceso prin" data-accion="nuevo-gasto"><i>${IC.sumar}</i>Gasto</button>
      <button class="acceso" data-accion="pagar-siguiente"><i>${IC.hecho}</i>Pagar</button>
      <a class="acceso" href="#calendario"><i>${IC.calendario}</i>Plan</a>
      <a class="acceso" href="#mas/juicios"><i>${IC.balanza}</i>Juicios</a>
    </nav>
    ${(() => { const n = L.gastos.filter((x) => x.revisar).length; return n ? `<a class="card pulsable revisar-card" href="#gastos"><span class="num-r">${n}</span><span><b style="font-weight:600">${n === 1 ? "Un movimiento" : `${n} movimientos`} del banco por revisar</b><small class="meta" style="display:block">Toca para confirmar la categoría</small></span></a>` : ""; })()}
    ${dr ? `<div class="cab-lista"><h2>Lo que falta por pagar</h2><a href="#calendario">Plan</a></div>
    <div class="lista-c">${dr.falta.length ? dr.falta.map(filaFalta).join("") : `<p class="meta" style="padding:16px">Este mes ya no queda nada por pagar</p>`}</div>`
    : `<div class="cab-lista"><h2>Próximos pagos</h2><a href="#calendario">Ver todos</a></div>
    <div class="lista-c">${pend.slice(0, esMes ? 3 : 5).map((p) => filaPago(p, "data-pagar")).join("") || `<p class="meta" style="padding:16px">No queda nada pendiente</p>`}</div>`}
    ${esMes ? `
      <div class="cab-lista"><h2>Últimos movimientos</h2><a href="#gastos">Ver todo</a></div>
      <div class="lista-c">${movs.length ? movs.map(filaMov).join("") : `<div style="padding:14px 16px"><p style="font-weight:600">Aún no has apuntado nada este mes</p><p class="meta" style="margin-top:4px">Pulsa «Gasto» cuando pagues algo. Son tres segundos</p></div>`}</div>
      <div class="cab-lista"><h2>Comida esta semana</h2><a href="#gastos">Límites</a></div>
      ${tarjetaComida()}`
    : `
      ${juz.length ? `<div class="cab-lista"><h2>En el juzgado</h2><a href="#mas/juicios">Ver</a></div>
      <div class="lista-c">${juz.map((j) => `<a class="fila-c" href="#mas/juicios">${logo(j.deuda, j.nombre)}<span class="txt"><b>${esc(j.nombre)}</b><small>${esc(j.siguiente)}</small></span><span class="im">${j.reconocido != null ? eur0(j.reconocido) : "—"}<small class="tachado">${eur0(j.reclaman)}</small></span></a>`).join("")}</div>` : ""}
      <div class="cab-lista"><h2>Cerradas</h2></div>
      <div class="lista-c">${cerradas.map((c) => `<div class="fila-c">${logo(c.nombre, c.nombre, true)}<span class="txt"><b>${esc(c.nombre)}</b><small>${esc(c.detalle)}</small></span><span></span></div>`).join("")}</div>`}
    <div class="card" style="margin-top:26px"><p class="eti">La regla de oro</p><p style="font:650 20px/1.3 var(--sans);letter-spacing:-0.02em;margin-top:6px">Ningún préstamo nuevo. Ni para pagar otro</p></div>
  </div>`;
}

/* Hoja para confirmar un pago (desde Inicio) */
function hojaPagar(p) {
  const d = deuda(p.deuda);
  abrirHoja(`<div class="hoja-pago">${logo(p.deuda, d ? d.nombre : p.concepto, false, "grande")}
    <p class="eti">${p.hecho ? "Ya pagado" : `${fLarga(p.fecha)} · ${cuando(p.fecha)[1]}`}</p>
    <h2 style="font:650 20px/1.25 var(--sans);letter-spacing:-0.02em;margin-top:6px">${esc(p.concepto)}</h2>
    <p class="cifra-c">${heroCifra(p.importe)}</p>
    ${p.nota ? `<p class="meta">${esc(p.nota)}</p>` : ""}
    ${d && d.queHacer ? `<div class="card texto">${esc(d.queHacer)}</div>` : ""}
    <button class="btn ${p.hecho ? "sec" : "verde"}" id="ok">${p.hecho ? "Desmarcar, no está pagado" : "Ya lo he pagado"}</button>
    ${d ? `<a class="btn sec" href="#deudas/${d.id}">Ver la deuda</a>` : ""}</div>`, (h) => {
    $("#ok", h).onclick = async () => { cerrarHoja(); await marcarPago(p); };
  });
}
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

function anillo(gastado, total) {
  const r = 52, c = 2 * Math.PI * r, p = total > 0 ? Math.min(1, gastado / total) : 0;
  const color = p >= 1 ? "var(--inflado)" : p >= 0.8 ? "var(--aviso)" : "var(--saldado)";
  return `<svg class="anillo" viewBox="0 0 132 132" width="132" height="132" role="img" aria-label="Gastado ${Math.round(p * 100)} %"><circle cx="66" cy="66" r="${r}" fill="none" stroke="var(--sheet-top)" stroke-width="12"/><circle cx="66" cy="66" r="${r}" fill="none" stroke="${color}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 66 66)"/><text x="66" y="72" text-anchor="middle" font-size="26" fill="var(--paper)">${Math.round(p * 100)}%</text></svg>`;
}
function grafico(m) {
  const ant = (() => { const d = fecha(m.ym + "-01"); d.setMonth(d.getMonth() - 1); return mesActual(iso(d).slice(0, 7)); })();
  const cats = BASE.categorias.filter((c) => (m.porCat[c.id] || ant.porCat[c.id]));
  if (!cats.length) return `<p class="meta" style="padding:6px 2px">Cuando apuntes gastos verás aquí en qué se te va el dinero, comparado con el mes anterior.</p>`;
  const max = Math.max(...cats.map((c) => Math.max(m.porCat[c.id] || 0, ant.porCat[c.id] || 0)), 1);
  const rowH = 34, W = 340, left = 92, H = cats.length * rowH + 8;
  return `<svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gasto por categoría">${cats.map((c, i) => {
    const y = i * rowH + 6, a = m.porCat[c.id] || 0, b = ant.porCat[c.id] || 0, sx = (v) => ((W - left - 64) * v) / max;
    return `<text x="0" y="${y + 13}" font-size="12.5" fill="var(--paper-2)" font-family="var(--sans)">${esc(c.nombre)}</text>
      <rect x="${left}" y="${y + 2}" width="${Math.max(2, sx(a)).toFixed(1)}" height="10" rx="5" fill="var(--saldado)"/>
      <rect x="${left}" y="${y + 16}" width="${Math.max(2, sx(b)).toFixed(1)}" height="5" rx="2.5" fill="var(--paper-4)"/>
      <text x="${left + sx(a) + 8}" y="${y + 12}" font-size="12" fill="var(--paper)" font-family="var(--sans)">${eur0(a)}</text>`;
  }).join("")}</svg><div class="leyenda"><span><i style="background:var(--saldado)"></i>${MESES[fecha(m.ym + "-01").getMonth()]}</span><span><i style="background:var(--paper-4)"></i>mes anterior</span></div>`;
}
function vGastos() {
  const m = mesActual(), p = m.p, sem = semanaComida();
  const libres = Object.entries(p.limites);
  const variableTotal = libres.reduce((s, [, v]) => s + v, 0);
  const pendFijos = p.fijos.filter((f) => !m.g.some((x) => x.fijo === f.id));
  const porDia = {};
  [...m.g].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado - a.creado).forEach((x) => (porDia[x.fecha] ||= []).push(x));
  return `<div class="vista">
    <div class="cabecera"><div><p class="eti">Tu mes · ${rangoCiclo(m.ym)}</p><h1 class="titulo">Gastos</h1></div>${L.bancos.length ? `<button class="chip neutro" data-accion="actualizar-bancos" style="height:32px">${actualizando ? "Actualizando…" : "Actualizar"}</button>` : ""}</div>
    ${(() => { const rv = L.gastos.filter((x) => x.revisar).sort((a, b) => b.fecha.localeCompare(a.fecha)); return rv.length ? `<div class="cab-lista" style="margin-top:0"><h2>Por revisar · ${rv.length}</h2></div><p class="meta" style="margin:-4px 4px 10px">Del banco. Toca cada uno para confirmar la categoría: la próxima vez se apuntará solo</p><div class="lista-c" style="margin-bottom:14px">${rv.map(filaMov).join("")}</div>` : ""; })()}
    <div class="card anillo-wrap pulsable" data-accion="desglose" role="button" tabindex="0">${anillo(Object.values(m.porCat).reduce((s, v) => s + v, 0), variableTotal)}
      ${(() => { const dr = dineroReal(m); return dr ? `<div><p class="eti">Te queda para gastar</p><p class="cifra num" style="font: 650 36px/1 var(--sans);letter-spacing:-0.025em;margin:6px 0;color:${dr.disponible < 0 ? "var(--inflado)" : "var(--paper)"}">${eur0(dr.disponible)}</p><p class="meta">Tienes ${eur0(dr.saldo)} · faltan ${eur0(dr.totalFalta)} · ${eur(dr.alDia)} al día</p></div></div>` : ""; })() || `
      <div><p class="eti">Te quedan este mes</p><p class="cifra num" style="font: 650 36px/1 var(--sans);letter-spacing:-0.025em;margin:6px 0;color:${m.quedan < 0 ? "var(--inflado)" : "var(--paper)"}">${eur0(m.quedan)}</p>
      <p class="meta">Nómina ${eur0(m.base)}${m.ingresos ? "" : " (prevista)"} · fijos y deudas ya descontados</p></div></div>`}
    <div class="card" style="margin-top:10px"><div class="fila"><div><p class="eti">Comida esta semana</p><p style="font: 650 26px/1.1 var(--sans);letter-spacing:-0.025em;margin-top:4px" class="num">${eur0(sem.gastado)} <span class="meta" style="font:400 14px var(--sans)">de ${eur0(sem.limite)}</span></p></div>
      <span class="chip ${sem.gastado > sem.limite ? "inflado" : sem.gastado > sem.limite * 0.8 ? "aviso" : "saldado"}">${sem.gastado > sem.limite ? "Te has pasado" : `Quedan ${eur0(sem.limite - sem.gastado)}`}</span></div>
      <div class="barra" style="height:6px;margin-top:12px"><i style="width:${Math.min(100, (sem.gastado / sem.limite) * 100)}%;background:${sem.gastado > sem.limite ? "var(--inflado)" : sem.gastado > sem.limite * 0.8 ? "var(--aviso)" : "var(--saldado)"}"></i></div></div>
    ${pendFijos.length ? `<section class="seccion"><span class="eti">Fijos del mes · toca para apuntarlos</span><div class="lista">${pendFijos.map((f) => `<button class="item" data-fijo="${f.id}"><span class="check" aria-hidden="true"></span><span class="txt"><b>${esc(f.nombre)}</b><small>Hacia el día ${f.dia}</small></span><span class="imp">${eur(f.importe)}</span></button>`).join("")}</div></section>` : ""}
    <section class="seccion"><span class="eti">Límites del mes</span><div class="lista">${libres.map(([id, lim]) => {
      const g = m.porCat[id] || 0, r = lim ? g / lim : 0, col = r > 1 ? "var(--inflado)" : r > 0.8 ? "var(--aviso)" : "var(--saldado)";
      return `<div class="lim"><span class="ico">${icoCat(id)}</span><div class="fila"><b style="font-weight:500">${esc(cat(id).nombre)}</b><span class="num meta"><span style="color:var(--paper)">${eur0(g)}</span> / ${eur0(lim)}</span></div><div class="barra"><i style="width:${Math.min(100, r * 100)}%;background:${col}"></i></div></div>`;
    }).join("")}</div></section>
    <section class="seccion"><span class="eti">En qué se va</span><div class="card">${grafico(m)}</div></section>
    ${p.colchonMensual || colchonTotal() ? `<section class="seccion"><span class="eti">Colchón de ahorro</span><div class="card"><div class="fila"><p style="font: 650 28px/1 var(--sans);letter-spacing:-0.025em" class="num">${eur0(colchonTotal())}</p><span class="meta">meta ${eur0(p.colchonMeta)}</span></div><div class="barra" style="margin-top:12px"><i style="width:${Math.min(100, (colchonTotal() / p.colchonMeta) * 100)}%"></i></div><p class="meta" style="margin-top:8px">${eur0(p.colchonMensual)} al mes. No se toca para pagar deudas</p></div></section>` : ""}
    <section class="seccion"><span class="eti">Movimientos</span>${Object.keys(porDia).length ? Object.entries(porDia).map(([d, xs]) => `<p class="eti dia">${fLarga(d)}</p><div class="lista-c">${xs.map(filaMov).join("")}</div>`).join("") : `<div class="card"><p style="font: 650 22px/1.2 var(--sans);letter-spacing:-0.025em">Aún no has apuntado nada este mes</p><p class="meta" style="margin-top:6px">Pulsa el botón verde al pagar algo. Son tres segundos.</p></div>`}</section>
  </div><button class="fab" data-accion="nuevo-gasto" aria-label="Apuntar gasto">+</button>`;
}

const TIPO_ORDEN = ["juicio", "curso", "pequena", "vencida", "servicio", "dudosa"];
const TIPO_CHIP = { juicio: ["juzgado", "En el juzgado"], curso: ["saldado", "En curso"], pequena: ["aviso", "Pequeña"], vencida: ["inflado", "Vencida"], servicio: ["neutro", "Servicio"], dudosa: ["neutro", "Por confirmar"] };
let filtroDeudas = "todas";
function vDeudas() {
  const ds = deudas().sort((a, b) => TIPO_ORDEN.indexOf(a.tipo) - TIPO_ORDEN.indexOf(b.tipo));
  const f = [["todas", "Todas"], ["juicio", "En el juzgado"], ["vencida", "Vencidas"], ["pequena", "Pequeñas"], ["servicio", "Servicios"], ["saldadas", "Saldadas"]];
  const vis = ds.filter((d) => filtroDeudas === "todas" ? !L.saldadas[d.id] : filtroDeudas === "saldadas" ? L.saldadas[d.id] : d.tipo === filtroDeudas && !L.saldadas[d.id]);
  const r = resumen();
  return `<div class="vista">
    <div class="cabecera"><div><p class="eti">${r.vivas.length} deudas vivas</p><h1 class="titulo">Deudas</h1></div><button class="chip neutro" data-accion="nueva-deuda" style="height:32px">+ Añadir</button></div>
    <div class="card" style="margin-bottom:14px"><div class="fila"><div><p class="eti">Capital real</p><p style="font: 650 30px/1 var(--sans);letter-spacing:-0.025em;margin-top:6px" class="num">${eur0(r.capital)}</p></div><div style="text-align:right"><p class="eti">Te reclaman</p><p style="font: 650 22px/1 var(--sans);letter-spacing:-0.025em;margin-top:8px" class="tachado">${eur0(r.reclaman)}</p></div></div>
      <div class="barra inflado" style="margin-top:14px"><i class="capital" style="width:${(r.capital / Math.max(r.reclaman, 1)) * 100}%"></i></div>
      <div class="leyenda"><span><i style="background:var(--paper-4)"></i>Lo que te prestaron</span><span><i style="background:var(--inflado)"></i>Inflado: no se paga</span></div></div>
    <div class="filtros" role="tablist">${f.map(([id, n]) => `<button class="filtro ${filtroDeudas === id ? "on" : ""}" data-filtro="${id}">${n}</button>`).join("")}</div>
    ${vis.length ? `<div class="lista-c">${vis.map(filaDeuda).join("")}</div>` : `<div class="card"><p class="meta">Nada en este filtro.</p></div>`}
  </div>`;
}
function filaDeuda(d) {
  const ps = pagosDe(d.id), hechos = ps.filter((p) => p.hecho).reduce((s, p) => s + p.importe, 0), plan = ps.reduce((s, p) => s + p.importe, 0) || d.plan || 0;
  const [, chipT] = TIPO_CHIP[d.tipo] || TIPO_CHIP.dudosa, prox = ps.find((p) => !p.hecho), recl = d.reclaman || 0, sal = L.saldadas[d.id];
  const sub = sal ? `Saldada el ${fCorta(sal)}` : prox ? `${chipT} · próximo ${fCorta(prox.fecha)}` : `${chipT}${d.plan == null ? " · sin fecha aún" : ""}`;
  return `<a class="fila-c" href="#deudas/${d.id}">${logo(d.id, d.nombre, !!sal)}<span class="txt"><b>${esc(d.nombre)}</b><small${d.tipo === "juicio" && !sal ? ' style="color:var(--juzgado)"' : ""}>${esc(sub)}</small></span><span class="im">${d.plan != null ? eur0(plan) : "—"}${recl > (d.plan ?? recl) ? `<small class="tachado">${eur0(recl)}</small>` : hechos ? `<small>pagado ${eur0(hechos)}</small>` : ""}</span></a>`;
}
function vDeuda(id) {
  const d = deuda(id); if (!d) return vDeudas();
  const ps = pagosDe(id), hechos = ps.filter((p) => p.hecho).reduce((s, p) => s + p.importe, 0), plan = ps.reduce((s, p) => s + p.importe, 0);
  const j = BASE.juicios.find((x) => x.deuda === id);
  return `<div class="vista">
    <a class="volver" href="#deudas">‹ Deudas</a>
    <div class="resumen-c">${logo(id, d.nombre, !!L.saldadas[id], "grande")}<h1 class="titulo">${esc(d.nombre)}</h1><p class="meta" style="margin-top:6px">${esc(d.origen)}</p></div>
    <div class="card"><div class="trio">
      <div><p class="eti">Recibiste</p><p class="cifra num">${d.capital != null ? eur0(d.capital) : "?"}</p></div>
      <div><p class="eti">Reclaman</p><p class="cifra num tachado">${eur0(d.reclaman || 0)}</p><p class="meta">${esc(d.fechaDato || "")}</p></div>
      <div><p class="eti">Vas a pagar</p><p class="cifra num" style="color:var(--saldado)">${d.plan != null ? eur0(plan || d.plan) : "—"}</p></div></div>
      ${plan ? `<div class="barra"><i style="width:${(hechos / plan) * 100}%"></i></div><p class="meta" style="margin-top:8px">Pagado ${eur(hechos)} de ${eur(plan)}</p>` : ""}
    </div>
    ${j ? `<a class="card pulsable" href="#mas/juicios" style="display:block;margin-top:10px;text-decoration:none;color:inherit"><div class="fila"><span class="chip juzgado">Juicio ${esc(j.numero)}</span><span class="chev">›</span></div><p class="texto" style="margin-top:8px">${esc(j.siguiente)}</p></a>` : ""}
    ${ps.length ? `<section class="seccion"><span class="eti">Pagos del plan · toca para marcar</span><div class="lista-c">${ps.map((p) => filaPago(p)).join("")}</div></section>` : ""}
    <section class="seccion"><span class="eti">Situación</span><div class="card"><p class="texto">${esc(d.situacion || "—")}</p></div></section>
    <section class="seccion"><span class="eti">Qué hacer</span><div class="card"><p class="texto">${esc(d.queHacer || "—")}</p>${d.riesgo ? `<p class="meta" style="margin-top:10px">Riesgo: ${esc(d.riesgo)}</p>` : ""}${d.contacto ? `<p class="meta" style="margin-top:4px">Contacto: ${esc(d.contacto)}</p>` : ""}</div></section>
    <section class="seccion">
      <button class="btn sec" data-accion="pago-extra" data-id="${id}">Apuntar un pago</button>
      <button class="btn sec" data-accion="editar-deuda" data-id="${id}">Editar cifras y notas</button>
      ${L.saldadas[id] ? `<button class="btn peligro" data-accion="reabrir" data-id="${id}">Quitar «saldada»</button>` : `<button class="btn verde" data-accion="saldar" data-id="${id}">Marcar como saldada</button>`}
    </section>
  </div>`;
}

function vCalendario() {
  const ps = pagos(), meses = {};
  ps.forEach((p) => (meses[mesDe(p.fecha)] ||= []).push(p));
  const actual = mesDe(hoyISO());
  const fin = Object.keys(meses).filter((k) => meses[k].some((p) => !p.hecho)).pop();
  return `<div class="vista">
    <div class="cabecera"><div><p class="eti">Fin del plan · ${fin ? nombreMes(fin) : "terminado"}</p><h1 class="titulo">Calendario</h1></div></div>
    ${Object.entries(meses).map(([ym, xs]) => {
      const tot = xs.reduce((s, p) => s + p.importe, 0), h = xs.filter((p) => p.hecho).length;
      const todo = h === xs.length;
      return `<section class="mes ${ym === actual ? "actual" : ""}" id="m-${ym}"><div class="mes-cab"><h3>${nombreMes(ym)}</h3><span class="meta num">${todo ? `<span style="color:var(--saldado)">✓ hecho</span>` : `${h}/${xs.length} · ${eur0(tot)}`}</span></div><div class="lista-c">${xs.map((p) => filaPago(p)).join("")}</div></section>`;
    }).join("")}
  </div>`;
}

function vMas(sub) {
  if (sub === "juicios") return vJuicios();
  if (sub === "presupuesto") return vPresupuesto();
  if (sub === "reglas") return vReglas();
  if (sub === "ajustes") return vAjustes();
  if (sub === "bancos") return vBancos();
  const fila = (h, t, s) => `<a class="item" href="#mas/${h}" style="text-decoration:none;color:inherit"><span class="txt"><b>${t}</b><small>${s}</small></span><span class="chev">›</span></a>`;
  return `<div class="vista"><div class="cabecera"><div><p class="eti">Todo lo demás</p><h1 class="titulo">Más</h1></div></div>
    <div class="lista">${fila("juicios", "Juicios", `${BASE.juicios.length} procedimientos abiertos`)}${fila("bancos", "Bancos", L.bancos.length ? `${L.bancos.map((b) => b.banco).join(" y ")} · ${hace(L.horaSync)}` : "Conectar para apuntar los gastos solos")}${fila("presupuesto", "Presupuesto", "Nómina, gastos fijos, límites y colchón")}${fila("reglas", "Reglas y «qué hago si…»", "Para cuando llegue una carta, una llamada o una oferta")}${fila("ajustes", "Ajustes y copia de seguridad", "Bloquear, exportar e importar")}</div>
    <p class="meta" style="margin:18px 4px">Datos actualizados el ${fCorta(BASE.actualizado)}. Lo que apuntas se guarda cifrado en este iPhone.</p></div>`;
}
function vJuicios() {
  return `<div class="vista"><a class="volver" href="#mas">‹ Más</a><div class="cabecera" style="margin-top:0"><div><p class="eti">Procedimientos</p><h1 class="titulo">Juicios</h1></div></div>
    ${BASE.juicios.map((j) => `<div class="card"><div class="fila"><span class="chip juzgado">${esc(j.numero)} · ${esc(j.juzgado)}</span><span class="chip ${j.estado === "Parado" ? "neutro" : "saldado"}">${esc(j.estado)}</span></div>
      <h3 style="font: 650 24px/1.15 var(--sans);letter-spacing:-0.025em;margin-top:12px">${esc(j.nombre)}</h3>
      <div class="duo" style="margin-top:12px"><div><p class="eti">Reclaman</p><p class="tachado" style="font: 650 22px/1.1 var(--sans);letter-spacing:-0.025em;margin-top:4px">${eur0(j.reclaman)}</p></div><div><p class="eti">Reconoces</p><p style="font: 650 22px/1.1 var(--sans);letter-spacing:-0.025em;margin-top:4px;color:var(--saldado)">${j.reconocido != null ? eur0(j.reconocido) : "—"}</p></div></div>
      <div class="linea">${j.hitos.map(([f, t]) => `<div class="hito"><p style="font-weight:500">${esc(t)}</p><p class="meta">${fCorta(f)}</p></div>`).join("")}</div>
      <p class="eti" style="margin-top:6px">Ahora</p><p class="texto" style="margin-top:4px">${esc(j.siguiente)}</p></div>`).join("")}
    <a class="btn sec" href="https://seujudicial.justicia.gencat.cat/SJC/AppJava" target="_blank" rel="noopener">Abrir Mi carpeta judicial</a></div>`;
}
function vPresupuesto() {
  const p = presu(), libre = p.nomina - p.fijos.reduce((s, f) => s + f.importe, 0) - p.cuotaDeudas - p.colchonMensual;
  const campo = (k, v, label) => `<label class="lbl" for="p-${k}">${label}</label><input class="campo num" id="p-${k}" data-presu="${k}" inputmode="decimal" value="${String(v).replace(".", ",")}">`;
  return `<div class="vista"><a class="volver" href="#mas">‹ Más</a><div class="cabecera" style="margin-top:0"><div><p class="eti">Cada mes</p><h1 class="titulo">Presupuesto</h1></div></div>
    <div class="card"><p class="eti">Libre para el día a día</p><p style="font: 650 36px/1 var(--sans);letter-spacing:-0.025em;margin-top:6px" class="num">${eur0(libre)}</p><p class="meta" style="margin-top:6px">Nómina − fijos − deudas − colchón</p></div>
    <section class="seccion"><span class="eti">Ingresos y compromisos</span><div class="card" style="padding-top:2px">${campo("nomina", p.nomina, "Nómina neta")}${campo("diaCobro", p.diaCobro, "Día de cobro: ahí empieza tu mes")}${campo("cuotaDeudas", p.cuotaDeudas, "A deudas cada mes")}${campo("colchonMensual", p.colchonMensual, "Al colchón cada mes")}${campo("colchonMeta", p.colchonMeta, "Meta del colchón")}</div></section>
    <section class="seccion"><span class="eti">Gastos fijos</span><div class="card" style="padding-top:2px">${p.fijos.map((f) => `<label class="lbl" for="f-${f.id}">${esc(f.nombre)}</label><input class="campo num" id="f-${f.id}" data-fijo-ed="${f.id}" inputmode="decimal" value="${String(f.importe).replace(".", ",")}">`).join("")}</div></section>
    <section class="seccion"><span class="eti">Límites por categoría</span><div class="card" style="padding-top:2px">${Object.entries(p.limites).map(([k, v]) => `<label class="lbl" for="l-${k}">${esc(cat(k).nombre)}</label><input class="campo num" id="l-${k}" data-limite="${k}" inputmode="decimal" value="${String(v).replace(".", ",")}">`).join("")}</div></section>
    <button class="btn verde" data-accion="guardar-presu">Guardar</button></div>`;
}
function vReglas() {
  return `<div class="vista"><a class="volver" href="#mas">‹ Más</a><div class="cabecera" style="margin-top:0"><div><p class="eti">Para no volver atrás</p><h1 class="titulo">Reglas</h1></div></div>
    <div class="lista">${BASE.reglas.map((r, i) => `<div class="item" style="align-items:flex-start"><span style="font: 650 22px/1 var(--sans);letter-spacing:-0.025em;color:var(--saldado);width:22px">${i + 1}</span><span class="txt"><b style="white-space:normal;font-weight:500">${esc(r)}</b></span></div>`).join("")}</div>
    <section class="seccion"><span class="eti">Qué hago si…</span><div class="lista">${BASE.situaciones.map((s) => `<details class="regla"><summary>${esc(s.titulo)}</summary><ol>${s.pasos.map((p) => `<li>${esc(p)}</li>`).join("")}</ol></details>`).join("")}</div></section></div>`;
}
function vAjustes() {
  return `<div class="vista"><a class="volver" href="#mas">‹ Más</a><div class="cabecera" style="margin-top:0"><div><p class="eti">Tus datos</p><h1 class="titulo">Ajustes</h1></div></div>
    <div class="card"><p class="texto">Lo que apuntas (gastos, pagos hechos y cambios) se guarda cifrado en este iPhone. Haz una copia de vez en cuando y guárdala en iCloud: si cambias de móvil, la importas y lo recuperas todo.</p>
      <button class="btn" data-accion="exportar">Exportar copia de seguridad</button>
      <label class="btn sec" style="cursor:pointer">Importar copia<input type="file" accept=".json,application/json" data-accion="importar" hidden></label></div>
    <section class="seccion"><span class="eti">Face ID</span><div class="card"><p class="texto">${faceGuardado() ? "Activado: Solvo se abre con tu cara. La contraseña sigue sirviendo por si acaso" : "Abre Solvo con tu cara en vez de escribir la contraseña. Necesita iOS 18 o posterior"}</p>
      ${faceGuardado() ? `<button class="btn sec" data-accion="quitar-face">Desactivar Face ID</button>` : `<button class="btn verde" data-accion="activar-face">${IC.face} Activar Face ID</button>`}</div></section>
    <section class="seccion"><button class="btn sec" data-accion="bloquear">Bloquear ahora</button>
      <button class="btn peligro" data-accion="borrar">Borrar los datos de este iPhone</button></section>
    <p class="meta" style="margin:18px 4px">Solvo · versión 1 · ${DEV ? "modo de prueba" : "datos cifrados"}</p></div>`;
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

function importarMovimientos(cuentas) {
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
      L.gastos.push({ id: "b" + uid(), tipo: "gasto", cat: s.cat, importe: imp, nota: f ? f.nombre : tituloMov(m), fecha: m.fecha, creado: Date.now(), fijo: f ? f.id : null, origen: "banco", banco: clave, original: texto.slice(0, 140), revisar: !s.seguro });
      res.nuevos++; if (!s.seguro) res.revisar++;
    } else {
      const c = claseIngreso(texto, imp);
      L.gastos.push({ id: "b" + uid(), tipo: c.tipo, cat: null, importe: imp, nota: c.nota || tituloMov(m), fecha: m.fecha, creado: Date.now(), origen: "banco", banco: clave, original: texto.slice(0, 140), revisar: c.revisar });
      res.nuevos++; if (c.revisar) res.revisar++;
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

function vBancos() {
  const listo = !!(BASE.banco && BASE.banco.url), disp = bancosDisp();
  const cuentas = L.bancos.flatMap((b) => b.cuentas.map((c) => ({ b, c })));
  const total = cuentas.reduce((s, { c }) => s + (L.saldos[c.uid] ? L.saldos[c.uid].saldo : 0), 0);
  return `<div class="vista"><a class="volver" href="#mas">‹ Más</a>
    <div class="cabecera" style="margin-top:0"><div><p class="eti">Solo lectura · nunca puede pagar</p><h1 class="titulo">Bancos</h1></div></div>
    ${!listo ? `<div class="card"><p class="texto">Falta terminar la conexión con los bancos. Cuando esté, aquí podrás conectar ${Object.values(disp).join(" y ") || "tus bancos"}</p></div>` : ""}
    ${cuentas.length ? `<div class="resumen-c"><p class="meta">Saldo en tus cuentas</p><p class="cifra-c">${heroCifra(total)}</p><p class="meta">Actualizado ${hace(L.horaSync)}</p></div>
      <div class="lista-c">${cuentas.map(({ b, c }) => { const dias = Math.ceil((new Date(b.valido_hasta) - Date.now()) / 86400000);
        return `<div class="fila-c">${logo(normal(b.banco), b.banco)}<span class="txt"><b>${esc(b.banco)}${c.nombre ? ` · ${esc(c.nombre)}` : ""}</b><small${dias < 15 ? ' style="color:var(--aviso)"' : ""}>${esc(ibanCorto(c.iban))} · ${dias > 0 ? `permiso ${dias} días más` : "permiso caducado"}</small></span><span class="im">${L.saldos[c.uid] ? eur(L.saldos[c.uid].saldo) : "—"}</span></div>`; }).join("")}</div>
      <button class="btn verde" data-accion="actualizar-bancos" ${actualizando ? "disabled" : ""}>${actualizando ? "Actualizando…" : "Actualizar ahora"}</button>` : ""}
    ${listo ? Object.entries(disp).map(([k, n]) => `<button class="btn sec" data-accion="conectar-banco" data-id="${k}">${L.bancos.some((b) => normal(b.banco) === normal(n)) ? `Renovar el permiso de ${esc(n)}` : `Conectar ${esc(n)}`}</button>`).join("") : ""}
    ${L.pendiente ? `<button class="btn sec" data-accion="recoger-banco">Terminar la conexión pendiente</button>` : ""}
    <section class="seccion"><span class="eti">Cómo funciona</span><div class="card"><p class="texto">Al pulsar «Actualizar», Solvo trae los movimientos desde el inicio de tu mes. Las compras se apuntan solas con su categoría, los pagos del plan se marcan como hechos y los traspasos entre tus cuentas se ignoran. Lo dudoso queda en Gastos › Por revisar. El permiso dura 180 días: después, «Renovar»</p></div></section>
    ${L.bancos.length ? `<button class="btn peligro" data-accion="quitar-bancos">Desconectar los bancos</button>` : ""}
  </div>`;
}

/* ============================== desglose del mes y diagnóstico ============================== */
function hojaDesglose() {
  const m = mesActual(), p = m.p;
  const variables = m.gastado - m.fijosApuntados, colchonLinea = m.colchon + Math.max(0, p.colchonMensual - m.colchon);
  const ingresosOk = m.g.filter((x) => x.tipo === "ingreso" && !x.revisar), ingresosRev = m.g.filter((x) => x.tipo === "ingreso" && x.revisar);
  const cuotas = pagos().filter((x) => cicloDe(x.fecha) === m.ym);
  const porCat = {};
  m.g.filter((x) => x.tipo === "gasto" && !x.fijo).forEach((x) => { porCat[x.cat] = (porCat[x.cat] || 0) + x.importe; });
  const delBanco = m.g.filter((x) => x.tipo === "gasto" && !x.fijo && x.origen === "banco").length;
  const dr = dineroReal(m);
  const det = (filas) => `<div class="des-det">${filas.map(([a, b]) => `<div class="fila"><span>${a}</span><span class="num">${b}</span></div>`).join("")}</div>`;
  const linea = (t, v, signo, filas) => `<div class="des-linea"><div class="fila"><b>${t}</b><b class="num">${signo}${eur(v)}</b></div>${filas && filas.length ? det(filas) : ""}</div>`;
  abrirHoja(`<p class="eti">Tu mes · ${rangoCiclo(m.ym)}</p><h2 style="font:650 24px/1.2 var(--sans);letter-spacing:-0.02em;margin:6px 0 14px">Así sale la cifra</h2>
    ${dr ? `<p class="eti" style="margin:4px 0 2px">Con el dinero de tus cuentas</p>
      ${linea("Tienes ahora", dr.saldo, "", [...L.bancos.flatMap((b) => b.cuentas.map((c) => [`${esc(b.banco)}${c.nombre ? ` · ${esc(c.nombre)}` : ""}`, L.saldos[c.uid] ? eur(L.saldos[c.uid].saldo) : "—"])), [`Actualizado ${hace(L.horaSync)}`, ""]])}
      ${linea("Falta por pagar este mes", dr.totalFalta, "−", dr.falta.map((x) => [`${esc(x.nombre)} · ${fCorta(x.fecha)}`, eur(x.importe)]))}
      <div class="des-total fila"><b>Te queda para gastar</b><b class="num" style="color:${dr.disponible < 0 ? "var(--inflado)" : "var(--saldado)"}">${eur(dr.disponible)}</b></div>
      <p class="meta" style="margin:4px 0 0">${eur(dr.alDia)} al día durante ${dr.dias} días, hasta el ${dr.fin.getDate()} ${MES_C[dr.fin.getMonth()]}</p>
      <p class="eti" style="margin:26px 0 2px">Presupuesto del mes</p>` : ""}
    ${linea("Entra", m.base, "+", [...(ingresosOk.length ? ingresosOk.map((x) => [`${esc(x.nota || "Ingreso")} · ${fCorta(x.fecha)}`, eur(x.importe)]) : [["Nómina prevista (aún no ha llegado)", eur(p.nomina)]]),
      ...(ingresosRev.length ? [[`<span style="color:var(--aviso)">${ingresosRev.length} ingreso(s) por revisar: no cuentan hasta confirmarlos</span>`, `<span style="color:var(--aviso)">${eur(ingresosRev.reduce((s, x) => s + x.importe, 0))}</span>`]] : [])])}
    ${linea("Gastos fijos", m.fijos, "−", p.fijos.map((f) => [`${esc(f.nombre)}${m.g.some((x) => x.fijo === f.id) ? " ✓" : " · pendiente"}`, eur(f.importe)]))}
    ${linea("Cuotas de deudas de este mes", m.deudasMes, "−", cuotas.map((x) => [`${esc(x.concepto)} · ${fCorta(x.fecha)}${x.hecho ? " ✓" : ""}`, eur(x.importe)]))}
    ${colchonLinea === 0 ? "" : linea("Colchón", colchonLinea, "−", [[m.colchon ? `Guardado ${eur(m.colchon)}` : "Previsto este mes", eur(p.colchonMensual)]])}
    ${linea("Gastos del día a día", variables, "−", [...Object.entries(porCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => [esc(cat(c).nombre), eur(v)]), ...(delBanco ? [[`${delBanco} vienen del banco`, ""]] : [])])}
    <div class="des-total fila"><b>${dr ? "Resultado del presupuesto" : "Te queda"}</b><b class="num" style="color:${m.quedan < 0 ? "var(--inflado)" : "var(--saldado)"}">${eur(m.quedan)}</b></div>
    ${L.bancos.length ? `<button class="btn sec" data-accion="diagnostico">Enviar diagnóstico a Claude</button><p class="meta" style="margin-top:8px">Va cifrado: solo se puede abrir en el Mac de Antonio</p>` : ""}`);
}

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
  const [ruta, sub] = (location.hash.slice(1) || "inicio").split("/");
  const vistas = { inicio: vInicio, gastos: vGastos, deudas: () => (sub ? vDeuda(sub) : vDeudas()), calendario: vCalendario, mas: () => vMas(sub) };
  const html = (vistas[ruta] || vInicio)();
  $("#app").classList.toggle("quieto", !entrada);
  $("#app").innerHTML = html + tabs(vistas[ruta] ? ruta : "inicio");
  animarCifras();
  if (ruta === "calendario" && !sub) { const el = document.getElementById("m-" + mesDe(hoyISO())); if (el) el.scrollIntoView({ block: "start" }); }
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-accion],[data-pago],[data-pagar],[data-modo],[data-filtro],[data-fijo],[data-mov]"); if (!t || !BASE) return;
  if (t.dataset.modo) { modoInicio = t.dataset.modo; render(); return; }
  if (t.dataset.pagar) { hojaPagar(pagos().find((x) => x.id === t.dataset.pagar)); return; }
  if (t.dataset.filtro) { filtroDeudas = t.dataset.filtro; render(); return; }
  if (t.dataset.pago) { await marcarPago(pagos().find((x) => x.id === t.dataset.pago)); return; }
  if (t.dataset.fijo) { const f = presu().fijos.find((x) => x.id === t.dataset.fijo); hojaGasto({ tipo: "gasto", cat: f.cat, importe: f.importe, nota: f.nombre, fijo: f.id }); return; }
  if (t.dataset.mov) { const g = L.gastos.find((x) => x.id === t.dataset.mov); hojaGasto(g); return; }
  const a = t.dataset.accion, id = t.dataset.id;
  if (a === "activar-face") { cerrarHoja(); activarFace(); return; }
  if (a === "no-face") { try { localStorage.setItem(FACE + ".no", "1"); } catch {} cerrarHoja(); return; }
  if (a === "quitar-face") { localStorage.removeItem(FACE); render(); toast("Face ID desactivado"); return; }
  if (a === "nuevo-gasto") hojaGasto();
  if (a === "desglose") hojaDesglose();
  if (a === "diagnostico") enviarDiagnostico();
  if (a === "conectar-banco") conectarBanco(id);
  if (a === "recoger-banco") recogerBanco();
  if (a === "actualizar-bancos") actualizarBancos();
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
  if (a === "exportar") {
    const sobre = DEV ? L : await cifrar(KEY_L, L);
    const blob = new Blob([JSON.stringify({ solvo: 1, fecha: hoyISO(), datos: sobre })], { type: "application/json" });
    const url = URL.createObjectURL(blob), aEl = document.createElement("a"); aEl.href = url; aEl.download = `solvo-copia-${hoyISO()}.json`; aEl.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  if (a === "borrar") { if (confirm("Se borrarán los gastos y pagos apuntados en este iPhone. ¿Seguro?")) { localStorage.removeItem(LOCAL_KEY); sessionStorage.removeItem(LOCAL_KEY); location.reload(); } }
});
document.addEventListener("change", async (e) => {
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
});
function trasAbrir() {
  repasarTraspasos().then(repasarReglas).then(repasarV4);
  if (L.pendiente) recogerBanco(true);
  else if (L.bancos.length && (!L.horaSync || Date.now() - new Date(L.horaSync) > 3 * 3600000)) actualizarBancos(true);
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
