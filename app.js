/* ==========================================================================
   إدارة العمارة / اتحاد ملاك اليسر - المنطق البرمجي والمحاسبي والمزامنة
   إصدار 3.0 - ترقيم الشقق 1..36 + قاعدة بيانات علائقية Supabase + وضع محلي
   ========================================================================== */
"use strict";

// ---- إعدادات Supabase (نفس مشروع المستودع - Publishable key فقط) ----
const SUPABASE_URL = "https://rlprxtahhqfnjiebklsr.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_DVsKKSneK898xSdDXn1VOQ_UjBilkwQ";
const ADMIN_EMAIL = "mshsaad@gmail.com";

const LOCAL_DATA_KEY = "yousser_building_v3_data";
const LOCAL_QUEUE_KEY = "yousser_building_v3_queue";
const LOCAL_MODE_KEY = "yousser_building_v3_local_mode";

const AR_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"
];

const PAY_METHODS = {
  cash: "نقدي (كاش)",
  instapay: "إنستاباي",
  bank: "تحويل بنكي",
  vodafone: "محفظة إلكترونية",
  other: "أخرى"
};

const PAGE_TITLES = {
  home: "لوحة التحكم",
  apts: "الشقق",
  pays: "المدفوعات",
  exps: "المصروفات",
  arrs: "المتأخرون",
  reps: "التقارير والـ PDF",
  setg: "الإعدادات والنسخ الاحتياطي"
};

// ---- حالة التطبيق ----
let sb = null;
let sessionUser = null;
let cloudReady = false;
let cloudSchemaMissing = false;
let syncInProgress = false;
let activePage = "home";
let activeMonth = currentYM();
let activeReportTab = "monthly";

let store = createDefaultStore();
let pendingOps = [];

// ==========================================================================
// أدوات مساعدة عامة (أمان، أرقام، تواريخ، إشعارات)
// ==========================================================================
function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function r2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function fmt(n) {
  const val = r2(n);
  return val.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(val) ? 0 : 2,
    maximumFractionDigits: 2
  });
}

function fmtCur(n) {
  const cur = store.settings.currency || "ج.م";
  return `<span class="num">${fmt(n)}</span> ${esc(cur)}`;
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function currentYM() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function isValidYM(ym) {
  return typeof ym === "string" && /^\d{4}-\d{2}$/.test(ym);
}

function parseYM(ym) {
  const [y, m] = (isValidYM(ym) ? ym : currentYM()).split("-").map(Number);
  return { y, m };
}

function addMonths(ym, delta) {
  const { y, m } = parseYM(ym);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad2(nm)}`;
}

function compareYM(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function monthLabel(ym) {
  if (!isValidYM(ym)) return esc(ym || "-");
  const { y, m } = parseYM(ym);
  return `${AR_MONTHS[m - 1]} ${y}`;
}

function uuid() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizePhoneForWA(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length === 11) digits = "2" + digits;
  else if (digits.length === 10 && digits.startsWith("1")) digits = "20" + digits;
  return digits;
}

function toast(msg, kind = "info") {
  const box = document.getElementById("toastContainer");
  if (!box) return;
  const el = document.createElement("div");
  el.className = "toast " + (kind === "ok" ? "ok" : kind === "err" ? "err" : kind === "warn" ? "warn" : "");
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add("open");
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
}

// إغلاق المودال عند الضغط على الخلفية أو زر Escape
document.addEventListener("click", (e) => {
  if (e.target.classList && e.target.classList.contains("modal-backdrop")) {
    e.target.classList.remove("open");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    document.querySelectorAll(".modal-backdrop.open").forEach((m) => m.classList.remove("open"));
  }
});

// ==========================================================================
// البيانات الافتراضية والتخزين المحلي (ترقيم 1..36)
// ==========================================================================
function defaultCategories() {
  return [
    { key: "maintenance", label: "صيانة", color: "#0f766e", sort_order: 1 },
    { key: "elevator", label: "أسانسير", color: "#2563eb", sort_order: 2 },
    { key: "electricity", label: "كهرباء", color: "#d97706", sort_order: 3 },
    { key: "doorman", label: "بواب وحراسة", color: "#475569", sort_order: 4 },
    { key: "water", label: "مياه ونظافة", color: "#0891b2", sort_order: 5 },
    { key: "emergency", label: "طوارئ", color: "#dc2626", sort_order: 6 }
  ];
}

function generateApartments(floors, settings) {
  const f140 = Number(settings.fee_140 ?? 700);
  const f145 = Number(settings.fee_145 ?? 725);
  const f160 = Number(settings.fee_160 ?? 800);
  const disc = Number(settings.non_resident_discount ?? 100);
  const areas = [140, 145, 160];
  const fees = [f140, f145, f160];
  const list = [];
  const total = Math.max(1, Number(floors) || 12) * 3;
  for (let n = 1; n <= total; n++) {
    const floor = Math.floor((n - 1) / 3) + 1;
    const idx = (n - 1) % 3;
    list.push({
      id: n,
      number: n,
      floor,
      area: areas[idx],
      base_fee: fees[idx],
      is_resident: true,
      discount: disc,
      owner_name: "",
      phone: "",
      opening_balance: 0,
      is_active: true,
      notes: ""
    });
  }
  return list;
}

function createDefaultStore() {
  const settings = {
    id: 1,
    building_name: "اتحاد ملاك اليسر",
    start_month: `${new Date().getFullYear()}-01`,
    opening_cash: 0,
    fee_140: 700,
    fee_145: 725,
    fee_160: 800,
    non_resident_discount: 100,
    floors: 12,
    currency: "ج.م"
  };
  return {
    settings,
    categories: defaultCategories(),
    apartments: generateApartments(12, settings),
    payments: [],
    expenses: []
  };
}

function normalizeStore(raw) {
  const def = createDefaultStore();
  if (!raw || typeof raw !== "object") return def;
  const s = Object.assign({}, def.settings, raw.settings || {});
  s.id = 1;
  s.opening_cash = r2(s.opening_cash);
  s.fee_140 = Math.max(0, r2(s.fee_140));
  s.fee_145 = Math.max(0, r2(s.fee_145));
  s.fee_160 = Math.max(0, r2(s.fee_160));
  s.non_resident_discount = Math.max(0, r2(s.non_resident_discount));
  s.floors = Math.max(1, parseInt(s.floors, 10) || 12);
  if (!isValidYM(s.start_month)) s.start_month = def.settings.start_month;

  const cats = Array.isArray(raw.categories) && raw.categories.length > 0
    ? raw.categories.map((c, i) => ({
        key: String(c.key || `cat_${i + 1}`),
        label: String(c.label || c.key || "فئة"),
        color: String(c.color || "#64748b"),
        sort_order: Number(c.sort_order ?? i + 1)
      }))
    : def.categories;

  const apts = Array.isArray(raw.apartments) && raw.apartments.length > 0
    ? raw.apartments.map((a) => ({
        id: Number(a.id),
        number: Number(a.number ?? a.id),
        floor: Number(a.floor || 1),
        area: Number(a.area || 140),
        base_fee: Math.max(0, r2(a.base_fee)),
        is_resident: a.is_resident !== false && a.is_resident !== 0,
        discount: Math.max(0, r2(a.discount)),
        owner_name: String(a.owner_name || ""),
        phone: String(a.phone || ""),
        opening_balance: r2(a.opening_balance),
        is_active: a.is_active !== false && a.is_active !== 0,
        notes: String(a.notes || "")
      }))
    : def.apartments;

  const pays = Array.isArray(raw.payments)
    ? raw.payments.filter((p) => p && Number(p.amount) > 0).map((p) => ({
        id: String(p.id || uuid()),
        apartment_id: Number(p.apartment_id),
        month: isValidYM(p.month) ? p.month : s.start_month,
        amount: r2(p.amount),
        payment_date: p.payment_date || todayISO(),
        method: PAY_METHODS[p.method] ? p.method : "cash",
        receipt_no: String(p.receipt_no || ""),
        note: String(p.note || ""),
        created_at: p.created_at || new Date().toISOString()
      }))
    : [];

  const exps = Array.isArray(raw.expenses)
    ? raw.expenses.filter((e) => e && Number(e.amount) > 0).map((e) => ({
        id: String(e.id || uuid()),
        month: isValidYM(e.month) ? e.month : s.start_month,
        category_key: String(e.category_key || (cats[0] ? cats[0].key : "maintenance")),
        amount: r2(e.amount),
        expense_date: e.expense_date || todayISO(),
        receipt_no: String(e.receipt_no || ""),
        note: String(e.note || ""),
        created_at: e.created_at || new Date().toISOString()
      }))
    : [];

  return { settings: s, categories: cats, apartments: apts, payments: pays, expenses: exps };
}

function loadLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_DATA_KEY);
    if (raw) store = normalizeStore(JSON.parse(raw));
  } catch (e) {
    store = createDefaultStore();
  }
  try {
    const q = localStorage.getItem(LOCAL_QUEUE_KEY);
    if (q) pendingOps = JSON.parse(q);
    if (!Array.isArray(pendingOps)) pendingOps = [];
  } catch (e) {
    pendingOps = [];
  }
}

function saveLocal() {
  try {
    localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(store));
    localStorage.setItem(LOCAL_QUEUE_KEY, JSON.stringify(pendingOps));
  } catch (e) {
    toast("تعذر الحفظ المحلي — مساحة التخزين ممتلئة.", "err");
  }
}

// ==========================================================================
// طبقة قاعدة البيانات السحابية (Supabase) + قائمة المزامنة دون إنترنت
// ==========================================================================
function initSupabase() {
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    updateSyncUI();
    return;
  }
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      sessionUser = null;
      cloudReady = false;
      updateSyncUI();
      return;
    }
    if (session && session.user) {
      setTimeout(() => handleSession(session), 0);
    }
  });

  sb.auth.getSession().then(({ data }) => {
    if (data && data.session) {
      handleSession(data.session);
    } else {
      const stayedLocal = localStorage.getItem(LOCAL_MODE_KEY) === "1";
      if (!stayedLocal) {
        document.getElementById("authGate").classList.remove("hidden");
      }
      updateSyncUI();
    }
  }).catch(() => {
    updateSyncUI();
  });
}

async function sendLoginLink() {
  if (!sb) {
    setAuthMsg("مكتبة Supabase غير متوفرة حالياً (تحقق من الإنترنت).", "err");
    return;
  }
  const btn = document.getElementById("sendOtpBtn");
  btn.disabled = true;
  setAuthMsg("جارٍ إرسال رابط الدخول إلى بريدك...", "");
  const redirectTo = window.location.href.split("#")[0].split("?")[0];
  const { error } = await sb.auth.signInWithOtp({
    email: ADMIN_EMAIL,
    options: { emailRedirectTo: redirectTo }
  });
  btn.disabled = false;
  if (error) {
    setAuthMsg("تعذر إرسال الرابط: " + error.message, "err");
  } else {
    setAuthMsg("تم إرسال رابط الدخول! افتح بريدك الإلكتروني واضغط الرابط للمتابعة.", "ok");
  }
}

function setAuthMsg(text, type) {
  const el = document.getElementById("authMessage");
  if (!el) return;
  el.textContent = text;
  el.className = "auth-msg" + (type ? " " + type : "");
}

function enterLocalMode() {
  localStorage.setItem(LOCAL_MODE_KEY, "1");
  document.getElementById("authGate").classList.add("hidden");
  updateSyncUI();
  toast("أنت تعمل بالوضع المحلي — يمكنك تسجيل الدخول لاحقاً من الإعدادات.", "info");
}

async function handleAuthButton() {
  if (sessionUser) {
    if (!confirm("هل تريد تسجيل الخروج من الحساب السحابي؟ (تبقى البيانات المحلية محفوظة)")) return;
    await sb.auth.signOut();
    sessionUser = null;
    cloudReady = false;
    cloudSchemaMissing = false;
    localStorage.setItem(LOCAL_MODE_KEY, "1");
    updateSyncUI();
    renderBanner();
    toast("تم تسجيل الخروج.", "info");
  } else {
    localStorage.removeItem(LOCAL_MODE_KEY);
    document.getElementById("authGate").classList.remove("hidden");
    setAuthMsg("اضغط لإرسال رابط دخول آمن إلى بريدك الإلكتروني.", "");
  }
}

function isMissingTableErr(err) {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return code === "42P01" || code === "PGRST205" || msg.includes("could not find the table") || msg.includes("does not exist");
}

async function handleSession(session) {
  const email = (session.user.email || "").toLowerCase();
  if (email !== ADMIN_EMAIL) {
    sessionUser = null;
    cloudReady = false;
    document.getElementById("authGate").classList.remove("hidden");
    setAuthMsg("هذا البريد غير مصرح له بالدخول للنظام.", "err");
    await sb.auth.signOut();
    updateSyncUI();
    return;
  }
  sessionUser = session.user;
  localStorage.removeItem(LOCAL_MODE_KEY);
  document.getElementById("authGate").classList.add("hidden");
  await pullFromCloud();
}

async function pullFromCloud() {
  if (!sb || !sessionUser || !navigator.onLine) {
    updateSyncUI();
    return;
  }
  syncInProgress = true;
  updateSyncUI();
  try {
    // 1. إذا كانت هناك تعديلات محلية معلّقة، ادفعها أولاً
    if (pendingOps.length > 0) {
      await flushQueueInternal();
    }

    // 2. اجلب الجداول العلائقية
    const [setRes, catRes, aptRes, payRes, expRes] = await Promise.all([
      sb.from("bld_settings").select("*").eq("id", 1).maybeSingle(),
      sb.from("bld_expense_categories").select("*").order("sort_order", { ascending: true }),
      sb.from("bld_apartments").select("*").order("number", { ascending: true }),
      sb.from("bld_payments").select("*").order("payment_date", { ascending: false }),
      sb.from("bld_expenses").select("*").order("expense_date", { ascending: false })
    ]);

    const firstErr = setRes.error || catRes.error || aptRes.error || payRes.error || expRes.error;
    if (firstErr) {
      if (isMissingTableErr(firstErr)) {
        cloudSchemaMissing = true;
        cloudReady = false;
        syncInProgress = false;
        updateSyncUI();
        renderBanner();
        return;
      }
      throw firstErr;
    }

    cloudSchemaMissing = false;
    cloudReady = true;

    // إذا كان الجدول جديداً وفارغاً، ادفع البيانات المحلية الحالية
    if (!setRes.data && (!aptRes.data || aptRes.data.length === 0)) {
      await pushFullStoreToCloud();
    } else {
      store = normalizeStore({
        settings: setRes.data || store.settings,
        categories: (catRes.data && catRes.data.length > 0) ? catRes.data : store.categories,
        apartments: (aptRes.data && aptRes.data.length > 0) ? aptRes.data : store.apartments,
        payments: payRes.data || [],
        expenses: expRes.data || []
      });
      saveLocal();
    }

    // تحقق وجود جدول union_state القديم لعرض زر الاستيراد (قراءة فقط)
    checkLegacyTable();
    renderAll();
    renderBanner();
  } catch (err) {
    cloudReady = false;
    toast("تعذرت المزامنة: " + (err.message || err), "warn");
  } finally {
    syncInProgress = false;
    updateSyncUI();
  }
}

async function checkLegacyTable() {
  const btn = document.getElementById("setgPullLegacyBtn");
  if (!btn || !sb || !sessionUser) return;
  try {
    const { data, error } = await sb.from("union_state").select("id").eq("id", 1).maybeSingle();
    btn.style.display = (!error && data) ? "inline-flex" : "none";
  } catch (e) {
    btn.style.display = "none";
  }
}

async function pushFullStoreToCloud() {
  if (!sb || !sessionUser) return;
  const uid = sessionUser.id;
  await sb.from("bld_settings").upsert(Object.assign({}, store.settings, { id: 1, updated_by: uid }));
  if (store.categories.length > 0) {
    await sb.from("bld_expense_categories").upsert(store.categories);
  }
  if (store.apartments.length > 0) {
    await sb.from("bld_apartments").upsert(store.apartments.map((a) => Object.assign({}, a, { updated_by: uid })));
  }
  if (store.payments.length > 0) {
    await sb.from("bld_payments").upsert(store.payments.map((p) => Object.assign({}, p, { updated_by: uid })));
  }
  if (store.expenses.length > 0) {
    await sb.from("bld_expenses").upsert(store.expenses.map((e) => Object.assign({}, e, { updated_by: uid })));
  }
}

function queueOp(table, action, payloadOrId) {
  pendingOps.push({
    id: uuid(),
    table,
    action,
    data: payloadOrId,
    ts: Date.now()
  });
  saveLocal();
  updateSyncUI();
  if (cloudReady && sessionUser && navigator.onLine) {
    manualSync(true);
  }
}

async function flushQueueInternal() {
  if (!sb || !sessionUser || !navigator.onLine) return;
  const uid = sessionUser.id;
  const remaining = [];
  for (let i = 0; i < pendingOps.length; i++) {
    const op = pendingOps[i];
    try {
      let err = null;
      if (op.action === "upsert") {
        const row = Object.assign({}, op.data);
        if (op.table !== "bld_expense_categories") row.updated_by = uid;
        const res = await sb.from(op.table).upsert(row);
        err = res.error;
      } else if (op.action === "upsert_many") {
        const rows = (op.data || []).map((r) => {
          const copy = Object.assign({}, r);
          if (op.table !== "bld_expense_categories") copy.updated_by = uid;
          return copy;
        });
        if (rows.length > 0) {
          const res = await sb.from(op.table).upsert(rows);
          err = res.error;
        }
      } else if (op.action === "delete") {
        const col = op.table === "bld_expense_categories" ? "key" : "id";
        const res = await sb.from(op.table).delete().eq(col, op.data);
        err = res.error;
      } else if (op.action === "replace_all") {
        // مسح وإعادة كتابة كاملة (يستخدم فقط عند استعادة نسخة احتياطية أو إعادة توليد)
        await sb.from("bld_payments").delete().neq("id", "00000000-0000-0000-0000-000000000000");
        await sb.from("bld_expenses").delete().neq("id", "00000000-0000-0000-0000-000000000000");
        await sb.from("bld_apartments").delete().gt("id", 0);
        await pushFullStoreToCloud();
      } else if (op.action === "clear_tx") {
        await sb.from("bld_payments").delete().neq("id", "00000000-0000-0000-0000-000000000000");
        await sb.from("bld_expenses").delete().neq("id", "00000000-0000-0000-0000-000000000000");
      }
      if (err) throw err;
    } catch (e) {
      if (isMissingTableErr(e)) {
        cloudSchemaMissing = true;
        cloudReady = false;
      }
      remaining.push(op);
    }
  }
  pendingOps = remaining;
  saveLocal();
}

async function manualSync(silent = false) {
  if (!sessionUser) {
    if (!silent) {
      toast("أنت في الوضع المحلي. سجّل الدخول من الإعدادات لتفعيل المزامنة السحابية.", "info");
    }
    return;
  }
  if (!navigator.onLine) {
    if (!silent) toast("لا يوجد اتصال بالإنترنت — التعديلات محفوظة محلياً وستُرفع تلقائياً.", "warn");
    updateSyncUI();
    return;
  }
  if (syncInProgress) return;
  syncInProgress = true;
  updateSyncUI();
  try {
    if (cloudSchemaMissing || !cloudReady) {
      await pullFromCloud();
    } else if (pendingOps.length > 0) {
      await flushQueueInternal();
      if (!silent) {
        toast(pendingOps.length === 0 ? "تمت المزامنة مع قاعدة البيانات بنجاح." : `تعذر رفع ${pendingOps.length} عملية — سيُعاد المحاولة.`, pendingOps.length === 0 ? "ok" : "warn");
      }
    } else {
      await pullFromCloud();
      if (!silent && cloudReady) toast("البيانات محدثة ومتزامنة مع السحابة.", "ok");
    }
  } finally {
    syncInProgress = false;
    updateSyncUI();
    renderBanner();
  }
}

window.addEventListener("online", () => {
  updateSyncUI();
  if (sessionUser) manualSync(true);
});
window.addEventListener("offline", () => {
  updateSyncUI();
});

function updateSyncUI() {
  const dot = document.getElementById("syncDotSide");
  const txt = document.getElementById("syncTextSide");
  const sideAuthBtn = document.getElementById("sideAuthBtn");
  const badge = document.getElementById("cloudStatusBadge");
  const details = document.getElementById("cloudStatusDetails");
  const loginBtn = document.getElementById("setgLoginBtn");
  const qCount = pendingOps.length;

  let dotCls = "local";
  let label = "الوضع المحلي";
  let badgeCls = "b-blue";
  let detailHtml = "التطبيق يعمل حالياً على التخزين المحلي لهذا الجهاز فقط. اضغط «تسجيل الدخول بالبريد» لمزامنة البيانات مع Supabase.";

  if (sessionUser) {
    if (!navigator.onLine) {
      dotCls = "offline";
      label = qCount > 0 ? `غير متصل (${qCount} معلّق)` : "غير متصل بالإنترنت";
      badgeCls = "b-red";
      detailHtml = `أنت مسجل الدخول بـ <strong>${esc(sessionUser.email)}</strong> ولكن لا يوجد إنترنت حالياً. التعديلات محفوظة محلياً (${qCount} معلّق).`;
    } else if (syncInProgress) {
      dotCls = "syncing";
      label = "جارٍ المزامنة...";
      badgeCls = "b-amber";
      detailHtml = "جارٍ مزامنة التعديلات مع قاعدة البيانات السحابية...";
    } else if (cloudSchemaMissing) {
      dotCls = "offline";
      label = "يلزم تشغيل ملف SQL";
      badgeCls = "b-amber";
      detailHtml = `تم تسجيل الدخول بـ <strong>${esc(sessionUser.email)}</strong>، لكن جداول قاعدة البيانات الجديدة (<code>bld_*</code>) غير منشأة بعد. افتح Supabase ← SQL Editor وشغّل الملف <code>supabase_building_setup.sql</code> ثم اضغط «مزامنة الآن».`;
    } else if (cloudReady) {
      dotCls = qCount > 0 ? "syncing" : "online";
      label = qCount > 0 ? `متصل (${qCount} معلّق)` : "متصل ومتزامن";
      badgeCls = qCount > 0 ? "b-amber" : "b-green";
      detailHtml = `متصل بقاعدة البيانات العلائقية في Supabase بالحساب <strong>${esc(sessionUser.email)}</strong>. التعديلات المعلّقة: <strong>${qCount}</strong>.`;
    } else {
      dotCls = "offline";
      label = "بانتظار الاتصال";
      badgeCls = "b-amber";
      detailHtml = `تم تسجيل الدخول بـ <strong>${esc(sessionUser.email)}</strong>. اضغط «مزامنة الآن» لإعادة المحاولة.`;
    }
  }

  if (dot) dot.className = "sync-dot " + dotCls;
  if (txt) txt.textContent = label;
  if (sideAuthBtn) sideAuthBtn.textContent = sessionUser ? "تسجيل الخروج" : "تسجيل الدخول السحابي";
  if (loginBtn) loginBtn.textContent = sessionUser ? "تسجيل الخروج" : "تسجيل الدخول بالبريد (OTP)";
  if (badge) {
    badge.className = "badge " + badgeCls;
    badge.textContent = label;
  }
  if (details) details.innerHTML = detailHtml;
}

function renderBanner() {
  const b = document.getElementById("globalBanner");
  const bt = document.getElementById("globalBannerText");
  const ba = document.getElementById("globalBannerActions");
  if (!b || !bt || !ba) return;
  ba.innerHTML = "";

  if (sessionUser && cloudSchemaMissing) {
    b.className = "banner warn";
    bt.innerHTML = "⚠️ الجداول العلائقية الجديدة غير موجودة بعد في Supabase. شغّل ملف <strong>supabase_building_setup.sql</strong> في SQL Editor (جدول <strong>union_state</strong> القديم لن يتأثر)، ثم اضغط «مزامنة الآن».";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm btn-primary";
    btn.textContent = "🔄 إعادة الفحص";
    btn.onclick = () => manualSync();
    ba.appendChild(btn);
  } else if (sessionUser && !navigator.onLine) {
    b.className = "banner info";
    bt.textContent = `أنت تعمل بدون إنترنت. كل التعديلات محفوظة محلياً (${pendingOps.length} بانتظار الرفع عند عودة الاتصال).`;
  } else {
    b.className = "banner hidden";
  }
}

// ==========================================================================
// المحرك المحاسبي الدقيق (يدعم المقدمات، المتأخرات، رصيد الخزنة الفعلي)
// ==========================================================================
function effFee(apt) {
  if (!apt || !apt.is_active) return 0;
  return Math.max(0, r2(apt.base_fee - (apt.is_resident ? 0 : apt.discount)));
}

function getCat(key) {
  return store.categories.find((c) => c.key === key) || { key, label: key || "أخرى", color: "#64748b" };
}

function getApt(id) {
  return store.apartments.find((a) => Number(a.id) === Number(id));
}

function sortApts(list) {
  return [...list].sort((a, b) => a.number - b.number || a.floor - b.floor);
}

/**
 * يحسب دفتر الأستاذ التراكمي بدقة من start_month حتى targetMonth (شاملاً).
 * المعادلة الثابتة لكل شقة: endBal = prevBal + paidInMonth - due
 *   • موجب (+) = مقدم / رصيد دائن للسكان (يدخل الخزنة فعلاً ويُخصم تلقائياً من الشهور القادمة)
 *   • سالب (−) = مديونية / متأخرات عند الشقة (لا تدخل الخزنة إلا عند السداد الفعلي)
 * المعادلة الثابتة للخزنة:
 *   • monthEndCash = monthStartCash + monthCollected(شامل المقدم وسداد المتأخرات) - monthExpenses
 */
function calcLedger(targetMonth) {
  const startMonth = store.settings.start_month;
  const aptsSorted = sortApts(store.apartments);

  // فهرسة المدفوعات والمصروفات حسب الشهر
  const paysByMonthApt = {};
  const expsByMonth = {};
  let earliestPreStart = null;

  for (const p of store.payments) {
    const k = `${p.month}|${p.apartment_id}`;
    paysByMonthApt[k] = r2((paysByMonthApt[k] || 0) + Number(p.amount || 0));
    if (compareYM(p.month, startMonth) < 0 && (!earliestPreStart || compareYM(p.month, earliestPreStart) < 0)) {
      earliestPreStart = p.month;
    }
  }
  for (const e of store.expenses) {
    if (!expsByMonth[e.month]) expsByMonth[e.month] = [];
    expsByMonth[e.month].push(e);
    if (compareYM(e.month, startMonth) < 0 && (!earliestPreStart || compareYM(e.month, earliestPreStart) < 0)) {
      earliestPreStart = e.month;
    }
  }

  let cash = r2(store.settings.opening_cash || 0);
  const aptState = {};
  for (const a of aptsSorted) {
    aptState[a.id] = {
      apt: a,
      eff: effFee(a),
      prevBal: r2(a.opening_balance || 0),
      balance: r2(a.opening_balance || 0),
      due: 0,
      creditApplied: 0,
      paid: 0,
      paidForArrears: 0,
      paidForCurrent: 0,
      paidAdvance: 0,
      debtMonthsCount: 0,
      lastPayMonth: null,
      unpaidMonths: []
    };
  }

  // معالجة أي حركات مسجلة قبل شهر البدء (لا تُفرض استحقاقات قبل start_month، فقط تدخل النقدية إن وُجدت)
  if (earliestPreStart && compareYM(earliestPreStart, targetMonth) <= 0) {
    let m = earliestPreStart;
    while (compareYM(m, startMonth) < 0 && compareYM(m, targetMonth) <= 0) {
      for (const a of aptsSorted) {
        const paid = paysByMonthApt[`${m}|${a.id}`] || 0;
        if (paid > 0) {
          cash = r2(cash + paid);
          aptState[a.id].balance = r2(aptState[a.id].balance + paid);
          aptState[a.id].prevBal = aptState[a.id].balance;
          aptState[a.id].lastPayMonth = m;
        }
      }
      const mExps = expsByMonth[m] || [];
      for (const e of mExps) cash = r2(cash - Number(e.amount || 0));
      m = addMonths(m, 1);
    }
  }

  let out = {
    month: targetMonth,
    monthStartCash: cash,
    monthCollected: 0,
    monthCollectedArrears: 0,
    monthCollectedCurrent: 0,
    monthCollectedAdvance: 0,
    monthExpenses: 0,
    monthNet: 0,
    monthEndCash: cash,
    totalDue: 0,
    totalCoveredCurrent: 0,
    collectionRate: 0,
    totalDebt: 0,
    lateCount: 0,
    totalAdvance: 0,
    advanceCount: 0,
    settledCount: 0,
    netEquity: cash,
    expByCat: {},
    aptRows: []
  };

  if (compareYM(targetMonth, startMonth) >= 0) {
    let m = startMonth;
    while (compareYM(m, targetMonth) <= 0) {
      const mStartCash = cash;
      let mCollected = 0;
      let mColArrears = 0;
      let mColCurrent = 0;
      let mColAdv = 0;
      let mDue = 0;
      let mCoveredCurrent = 0;

      for (const a of aptsSorted) {
        const st = aptState[a.id];
        const prevBal = st.balance;
        const due = effFee(a);
        const paid = paysByMonthApt[`${m}|${a.id}`] || 0;
        if (paid > 0) st.lastPayMonth = m;

        const creditApplied = prevBal > 0 ? Math.min(prevBal, due) : 0;
        const oldDebt = prevBal < 0 ? -prevBal : 0;
        const dueAfterCredit = Math.max(0, r2(due - creditApplied));

        const paidForArrears = Math.min(oldDebt, paid);
        const remCash = r2(paid - paidForArrears);
        const paidForCurrent = Math.min(dueAfterCredit, remCash);
        const paidAdvance = r2(remCash - paidForCurrent);

        const endBal = r2(prevBal + paid - due);

        st.prevBal = prevBal;
        st.due = due;
        st.creditApplied = r2(creditApplied);
        st.paid = r2(paid);
        st.paidForArrears = r2(paidForArrears);
        st.paidForCurrent = r2(paidForCurrent);
        st.paidAdvance = r2(paidAdvance);
        st.balance = endBal;

        if (endBal < -0.005 && due > 0) {
          st.unpaidMonths.push(m);
        }

        mDue = r2(mDue + due);
        mCoveredCurrent = r2(mCoveredCurrent + Math.min(due, r2(creditApplied + paidForCurrent)));
        mCollected = r2(mCollected + paid);
        mColArrears = r2(mColArrears + paidForArrears);
        mColCurrent = r2(mColCurrent + paidForCurrent);
        mColAdv = r2(mColAdv + paidAdvance);
        cash = r2(cash + paid);
      }

      const mExps = expsByMonth[m] || [];
      let mExpTotal = 0;
      const mExpByCat = {};
      for (const e of mExps) {
        const amt = r2(e.amount);
        mExpTotal = r2(mExpTotal + amt);
        mExpByCat[e.category_key] = r2((mExpByCat[e.category_key] || 0) + amt);
        cash = r2(cash - amt);
      }

      if (m === targetMonth) {
        out = {
          month: targetMonth,
          monthStartCash: mStartCash,
          monthCollected: mCollected,
          monthCollectedArrears: mColArrears,
          monthCollectedCurrent: mColCurrent,
          monthCollectedAdvance: mColAdv,
          monthExpenses: mExpTotal,
          monthNet: r2(mCollected - mExpTotal),
          monthEndCash: cash,
          totalDue: mDue,
          totalCoveredCurrent: mCoveredCurrent,
          collectionRate: mDue > 0 ? Math.min(100, Math.round((mCoveredCurrent / mDue) * 100)) : 0,
          totalDebt: 0,
          lateCount: 0,
          totalAdvance: 0,
          advanceCount: 0,
          settledCount: 0,
          netEquity: 0,
          expByCat: mExpByCat,
          aptRows: []
        };
      }
      m = addMonths(m, 1);
    }
  }

  // تجميع أرصدة الشقق النهائية
  for (const a of aptsSorted) {
    const st = aptState[a.id];
    const bal = st.balance;
    let status = "settled";
    if (!a.is_active) {
      status = bal < -0.005 ? "late" : bal > 0.005 ? "advance" : "inactive";
    } else if (bal > 0.005) {
      status = "advance";
      out.totalAdvance = r2(out.totalAdvance + bal);
      out.advanceCount++;
    } else if (bal < -0.005) {
      status = "late";
      out.totalDebt = r2(out.totalDebt + Math.abs(bal));
      out.lateCount++;
    } else {
      status = "settled";
      out.settledCount++;
    }
    st.status = status;
    st.debtMonthsCount = (bal < -0.005 && st.eff > 0)
      ? Math.max(1, Math.ceil(Math.abs(bal) / st.eff - 0.0001))
      : 0;
    out.aptRows.push(st);
  }

  out.netEquity = r2(out.monthEndCash + out.totalDebt - out.totalAdvance);
  return out;
}

function calcAptStatement(aptId, upToMonth) {
  const apt = getApt(aptId);
  if (!apt) return { apt: null, rows: [], endBalance: 0 };
  const startMonth = store.settings.start_month;
  const eff = effFee(apt);
  let bal = r2(apt.opening_balance || 0);
  const rows = [];

  if (compareYM(upToMonth, startMonth) >= 0) {
    let m = startMonth;
    while (compareYM(m, upToMonth) <= 0) {
      const mPays = store.payments.filter((p) => p.apartment_id === apt.id && p.month === m);
      const paid = r2(mPays.reduce((s, p) => s + Number(p.amount || 0), 0));
      const prev = bal;
      bal = r2(bal + paid - eff);
      rows.push({
        month: m,
        prev,
        due: eff,
        paid,
        balance: bal,
        payments: mPays
      });
      m = addMonths(m, 1);
    }
  }
  return { apt, rows, endBalance: bal };
}

// ==========================================================================
// التنقل واختيار الشهر
// ==========================================================================
function go(page) {
  if (!PAGE_TITLES[page]) page = "home";
  activePage = page;
  document.querySelectorAll(".page").forEach((p) => p.classList.remove("on"));
  const target = document.getElementById("page-" + page);
  if (target) target.classList.add("on");

  document.getElementById("pageTitle").textContent = PAGE_TITLES[page];
  document.querySelectorAll("#sideNav .nav-item").forEach((b) => {
    b.classList.toggle("on", b.dataset.page === page);
  });
  document.querySelectorAll("#bottomNav button").forEach((b) => {
    const isMore = ["exps", "reps", "setg"].includes(page) && b.dataset.page === "more";
    b.classList.toggle("on", b.dataset.page === page || isMore);
  });

  renderCurrentPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openMoreMenu() {
  openModal("moreModal");
}

function setActiveMonth(ym) {
  if (!isValidYM(ym)) return;
  activeMonth = ym;
  const g = document.getElementById("globalMonth");
  if (g) g.value = activeMonth;
  renderAll();
}

function stepActiveMonth(delta) {
  setActiveMonth(addMonths(activeMonth, delta));
}

function renderAll() {
  const brand = document.getElementById("brandNameSide");
  if (brand) brand.textContent = store.settings.building_name || "إدارة العمارة";
  document.title = `إدارة العمارة - ${store.settings.building_name || "اتحاد ملاك اليسر"}`;

  const gMonth = document.getElementById("globalMonth");
  if (gMonth) gMonth.value = activeMonth;

  // تحديث شارات عدد المتأخرين
  const ledger = calcLedger(activeMonth);
  const lateSide = document.getElementById("lateBadgeSide");
  const lateMob = document.getElementById("lateBadgeMobile");
  if (lateSide) {
    lateSide.style.display = ledger.lateCount > 0 ? "inline-block" : "none";
    lateSide.textContent = ledger.lateCount;
  }
  if (lateMob) {
    lateMob.style.display = ledger.lateCount > 0 ? "inline-block" : "none";
    lateMob.textContent = ledger.lateCount;
  }

  populateFilterSelects();
  renderCurrentPage(ledger);
}

function renderCurrentPage(cachedLedger) {
  const ledger = cachedLedger || calcLedger(activeMonth);
  if (activePage === "home") renderHome(ledger);
  if (activePage === "apts") renderApts(ledger);
  if (activePage === "pays") renderPays();
  if (activePage === "exps") renderExps();
  if (activePage === "arrs") renderArrs(ledger);
  if (activePage === "reps") renderReps(ledger);
  if (activePage === "setg") renderSettings();
}

function populateFilterSelects() {
  // فلتر الأدوار
  const flSel = document.getElementById("aptFilterFloor");
  if (flSel) {
    const prev = flSel.value || "all";
    const floors = [...new Set(store.apartments.map((a) => a.floor))].sort((a, b) => a - b);
    flSel.innerHTML = `<option value="all">كل الأدوار</option>` +
      floors.map((f) => `<option value="${f}">الدور ${f}</option>`).join("");
    flSel.value = floors.map(String).includes(prev) ? prev : "all";
  }

  // فلتر الشقة في المدفوعات
  const pAptSel = document.getElementById("payFilterApt");
  if (pAptSel) {
    const prev = pAptSel.value || "all";
    pAptSel.innerHTML = `<option value="all">كل الشقق</option>` +
      sortApts(store.apartments).map((a) =>
        `<option value="${a.id}">شقة ${a.number}${a.owner_name ? " - " + esc(a.owner_name) : ""}</option>`
      ).join("");
    pAptSel.value = prev;
  }

  // فلتر الفئات في المصروفات
  const eCatSel = document.getElementById("expFilterCat");
  if (eCatSel) {
    const prev = eCatSel.value || "all";
    eCatSel.innerHTML = `<option value="all">كل الفئات</option>` +
      store.categories.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join("");
    eCatSel.value = prev;
  }
}

// ==========================================================================
// 1) لوحة التحكم + الرسوم البيانية SVG
// ==========================================================================
function renderHome(ledger) {
  const kpiBox = document.getElementById("homeKpis");
  if (kpiBox) {
    kpiBox.innerHTML = `
      <div class="kpi primary">
        <div class="kpi-head">
          <span>رصيد الخزنة الفعلي (الكاش في اليد)</span>
          <span class="kpi-ico">🏦</span>
        </div>
        <div class="kpi-val">${fmtCur(ledger.monthEndCash)}</div>
        <div class="kpi-foot">
          <span>أول الشهر: ${fmt(ledger.monthStartCash)}</span>
          <span>يشمل المقدمات المقبوضة فعلاً</span>
        </div>
      </div>

      <div class="kpi">
        <div class="kpi-head">
          <span>تحصيل ${esc(monthLabel(activeMonth))}</span>
          <span class="kpi-ico green">💰</span>
        </div>
        <div class="kpi-val green">${fmtCur(ledger.monthCollected)}</div>
        <div class="progress-track"><div class="progress-fill" style="width:${ledger.collectionRate}%"></div></div>
        <div class="kpi-foot">
          <span>نسبة تغطية الاستحقاق: ${ledger.collectionRate}%</span>
          <span>من ${fmt(ledger.totalDue)}</span>
        </div>
      </div>

      <div class="kpi">
        <div class="kpi-head">
          <span>مصروفات الشهر</span>
          <span class="kpi-ico amber">📤</span>
        </div>
        <div class="kpi-val amber">${fmtCur(ledger.monthExpenses)}</div>
        <div class="kpi-foot">
          <span>صافي حركة الشهر:</span>
          <strong class="${ledger.monthNet >= 0 ? "txt-green" : "txt-red"}"><span class="num">${ledger.monthNet >= 0 ? "+" : ""}${fmt(ledger.monthNet)}</span></strong>
        </div>
      </div>

      <div class="kpi">
        <div class="kpi-head">
          <span>ديون المتأخرين (غير محصّلة)</span>
          <span class="kpi-ico red">🚨</span>
        </div>
        <div class="kpi-val red">${fmtCur(ledger.totalDebt)}</div>
        <div class="kpi-foot">
          <span>${ledger.lateCount} شقة متأخرة</span>
          <span>لا تُضاف للخزنة إلا عند الدفع</span>
        </div>
      </div>

      <div class="kpi">
        <div class="kpi-head">
          <span>أرصدة مقدمة (دائنة للسكان)</span>
          <span class="kpi-ico teal">🟢</span>
        </div>
        <div class="kpi-val teal">${fmtCur(ledger.totalAdvance)}</div>
        <div class="kpi-foot">
          <span>${ledger.advanceCount} شقة دافعة مقدماً</span>
          <span>تُخصم تلقائياً بالشهور القادمة</span>
        </div>
      </div>
    `;
  }

  const note = document.getElementById("homeAccountingNote");
  if (note) {
    note.innerHTML =
      `💡 <strong>توضيح محاسبي سريع (${esc(monthLabel(activeMonth))}):</strong> ` +
      `تحصيل الشهر يشمل: <strong>${fmt(ledger.monthCollectedCurrent)}</strong> اشتراك الشهر + ` +
      `<strong>${fmt(ledger.monthCollectedArrears)}</strong> سداد متأخرات + ` +
      `<strong>${fmt(ledger.monthCollectedAdvance)}</strong> دفعات مقدمة. ` +
      `<strong>صافي حقوق الاتحاد</strong> (الخزنة + الديون المستحقة − المقدمات الدائنة) = <strong>${fmt(ledger.netEquity)} ${esc(store.settings.currency)}</strong>. ` +
      `<span style="color:#475569;">(بداية المحاسبة الموحّدة: ${esc(monthLabel(store.settings.start_month))})</span>`;
  }

  renderIncomeExpChart();
  renderExpCatsChart(ledger);

  // أعلى 5 شقق متأخرة
  const lateTop = ledger.aptRows
    .filter((r) => r.balance < -0.005)
    .sort((a, b) => a.balance - b.balance)
    .slice(0, 5);
  const lateBox = document.getElementById("homeTopLate");
  if (lateBox) {
    if (lateTop.length === 0) {
      lateBox.innerHTML = `<div class="empty-state" style="padding:20px;"><div class="es-ico">✅</div>لا توجد شقق متأخرة حتى هذا الشهر.</div>`;
    } else {
      lateBox.innerHTML = `<div class="table-wrap"><table><tbody>` +
        lateTop.map((r) => `
          <tr>
            <td class="right">
              <div class="apt-cell">
                <strong>شقة ${r.apt.number}</strong>
                <small>${esc(r.apt.owner_name || "لم يُسجل اسم المالك")}</small>
              </div>
            </td>
            <td><span class="badge b-amber">${r.debtMonthsCount} شهر</span></td>
            <td class="txt-red">${fmtCur(Math.abs(r.balance))}</td>
            <td>
              <button type="button" class="btn btn-teal btn-sm" onclick="openPayModal(${r.apt.id})">سداد</button>
            </td>
          </tr>
        `).join("") + `</tbody></table></div>`;
    }
  }

  // أحدث 5 تحصيلات في الشهر
  const recent = store.payments
    .filter((p) => p.month === activeMonth)
    .sort((a, b) => (b.payment_date || "").localeCompare(a.payment_date || "") || (b.created_at || "").localeCompare(a.created_at || ""))
    .slice(0, 5);
  const recBox = document.getElementById("homeRecentPays");
  if (recBox) {
    if (recent.length === 0) {
      recBox.innerHTML = `<div class="empty-state" style="padding:20px;"><div class="es-ico">💰</div>لا توجد تحصيلات مسجلة في ${esc(monthLabel(activeMonth))}.</div>`;
    } else {
      recBox.innerHTML = `<div class="table-wrap"><table><tbody>` +
        recent.map((p) => {
          const apt = getApt(p.apartment_id);
          return `
            <tr>
              <td class="right">
                <div class="apt-cell">
                  <strong>شقة ${apt ? apt.number : p.apartment_id}</strong>
                  <small>${esc(apt && apt.owner_name ? apt.owner_name : PAY_METHODS[p.method] || p.method)}</small>
                </div>
              </td>
              <td class="txt-muted" style="font-size:12px;">${esc(p.payment_date)}</td>
              <td class="txt-green">${fmtCur(p.amount)}</td>
              <td><button type="button" class="btn btn-ghost btn-sm" onclick="printReceipt('${esc(p.id)}')" title="إيصال">🧾</button></td>
            </tr>
          `;
        }).join("") + `</tbody></table></div>`;
    }
  }
}

function renderIncomeExpChart() {
  const el = document.getElementById("chartIncomeExp");
  if (!el) return;

  const months = [];
  for (let i = 5; i >= 0; i--) months.push(addMonths(activeMonth, -i));

  const data = months.map((m) => {
    const inc = r2(store.payments.filter((p) => p.month === m).reduce((s, p) => s + Number(p.amount || 0), 0));
    const exp = r2(store.expenses.filter((e) => e.month === m).reduce((s, e) => s + Number(e.amount || 0), 0));
    return { m, label: AR_MONTHS[parseYM(m).m - 1], inc, exp };
  });

  const maxVal = Math.max(100, ...data.map((d) => Math.max(d.inc, d.exp)));
  const W = 520, H = 200, padL = 48, padR = 14, padT = 16, padB = 34;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;
  const groupW = chartW / data.length;
  const barW = Math.min(20, groupW * 0.32);

  let grid = "";
  for (let step = 0; step <= 4; step++) {
    const y = padT + (chartH * step) / 4;
    const val = Math.round(maxVal * (1 - step / 4));
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"/>`;
    grid += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#64748b">${val.toLocaleString("en-US")}</text>`;
  }

  let bars = "";
  data.forEach((d, idx) => {
    const cx = padL + groupW * idx + groupW / 2;
    const incH = (d.inc / maxVal) * chartH;
    const expH = (d.exp / maxVal) * chartH;
    const incY = padT + chartH - incH;
    const expY = padT + chartH - expH;
    bars += `
      <rect x="${cx - barW - 2}" y="${incY}" width="${barW}" height="${Math.max(0, incH)}" rx="4" fill="#0f766e">
        <title>${esc(monthLabel(d.m))} - الدخل: ${fmt(d.inc)}</title>
      </rect>
      <rect x="${cx + 2}" y="${expY}" width="${barW}" height="${Math.max(0, expH)}" rx="4" fill="#d97706">
        <title>${esc(monthLabel(d.m))} - المصروفات: ${fmt(d.exp)}</title>
      </rect>
      <text x="${cx}" y="${H - 12}" text-anchor="middle" font-size="11" font-weight="${d.m === activeMonth ? "800" : "600"}" fill="${d.m === activeMonth ? "#0f2942" : "#64748b"}">${esc(d.label)}</text>
    `;
  });

  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; max-height:220px;" role="img" aria-label="رسم بياني للدخل مقابل المصروفات">
      ${grid}
      ${bars}
    </svg>
    <div class="chart-legend">
      <span class="legend-item"><span class="legend-swatch" style="background:#0f766e;"></span>التحصيل الفعلي</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#d97706;"></span>المصروفات</span>
    </div>
  `;
}

function renderExpCatsChart(ledger) {
  const sub = document.getElementById("chartExpSub");
  if (sub) sub.textContent = `إجمالي ${monthLabel(activeMonth)}: ${fmt(ledger.monthExpenses)} ${store.settings.currency}`;
  const el = document.getElementById("chartExpCats");
  if (!el) return;

  const entries = Object.entries(ledger.expByCat)
    .filter(([, amt]) => amt > 0)
    .sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="es-ico">📤</div>لا توجد مصروفات مسجلة في ${esc(monthLabel(activeMonth))}.</div>`;
    return;
  }

  const total = ledger.monthExpenses || 1;
  el.innerHTML = `<div class="cat-bars">` +
    entries.map(([key, amt]) => {
      const cat = getCat(key);
      const pct = Math.round((amt / total) * 100);
      return `
        <div class="cat-bar-row">
          <div style="font-weight:700; color:var(--navy); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            <span class="cat-dot" style="background:${esc(cat.color)};"></span>${esc(cat.label)}
          </div>
          <div class="cat-bar-track">
            <div class="cat-bar-fill" style="width:${pct}%; background:${esc(cat.color)};"></div>
          </div>
          <div style="text-align:left; font-weight:700; font-size:12px;">
            <span class="num">${fmt(amt)}</span> <span class="txt-muted">(${pct}%)</span>
          </div>
        </div>
      `;
    }).join("") + `</div>`;
}

// ==========================================================================
// 2) صفحة الشقق (إضافة / تعديل / حذف / كشف حساب / بحث وفلترة)
// ==========================================================================
function renderApts(cachedLedger) {
  const ledger = cachedLedger || calcLedger(activeMonth);
  const q = (document.getElementById("aptSearch")?.value || "").trim().toLowerCase();
  const fl = document.getElementById("aptFilterFloor")?.value || "all";
  const st = document.getElementById("aptFilterStatus")?.value || "all";

  const rows = ledger.aptRows.filter((r) => {
    const a = r.apt;
    if (fl !== "all" && String(a.floor) !== fl) return false;
    if (st === "resident" && !a.is_resident) return false;
    if (st === "nonresident" && a.is_resident) return false;
    if (st === "late" && r.balance >= -0.005) return false;
    if (st === "advance" && r.balance <= 0.005) return false;
    if (st === "settled" && (Math.abs(r.balance) > 0.005 || !a.is_active)) return false;
    if (st === "inactive" && a.is_active) return false;
    if (q) {
      const hay = `${a.number} ${a.owner_name} ${a.phone} ${a.area}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const bar = document.getElementById("aptsSummaryBar");
  if (bar) {
    const totalEff = r2(rows.reduce((s, r) => s + r.eff, 0));
    const resCount = rows.filter((r) => r.apt.is_resident).length;
    bar.innerHTML = `
      <div class="sum-tile"><span>عدد الشقق المعروضة</span><strong>${rows.length} / ${store.apartments.length}</strong></div>
      <div class="sum-tile"><span>مقيم / غير مقيم</span><strong>${resCount} / ${rows.length - resCount}</strong></div>
      <div class="sum-tile accent-teal"><span>إجمالي الاستحقاق الشهري</span><strong>${fmt(totalEff)} ${esc(store.settings.currency)}</strong></div>
      <div class="sum-tile accent-red"><span>شقق متأخرة</span><strong>${ledger.lateCount}</strong></div>
    `;
  }

  const tbody = document.getElementById("aptsBody");
  if (!tbody) return;
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state">لا توجد شقق مطابقة للبحث أو الفلتر.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((r) => {
    const a = r.apt;
    const areaCls = a.area === 140 ? "area-140" : a.area === 145 ? "area-145" : "area-160";
    const occBadge = !a.is_active
      ? `<span class="badge b-slate">معفاة</span>`
      : a.is_resident
        ? `<span class="badge b-green">مقيم</span>`
        : `<span class="badge b-amber">غير مقيم (-${fmt(a.discount)})</span>`;
    const balHtml = r.balance > 0.005
      ? `<span class="badge b-teal">+${fmt(r.balance)} مقدم</span>`
      : r.balance < -0.005
        ? `<span class="badge b-red">${fmt(r.balance)} مديون</span>`
        : `<span class="badge b-green">مسدد (0)</span>`;
    const opHtml = a.opening_balance > 0
      ? `<span class="txt-teal">+${fmt(a.opening_balance)}</span>`
      : a.opening_balance < 0
        ? `<span class="txt-red">${fmt(a.opening_balance)}</span>`
        : `<span class="txt-muted">0</span>`;

    return `
      <tr>
        <td data-label="الشقة / المالك" class="right">
          <div class="apt-cell">
            <strong>شقة ${a.number}</strong>
            <small>${esc(a.owner_name || "بدون اسم مالك")}${a.phone ? " • " + esc(a.phone) : ""}</small>
          </div>
        </td>
        <td data-label="الدور">${a.floor}</td>
        <td data-label="المساحة"><span class="area-tag ${areaCls}">${a.area} م²</span></td>
        <td data-label="الأساسي"><span class="num">${fmt(a.base_fee)}</span></td>
        <td data-label="الإشغال">${occBadge}</td>
        <td data-label="الفعلية"><strong><span class="num">${fmt(r.eff)}</span></strong></td>
        <td data-label="رصيد أول المدة">${opHtml}</td>
        <td data-label="الرصيد الحالي">${balHtml}</td>
        <td data-label="إجراءات" class="no-label">
          <div class="row-actions">
            <button type="button" class="btn btn-teal btn-icon" title="تسجيل دفعة" onclick="openPayModal(${a.id})">💰</button>
            <button type="button" class="btn btn-ghost btn-icon" title="كشف حساب" onclick="openStatementModal(${a.id})">📄</button>
            <button type="button" class="btn btn-ghost btn-icon" title="تعديل" onclick="openAptModal(${a.id})">✏️</button>
            <button type="button" class="btn btn-outline-red btn-icon" title="حذف" onclick="deleteApt(${a.id})">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function openAptModal(id) {
  const isEdit = Boolean(id);
  document.getElementById("aptModalTitle").textContent = isEdit ? `تعديل بيانات شقة` : "إضافة شقة جديدة";
  document.getElementById("aptEditId").value = isEdit ? String(id) : "";

  if (isEdit) {
    const a = getApt(id);
    if (!a) return;
    document.getElementById("aptModalTitle").textContent = `تعديل شقة ${a.number}`;
    document.getElementById("aptNumber").value = a.number;
    document.getElementById("aptFloor").value = a.floor;
    document.getElementById("aptArea").value = String(a.area);
    document.getElementById("aptBaseFee").value = a.base_fee;
    document.getElementById("aptResident").value = a.is_resident ? "1" : "0";
    document.getElementById("aptDiscount").value = a.discount;
    document.getElementById("aptOwner").value = a.owner_name || "";
    document.getElementById("aptPhone").value = a.phone || "";
    document.getElementById("aptOpeningBal").value = a.opening_balance || 0;
    document.getElementById("aptActive").value = a.is_active ? "1" : "0";
    document.getElementById("aptNotes").value = a.notes || "";
  } else {
    const nextNum = store.apartments.length > 0 ? Math.max(...store.apartments.map((a) => a.number)) + 1 : 1;
    document.getElementById("aptNumber").value = nextNum;
    document.getElementById("aptFloor").value = Math.floor((nextNum - 1) / 3) + 1;
    document.getElementById("aptArea").value = "140";
    document.getElementById("aptBaseFee").value = store.settings.fee_140;
    document.getElementById("aptResident").value = "1";
    document.getElementById("aptDiscount").value = store.settings.non_resident_discount;
    document.getElementById("aptOwner").value = "";
    document.getElementById("aptPhone").value = "";
    document.getElementById("aptOpeningBal").value = 0;
    document.getElementById("aptActive").value = "1";
    document.getElementById("aptNotes").value = "";
  }
  updateAptEffectivePreview();
  openModal("aptModal");
}

function onAptAreaChange() {
  if (document.getElementById("aptEditId").value) return;
  const area = Number(document.getElementById("aptArea").value);
  const feeMap = { 140: store.settings.fee_140, 145: store.settings.fee_145, 160: store.settings.fee_160 };
  if (feeMap[area] !== undefined) document.getElementById("aptBaseFee").value = feeMap[area];
  updateAptEffectivePreview();
}

function updateAptEffectivePreview() {
  const base = Math.max(0, r2(document.getElementById("aptBaseFee").value));
  const res = document.getElementById("aptResident").value === "1";
  const disc = Math.max(0, r2(document.getElementById("aptDiscount").value));
  const active = document.getElementById("aptActive").value === "1";
  const effective = active ? Math.max(0, r2(base - (res ? 0 : disc))) : 0;
  document.getElementById("aptEffPreview").innerHTML = `
    <div class="lp-item"><span>الاشتراك الأساسي</span><strong>${fmt(base)}</strong></div>
    <div class="lp-item"><span>الخصم المطبق</span><strong>${res || !active ? 0 : fmt(disc)}</strong></div>
    <div class="lp-item"><span>الاشتراك الشهري الفعلي</span><strong class="txt-teal">${fmt(effective)} ${esc(store.settings.currency)}</strong></div>
  `;
}

function saveAptForm(e) {
  e.preventDefault();
  const editIdRaw = document.getElementById("aptEditId").value;
  const number = parseInt(document.getElementById("aptNumber").value, 10);
  if (!number || number < 1) return toast("رقم الشقة غير صالح.", "err");

  const dup = store.apartments.find((a) => a.number === number && String(a.id) !== editIdRaw);
  if (dup) return toast(`رقم الشقة ${number} موجود بالفعل.`, "err");

  const obj = {
    id: editIdRaw ? Number(editIdRaw) : (store.apartments.length > 0 ? Math.max(...store.apartments.map((a) => a.id)) + 1 : 1),
    number,
    floor: Math.max(1, parseInt(document.getElementById("aptFloor").value, 10) || 1),
    area: Number(document.getElementById("aptArea").value) || 140,
    base_fee: Math.max(0, r2(document.getElementById("aptBaseFee").value)),
    is_resident: document.getElementById("aptResident").value === "1",
    discount: Math.max(0, r2(document.getElementById("aptDiscount").value)),
    owner_name: document.getElementById("aptOwner").value.trim(),
    phone: document.getElementById("aptPhone").value.trim(),
    opening_balance: r2(document.getElementById("aptOpeningBal").value),
    is_active: document.getElementById("aptActive").value === "1",
    notes: document.getElementById("aptNotes").value.trim()
  };

  if (editIdRaw) {
    const idx = store.apartments.findIndex((a) => a.id === obj.id);
    if (idx >= 0) store.apartments[idx] = obj;
  } else {
    store.apartments.push(obj);
  }
  saveLocal();
  queueOp("bld_apartments", "upsert", obj);
  closeModal("aptModal");
  renderAll();
  toast(editIdRaw ? `تم تحديث شقة ${obj.number}.` : `تمت إضافة شقة ${obj.number}.`, "ok");
}

function deleteApt(id) {
  const a = getApt(id);
  if (!a) return;
  const pCount = store.payments.filter((p) => p.apartment_id === id).length;
  const msg = pCount > 0
    ? `هل تريد حذف شقة ${a.number} نهائياً؟ سيتم حذف ${pCount} دفعة مرتبطة بها!`
    : `هل تريد حذف شقة ${a.number} نهائياً؟`;
  if (!confirm(msg)) return;
  store.apartments = store.apartments.filter((x) => x.id !== id);
  store.payments = store.payments.filter((p) => p.apartment_id !== id);
  saveLocal();
  queueOp("bld_apartments", "delete", id);
  renderAll();
  toast(`تم حذف شقة ${a.number}.`, "ok");
}

function openBulkModal() {
  document.getElementById("bulkF140").value = store.settings.fee_140;
  document.getElementById("bulkF145").value = store.settings.fee_145;
  document.getElementById("bulkF160").value = store.settings.fee_160;
  document.getElementById("bulkDisc").value = store.settings.non_resident_discount;
  openModal("bulkModal");
}

function applyBulkFees() {
  const f140 = Math.max(0, r2(document.getElementById("bulkF140").value));
  const f145 = Math.max(0, r2(document.getElementById("bulkF145").value));
  const f160 = Math.max(0, r2(document.getElementById("bulkF160").value));
  const disc = Math.max(0, r2(document.getElementById("bulkDisc").value));
  if (!confirm("تطبيق هذه الاشتراكات والخصم على جميع الشقق الحالية؟")) return;

  store.settings.fee_140 = f140;
  store.settings.fee_145 = f145;
  store.settings.fee_160 = f160;
  store.settings.non_resident_discount = disc;
  const map = { 140: f140, 145: f145, 160: f160 };
  store.apartments.forEach((a) => {
    if (map[a.area] !== undefined) a.base_fee = map[a.area];
    a.discount = disc;
  });
  saveLocal();
  queueOp("bld_settings", "upsert", Object.assign({}, store.settings, { id: 1 }));
  queueOp("bld_apartments", "upsert_many", store.apartments);
  closeModal("bulkModal");
  renderAll();
  toast("تم تحديث الاشتراكات والخصم لجميع الشقق.", "ok");
}

function applyBulkResident(isRes) {
  if (!confirm(`تعيين جميع الشقق كـ «${isRes ? "مقيم" : "غير مقيم"}»؟`)) return;
  store.apartments.forEach((a) => { a.is_resident = isRes; });
  saveLocal();
  queueOp("bld_apartments", "upsert_many", store.apartments);
  closeModal("bulkModal");
  renderAll();
  toast(`تم تعيين كل الشقق كـ «${isRes ? "مقيم" : "غير مقيم"}».`, "ok");
}

// ==========================================================================
// 3) صفحة المدفوعات (تعدد الدفعات، إضافة، تعديل، حذف، إيصال PDF)
// ==========================================================================
function renderPays() {
  const q = (document.getElementById("paySearch")?.value || "").trim().toLowerCase();
  const aptF = document.getElementById("payFilterApt")?.value || "all";
  const mtdF = document.getElementById("payFilterMethod")?.value || "all";
  const scope = document.getElementById("payScope")?.value || "month";

  const list = store.payments.filter((p) => {
    if (scope === "month" && p.month !== activeMonth) return false;
    if (aptF !== "all" && String(p.apartment_id) !== aptF) return false;
    if (mtdF !== "all" && p.method !== mtdF) return false;
    if (q) {
      const a = getApt(p.apartment_id);
      const hay = `${a ? a.number : ""} ${a ? a.owner_name : ""} ${p.receipt_no} ${p.note} ${p.month}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => (b.month || "").localeCompare(a.month || "") || (b.payment_date || "").localeCompare(a.payment_date || ""));

  const totalAmt = r2(list.reduce((s, p) => s + Number(p.amount || 0), 0));
  const bar = document.getElementById("paysSummaryBar");
  if (bar) {
    bar.innerHTML = `
      <div class="sum-tile"><span>عدد الحركات</span><strong>${list.length}</strong></div>
      <div class="sum-tile accent-green"><span>إجمالي المبالغ المعروضة</span><strong>${fmt(totalAmt)} ${esc(store.settings.currency)}</strong></div>
      <div class="sum-tile"><span>النطاق الزمني</span><strong>${scope === "month" ? esc(monthLabel(activeMonth)) : "كل الشهور"}</strong></div>
    `;
  }

  const tbody = document.getElementById("paysBody");
  if (!tbody) return;
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state">لا توجد مدفوعات مسجلة في هذا النطاق. اضغط «إضافة دفعة» للتسجيل.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((p) => {
    const a = getApt(p.apartment_id);
    return `
      <tr>
        <td data-label="الشقة / المالك" class="right">
          <div class="apt-cell">
            <strong>شقة ${a ? a.number : p.apartment_id}</strong>
            <small>${esc(a && a.owner_name ? a.owner_name : "بدون اسم مالك")}</small>
          </div>
        </td>
        <td data-label="شهر المحاسبة">${esc(monthLabel(p.month))}</td>
        <td data-label="تاريخ الدفع">${esc(p.payment_date)}</td>
        <td data-label="المبلغ" class="txt-green">${fmtCur(p.amount)}</td>
        <td data-label="طريقة الدفع"><span class="badge b-slate">${esc(PAY_METHODS[p.method] || p.method)}</span></td>
        <td data-label="رقم الإيصال">${esc(p.receipt_no || "—")}</td>
        <td data-label="ملاحظة" class="right">${esc(p.note || "—")}</td>
        <td data-label="إجراءات" class="no-label">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-icon" title="طباعة إيصال" onclick="printReceipt('${esc(p.id)}')">🧾</button>
            <button type="button" class="btn btn-ghost btn-icon" title="تعديل" onclick="openPayModal(null, '${esc(p.id)}')">✏️</button>
            <button type="button" class="btn btn-outline-red btn-icon" title="حذف" onclick="deletePay('${esc(p.id)}')">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function openPayModal(preselectedAptId = null, editPayId = null) {
  const sel = document.getElementById("payApt");
  sel.innerHTML = `<option value="">-- اختر الشقة --</option>` +
    sortApts(store.apartments).map((a) => {
      const fee = effFee(a);
      return `<option value="${a.id}">شقة ${a.number} (د${a.floor} - ${a.area}م²)${a.owner_name ? " - " + esc(a.owner_name) : ""} | اشتراك ${fmt(fee)}</option>`;
    }).join("");

  const isEdit = Boolean(editPayId);
  document.getElementById("payModalTitle").textContent = isEdit ? "تعديل دفعة" : "تسجيل دفعة جديدة";
  document.getElementById("payEditId").value = isEdit ? editPayId : "";

  if (isEdit) {
    const p = store.payments.find((x) => x.id === editPayId);
    if (!p) return;
    sel.value = String(p.apartment_id);
    document.getElementById("payMonth").value = p.month;
    document.getElementById("payDate").value = p.payment_date || todayISO();
    document.getElementById("payAmount").value = p.amount;
    document.getElementById("payMethod").value = p.method || "cash";
    document.getElementById("payReceipt").value = p.receipt_no || "";
    document.getElementById("payNote").value = p.note || "";
  } else {
    sel.value = preselectedAptId ? String(preselectedAptId) : "";
    document.getElementById("payMonth").value = activeMonth;
    document.getElementById("payDate").value = todayISO();
    document.getElementById("payAmount").value = "";
    document.getElementById("payMethod").value = "cash";
    document.getElementById("payReceipt").value = "";
    document.getElementById("payNote").value = "";
  }
  updatePayPreview();
  openModal("payModal");
}

function getPayModalSuggestedAmount() {
  const aptId = Number(document.getElementById("payApt").value);
  const ym = document.getElementById("payMonth").value || activeMonth;
  const editId = document.getElementById("payEditId").value;
  if (!aptId) return 0;
  const ledger = calcLedger(ym);
  const row = ledger.aptRows.find((r) => r.apt.id === aptId);
  if (!row) return 0;
  const editingPay = editId ? store.payments.find((p) => p.id === editId) : null;
  const balWithoutThis = r2(row.balance - (editingPay && editingPay.apartment_id === aptId && compareYM(editingPay.month, ym) <= 0 ? Number(editingPay.amount || 0) : 0));
  return balWithoutThis < 0 ? Math.abs(balWithoutThis) : row.eff;
}

function fillSuggestedPayment() {
  const amt = getPayModalSuggestedAmount();
  if (amt > 0) {
    document.getElementById("payAmount").value = amt;
    updatePayPreview();
  }
}

function updatePayPreview() {
  const box = document.getElementById("payPreviewBox");
  const aptId = Number(document.getElementById("payApt").value);
  const ym = document.getElementById("payMonth").value || activeMonth;
  const amt = Math.max(0, r2(document.getElementById("payAmount").value));
  const editId = document.getElementById("payEditId").value;

  if (!aptId) {
    box.innerHTML = `<div class="lp-item"><span>معاينة الحساب</span><strong>اختر الشقة لعرض الرصيد والترحيل</strong></div>`;
    return;
  }
  const ledger = calcLedger(ym);
  const row = ledger.aptRows.find((r) => r.apt.id === aptId);
  if (!row) return;

  const editingPay = editId ? store.payments.find((p) => p.id === editId) : null;
  const curBal = r2(row.balance - (editingPay && editingPay.apartment_id === aptId && compareYM(editingPay.month, ym) <= 0 ? Number(editingPay.amount || 0) : 0));
  const projected = r2(curBal + amt);

  const curTxt = curBal > 0 ? `+${fmt(curBal)} مقدم` : curBal < 0 ? `${fmt(curBal)} مديون` : "0 (مسدد)";
  const projTxt = projected > 0 ? `+${fmt(projected)} مقدم` : projected < 0 ? `${fmt(projected)} مديون` : "0 (مسدد)";
  const projCls = projected >= 0 ? "txt-green" : "txt-red";

  box.innerHTML = `
    <div class="lp-item"><span>اشتراك الشهر الفعلي</span><strong>${fmt(row.eff)}</strong></div>
    <div class="lp-item"><span>الرصيد قبل هذه الدفعة</span><strong class="${curBal < 0 ? "txt-red" : "txt-teal"}">${curTxt}</strong></div>
    <div class="lp-item"><span>الرصيد المتوقع بعدها</span><strong class="${projCls}">${projTxt}</strong></div>
  `;
}

function savePayForm(e) {
  e.preventDefault();
  const editId = document.getElementById("payEditId").value;
  const aptId = Number(document.getElementById("payApt").value);
  const month = document.getElementById("payMonth").value;
  const amount = r2(document.getElementById("payAmount").value);
  if (!aptId) return toast("اختر الشقة أولاً.", "err");
  if (!isValidYM(month)) return toast("اختر شهراً صحيحاً.", "err");
  if (amount <= 0) return toast("المبلغ يجب أن يكون أكبر من صفر.", "err");

  const obj = {
    id: editId || uuid(),
    apartment_id: aptId,
    month,
    amount,
    payment_date: document.getElementById("payDate").value || todayISO(),
    method: document.getElementById("payMethod").value || "cash",
    receipt_no: document.getElementById("payReceipt").value.trim(),
    note: document.getElementById("payNote").value.trim(),
    created_at: editId ? ((store.payments.find((p) => p.id === editId) || {}).created_at || new Date().toISOString()) : new Date().toISOString()
  };

  if (editId) {
    const idx = store.payments.findIndex((p) => p.id === editId);
    if (idx >= 0) store.payments[idx] = obj;
  } else {
    store.payments.push(obj);
  }
  saveLocal();
  queueOp("bld_payments", "upsert", obj);
  closeModal("payModal");
  renderAll();
  toast(editId ? "تم تعديل الدفعة وإعادة احتساب الأرصدة." : "تم تسجيل الدفعة بنجاح.", "ok");
}

function deletePay(id) {
  const p = store.payments.find((x) => x.id === id);
  if (!p) return;
  const a = getApt(p.apartment_id);
  if (!confirm(`حذف دفعة شقة ${a ? a.number : p.apartment_id} بمبلغ ${fmt(p.amount)} (${monthLabel(p.month)})؟`)) return;
  store.payments = store.payments.filter((x) => x.id !== id);
  saveLocal();
  queueOp("bld_payments", "delete", id);
  renderAll();
  toast("تم حذف الدفعة وإعادة احتساب الأرصدة.", "ok");
}

// ==========================================================================
// 4) صفحة المصروفات وفئاتها (إضافة، تعديل، حذف)
// ==========================================================================
function renderExps() {
  const q = (document.getElementById("expSearch")?.value || "").trim().toLowerCase();
  const catF = document.getElementById("expFilterCat")?.value || "all";
  const scope = document.getElementById("expScope")?.value || "month";

  const list = store.expenses.filter((e) => {
    if (scope === "month" && e.month !== activeMonth) return false;
    if (catF !== "all" && e.category_key !== catF) return false;
    if (q) {
      const cat = getCat(e.category_key);
      const hay = `${cat.label} ${e.note} ${e.receipt_no} ${e.month}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => (b.month || "").localeCompare(a.month || "") || (b.expense_date || "").localeCompare(a.expense_date || ""));

  const totalAmt = r2(list.reduce((s, e) => s + Number(e.amount || 0), 0));
  const bar = document.getElementById("expsSummaryBar");
  if (bar) {
    bar.innerHTML = `
      <div class="sum-tile"><span>عدد البنود</span><strong>${list.length}</strong></div>
      <div class="sum-tile accent-red"><span>إجمالي المصروفات المعروضة</span><strong>${fmt(totalAmt)} ${esc(store.settings.currency)}</strong></div>
      <div class="sum-tile"><span>النطاق الزمني</span><strong>${scope === "month" ? esc(monthLabel(activeMonth)) : "كل الشهور"}</strong></div>
    `;
  }

  const tbody = document.getElementById("expsBody");
  if (!tbody) return;
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state">لا توجد مصروفات مسجلة في هذا النطاق.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((e, idx) => {
    const cat = getCat(e.category_key);
    return `
      <tr>
        <td data-label="#">${idx + 1}</td>
        <td data-label="شهر المحاسبة">${esc(monthLabel(e.month))}</td>
        <td data-label="التاريخ">${esc(e.expense_date)}</td>
        <td data-label="الفئة">
          <span class="badge b-slate"><span class="cat-dot" style="background:${esc(cat.color)};"></span>${esc(cat.label)}</span>
        </td>
        <td data-label="المبلغ" class="txt-amber">${fmtCur(e.amount)}</td>
        <td data-label="رقم الفاتورة">${esc(e.receipt_no || "—")}</td>
        <td data-label="ملاحظة" class="right">${esc(e.note || "—")}</td>
        <td data-label="إجراءات" class="no-label">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-icon" title="تعديل" onclick="openExpModal('${esc(e.id)}')">✏️</button>
            <button type="button" class="btn btn-outline-red btn-icon" title="حذف" onclick="deleteExp('${esc(e.id)}')">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function openExpModal(editId = null) {
  const catSel = document.getElementById("expCat");
  catSel.innerHTML = store.categories.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join("");

  const isEdit = Boolean(editId);
  document.getElementById("expModalTitle").textContent = isEdit ? "تعديل مصروف" : "تسجيل مصروف جديد";
  document.getElementById("expEditId").value = isEdit ? editId : "";

  if (isEdit) {
    const e = store.expenses.find((x) => x.id === editId);
    if (!e) return;
    document.getElementById("expMonth").value = e.month;
    document.getElementById("expDate").value = e.expense_date || todayISO();
    catSel.value = e.category_key;
    document.getElementById("expAmount").value = e.amount;
    document.getElementById("expReceipt").value = e.receipt_no || "";
    document.getElementById("expNote").value = e.note || "";
  } else {
    document.getElementById("expMonth").value = activeMonth;
    document.getElementById("expDate").value = todayISO();
    document.getElementById("expAmount").value = "";
    document.getElementById("expReceipt").value = "";
    document.getElementById("expNote").value = "";
  }
  openModal("expModal");
}

function saveExpForm(e) {
  e.preventDefault();
  const editId = document.getElementById("expEditId").value;
  const month = document.getElementById("expMonth").value;
  const amount = r2(document.getElementById("expAmount").value);
  if (!isValidYM(month)) return toast("اختر شهراً صحيحاً.", "err");
  if (amount <= 0) return toast("المبلغ يجب أن يكون أكبر من صفر.", "err");

  const obj = {
    id: editId || uuid(),
    month,
    category_key: document.getElementById("expCat").value,
    amount,
    expense_date: document.getElementById("expDate").value || todayISO(),
    receipt_no: document.getElementById("expReceipt").value.trim(),
    note: document.getElementById("expNote").value.trim(),
    created_at: editId ? ((store.expenses.find((x) => x.id === editId) || {}).created_at || new Date().toISOString()) : new Date().toISOString()
  };

  if (editId) {
    const idx = store.expenses.findIndex((x) => x.id === editId);
    if (idx >= 0) store.expenses[idx] = obj;
  } else {
    store.expenses.push(obj);
  }
  saveLocal();
  queueOp("bld_expenses", "upsert", obj);
  closeModal("expModal");
  renderAll();
  toast(editId ? "تم تعديل المصروف." : "تمت إضافة المصروف بنجاح.", "ok");
}

function deleteExp(id) {
  const e = store.expenses.find((x) => x.id === id);
  if (!e) return;
  if (!confirm(`حذف مصروف «${getCat(e.category_key).label}» بمبلغ ${fmt(e.amount)}؟`)) return;
  store.expenses = store.expenses.filter((x) => x.id !== id);
  saveLocal();
  queueOp("bld_expenses", "delete", id);
  renderAll();
  toast("تم حذف المصروف.", "ok");
}

// إدارة فئات المصروفات
function openCatsModal() {
  resetCatForm();
  renderCatsTable();
  openModal("catsModal");
}

function renderCatsTable() {
  const tbody = document.getElementById("catsBody");
  if (!tbody) return;
  tbody.innerHTML = store.categories.map((c) => {
    const count = store.expenses.filter((e) => e.category_key === c.key).length;
    return `
      <tr>
        <td class="right"><span class="cat-dot" style="background:${esc(c.color)};"></span><strong>${esc(c.label)}</strong></td>
        <td>${count}</td>
        <td>
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-icon" title="تعديل" onclick="editCat('${esc(c.key)}')">✏️</button>
            <button type="button" class="btn btn-outline-red btn-icon" title="حذف" onclick="deleteCat('${esc(c.key)}')" ${count > 0 ? "disabled" : ""}>🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function editCat(key) {
  const c = store.categories.find((x) => x.key === key);
  if (!c) return;
  document.getElementById("catEditKey").value = c.key;
  document.getElementById("catLabel").value = c.label;
  document.getElementById("catColor").value = c.color || "#0f766e";
  document.getElementById("catSubmitBtn").textContent = "💾 تحديث";
  document.getElementById("catCancelEditBtn").style.display = "inline-flex";
}

function resetCatForm() {
  document.getElementById("catEditKey").value = "";
  document.getElementById("catLabel").value = "";
  document.getElementById("catColor").value = "#0f766e";
  document.getElementById("catSubmitBtn").textContent = "＋ إضافة";
  document.getElementById("catCancelEditBtn").style.display = "none";
}

function saveCatForm(e) {
  e.preventDefault();
  const editKey = document.getElementById("catEditKey").value;
  const label = document.getElementById("catLabel").value.trim();
  const color = document.getElementById("catColor").value || "#0f766e";
  if (!label) return;

  if (editKey) {
    const c = store.categories.find((x) => x.key === editKey);
    if (!c) return;
    c.label = label;
    c.color = color;
    queueOp("bld_expense_categories", "upsert", c);
    toast("تم تحديث الفئة.", "ok");
  } else {
    const key = "cat_" + Date.now();
    const c = { key, label, color, sort_order: store.categories.length + 1 };
    store.categories.push(c);
    queueOp("bld_expense_categories", "upsert", c);
    toast("تمت إضافة الفئة.", "ok");
  }
  saveLocal();
  resetCatForm();
  renderCatsTable();
  populateFilterSelects();
  renderCurrentPage();
}

function deleteCat(key) {
  const count = store.expenses.filter((e) => e.category_key === key).length;
  if (count > 0) return toast("لا يمكن حذف فئة مستخدمة في مصروفات مسجلة.", "warn");
  if (!confirm("حذف هذه الفئة؟")) return;
  store.categories = store.categories.filter((c) => c.key !== key);
  saveLocal();
  queueOp("bld_expense_categories", "delete", key);
  renderCatsTable();
  populateFilterSelects();
  toast("تم حذف الفئة.", "ok");
}

// ==========================================================================
// 5) صفحة المتأخرين + تذكير واتساب
// ==========================================================================
function renderArrs(cachedLedger) {
  const ledger = cachedLedger || calcLedger(activeMonth);
  const q = (document.getElementById("arrSearch")?.value || "").trim().toLowerCase();
  const sortMode = document.getElementById("arrSort")?.value || "debt_desc";

  let rows = ledger.aptRows.filter((r) => r.balance < -0.005);
  if (q) {
    rows = rows.filter((r) => {
      const a = r.apt;
      return `${a.number} ${a.owner_name} ${a.phone}`.toLowerCase().includes(q);
    });
  }
  if (sortMode === "debt_desc") rows.sort((a, b) => a.balance - b.balance);
  else rows.sort((a, b) => a.apt.number - b.apt.number);

  const totDebt = r2(rows.reduce((s, r) => s + Math.abs(r.balance), 0));
  const avgDebt = rows.length > 0 ? r2(totDebt / rows.length) : 0;

  const bar = document.getElementById("arrsSummaryBar");
  if (bar) {
    bar.innerHTML = `
      <div class="sum-tile accent-red"><span>عدد الشقق المتأخرة</span><strong>${rows.length}</strong></div>
      <div class="sum-tile accent-red"><span>إجمالي المديونيات حتى ${esc(monthLabel(activeMonth))}</span><strong>${fmt(totDebt)} ${esc(store.settings.currency)}</strong></div>
      <div class="sum-tile"><span>متوسط المديونية للشقة</span><strong>${fmt(avgDebt)} ${esc(store.settings.currency)}</strong></div>
    `;
  }

  const tbody = document.getElementById("arrsBody");
  if (!tbody) return;
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8"><div class="empty-state"><div class="es-ico">🎉</div>ممتاز! لا توجد شقق متأخرة حتى ${esc(monthLabel(activeMonth))}.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((r) => {
    const a = r.apt;
    const waPhone = normalizePhoneForWA(a.phone);
    const msg = encodeURIComponent(
      `السلام عليكم أستاذ/ة ${a.owner_name || "المالك الكريم"}،\n` +
      `تذكير ودي من ${store.settings.building_name} بخصوص شقة رقم ${a.number}.\n` +
      `إجمالي المستحقات المتأخرة حتى شهر ${monthLabel(activeMonth)}: ${fmt(Math.abs(r.balance))} ${store.settings.currency}.\n` +
      `شاكرين حسن تعاونكم.`
    );
    const waBtn = waPhone
      ? `<a class="btn btn-whatsapp btn-icon" title="تذكير واتساب" href="https://wa.me/${waPhone}?text=${msg}" target="_blank" rel="noopener noreferrer">💬</a>`
      : `<button type="button" class="btn btn-ghost btn-icon" title="أضف رقم هاتف لتفعيل واتساب" onclick="openAptModal(${a.id})">📱</button>`;

    return `
      <tr>
        <td data-label="الشقة / المالك" class="right">
          <div class="apt-cell">
            <strong>شقة ${a.number}</strong>
            <small>${esc(a.owner_name || "بدون اسم مالك")}${a.phone ? " • " + esc(a.phone) : ""}</small>
          </div>
        </td>
        <td data-label="الدور / المساحة">د${a.floor} • ${a.area} م²</td>
        <td data-label="الإشغال">${a.is_resident ? `<span class="badge b-green">مقيم</span>` : `<span class="badge b-amber">غير مقيم</span>`}</td>
        <td data-label="الاشتراك الفعلي"><span class="num">${fmt(r.eff)}</span></td>
        <td data-label="مدفوع الشهر">${r.paid > 0 ? `<span class="txt-green">${fmt(r.paid)}</span>` : `<span class="txt-muted">0</span>`}</td>
        <td data-label="شهور التأخر"><span class="badge b-amber">${r.debtMonthsCount} شهر</span></td>
        <td data-label="إجمالي المديونية"><strong class="txt-red">${fmtCur(Math.abs(r.balance))}</strong></td>
        <td data-label="إجراءات" class="no-label">
          <div class="row-actions">
            <button type="button" class="btn btn-teal btn-sm" onclick="openPayModal(${a.id})">سداد</button>
            ${waBtn}
            <button type="button" class="btn btn-ghost btn-icon" title="كشف حساب" onclick="openStatementModal(${a.id})">📄</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

// ==========================================================================
// كشف حساب شقة (Modal + طباعة PDF)
// ==========================================================================
function openStatementModal(aptId) {
  const st = calcAptStatement(aptId, activeMonth);
  if (!st.apt) return;
  const a = st.apt;
  document.getElementById("stmtModalTitle").textContent = `كشف حساب شقة ${a.number}${a.owner_name ? " - " + a.owner_name : ""}`;

  const endCls = st.endBalance > 0 ? "accent-teal" : st.endBalance < 0 ? "accent-red" : "accent-green";
  const endLbl = st.endBalance > 0 ? "رصيد مقدم (دائن)" : st.endBalance < 0 ? "مديونية مستحقة" : "مسدد بالكامل";

  const rowsHtml = st.rows.length > 0
    ? st.rows.map((r) => `
        <tr>
          <td>${esc(monthLabel(r.month))}</td>
          <td><span class="num">${fmt(r.prev)}</span></td>
          <td><span class="num">${fmt(r.due)}</span></td>
          <td class="txt-green"><span class="num">${fmt(r.paid)}</span></td>
          <td class="${r.balance < 0 ? "txt-red" : r.balance > 0 ? "txt-teal" : "txt-green"}"><strong><span class="num">${r.balance > 0 ? "+" : ""}${fmt(r.balance)}</span></strong></td>
        </tr>
      `).join("")
    : `<tr><td colspan="5">الشهر المختار يسبق شهر بدء المحاسبة (${esc(monthLabel(store.settings.start_month))}).</td></tr>`;

  document.getElementById("stmtModalBody").innerHTML = `
    <div class="summary-strip">
      <div class="sum-tile"><span>الدور / المساحة</span><strong>د${a.floor} • ${a.area} م²</strong></div>
      <div class="sum-tile"><span>الاشتراك الفعلي</span><strong>${fmt(effFee(a))} ${esc(store.settings.currency)}</strong></div>
      <div class="sum-tile"><span>الرصيد الافتتاحي</span><strong>${fmt(a.opening_balance)}</strong></div>
      <div class="sum-tile ${endCls}"><span>${endLbl}</span><strong>${st.endBalance > 0 ? "+" : ""}${fmt(st.endBalance)} ${esc(store.settings.currency)}</strong></div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>الشهر</th><th>السابق</th><th>الاستحقاق</th><th>المدفوع</th><th>الرصيد المرحّل</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;

  document.getElementById("stmtModalFoot").innerHTML = `
    <button type="button" class="btn btn-ghost" onclick="closeModal('stmtModal')">إغلاق</button>
    <button type="button" class="btn btn-teal" onclick="closeModal('stmtModal'); openPayModal(${a.id});">💰 تسجيل دفعة</button>
    <button type="button" class="btn btn-primary" onclick="printAptStatement(${a.id})">🖨️ طباعة كشف PDF</button>
  `;
  openModal("stmtModal");
}

// ==========================================================================
// 6) التقارير والملخصات (شهري + سنوي + Excel CSV)
// ==========================================================================
function switchReportTab(tab) {
  activeReportTab = tab;
  document.getElementById("repTabMonthly").classList.toggle("on", tab === "monthly");
  document.getElementById("repTabYearly").classList.toggle("on", tab === "yearly");
  document.getElementById("repMonthlyView").style.display = tab === "monthly" ? "block" : "none";
  document.getElementById("repYearlyView").style.display = tab === "yearly" ? "block" : "none";
  document.getElementById("repYearWrap").style.display = tab === "yearly" ? "flex" : "none";
  renderReps();
}

function getYearlySummaryData(year) {
  const yrStr = String(year);
  const rows = [];
  const catTotals = {};
  store.categories.forEach((c) => { catTotals[c.key] = 0; });
  let totInc = 0, totExp = 0;

  for (let m = 1; m <= 12; m++) {
    const ym = `${yrStr}-${pad2(m)}`;
    const inc = r2(store.payments.filter((p) => p.month === ym).reduce((s, p) => s + Number(p.amount || 0), 0));
    const mExps = store.expenses.filter((e) => e.month === ym);
    const exp = r2(mExps.reduce((s, e) => s + Number(e.amount || 0), 0));
    const byCat = {};
    store.categories.forEach((c) => { byCat[c.key] = 0; });
    for (const e of mExps) {
      byCat[e.category_key] = r2((byCat[e.category_key] || 0) + Number(e.amount || 0));
      catTotals[e.category_key] = r2((catTotals[e.category_key] || 0) + Number(e.amount || 0));
    }
    const led = calcLedger(ym);
    totInc = r2(totInc + inc);
    totExp = r2(totExp + exp);
    rows.push({
      ym,
      label: AR_MONTHS[m - 1],
      inc,
      exp,
      net: r2(inc - exp),
      endCash: led.monthEndCash,
      byCat
    });
  }
  return { year: yrStr, rows, catTotals, totInc, totExp, totNet: r2(totInc - totExp) };
}

function renderReps(cachedLedger) {
  const yrEl = document.getElementById("repYear");
  if (yrEl && !yrEl.value) yrEl.value = parseYM(activeMonth).y;
  const ledger = cachedLedger || calcLedger(activeMonth);

  // العرض الشهري
  const mView = document.getElementById("repMonthlyView");
  if (mView) {
    const expRows = Object.entries(ledger.expByCat)
      .filter(([, amt]) => amt > 0)
      .map(([k, amt]) => `<tr><td class="right">${esc(getCat(k).label)}</td><td class="txt-amber">${fmtCur(amt)}</td></tr>`)
      .join("") || `<tr><td colspan="2" class="txt-muted">لا توجد مصروفات هذا الشهر.</td></tr>`;

    const aptRowsHtml = ledger.aptRows.map((r) => {
      const a = r.apt;
      const stTxt = r.status === "advance"
        ? `<span class="badge b-teal">مقدم</span>`
        : r.status === "late"
          ? `<span class="badge b-red">متأخر</span>`
          : r.status === "inactive"
            ? `<span class="badge b-slate">معفاة</span>`
            : `<span class="badge b-green">مسدد</span>`;
      return `
        <tr>
          <td data-label="الشقة" class="right"><strong>${a.number}</strong> - ${esc(a.owner_name || "—")}</td>
          <td data-label="السابق"><span class="num">${r.prevBal > 0 ? "+" : ""}${fmt(r.prevBal)}</span></td>
          <td data-label="الاستحقاق"><span class="num">${fmt(r.due)}</span></td>
          <td data-label="المدفوع" class="txt-green"><span class="num">${fmt(r.paid)}</span></td>
          <td data-label="المرحل" class="${r.balance < 0 ? "txt-red" : r.balance > 0 ? "txt-teal" : "txt-green"}"><strong><span class="num">${r.balance > 0 ? "+" : ""}${fmt(r.balance)}</span></strong></td>
          <td data-label="الحالة">${stTxt}</td>
        </tr>
      `;
    }).join("");

    mView.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>الملخص المالي لشهر ${esc(monthLabel(activeMonth))}</h3>
            <span class="sub">يشمل حركة الخزنة الفعلية والمقدمات والمتأخرات</span>
          </div>
        </div>
        <div class="summary-strip">
          <div class="sum-tile"><span>رصيد أول الشهر</span><strong>${fmt(ledger.monthStartCash)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-green"><span>المحصّل فعلاً (شامل المقدم)</span><strong>${fmt(ledger.monthCollected)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-red"><span>مصروفات الشهر</span><strong>${fmt(ledger.monthExpenses)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-navy"><span>رصيد آخر الشهر (الكاش)</span><strong>${fmt(ledger.monthEndCash)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-red"><span>مديونيات عند المتأخرين</span><strong>${fmt(ledger.totalDebt)} (${ledger.lateCount} شقة)</strong></div>
          <div class="sum-tile accent-teal"><span>أرصدة مقدمة للسكان</span><strong>${fmt(ledger.totalAdvance)} (${ledger.advanceCount} شقة)</strong></div>
        </div>

        <div class="grid-2" style="margin-bottom:0;">
          <div class="table-wrap">
            <table>
              <thead><tr><th colspan="2">تفصيل التحصيل خلال الشهر</th></tr></thead>
              <tbody>
                <tr><td class="right">سداد اشتراك الشهر الحالي</td><td><span class="num">${fmt(ledger.monthCollectedCurrent)}</span></td></tr>
                <tr><td class="right">سداد متأخرات سابقة</td><td><span class="num">${fmt(ledger.monthCollectedArrears)}</span></td></tr>
                <tr><td class="right">دفعات مقدمة (دائنة)</td><td class="txt-teal"><span class="num">${fmt(ledger.monthCollectedAdvance)}</span></td></tr>
                <tr class="total-row"><td class="right">إجمالي التحصيل النقدي</td><td>${fmtCur(ledger.monthCollected)}</td></tr>
              </tbody>
            </table>
          </div>

          <div class="table-wrap">
            <table>
              <thead><tr><th colspan="2">تفصيل المصروفات بالفئة</th></tr></thead>
              <tbody>
                ${expRows}
                <tr class="total-row"><td class="right">إجمالي المصروفات</td><td>${fmtCur(ledger.monthExpenses)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>بيان جميع الشقق (${ledger.aptRows.length} شقة)</h3></div>
        <div class="table-wrap responsive-cards">
          <table>
            <thead>
              <tr><th>الشقة / صاحبها</th><th>الرصيد السابق</th><th>الاستحقاق</th><th>المدفوع</th><th>الرصيد المرحّل</th><th>الحالة</th></tr>
            </thead>
            <tbody>
              ${aptRowsHtml}
              <tr class="total-row">
                <td data-label="الإجمالي">الإجمالي</td>
                <td data-label="السابق">—</td>
                <td data-label="الاستحقاق">${fmt(ledger.totalDue)}</td>
                <td data-label="المدفوع">${fmt(ledger.monthCollected)}</td>
                <td data-label="الديون / المقدمات">دين: ${fmt(ledger.totalDebt)} | مقدم: ${fmt(ledger.totalAdvance)}</td>
                <td data-label="متأخرون">${ledger.lateCount} متأخر</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // العرض السنوي
  const yView = document.getElementById("repYearlyView");
  if (yView) {
    const yr = parseInt(yrEl?.value, 10) || parseYM(activeMonth).y;
    const yd = getYearlySummaryData(yr);
    const activeCats = store.categories;

    yView.innerHTML = `
      <div class="card">
        <div class="card-header"><h3>التقرير السنوي ${esc(yd.year)} - الملخص الشهري</h3></div>
        <div class="summary-strip">
          <div class="sum-tile accent-green"><span>إجمالي التحصيل السنوي</span><strong>${fmt(yd.totInc)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-red"><span>إجمالي المصروفات السنوية</span><strong>${fmt(yd.totExp)} ${esc(store.settings.currency)}</strong></div>
          <div class="sum-tile accent-navy"><span>صافي الحركة السنوية</span><strong>${yd.totNet >= 0 ? "+" : ""}${fmt(yd.totNet)} ${esc(store.settings.currency)}</strong></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>الشهر</th><th>التحصيل الفعلي</th><th>المصروفات</th><th>صافي الشهر</th><th>رصيد الخزنة الختامي</th></tr></thead>
            <tbody>
              ${yd.rows.map((r) => `
                <tr>
                  <td><strong>${esc(r.label)}</strong></td>
                  <td class="txt-green"><span class="num">${fmt(r.inc)}</span></td>
                  <td class="txt-amber"><span class="num">${fmt(r.exp)}</span></td>
                  <td class="${r.net >= 0 ? "txt-green" : "txt-red"}"><span class="num">${r.net >= 0 ? "+" : ""}${fmt(r.net)}</span></td>
                  <td><strong><span class="num">${fmt(r.endCash)}</span></strong></td>
                </tr>
              `).join("")}
              <tr class="total-row">
                <td>الإجمالي السنوي</td>
                <td>${fmt(yd.totInc)}</td>
                <td>${fmt(yd.totExp)}</td>
                <td>${yd.totNet >= 0 ? "+" : ""}${fmt(yd.totNet)}</td>
                <td>—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>تفصيل المصروفات حسب الفئة (${esc(yd.year)})</h3></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>الشهر</th>
                ${activeCats.map((c) => `<th>${esc(c.label)}</th>`).join("")}
                <th>الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              ${yd.rows.map((r) => `
                <tr>
                  <td><strong>${esc(r.label)}</strong></td>
                  ${activeCats.map((c) => `<td><span class="num">${fmt(r.byCat[c.key] || 0)}</span></td>`).join("")}
                  <td><strong><span class="num">${fmt(r.exp)}</span></strong></td>
                </tr>
              `).join("")}
              <tr class="total-row">
                <td>الإجمالي</td>
                ${activeCats.map((c) => `<td>${fmt(yd.catTotals[c.key] || 0)}</td>`).join("")}
                <td>${fmt(yd.totExp)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }
}

// ==========================================================================
// الطباعة المباشرة PDF (A4 - بدون نوافذ منبثقة!)
// ==========================================================================
function runPrint(htmlContent) {
  const area = document.getElementById("printArea");
  if (!area) return;
  area.innerHTML = htmlContent;
  setTimeout(() => window.print(), 120);
}

function printCurrentReport() {
  if (activeReportTab === "yearly") printYearlySummary();
  else printMonthlySummary();
}

function printMonthlySummary() {
  const led = calcLedger(activeMonth);
  const cur = store.settings.currency;
  const nowStr = new Date().toLocaleString("ar-EG");

  const expCatRows = Object.entries(led.expByCat)
    .filter(([, amt]) => amt > 0)
    .map(([k, amt]) => `<tr><td>${esc(getCat(k).label)}</td><td>${fmt(amt)} ${esc(cur)}</td></tr>`)
    .join("") || `<tr><td colspan="2">لا توجد مصروفات مسجلة خلال الشهر</td></tr>`;

  const aptRows = led.aptRows.map((r) => {
    const a = r.apt;
    const st = r.status === "advance" ? "مقدم (دائن)" : r.status === "late" ? "متأخر (مديون)" : r.status === "inactive" ? "معفاة" : "مسدد";
    return `
      <tr>
        <td><strong>${a.number}</strong></td>
        <td>د${a.floor}</td>
        <td>${a.area}م²</td>
        <td>${esc(a.owner_name || "—")}</td>
        <td>${r.prevBal > 0 ? "+" : ""}${fmt(r.prevBal)}</td>
        <td>${fmt(r.due)}</td>
        <td>${fmt(r.paid)}</td>
        <td><strong>${r.balance > 0 ? "+" : ""}${fmt(r.balance)}</strong></td>
        <td>${st}</td>
      </tr>
    `;
  }).join("");

  runPrint(`
    <div class="pr-head">
      <h1>${esc(store.settings.building_name)} — الملخص المالي الشهري</h1>
      <p>شهر: <strong>${esc(monthLabel(activeMonth))}</strong> | تاريخ الطباعة: ${esc(nowStr)}</p>
    </div>

    <div class="pr-kpis">
      <div class="pr-kpi"><span>رصيد أول الشهر</span><strong>${fmt(led.monthStartCash)} ${esc(cur)}</strong></div>
      <div class="pr-kpi"><span>المحصّل فعلاً (شامل المقدم)</span><strong>${fmt(led.monthCollected)} ${esc(cur)}</strong></div>
      <div class="pr-kpi"><span>مصروفات الشهر</span><strong>${fmt(led.monthExpenses)} ${esc(cur)}</strong></div>
      <div class="pr-kpi"><span>رصيد الخزنة آخر الشهر</span><strong>${fmt(led.monthEndCash)} ${esc(cur)}</strong></div>
    </div>

    <h2>أولاً: تفصيل التحصيل والمصروفات</h2>
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
      <table>
        <thead><tr><th>بنود التحصيل النقدي</th><th>المبلغ</th></tr></thead>
        <tbody>
          <tr><td>اشتراك الشهر الحالي</td><td>${fmt(led.monthCollectedCurrent)} ${esc(cur)}</td></tr>
          <tr><td>سداد متأخرات سابقة</td><td>${fmt(led.monthCollectedArrears)} ${esc(cur)}</td></tr>
          <tr><td>دفعات مقدمة (دائنة للسكان)</td><td>${fmt(led.monthCollectedAdvance)} ${esc(cur)}</td></tr>
          <tr class="total-row"><td>الإجمالي المقبوض فعلاً</td><td>${fmt(led.monthCollected)} ${esc(cur)}</td></tr>
        </tbody>
      </table>
      <table>
        <thead><tr><th>بنود المصروفات</th><th>المبلغ</th></tr></thead>
        <tbody>
          ${expCatRows}
          <tr class="total-row"><td>إجمالي المصروفات</td><td>${fmt(led.monthExpenses)} ${esc(cur)}</td></tr>
        </tbody>
      </table>
    </div>

    <div class="pr-note">
      <strong>موقف المديونيات والمقدمات حتى نهاية ${esc(monthLabel(activeMonth))}:</strong>
      إجمالي المديونيات المستحقة عند المتأخرين (غير محصّلة بعد): <strong>${fmt(led.totalDebt)} ${esc(cur)}</strong> (${led.lateCount} شقة) |
      إجمالي الأرصدة المقدمة الدائنة للسكان (موجودة بالخزنة ومغطاة لشهور قادمة): <strong>${fmt(led.totalAdvance)} ${esc(cur)}</strong> (${led.advanceCount} شقة) |
      نسبة تغطية استحقاق الشهر: <strong>${led.collectionRate}%</strong>
    </div>

    <h2>ثانياً: بيان حسابات الشقق (${led.aptRows.length} شقة)</h2>
    <table>
      <thead>
        <tr>
          <th>شقة</th><th>دور</th><th>مساحة</th><th>اسم صاحب الشقة</th>
          <th>الرصيد السابق</th><th>الاستحقاق</th><th>المدفوع</th><th>الرصيد المرحّل</th><th>الحالة</th>
        </tr>
      </thead>
      <tbody>
        ${aptRows}
        <tr class="total-row">
          <td colspan="5">الإجمالي</td>
          <td>${fmt(led.totalDue)}</td>
          <td>${fmt(led.monthCollected)}</td>
          <td colspan="2">ديون: ${fmt(led.totalDebt)} | مقدم: ${fmt(led.totalAdvance)}</td>
        </tr>
      </tbody>
    </table>

    <div class="pr-sign">
      <div>أمين الصندوق: ...........................</div>
      <div>رئيس اتحاد الملاك: ...........................</div>
    </div>
    <div class="pr-footer">تم إنشاء هذا التقرير عبر نظام إدارة العمارة — ${esc(store.settings.building_name)}</div>
  `);
}

function printArrearsReport() {
  const led = calcLedger(activeMonth);
  const rows = led.aptRows.filter((r) => r.balance < -0.005).sort((a, b) => a.balance - b.balance);
  const totDebt = r2(rows.reduce((s, r) => s + Math.abs(r.balance), 0));
  const cur = store.settings.currency;

  runPrint(`
    <div class="pr-head">
      <h1>${esc(store.settings.building_name)} — كشف الشقق المتأخرة</h1>
      <p>المستحقات التراكمية حتى: <strong>${esc(monthLabel(activeMonth))}</strong> | ${esc(new Date().toLocaleString("ar-EG"))}</p>
    </div>
    <div class="pr-kpis" style="grid-template-columns:repeat(2,1fr);">
      <div class="pr-kpi"><span>عدد الشقق المتأخرة</span><strong>${rows.length} شقة</strong></div>
      <div class="pr-kpi"><span>إجمالي المديونيات</span><strong>${fmt(totDebt)} ${esc(cur)}</strong></div>
    </div>
    <table>
      <thead>
        <tr><th>شقة</th><th>دور</th><th>مساحة</th><th>اسم صاحب الشقة</th><th>الهاتف</th><th>الإشغال</th><th>الاشتراك الفعلي</th><th>شهور التأخر</th><th>إجمالي الدين</th></tr>
      </thead>
      <tbody>
        ${rows.map((r) => `
          <tr>
            <td><strong>${r.apt.number}</strong></td>
            <td>${r.apt.floor}</td>
            <td>${r.apt.area}</td>
            <td>${esc(r.apt.owner_name || "—")}</td>
            <td>${esc(r.apt.phone || "—")}</td>
            <td>${r.apt.is_resident ? "مقيم" : "غير مقيم"}</td>
            <td>${fmt(r.eff)}</td>
            <td>${r.debtMonthsCount}</td>
            <td><strong>${fmt(Math.abs(r.balance))}</strong></td>
          </tr>
        `).join("")}
        <tr class="total-row"><td colspan="8">إجمالي المستحقات</td><td>${fmt(totDebt)} ${esc(cur)}</td></tr>
      </tbody>
    </table>
    <div class="pr-sign">
      <div>أمين الصندوق: ...........................</div>
      <div>رئيس اتحاد الملاك: ...........................</div>
    </div>
  `);
}

function printYearlySummary() {
  const yr = parseInt(document.getElementById("repYear")?.value, 10) || parseYM(activeMonth).y;
  const yd = getYearlySummaryData(yr);
  const cur = store.settings.currency;
  const cats = store.categories;

  runPrint(`
    <div class="pr-head">
      <h1>${esc(store.settings.building_name)} — التقرير السنوي ${esc(yd.year)}</h1>
      <p>تاريخ الطباعة: ${esc(new Date().toLocaleString("ar-EG"))}</p>
    </div>
    <div class="pr-kpis" style="grid-template-columns:repeat(3,1fr);">
      <div class="pr-kpi"><span>إجمالي التحصيل السنوي</span><strong>${fmt(yd.totInc)} ${esc(cur)}</strong></div>
      <div class="pr-kpi"><span>إجمالي المصروفات السنوية</span><strong>${fmt(yd.totExp)} ${esc(cur)}</strong></div>
      <div class="pr-kpi"><span>صافي الحركة</span><strong>${yd.totNet >= 0 ? "+" : ""}${fmt(yd.totNet)} ${esc(cur)}</strong></div>
    </div>
    <h2>أولاً: الملخص الشهري</h2>
    <table>
      <thead><tr><th>الشهر</th><th>التحصيل الفعلي</th><th>المصروفات</th><th>صافي الشهر</th><th>رصيد الخزنة</th></tr></thead>
      <tbody>
        ${yd.rows.map((r) => `<tr><td>${esc(r.label)}</td><td>${fmt(r.inc)}</td><td>${fmt(r.exp)}</td><td>${r.net >= 0 ? "+" : ""}${fmt(r.net)}</td><td>${fmt(r.endCash)}</td></tr>`).join("")}
        <tr class="total-row"><td>الإجمالي</td><td>${fmt(yd.totInc)}</td><td>${fmt(yd.totExp)}</td><td>${yd.totNet >= 0 ? "+" : ""}${fmt(yd.totNet)}</td><td>—</td></tr>
      </tbody>
    </table>
    <h2>ثانياً: تفصيل المصروفات حسب الفئة</h2>
    <table>
      <thead><tr><th>الشهر</th>${cats.map((c) => `<th>${esc(c.label)}</th>`).join("")}<th>الإجمالي</th></tr></thead>
      <tbody>
        ${yd.rows.map((r) => `<tr><td>${esc(r.label)}</td>${cats.map((c) => `<td>${fmt(r.byCat[c.key] || 0)}</td>`).join("")}<td><strong>${fmt(r.exp)}</strong></td></tr>`).join("")}
        <tr class="total-row"><td>الإجمالي</td>${cats.map((c) => `<td>${fmt(yd.catTotals[c.key] || 0)}</td>`).join("")}<td>${fmt(yd.totExp)}</td></tr>
      </tbody>
    </table>
    <div class="pr-sign">
      <div>أمين الصندوق: ...........................</div>
      <div>رئيس اتحاد الملاك: ...........................</div>
    </div>
  `);
}

function printAptStatement(aptId) {
  const st = calcAptStatement(aptId, activeMonth);
  if (!st.apt) return;
  const a = st.apt;
  const cur = store.settings.currency;
  runPrint(`
    <div class="pr-head">
      <h1>كشف حساب شقة ${a.number} — ${esc(store.settings.building_name)}</h1>
      <p>صاحب الشقة: <strong>${esc(a.owner_name || "—")}</strong> | الدور: ${a.floor} | المساحة: ${a.area} م² | حتى: ${esc(monthLabel(activeMonth))}</p>
    </div>
    <table>
      <thead><tr><th>الشهر</th><th>الرصيد السابق</th><th>الاستحقاق</th><th>المدفوع</th><th>الرصيد المرحّل</th></tr></thead>
      <tbody>
        ${st.rows.map((r) => `<tr><td>${esc(monthLabel(r.month))}</td><td>${r.prev > 0 ? "+" : ""}${fmt(r.prev)}</td><td>${fmt(r.due)}</td><td>${fmt(r.paid)}</td><td><strong>${r.balance > 0 ? "+" : ""}${fmt(r.balance)}</strong></td></tr>`).join("")}
        <tr class="total-row"><td colspan="4">الرصيد النهائي حتى ${esc(monthLabel(activeMonth))}</td><td>${st.endBalance > 0 ? "+" : ""}${fmt(st.endBalance)} ${esc(cur)}</td></tr>
      </tbody>
    </table>
    <div class="pr-footer">موجب (+) = رصيد مقدم دائن | سالب (−) = مديونية مستحقة</div>
  `);
}

function printReceipt(payId) {
  const p = store.payments.find((x) => x.id === payId);
  if (!p) return;
  const a = getApt(p.apartment_id);
  const cur = store.settings.currency;
  const led = calcLedger(p.month);
  const row = led.aptRows.find((r) => r.apt.id === p.apartment_id);
  const balAfter = row ? row.balance : 0;

  runPrint(`
    <div class="pr-receipt">
      <div class="pr-head">
        <h1>إيصال استلام نقدية</h1>
        <p>${esc(store.settings.building_name)}</p>
      </div>
      <div class="pr-receipt-grid">
        <div><strong>رقم الإيصال:</strong> ${esc(p.receipt_no || p.id.slice(0, 8))}</div>
        <div><strong>تاريخ الدفع:</strong> ${esc(p.payment_date)}</div>
        <div><strong>رقم الشقة:</strong> ${a ? a.number : p.apartment_id} (${a ? "الدور " + a.floor : ""})</div>
        <div><strong>اسم صاحب الشقة:</strong> ${esc(a && a.owner_name ? a.owner_name : "—")}</div>
        <div><strong>عن شهر:</strong> ${esc(monthLabel(p.month))}</div>
        <div><strong>طريقة الدفع:</strong> ${esc(PAY_METHODS[p.method] || p.method)}</div>
      </div>
      <div style="border:1.5px solid #0f2942; border-radius:8px; padding:14px; text-align:center; background:#f8fafc; margin:14px 0;">
        <div style="font-size:12px; color:#475569;">المبلغ المستلم</div>
        <div style="font-size:24px; font-weight:800; color:#0f2942;">${fmt(p.amount)} ${esc(cur)}</div>
      </div>
      <div style="font-size:12px; color:#334155;">
        <strong>البيان:</strong> ${esc(p.note || "اشتراك صيانة وخدمات العمارة")}<br/>
        <strong>الرصيد بعد السداد (${esc(monthLabel(p.month))}):</strong>
        ${balAfter > 0 ? `+${fmt(balAfter)} ${esc(cur)} (رصيد مقدم دائن)` : balAfter < 0 ? `${fmt(balAfter)} ${esc(cur)} (متبقي مستحق)` : `0 ${esc(cur)} (خالص السداد)`}
      </div>
      <div class="pr-sign">
        <div>المستلم: ...........................</div>
        <div>التوقيع: ...........................</div>
      </div>
    </div>
  `);
}

// ==========================================================================
// تصدير Excel (CSV UTF-8 with BOM)
// ==========================================================================
function downloadCsv(filename, rows) {
  const escCsv = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "\uFEFF" + rows.map((r) => r.map(escCsv).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportFullCsv() {
  const led = calcLedger(activeMonth);
  const rows = [
    ["الشقة", "الدور", "المساحة", "اسم صاحب الشقة", "الهاتف", "الإشغال", "الاشتراك الأساسي", "الخصم", "الفعلية", "الرصيد السابق", "المدفوع بالشهر", "الرصيد المرحل", "الحالة"]
  ];
  led.aptRows.forEach((r) => {
    const a = r.apt;
    rows.push([
      a.number, a.floor, a.area, a.owner_name, a.phone,
      a.is_resident ? "مقيم" : "غير مقيم",
      a.base_fee, a.discount, r.eff, r.prevBal, r.paid, r.balance,
      r.status === "advance" ? "مقدم" : r.status === "late" ? "متأخر" : r.status === "inactive" ? "معفاة" : "مسدد"
    ]);
  });
  downloadCsv(`building_apartments_${activeMonth}.csv`, rows);
  toast("تم تصدير ملف CSV بنجاح.", "ok");
}

function exportArrearsCsv() {
  const led = calcLedger(activeMonth);
  const rows = [["الشقة", "الدور", "المساحة", "اسم صاحب الشقة", "الهاتف", "الاشتراك الفعلي", "شهور التأخر", "إجمالي الدين"]];
  led.aptRows.filter((r) => r.balance < -0.005).sort((a, b) => a.balance - b.balance).forEach((r) => {
    rows.push([r.apt.number, r.apt.floor, r.apt.area, r.apt.owner_name, r.apt.phone, r.eff, r.debtMonthsCount, Math.abs(r.balance)]);
  });
  downloadCsv(`building_arrears_${activeMonth}.csv`, rows);
  toast("تم تصدير كشف المتأخرين CSV بنجاح.", "ok");
}

function exportCurrentReportCsv() {
  if (activeReportTab === "monthly") return exportFullCsv();
  const yr = parseInt(document.getElementById("repYear")?.value, 10) || parseYM(activeMonth).y;
  const yd = getYearlySummaryData(yr);
  const cats = store.categories;
  const rows = [["الشهر", "التحصيل", "المصروفات", "الصافي", "رصيد الخزنة", ...cats.map((c) => c.label)]];
  yd.rows.forEach((r) => {
    rows.push([r.label, r.inc, r.exp, r.net, r.endCash, ...cats.map((c) => r.byCat[c.key] || 0)]);
  });
  rows.push(["الإجمالي", yd.totInc, yd.totExp, yd.totNet, "", ...cats.map((c) => yd.catTotals[c.key] || 0)]);
  downloadCsv(`building_yearly_${yr}.csv`, rows);
  toast("تم تصدير التقرير السنوي CSV بنجاح.", "ok");
}

// ==========================================================================
// 7) الإعدادات والنسخ الاحتياطي والاستيراد (يدعم الصيغ القديمة!)
// ==========================================================================
function renderSettings() {
  const s = store.settings;
  document.getElementById("setBuildingName").value = s.building_name || "";
  document.getElementById("setStartMonth").value = s.start_month || currentYM();
  document.getElementById("setOpeningCash").value = s.opening_cash || 0;
  document.getElementById("setCurrency").value = s.currency || "ج.م";
  document.getElementById("setFee140").value = s.fee_140;
  document.getElementById("setFee145").value = s.fee_145;
  document.getElementById("setFee160").value = s.fee_160;
  document.getElementById("setDiscount").value = s.non_resident_discount;
  document.getElementById("regenFloors").value = s.floors || 12;
  updateSyncUI();
}

function readSettingsFromForm() {
  return {
    id: 1,
    building_name: document.getElementById("setBuildingName").value.trim() || "اتحاد ملاك اليسر",
    start_month: isValidYM(document.getElementById("setStartMonth").value) ? document.getElementById("setStartMonth").value : store.settings.start_month,
    opening_cash: r2(document.getElementById("setOpeningCash").value),
    currency: document.getElementById("setCurrency").value.trim() || "ج.م",
    fee_140: Math.max(0, r2(document.getElementById("setFee140").value)),
    fee_145: Math.max(0, r2(document.getElementById("setFee145").value)),
    fee_160: Math.max(0, r2(document.getElementById("setFee160").value)),
    non_resident_discount: Math.max(0, r2(document.getElementById("setDiscount").value)),
    floors: store.settings.floors || 12
  };
}

function saveSettingsForm(e) {
  e.preventDefault();
  store.settings = readSettingsFromForm();
  saveLocal();
  queueOp("bld_settings", "upsert", store.settings);
  renderAll();
  toast("تم حفظ الإعدادات بنجاح.", "ok");
}

function applySettingsToAllApts() {
  const newS = readSettingsFromForm();
  if (!confirm("هل تريد حفظ الإعدادات وتطبيق الاشتراكات والخصم على جميع الشقق الحالية؟")) return;
  store.settings = newS;
  const map = { 140: newS.fee_140, 145: newS.fee_145, 160: newS.fee_160 };
  store.apartments.forEach((a) => {
    if (map[a.area] !== undefined) a.base_fee = map[a.area];
    a.discount = newS.non_resident_discount;
  });
  saveLocal();
  queueOp("bld_settings", "upsert", store.settings);
  queueOp("bld_apartments", "upsert_many", store.apartments);
  renderAll();
  toast("تم حفظ الإعدادات وتطبيقها على كل الشقق.", "ok");
}

function exportJsonBackup() {
  const payload = {
    app: "yousser_building_v3",
    exported_at: new Date().toISOString(),
    data: store
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `building_backup_${todayISO()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast("تم تنزيل النسخة الاحتياطية JSON.", "ok");
}

function convertLegacyObject(parsed) {
  // الصيغة الجديدة v3
  if (parsed && parsed.data && Array.isArray(parsed.data.apartments)) {
    return normalizeStore(parsed.data);
  }
  if (parsed && Array.isArray(parsed.apartments) && parsed.settings) {
    return normalizeStore(parsed);
  }
  // صيغة الكود المرفق bldg_v2 (apts / pays / exps)
  if (parsed && Array.isArray(parsed.apts)) {
    const st = parsed.settings || {};
    const settings = {
      id: 1,
      building_name: "اتحاد ملاك اليسر",
      start_month: `${new Date().getFullYear()}-01`,
      opening_cash: 0,
      fee_140: Number(st.f140 ?? 300),
      fee_145: Number(st.f145 ?? 320),
      fee_160: Number(st.f160 ?? 350),
      non_resident_discount: Number(st.disc ?? 100),
      floors: 12,
      currency: "ج.م"
    };
    const sorted = [...parsed.apts].sort((a, b) => (a.floor || 1) - (b.floor || 1) || (a.number || 0) - (b.number || 0));
    const idMap = {};
    const apartments = sorted.map((a, i) => {
      const newId = i + 1;
      idMap[a.id] = newId;
      return {
        id: newId,
        number: newId,
        floor: Number(a.floor || Math.floor(i / 3) + 1),
        area: Number(a.area || 140),
        base_fee: Math.max(0, Number(a.fee || 0)),
        is_resident: a.res !== 0,
        discount: Math.max(0, Number(a.disc ?? settings.non_resident_discount)),
        owner_name: String(a.name || ""),
        phone: "",
        opening_balance: 0,
        is_active: true,
        notes: ""
      };
    });
    const payments = [];
    (parsed.pays || []).forEach((p) => {
      const total = r2((Number(p.paid) || 0) + (Number(p.adv) || 0));
      if (total > 0 && idMap[p.apt_id]) {
        payments.push({
          id: uuid(),
          apartment_id: idMap[p.apt_id],
          month: isValidYM(p.month) ? p.month : settings.start_month,
          amount: total,
          payment_date: isValidYM(p.month) ? `${p.month}-01` : todayISO(),
          method: "cash",
          receipt_no: "",
          note: p.adv > 0 ? `مستورد (منه مقدم ${p.adv})` : "مستورد"
        });
      }
    });
    const expenses = (parsed.exps || []).filter((e) => Number(e.amt) > 0).map((e) => ({
      id: uuid(),
      month: isValidYM(e.month) ? e.month : settings.start_month,
      category_key: e.cat || "maintenance",
      amount: r2(e.amt),
      expense_date: isValidYM(e.month) ? `${e.month}-01` : todayISO(),
      receipt_no: "",
      note: String(e.note || "")
    }));
    const months = [...payments.map((p) => p.month), ...expenses.map((e) => e.month)].sort();
    if (months.length > 0) settings.start_month = months[0];
    return normalizeStore({ settings, categories: defaultCategories(), apartments, payments, expenses });
  }
  // صيغة المستودع القديم union_state (apartments + monthsData)
  const cand = (parsed && parsed.state && parsed.state.monthsData) ? parsed.state : parsed;
  if (cand && Array.isArray(cand.apartments) && cand.monthsData) {
    const yr = Number(cand.year) || new Date().getFullYear();
    const settings = {
      id: 1,
      building_name: "اتحاد ملاك اليسر",
      start_month: `${yr}-01`,
      opening_cash: r2(cand.openingCash || 0),
      fee_140: 700,
      fee_145: 725,
      fee_160: 800,
      non_resident_discount: 100,
      floors: Math.ceil(cand.apartments.length / 3) || 12,
      currency: "ج.م"
    };
    const apartments = cand.apartments.map((a, i) => {
      const flNum = parseInt(String(a.floor || "").replace(/\D/g, ""), 10) || (Math.floor(i / 3) + 1);
      return {
        id: Number(a.id || i + 1),
        number: Number(a.id || i + 1),
        floor: flNum,
        area: Number(a.area || 140),
        base_fee: Math.max(0, r2(a.fee || 0)),
        is_resident: true,
        discount: 100,
        owner_name: String(a.owner || ""),
        phone: String(a.phone || ""),
        opening_balance: r2(a.balance || 0),
        is_active: true,
        notes: ""
      };
    });
    const catNameToKey = {
      "صيانة": "maintenance",
      "أسانسير": "elevator",
      "كهرباء": "electricity",
      "بواب": "doorman",
      "بواب وحراسة": "doorman",
      "طوارئ": "emergency",
      "مياه ونظافة": "water"
    };
    const payments = [];
    const expenses = [];
    for (let m = 0; m < 12; m++) {
      const md = cand.monthsData[m];
      if (!md) continue;
      const ym = `${yr}-${pad2(m + 1)}`;
      (md.transactions || []).forEach((t) => {
        const amt = r2(t.paidAmount || 0);
        if (amt > 0) {
          payments.push({
            id: uuid(),
            apartment_id: Number(t.aptId),
            month: ym,
            amount: amt,
            payment_date: `${ym}-01`,
            method: "cash",
            receipt_no: "",
            note: String(t.note || "")
          });
        }
      });
      (md.expenses || []).forEach((e) => {
        const amt = r2(e.amount || 0);
        if (amt > 0) {
          expenses.push({
            id: uuid(),
            month: ym,
            category_key: catNameToKey[e.category] || "maintenance",
            amount: amt,
            expense_date: `${ym}-01`,
            receipt_no: "",
            note: String(e.note || (catNameToKey[e.category] ? "" : e.category || ""))
          });
        }
      });
    }
    return normalizeStore({ settings, categories: defaultCategories(), apartments, payments, expenses });
  }
  return null;
}

function importJsonBackup() {
  const input = document.getElementById("importJsonInput");
  const file = input && input.files && input.files[0];
  if (!file) return toast("اختر ملف JSON أولاً.", "warn");
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const converted = convertLegacyObject(parsed);
      if (!converted) throw new Error("تنسيق الملف غير معروف.");
      if (!confirm("سيتم استبدال البيانات الحالية بمحتوى الملف المستورد. هل تريد المتابعة؟")) return;
      store = converted;
      saveLocal();
      queueOp("bld_settings", "replace_all", null);
      input.value = "";
      renderAll();
      toast("تمت استعادة البيانات بنجاح.", "ok");
      go("home");
    } catch (err) {
      toast("خطأ في قراءة الملف: " + err.message, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

async function importFromLegacyCloud() {
  if (!sb || !sessionUser) return;
  if (!confirm("سيتم قراءة البيانات من جدول union_state القديم (بدون تعديله أو حذفه) واستبدال البيانات الحالية في التطبيق الجديد. متابعة؟")) return;
  try {
    const { data, error } = await sb.from("union_state").select("state").eq("id", 1).maybeSingle();
    if (error) throw error;
    if (!data || !data.state) return toast("لا توجد بيانات في union_state القديم.", "warn");
    const converted = convertLegacyObject(data.state);
    if (!converted) return toast("تعذر تحويل بيانات union_state.", "err");
    store = converted;
    saveLocal();
    queueOp("bld_settings", "replace_all", null);
    renderAll();
    toast("تم استيراد بيانات union_state القديم بنجاح (الجدول القديم ما زال سليماً).", "ok");
    go("home");
  } catch (err) {
    toast("خطأ أثناء الاستيراد: " + err.message, "err");
  }
}

function confirmRegenerateApts() {
  if (!confirm("⚠️ سيتم حذف جميع الشقق والمدفوعات والمصروفات وإعادة توليد الشقق من 1 إلى " + (Number(document.getElementById("regenFloors").value || 12) * 3) + ". هل أنت متأكد؟")) return;
  if (!confirm("تأكيد أخير: يُنصح بتنزيل نسخة JSON احتياطية قبل المتابعة!")) return;
  const floors = Math.max(1, Math.min(50, parseInt(document.getElementById("regenFloors").value, 10) || 12));
  store.settings.floors = floors;
  store.apartments = generateApartments(floors, store.settings);
  store.payments = [];
  store.expenses = [];
  saveLocal();
  queueOp("bld_settings", "replace_all", null);
  renderAll();
  toast(`تم إعادة توليد ${store.apartments.length} شقة (1 إلى ${store.apartments.length}).`, "ok");
  go("home");
}

function confirmClearTransactions() {
  if (!confirm("⚠️ سيتم مسح جميع المدفوعات والمصروفات فقط مع الإبقاء على بيانات الشقق وأسماء الملاك. متابعة؟")) return;
  if (!confirm("تأكيد أخير لمسح المدفوعات والمصروفات؟")) return;
  store.payments = [];
  store.expenses = [];
  saveLocal();
  queueOp("bld_payments", "clear_tx", null);
  renderAll();
  toast("تم مسح المدفوعات والمصروفات.", "ok");
}

// ==========================================================================
// التشغيل الأولي وتسجيل Service Worker (PWA)
// ==========================================================================
document.addEventListener("DOMContentLoaded", () => {
  loadLocal();
  activeMonth = currentYM();
  document.getElementById("globalMonth").value = activeMonth;
  renderAll();
  initSupabase();

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./service-worker.js").catch(() => {});
    });
  }
});
