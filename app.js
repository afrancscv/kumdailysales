import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY, STAFF_EMAIL_DOMAIN, HC_ZERO_RATES } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const peso = (v) => (num(v) < 0 ? "-₱" : "₱") + Math.abs(num(v)).toLocaleString("en-PH", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const manilaDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(d);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const timeOf = (ts) => new Date(ts).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" });
const dateTimeOf = (ts) => new Date(ts).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const niceDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-PH", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const errMsg = (e) => (e?.message || String(e)).replace(/^.*?ERROR:\s*/i, "");

function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast show" + (bad ? " bad" : "");
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = "toast"), 3200);
}
function show(id) {
  $$(".screen").forEach((s) => s.classList.add("hidden"));
  $$(".view").forEach((s) => s.classList.add("hidden"));
  if (id) $(id).classList.remove("hidden");
}
async function fetchAll(build) {
  const out = []; let from = 0;
  for (;;) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
    from += 1000;
  }
}

/* ---------- payment types (match the KUM Daily Report columns, plus Salmon) ---------- */
const SIGNED = ["Signed", "Not Signed"];
const SUCCESS = ["Success", "Failed"];
const HC_TERMS = ["6 months", "9 months", "12 months", "18 months"];
const METHODS = {
  "Cash": { fields: [] },
  "HC Standard": { fields: ["status"], status: SIGNED },
  "HC 0% Electronics": { fields: ["terms", "status"], terms: HC_TERMS, status: SIGNED },
  "HC 0% Non-Electronics": { fields: ["terms", "status"], terms: HC_TERMS, status: SIGNED },
  "Tonik": { fields: ["status"], status: SIGNED },
  "Skyro": { fields: ["status"], status: SIGNED },
  "Salmon": { fields: ["terms", "status", "remarks"], terms: ["3 months", "6 months", "9 months", "12 months", "18 months", "24 months"], status: ["Approved", "Pending", "Declined"] },
  "GCash": { fields: ["reference", "status"], status: SUCCESS },
  "Online Transfer": { fields: ["account_name", "account_last4", "reference", "status"], status: SUCCESS },
  "Credit Card": { fields: ["account_name", "account_last4", "reference", "remarks"] },
  "Others": { fields: ["remarks"] },
};
const FIELD_LABEL = { terms: "Terms", status: "Status", reference: "Reference #", account_name: "Account name", account_last4: "Acct # (last 4)", remarks: "Remarks" };
const hcNet = (p) => num(p.amount) * (1 - (HC_ZERO_RATES[p.terms] ?? 0));

/* ---------- state ---------- */
const S = { user: null, me: null, branches: [], products: [], branchPrices: new Map(), priceBranch: null, editingId: null, view: "log", dayCache: null, dash: null };
const isAdmin = () => S.me?.role === "admin";

/* ---------- auth flow ---------- */
async function boot() {
  show("#screen-loading");
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  S.user = session.user;
  await afterPassword();
}
function showLogin() {
  $("#tabs").classList.add("hidden"); $("#who").classList.add("hidden");
  $("#login-err").textContent = "";
  show("#screen-login");
  $("#login-eid").focus();
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true; $("#login-err").textContent = "";
  const eid = $("#login-eid").value.trim().toLowerCase();
  const { data, error } = await sb.auth.signInWithPassword({ email: eid + STAFF_EMAIL_DOMAIN, password: $("#login-pw").value });
  btn.disabled = false;
  if (error) { $("#login-err").textContent = /invalid/i.test(error.message) ? "Wrong Employee ID or password." : error.message; return; }
  $("#login-pw").value = "";
  S.user = data.user;
  await afterPassword();
});

let mfaFactorId = null, mfaEnrolling = false;
async function afterPassword() {
  const { data: aal, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) return showLogin();
  if (aal.currentLevel === "aal2") return afterMfa();
  const { data: f } = await sb.auth.mfa.listFactors();
  const verified = (f?.totp || []).find((x) => x.status === "verified");
  $("#mfa-err").textContent = ""; $("#mfa-code").value = "";
  if (verified) {
    mfaFactorId = verified.id; mfaEnrolling = false;
    $("#mfa-enroll").classList.add("hidden");
  } else {
    for (const x of f?.all || []) if (x.status !== "verified") await sb.auth.mfa.unenroll({ factorId: x.id });
    const { data: en, error: ee } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator " + Date.now() });
    if (ee) { $("#mfa-err").textContent = ee.message; }
    else {
      mfaFactorId = en.id; mfaEnrolling = true;
      $("#mfa-qr").src = en.totp.qr_code;
      $("#mfa-secret").textContent = en.totp.secret;
      $("#mfa-enroll").classList.remove("hidden");
    }
  }
  show("#screen-mfa");
  $("#mfa-code").focus();
}
$("#mfa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true; $("#mfa-err").textContent = "";
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: mfaFactorId, code: $("#mfa-code").value.trim() });
  btn.disabled = false;
  if (error) { $("#mfa-err").textContent = /invalid|expired/i.test(error.message) ? "That code didn't work. Try the newest one." : error.message; return; }
  await afterMfa();
});

async function afterMfa() {
  const { data: { user } } = await sb.auth.getUser();
  S.user = user;
  const { data: me } = await sb.from("staff").select("*").eq("user_id", user.id).maybeSingle();
  if (!me || !me.active) { show("#screen-denied"); return; }
  S.me = me;
  if (me.must_change_password) { $("#pw-err").textContent = ""; show("#screen-pw"); return; }
  await startApp();
}
$("#pw-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const a = $("#pw-1").value, b = $("#pw-2").value;
  if (a.length < 10) return ($("#pw-err").textContent = "Use at least 10 characters.");
  if (a !== b) return ($("#pw-err").textContent = "The two passwords don't match.");
  const btn = e.submitter; btn.disabled = true;
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) { btn.disabled = false; $("#pw-err").textContent = error.message; return; }
  await sb.rpc("staff_password_changed");
  btn.disabled = false; $("#pw-1").value = $("#pw-2").value = "";
  S.me.must_change_password = false;
  toast("Password saved.");
  await startApp();
});

async function logout() { await sb.auth.signOut(); S.me = null; S.user = null; showLogin(); }
$("#logout").addEventListener("click", logout);
$$(".js-logout").forEach((b) => b.addEventListener("click", logout));

/* ---------- app shell ---------- */
async function startApp() {
  $("#who-name").textContent = (S.me.full_name || S.me.employee_id) + (isAdmin() ? " · Admin" : " · " + S.me.branch);
  $("#who").classList.remove("hidden"); $("#tabs").classList.remove("hidden");
  $$(".admin-only").forEach((el) => el.classList.toggle("hidden", !isAdmin()));

  const [{ data: br }, products] = await Promise.all([
    sb.from("branches").select("name,sort").order("sort"),
    fetchAll(() => sb.from("products").select("id,name,price").eq("active", true).order("name")),
  ]);
  S.branches = (br || []).map((b) => b.name);
  S.products = products;
  $("#product-list").innerHTML = products.map((p) => `<option value="${esc(p.name)}">`).join("");

  const opts = S.branches.map((b) => `<option>${esc(b)}</option>`).join("");
  for (const id of ["#s-branch", "#d-branch"]) {
    const sel = $(id);
    sel.innerHTML = opts;
    if (!isAdmin()) { sel.value = S.me.branch; sel.disabled = true; }
    else if (store.get("kh-branch") && S.branches.includes(store.get("kh-branch"))) sel.value = store.get("kh-branch");
  }
  $("#r-f-branch").innerHTML = `<option value="">All branches</option>` + opts;

  const today = manilaDate();
  $("#s-date").value = today; $("#d-date").value = today;
  if (!isAdmin()) { $("#s-date").min = addDays(today, -1); $("#s-date").max = today; }
  setRange("today");
  resetSaleForm();
  go(isAdmin() ? "dash" : "log");
}
$$(".tab").forEach((t) => t.addEventListener("click", () => go(t.dataset.view)));
function go(view) {
  if (!isAdmin() && (view === "dash" || view === "audit")) view = "log";
  S.view = view;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
  show("#view-" + view);
  if (view === "day") loadDay();
  if (view === "dash") loadDash();
  if (view === "audit") loadAudit();
  window.scrollTo({ top: 0 });
}

/* ---------- prices per branch ---------- */
async function ensureBranchPrices(branch) {
  if (S.priceBranch === branch) return;
  const rows = await fetchAll(() => sb.from("stock").select("product_id,price").eq("branch", branch).not("price", "is", null));
  S.branchPrices = new Map(rows.map((r) => [r.product_id, r.price]));
  S.priceBranch = branch;
}
const findProduct = (name) => { const n = name.trim().toLowerCase(); return S.products.find((p) => p.name.toLowerCase() === n); };
const priceFor = (p) => S.branchPrices.get(p.id) ?? p.price;

/* ---------- LOG A SALE ---------- */
function itemRow(it = {}) {
  const row = document.createElement("div");
  row.className = "row item";
  const free = it.srp !== undefined && num(it.srp) === 0 && it.description;
  row.innerHTML = `
    <label>Item description<input class="i-desc" list="product-list" maxlength="120" required placeholder="Model / item" value="${esc(it.description || "")}"></label>
    <label>Qty<input class="i-qty" type="number" min="1" max="999" step="1" required value="${esc(it.qty ?? 1)}"></label>
    <label>SRP (each)<input class="i-srp" type="number" min="0" step="0.01" required value="${it.srp ?? ""}" ${free ? "readonly" : ""}></label>
    <label class="free"><input type="checkbox" class="i-free" ${free ? "checked" : ""}> Freebie</label>
    <button type="button" class="x" title="Remove">×</button>`;
  row.dataset.pid = it.product_id ?? "";
  const desc = $(".i-desc", row), srp = $(".i-srp", row), freeBox = $(".i-free", row);
  desc.addEventListener("change", () => {
    const p = findProduct(desc.value);
    row.dataset.pid = p ? p.id : "";
    if (p) desc.value = p.name;
    if (p && !freeBox.checked && (srp.value === "" || srp.dataset.auto === "1")) { srp.value = priceFor(p); srp.dataset.auto = "1"; }
    recalc();
  });
  srp.addEventListener("input", () => { srp.dataset.auto = ""; recalc(); });
  $(".i-qty", row).addEventListener("input", recalc);
  freeBox.addEventListener("change", () => {
    if (freeBox.checked) { srp.dataset.prev = srp.value; srp.value = 0; srp.readOnly = true; }
    else { srp.readOnly = false; srp.value = srp.dataset.prev || ""; }
    recalc();
  });
  $(".x", row).addEventListener("click", () => { row.remove(); if (!$$("#items .row").length) $("#items").append(itemRow()); recalc(); });
  return row;
}
function payRow(method, p = {}) {
  const def = METHODS[method];
  const row = document.createElement("div");
  row.className = "row pay"; row.dataset.method = method;
  let html = `<div class="pay-tag">${esc(method)}</div>
    <label>Amount<input class="p-amount" type="number" min="0.01" step="0.01" required value="${p.amount ?? ""}"></label>`;
  for (const f of def.fields) {
    const v = p[f] ?? "";
    const label = f === "account_name" && method === "Credit Card" ? "Customer's name" : FIELD_LABEL[f];
    if (f === "terms" || f === "status") {
      const list = def[f];
      html += `<label>${label}<select class="p-${f}" ${f === "terms" ? "required" : ""}><option value="">—</option>${list.map((o) => `<option ${o.toLowerCase() === String(v).toLowerCase() ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
    } else if (f === "account_last4") {
      html += `<label>${label}<input class="p-${f}" maxlength="4" inputmode="numeric" pattern="[0-9]{4}" placeholder="1234" value="${esc(v)}"></label>`;
    } else {
      html += `<label>${label}<input class="p-${f}" maxlength="${f === "remarks" ? 200 : 80}" value="${esc(v)}"></label>`;
    }
  }
  html += `<button type="button" class="x" title="Remove">×</button>`;
  row.innerHTML = html;
  $(".p-amount", row).addEventListener("input", recalc);
  $(".x", row).addEventListener("click", () => { row.remove(); recalc(); });
  return row;
}
$("#pay-add").innerHTML = Object.keys(METHODS).map((m) => `<button type="button" data-m="${esc(m)}">+ ${esc(m)}</button>`).join("");
$("#pay-add").addEventListener("click", (e) => {
  const m = e.target.dataset?.m; if (!m) return;
  const row = payRow(m);
  // pre-fill the remaining balance as a convenience
  const left = calc().gross - calc().paid;
  if (left > 0) $(".p-amount", row).value = Math.round(left * 100) / 100;
  $("#payments").append(row); recalc();
  $(".p-amount", row).focus();
});
$("#add-item").addEventListener("click", () => { const r = itemRow(); $("#items").append(r); $(".i-desc", r).focus(); });
$("#s-branch").addEventListener("change", async () => { store.set("kh-branch", $("#s-branch").value); await ensureBranchPrices($("#s-branch").value); });

function calc() {
  let gross = 0, paid = 0;
  $$("#items .row").forEach((r) => (gross += num($(".i-qty", r).value) * num($(".i-srp", r).value)));
  $$("#payments .row").forEach((r) => (paid += num($(".p-amount", r).value)));
  return { gross, paid };
}
function recalc() {
  const { gross, paid } = calc();
  $("#t-gross").textContent = peso(gross); $("#t-paid").textContent = peso(paid);
  const d = paid - gross;
  $("#t-diff").textContent = (d > 0 ? "+" : "") + peso(d);
  $("#diff-note").textContent = Math.abs(d) < 0.005 ? "" : d > 0
    ? "Payments are higher than SRP — normal for financed amounts (e.g. Home Credit balance with interest)."
    : "Payments are lower than SRP. Add the rest of the payment if it isn't a discount.";
}
function resetSaleForm() {
  S.editingId = null;
  $("#sale-title").textContent = "Log a sale";
  $("#sale-cancel-edit").classList.add("hidden");
  $("#sale-save").textContent = "Save sale";
  for (const id of ["#s-or", "#s-kyte", "#s-customer", "#s-remarks"]) $(id).value = "";
  $("#items").innerHTML = ""; $("#items").append(itemRow());
  $("#payments").innerHTML = "";
  $("#sale-msg").textContent = "";
  ensureBranchPrices($("#s-branch").value).catch(() => {});
  recalc();
}
$("#sale-cancel-edit").addEventListener("click", () => { resetSaleForm(); go("day"); });

async function editSale(s) {
  S.editingId = s.id;
  $("#sale-title").textContent = `Edit sale #${s.id}`;
  $("#sale-cancel-edit").classList.remove("hidden");
  $("#sale-save").textContent = "Save changes";
  $("#s-date").value = s.sale_date; $("#s-branch").value = s.branch;
  $("#s-or").value = s.bir_or; $("#s-kyte").value = s.kyte_no; $("#s-customer").value = s.customer_name; $("#s-remarks").value = s.remarks;
  await ensureBranchPrices(s.branch).catch(() => {});
  $("#items").innerHTML = "";
  s.sale_items.sort((a, b) => a.id - b.id).forEach((it) => $("#items").append(itemRow(it)));
  $("#payments").innerHTML = "";
  s.sale_payments.sort((a, b) => a.id - b.id).forEach((p) => METHODS[p.method] && $("#payments").append(payRow(p.method, p)));
  $("#sale-msg").textContent = "";
  recalc();
  S.view = "log";
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === "log"));
  show("#view-log"); window.scrollTo({ top: 0 });
}

$("#sale-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const items = $$("#items .row").map((r) => ({
    product_id: r.dataset.pid || null,
    description: $(".i-desc", r).value.trim(),
    qty: parseInt($(".i-qty", r).value, 10) || 1,
    srp: num($(".i-srp", r).value),
  })).filter((i) => i.description);
  if (!items.length) return toast("Add at least one item.", true);
  const payments = $$("#payments .row").map((r) => {
    const o = { method: r.dataset.method, amount: num($(".p-amount", r).value) };
    for (const f of METHODS[r.dataset.method].fields) o[f] = $(".p-" + f, r).value.trim();
    return o;
  });
  if (!payments.length && !confirm("No payment added. Save this sale anyway?")) return;
  const btn = $("#sale-save"); btn.disabled = true; $("#sale-msg").textContent = "Saving…"; $("#sale-msg").className = "msg";
  const body = {
    id: S.editingId, sale_date: $("#s-date").value, branch: $("#s-branch").value,
    bir_or: $("#s-or").value, kyte_no: $("#s-kyte").value, customer_name: $("#s-customer").value, remarks: $("#s-remarks").value,
    items, payments,
  };
  const { data, error } = await sb.rpc("save_sale", { p: body });
  btn.disabled = false;
  if (error) { $("#sale-msg").textContent = errMsg(error); $("#sale-msg").className = "msg bad"; return; }
  const wasEdit = !!S.editingId;
  toast(wasEdit ? `Sale #${data} updated.` : `Sale #${data} saved.`);
  const keepDate = $("#s-date").value;
  if (wasEdit && isAdmin()) $("#d-branch").value = $("#s-branch").value;
  resetSaleForm();
  $("#s-date").value = keepDate;
  $("#sale-msg").textContent = wasEdit ? "" : `Saved as sale #${data}. Ready for the next one.`;
  $("#sale-msg").className = "msg ok";
  if (wasEdit) { $("#d-date").value = keepDate; go("day"); }
});

/* ---------- aggregation (shared by day sheet + dashboard) ---------- */
function aggregate(sales, entries, deposits) {
  const a = { count: 0, gross: 0, by: {}, hcStdNet: 0, hcElecNet: 0, hcNonNet: 0, cash: 0, expenses: 0, incentive: 0, incentivePending: 0, begin: 0, gcashDep: 0, bankDep: 0 };
  for (const m of Object.keys(METHODS)) a.by[m] = 0;
  for (const s of sales) {
    if (s.voided) continue;
    a.count++; a.gross += num(s.gross);
    for (const p of s.sale_payments) {
      a.by[p.method] = (a.by[p.method] || 0) + num(p.amount);
      if (p.method === "HC 0% Electronics") a.hcElecNet += hcNet(p);
      if (p.method === "HC 0% Non-Electronics") a.hcNonNet += hcNet(p);
    }
  }
  a.cash = a.by["Cash"];
  for (const e of entries) {
    if (e.kind === "expense") a.expenses += num(e.amount);
    if (e.kind === "incentive") { a.incentive += num(e.amount); if (!e.approved) a.incentivePending += num(e.amount); }
    if (e.kind === "beginning_coh") a.begin += num(e.amount);
  }
  for (const d of deposits) { if (d.channel === "GCash") a.gcashDep += num(d.amount); else a.bankDep += num(d.amount); }
  a.netCash = a.cash - a.expenses - a.incentive;
  a.deposited = a.gcashDep + a.bankDep;
  a.endCoh = a.begin + a.netCash - a.bankDep;
  return a;
}
const stat = (label, value, sub = "", hl = false) => `<div class="stat${hl ? " hl" : ""}"><span>${esc(label)}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
const payBadge = (p) => {
  const st = (p.status || "").toLowerCase();
  const cls = ["signed", "success", "approved"].includes(st) ? "ok" : ["failed", "declined"].includes(st) ? "bad" : st ? "warn" : "";
  return p.status ? ` <span class="badge ${cls}">${esc(p.status)}</span>` : "";
};
function payLines(s) {
  return `<ul class="lines">${s.sale_payments.sort((a, b) => a.id - b.id).map((p) =>
    `<li><b>${esc(p.method)}</b> ${peso(p.amount)}${p.terms ? ` · ${esc(p.terms)}` : ""}${p.reference ? ` · ref ${esc(p.reference)}` : ""}${p.account_name ? ` · ${esc(p.account_name)}` : ""}${p.account_last4 ? ` ·••${esc(p.account_last4)}` : ""}${payBadge(p)}${p.remarks ? ` <span class="muted">${esc(p.remarks)}</span>` : ""}</li>`).join("") || '<li class="muted">No payment</li>'}</ul>`;
}
const itemLines = (s) => `<ul class="lines">${s.sale_items.sort((a, b) => a.id - b.id).map((i) =>
  `<li>${esc(i.description)} × ${i.qty} <span class="muted">${num(i.srp) === 0 ? "free" : peso(i.srp)}</span></li>`).join("")}</ul>`;
const canEdit = (s) => !s.voided && (isAdmin() || (s.created_by === S.user.id && s.sale_date >= addDays(manilaDate(), -1)));

/* ---------- DAY SHEET ---------- */
$("#d-date").addEventListener("change", loadDay);
$("#d-branch").addEventListener("change", () => { store.set("kh-branch", $("#d-branch").value); loadDay(); });
$("#d-refresh").addEventListener("click", loadDay);

async function loadDay() {
  const date = $("#d-date").value, branch = $("#d-branch").value;
  if (!date || !branch) return;
  $("#d-sales").innerHTML = '<div class="empty">Loading…</div>';
  try {
    const [sales, entries, deposits] = await Promise.all([
      fetchAll(() => sb.from("sales").select("*, sale_items(*), sale_payments(*)").eq("branch", branch).eq("sale_date", date).order("created_at")),
      fetchAll(() => sb.from("branch_entries").select("*").eq("branch", branch).eq("entry_date", date).order("created_at")),
      fetchAll(() => sb.from("deposits").select("*").eq("branch", branch).eq("deposit_date", date).order("created_at")),
    ]);
    S.dayCache = { sales, entries, deposits };
    renderDay();
  } catch (e) { $("#d-sales").innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; }
}
function renderDay() {
  const { sales, entries, deposits } = S.dayCache;
  const a = aggregate(sales, entries, deposits);
  const financed = ["HC Standard", "HC 0% Electronics", "HC 0% Non-Electronics", "Tonik", "Skyro", "Salmon"].reduce((t, m) => t + a.by[m], 0);
  const digital = ["GCash", "Online Transfer", "Credit Card"].reduce((t, m) => t + a.by[m], 0);
  $("#d-summary").innerHTML =
    stat("Gross sales (SRP)", peso(a.gross), `${a.count} sale${a.count === 1 ? "" : "s"}`, true) +
    stat("Cash collected", peso(a.cash)) +
    stat("Financing", peso(financed), `Salmon ${peso(a.by["Salmon"])}`) +
    stat("GCash / online / card", peso(digital)) +
    stat("Expenses + incentives", peso(a.expenses + a.incentive), a.incentivePending ? `${peso(a.incentivePending)} incentive not yet approved` : "") +
    stat("Net cash", peso(a.netCash), "Cash − expenses − incentives") +
    stat("Deposited", peso(a.deposited), a.deposited > 0 ? "Deposited" : "Not deposited yet") +
    stat("Cash left (est.)", peso(a.endCoh), "Beginning + net cash − bank deposits");

  $("#d-count").textContent = sales.length ? `${a.count} active${sales.length > a.count ? `, ${sales.length - a.count} voided` : ""}` : "";
  $("#d-sales").innerHTML = sales.length ? `<table>
    <thead><tr><th>#</th><th>Time</th><th>OR / Kyte</th><th>Items</th><th class="n">SRP</th><th>Payments</th><th>Logged by</th><th></th></tr></thead>
    <tbody>${sales.map((s) => `<tr class="${s.voided ? "void" : ""}">
      <td>${s.id}</td><td>${timeOf(s.created_at)}</td>
      <td>${esc(s.bir_or || "—")}<br><span class="muted">${esc(s.kyte_no || "")}</span></td>
      <td>${itemLines(s)}${s.customer_name ? `<span class="muted small">Customer: ${esc(s.customer_name)}</span>` : ""}${s.remarks ? `<div class="muted small">${esc(s.remarks)}</div>` : ""}</td>
      <td class="n">${peso(s.gross)}</td>
      <td>${payLines(s)}</td>
      <td class="keep">${esc(s.created_by_label)}${s.updated_by_label ? `<div class="muted small">edited by ${esc(s.updated_by_label)}</div>` : ""}${s.voided ? `<div><span class="badge bad">Voided</span> <span class="small">${esc(s.void_reason || "")}</span></div>` : ""}</td>
      <td class="keep">${canEdit(s) ? `<button class="link" data-edit="${s.id}">Edit</button><button class="link bad" data-void="${s.id}">Void</button>` : ""}</td>
    </tr>`).join("")}</tbody></table>` : '<div class="empty">No sales logged for this day yet.</div>';

  const kindLabel = { expense: "Expense", incentive: "Incentive", beginning_coh: "Beginning cash on hand" };
  const mayDelete = (r, dateField) => isAdmin() || (r.created_by === S.user.id && r[dateField] >= addDays(manilaDate(), -1) && !r.approved);
  $("#d-entries").innerHTML = entries.length ? entries.map((e) => `<div class="entry">
      <div><b>${kindLabel[e.kind]}</b> ${peso(e.amount)} ${e.remarks ? `<span class="muted">· ${esc(e.remarks)}</span>` : ""}
        ${e.kind === "incentive" ? (e.approved ? `<span class="badge ok">Approved</span>` : `<span class="badge warn">Pending approval</span>`) : ""}
        <div class="meta">${esc(e.created_by_label)} · ${timeOf(e.created_at)}${e.approved_by_label ? ` · approved by ${esc(e.approved_by_label)}` : ""}</div></div>
      <div>${isAdmin() && e.kind === "incentive" ? `<button class="link" data-approve="${e.id}" data-ok="${!e.approved}">${e.approved ? "Unapprove" : "Approve"}</button>` : ""}
        ${mayDelete(e, "entry_date") ? `<button class="link bad" data-del-entry="${e.id}">Delete</button>` : ""}</div>
    </div>`).join("") : '<div class="empty">Nothing logged.</div>';

  $("#d-deposits").innerHTML = deposits.length ? deposits.map((d) => `<div class="entry">
      <div><b>${esc(d.channel)}</b> ${peso(d.amount)} ${d.reference ? `<span class="muted">· ref ${esc(d.reference)}</span>` : ""}
        ${d.account_name ? `<span class="muted">· ${esc(d.account_name)}</span>` : ""}${d.account_last4 ? `<span class="muted"> ••${esc(d.account_last4)}</span>` : ""}
        <div class="meta">${esc(d.created_by_label)} · ${timeOf(d.created_at)}</div></div>
      <div>${mayDelete(d, "deposit_date") ? `<button class="link bad" data-del-dep="${d.id}">Delete</button>` : ""}</div>
    </div>`).join("") : '<div class="empty">No deposits yet.</div>';
}
$("#view-day").addEventListener("click", async (e) => {
  const t = e.target;
  if (t.dataset.edit) { const s = S.dayCache.sales.find((x) => x.id == t.dataset.edit); if (s) editSale(s); }
  if (t.dataset.void) openVoid(S.dayCache.sales.find((x) => x.id == t.dataset.void));
  if (t.dataset.approve) {
    const { error } = await sb.rpc("approve_incentive", { p_id: +t.dataset.approve, p_ok: t.dataset.ok === "true" });
    if (error) return toast(errMsg(error), true);
    toast(t.dataset.ok === "true" ? "Incentive approved." : "Approval removed."); loadDay();
  }
  if (t.dataset.delEntry || t.dataset.delDep) {
    if (!confirm("Delete this entry? It will be recorded in the activity log.")) return;
    const { error } = t.dataset.delEntry
      ? await sb.from("branch_entries").delete().eq("id", t.dataset.delEntry)
      : await sb.from("deposits").delete().eq("id", t.dataset.delDep);
    if (error) return toast(errMsg(error), true);
    toast("Deleted."); loadDay();
  }
});
$("#e-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { error } = await sb.from("branch_entries").insert({
    branch: $("#d-branch").value, entry_date: $("#d-date").value, kind: $("#e-kind").value,
    amount: num($("#e-amount").value), remarks: $("#e-remarks").value.trim(),
  });
  if (error) return toast(errMsg(error), true);
  $("#e-amount").value = $("#e-remarks").value = ""; toast("Added."); loadDay();
});
$("#dep-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const last4 = $("#dep-last4").value.replace(/\D/g, "");
  if (last4 && last4.length !== 4) return toast("Account number: last 4 digits only.", true);
  const { error } = await sb.from("deposits").insert({
    branch: $("#d-branch").value, deposit_date: $("#d-date").value, channel: $("#dep-channel").value,
    amount: num($("#dep-amount").value), reference: $("#dep-ref").value.trim(), account_name: $("#dep-name").value.trim(), account_last4: last4 || null,
  });
  if (error) return toast(errMsg(error), true);
  for (const id of ["#dep-amount", "#dep-ref", "#dep-name", "#dep-last4"]) $(id).value = "";
  toast("Deposit added."); loadDay();
});

/* void */
let voidTarget = null;
function openVoid(s) {
  if (!s) return;
  voidTarget = s;
  $("#void-what").textContent = `Sale #${s.id} · ${s.sale_items.map((i) => i.description).join(", ")} · ${peso(s.gross)}`;
  $("#void-reason").value = "";
  $("#void-dlg").showModal();
}
$("#void-dlg").addEventListener("close", async () => {
  if ($("#void-dlg").returnValue !== "ok" || !voidTarget) return;
  const { error } = await sb.rpc("void_sale", { p_id: voidTarget.id, p_reason: $("#void-reason").value });
  voidTarget = null;
  if (error) return toast(errMsg(error), true);
  toast("Sale voided."); loadDay();
});

/* ---------- DASHBOARD (admins) ---------- */
function setRange(kind) {
  const t = manilaDate(); let from = t, to = t;
  if (kind === "yesterday") from = to = addDays(t, -1);
  if (kind === "week") { const dow = new Date(t + "T00:00:00Z").getUTCDay(); from = addDays(t, -((dow + 6) % 7)); }
  if (kind === "month") from = t.slice(0, 8) + "01";
  if (kind === "lastmonth") { const first = t.slice(0, 8) + "01"; to = addDays(first, -1); from = to.slice(0, 8) + "01"; }
  $("#r-from").value = from; $("#r-to").value = to;
  $$(".chip").forEach((c) => c.classList.toggle("on", c.dataset.range === kind));
}
$$(".chip").forEach((c) => c.addEventListener("click", () => { setRange(c.dataset.range); loadDash(); }));
$("#r-from").addEventListener("change", () => { $$(".chip").forEach((c) => c.classList.remove("on")); loadDash(); });
$("#r-to").addEventListener("change", () => { $$(".chip").forEach((c) => c.classList.remove("on")); loadDash(); });
$("#r-refresh").addEventListener("click", loadDash);
$("#r-f-branch").addEventListener("change", renderDashList);
$("#r-f-person").addEventListener("change", renderDashList);

async function loadDash() {
  if (!isAdmin()) return;
  let from = $("#r-from").value, to = $("#r-to").value;
  if (!from || !to) return;
  if (from > to) [from, to] = [to, from];
  $("#r-branches").innerHTML = '<div class="empty">Loading…</div>';
  try {
    const [sales, entries, deposits] = await Promise.all([
      fetchAll(() => sb.from("sales").select("*, sale_items(*), sale_payments(*)").gte("sale_date", from).lte("sale_date", to).order("sale_date").order("created_at")),
      fetchAll(() => sb.from("branch_entries").select("*").gte("entry_date", from).lte("entry_date", to)),
      fetchAll(() => sb.from("deposits").select("*").gte("deposit_date", from).lte("deposit_date", to)),
    ]);
    S.dash = { from, to, sales, entries, deposits };
    renderDash();
  } catch (e) { $("#r-branches").innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; }
}
function renderDash() {
  const { from, to, sales, entries, deposits } = S.dash;
  const all = aggregate(sales, entries, deposits);
  const financed = ["HC Standard", "HC 0% Electronics", "HC 0% Non-Electronics", "Tonik", "Skyro", "Salmon"].reduce((t, m) => t + all.by[m], 0);
  $("#r-kpis").innerHTML =
    stat("Gross sales (SRP)", peso(all.gross), `${all.count} sales · ${from === to ? niceDate(from) : niceDate(from) + " – " + niceDate(to)}`, true) +
    stat("Cash collected", peso(all.cash)) +
    stat("Financing (HC, Tonik, Skyro, Salmon)", peso(financed)) +
    stat("Salmon", peso(all.by["Salmon"])) +
    stat("Net cash", peso(all.netCash)) +
    stat("Deposited", peso(all.deposited));

  const cols = [
    ["Gross (SRP)", (a) => a.gross], ["HC Standard", (a) => a.by["HC Standard"]], ["HC 0% Elec (net)", (a) => a.hcElecNet],
    ["HC 0% Non-Elec (net)", (a) => a.hcNonNet], ["Tonik", (a) => a.by["Tonik"]], ["Skyro", (a) => a.by["Skyro"]], ["Salmon", (a) => a.by["Salmon"]],
    ["GCash", (a) => a.by["GCash"]], ["Online", (a) => a.by["Online Transfer"]], ["Credit card", (a) => a.by["Credit Card"]], ["Others", (a) => a.by["Others"]],
    ["Expenses", (a) => a.expenses], ["Incentive", (a) => a.incentive], ["Cash", (a) => a.cash], ["Net cash", (a) => a.netCash],
    ["GCash dep.", (a) => a.gcashDep], ["Bank dep.", (a) => a.bankDep], ["Total dep.", (a) => a.deposited],
  ];
  const rowFor = (name, a, cls = "") => `<tr class="${cls}"><td>${esc(name)}</td>${cols.map(([, f]) => `<td class="n">${f(a) ? peso(f(a)) : "—"}</td>`).join("")}
    <td>${cls ? "" : a.deposited > 0 ? '<span class="badge ok">Deposited</span>' : a.gross > 0 || a.cash > 0 ? '<span class="badge warn">Not deposited yet</span>' : ""}</td></tr>`;
  $("#r-branches").innerHTML = `<table><thead><tr><th>Branch</th>${cols.map(([h]) => `<th class="n">${h}</th>`).join("")}<th>Deposit status</th></tr></thead><tbody>
    ${S.branches.map((b) => rowFor(b, aggregate(sales.filter((s) => s.branch === b), entries.filter((e) => e.branch === b), deposits.filter((d) => d.branch === b)))).join("")}
    ${rowFor("TOTAL", all, "total")}</tbody></table>`;

  // chart: gross per day
  const days = []; for (let d = from; d <= to && days.length < 92; d = addDays(d, 1)) days.push(d);
  const perDay = days.map((d) => sales.filter((s) => !s.voided && s.sale_date === d).reduce((t, s) => t + num(s.gross), 0));
  const max = Math.max(1, ...perDay);
  $("#r-chart").innerHTML = days.length > 1
    ? days.map((d, i) => `<div class="bar" title="${niceDate(d)}: ${peso(perDay[i])}"><i style="height:${(perDay[i] / max) * 85}%"></i><small>${d.slice(8)}</small></div>`).join("")
    : `<div class="empty" style="width:100%">Pick a range of more than one day to see the trend. ${days.length ? niceDate(days[0]) + ": " + peso(perDay[0]) : ""}</div>`;

  // by salesperson
  const people = new Map();
  for (const s of sales) {
    if (s.voided) continue;
    const p = people.get(s.created_by_label) || { name: s.created_by_label, branches: new Set(), count: 0, gross: 0 };
    p.count++; p.gross += num(s.gross); p.branches.add(s.branch); people.set(s.created_by_label, p);
  }
  const plist = [...people.values()].sort((a, b) => b.gross - a.gross);
  $("#r-people").innerHTML = plist.length ? `<table><thead><tr><th>Salesperson</th><th>Branch</th><th class="n">Sales</th><th class="n">Gross</th></tr></thead><tbody>
    ${plist.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc([...p.branches].join(", "))}</td><td class="n">${p.count}</td><td class="n">${peso(p.gross)}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty">No sales in this range.</div>';

  // top items
  const items = new Map();
  for (const s of sales) {
    if (s.voided) continue;
    for (const i of s.sale_items) {
      if (num(i.srp) === 0) continue;
      const k = i.description.toUpperCase();
      const it = items.get(k) || { name: i.description, qty: 0, total: 0 };
      it.qty += i.qty; it.total += i.qty * num(i.srp); items.set(k, it);
    }
  }
  const ilist = [...items.values()].sort((a, b) => b.total - a.total).slice(0, 15);
  $("#r-items").innerHTML = ilist.length ? `<table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Total</th></tr></thead><tbody>
    ${ilist.map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${i.qty}</td><td class="n">${peso(i.total)}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty">No items sold in this range.</div>';

  const curPerson = $("#r-f-person").value;
  const names = [...new Set(sales.map((s) => s.created_by_label))].sort();
  $("#r-f-person").innerHTML = `<option value="">All salespeople</option>` + names.map((n) => `<option ${n === curPerson ? "selected" : ""}>${esc(n)}</option>`).join("");
  renderDashList();
}
function dashFiltered() {
  const b = $("#r-f-branch").value, p = $("#r-f-person").value;
  return S.dash.sales.filter((s) => (!b || s.branch === b) && (!p || s.created_by_label === p));
}
function renderDashList() {
  if (!S.dash) return;
  const list = dashFiltered();
  $("#r-list").innerHTML = list.length ? `<table><thead><tr><th>#</th><th>Date</th><th>Branch</th><th>OR / Kyte</th><th>Items</th><th class="n">SRP</th><th>Payments</th><th>Logged by</th><th></th></tr></thead><tbody>
    ${list.slice().reverse().slice(0, 500).map((s) => `<tr class="${s.voided ? "void" : ""}">
      <td>${s.id}</td><td>${niceDate(s.sale_date)}<div class="muted small">${timeOf(s.created_at)}</div></td><td>${esc(s.branch)}</td>
      <td>${esc(s.bir_or || "—")}<br><span class="muted">${esc(s.kyte_no || "")}</span></td>
      <td>${itemLines(s)}</td><td class="n">${peso(s.gross)}</td><td>${payLines(s)}</td>
      <td class="keep">${esc(s.created_by_label)}${s.updated_by_label ? `<div class="muted small">edited by ${esc(s.updated_by_label)}</div>` : ""}${s.voided ? `<div><span class="badge bad">Voided</span> <span class="small">${esc(s.void_reason || "")}</span></div>` : ""}</td>
      <td class="keep">${!s.voided ? `<button class="link" data-dedit="${s.id}">Edit</button>` : ""}</td>
    </tr>`).join("")}</tbody></table>${list.length > 500 ? `<p class="small muted">Showing the latest 500 of ${list.length}. Export CSV for all.</p>` : ""}`
    : '<div class="empty">No sales match.</div>';
}
$("#r-list").addEventListener("click", (e) => {
  const id = e.target.dataset?.dedit; if (!id) return;
  const s = S.dash.sales.find((x) => x.id == id); if (s) editSale(s);
});

$("#r-csv").addEventListener("click", () => {
  if (!S.dash) return;
  const methods = Object.keys(METHODS);
  const head = ["Sale #", "Date", "Time", "Branch", "BIR OR #", "Kyte #", "Customer", "Items", "Gross SRP", ...methods, "Terms", "References", "Logged by", "Edited by", "Voided", "Void reason", "Remarks"];
  const q = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = dashFiltered().map((s) => {
    const by = Object.fromEntries(methods.map((m) => [m, 0]));
    s.sale_payments.forEach((p) => (by[p.method] += num(p.amount)));
    return [s.id, s.sale_date, timeOf(s.created_at), s.branch, s.bir_or, s.kyte_no, s.customer_name,
      s.sale_items.map((i) => `${i.description} x${i.qty}${num(i.srp) === 0 ? " (free)" : ""}`).join("; "), num(s.gross),
      ...methods.map((m) => by[m] || ""),
      s.sale_payments.filter((p) => p.terms).map((p) => `${p.method}: ${p.terms}`).join("; "),
      s.sale_payments.filter((p) => p.reference).map((p) => `${p.method}: ${p.reference}`).join("; "),
      s.created_by_label, s.updated_by_label || "", s.voided ? "Yes" : "", s.void_reason || "", s.remarks];
  });
  const csv = "﻿" + [head, ...rows].map((r) => r.map(q).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `kum-sales_${S.dash.from}_to_${S.dash.to}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* ---------- ACTIVITY (admins) ---------- */
$("#a-refresh").addEventListener("click", loadAudit);
async function loadAudit() {
  if (!isAdmin()) return;
  $("#a-list").innerHTML = '<div class="empty">Loading…</div>';
  const { data, error } = await sb.from("sales_audit").select("*").order("at", { ascending: false }).limit(300);
  if (error) return ($("#a-list").innerHTML = `<div class="empty">${esc(errMsg(error))}</div>`);
  const what = (r) => {
    if (r.target === "sales") return `Sale #${r.target_id}`;
    if (r.target === "incentive") return `Incentive #${r.target_id}`;
    if (r.target === "account") {
      const d = r.details || {}, b = d.before || {}, a = d.after || {};
      const ch = [b.full_name !== a.full_name && `name → ${a.full_name}`, b.role !== a.role && `role → ${a.role}`, b.branch !== a.branch && `branch → ${a.branch || "all"}`].filter(Boolean);
      return `Account ${d.employee_id || ""}${ch.length ? ": " + ch.join(", ") : ""}`;
    }
    const d = r.details || {};
    const label = r.target === "deposits" ? `${d.channel || ""} deposit` : ({ expense: "Expense", incentive: "Incentive", beginning_coh: "Beginning COH" }[d.kind] || "Entry");
    return `${label} ${d.amount != null ? peso(d.amount) : ""} (${d.entry_date || d.deposit_date || ""})`;
  };
  const badge = { created: "ok", edited: "", voided: "bad", deleted: "bad", approved: "ok", unapproved: "warn" };
  $("#a-list").innerHTML = data.length ? `<table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>What</th><th>Branch</th><th>Details</th></tr></thead><tbody>
    ${data.map((r) => `<tr><td>${dateTimeOf(r.at)}</td><td>${esc(r.who)}</td><td><span class="badge ${badge[r.action] ?? ""}">${esc(r.action)}</span></td>
      <td>${esc(what(r))}</td><td>${esc(r.branch || "")}</td>
      <td class="small">${r.details?.reason ? "Reason: " + esc(r.details.reason) : r.action === "edited" && r.details?.before ? `Before: ${peso(r.details.before.sale?.gross)} · ${esc((r.details.before.items || []).map((i) => i.description + " ×" + i.qty).join(", "))}` : ""}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty">No activity yet.</div>';
}

/* keep the UI in step with the session */
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") showLogin(); });
boot().catch((e) => { console.error(e); showLogin(); });
