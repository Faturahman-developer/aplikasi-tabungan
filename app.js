'use strict';

/* =========================================================
   TABUNGAN NIKAH BERSAMA — app.js
   Backend: Supabase (Auth + Postgres + Realtime)
   ========================================================= */

/* ---------------------------------------------------------
   0. SUPABASE CLIENT
   --------------------------------------------------------- */
const CONFIG = window.SUPABASE_CONFIG || {};
const CONFIG_IS_MISSING =
  !CONFIG.url ||
  !CONFIG.anonKey ||
  CONFIG.url.includes('YOUR-PROJECT-REF') ||
  CONFIG.anonKey.includes('YOUR-ANON-PUBLIC-KEY');

let supabaseClient = null;
if (!CONFIG_IS_MISSING && window.supabase && typeof window.supabase.createClient === 'function') {
  supabaseClient = window.supabase.createClient(CONFIG.url, CONFIG.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}

/* ---------------------------------------------------------
   1. KONSTANTA
   --------------------------------------------------------- */
const WEDDING_DATE = new Date('2027-12-04T00:00:00');
const SAFETY_POLL_MS = 20000; // fallback polling kalau realtime terputus
const NET_TIMEOUT_MS = 10000; // batas waktu semua panggilan jaringan (data & auth)
const BOOT_WATCHDOG_MS = 12000; // pengaman: layar boot tidak boleh macet melebihi ini

/* ---------------------------------------------------------
   2. STATE APLIKASI
   --------------------------------------------------------- */
let transactions = [];
let goals = [];                           // daftar target/tujuan tabungan
let activeTab = 'gabungan';               // 'pria' | 'wanita' | 'gabungan'
let goalFilter = 'semua';                 // 'semua' | id goal
let kategoriFilter = 'semua';             // 'semua' | kategori unik bebas
let dateFrom = '';                        // '' | 'YYYY-MM-DD'
let dateTo = '';                          // '' | 'YYYY-MM-DD'
let filterOptions = { kategori: [] };     // cache opsi unik untuk dropdown dinamis
let editingId = null;
let pendingDeleteId = null;
let confirmMode = 'transaction';          // 'transaction' | 'goal'
let currentSession = null;
let dashboardBooted = false;
let realtimeChannel = null;
let safetyPollTimer = null;
let realtimeConnected = false;
let bootSettled = false;

/* ---------------------------------------------------------
   3. ELEMEN DOM
   --------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

const bootLoader = $('bootLoader');
const loginScreen = $('loginScreen');
const dashboardScreen = $('dashboardScreen');
const loginForm = $('loginForm');
const loginEmail = $('loginEmail');
const loginPassword = $('loginPassword');
const loginError = $('loginError');
const loginSubmitBtn = $('loginSubmitBtn');
const togglePasswordBtn = $('togglePassword');
const logoutBtn = $('logoutBtn');

const goalsList = $('goalsList');
const addGoalBtn = $('addGoalBtn');

const goalModalOverlay = $('goalModalOverlay');
const goalModalTitle = $('goalModalTitle');
const goalForm = $('goalForm');
const goalIdInput = $('goalIdInput');
const goalTitleInput = $('goalTitleInput');
const goalAmountInput = $('goalAmountInput');
const closeGoalModalBtn = $('closeGoalModalBtn');
const cancelGoalBtn = $('cancelGoalBtn');
const saveGoalBtn = $('saveGoalBtn');

const sumTotal = $('sumTotal');
const sumPria = $('sumPria');
const sumWanita = $('sumWanita');

const tabButtons = document.querySelectorAll('.tab-btn');
const filterGoal = $('filterGoal');
const filterKategori = $('filterKategori');
const filterDateFrom = $('filterDateFrom');
const filterDateTo = $('filterDateTo');

const kategoriSummaryWrap = $('kategoriSummaryWrap');
const kategoriSummaryLabel = $('kategoriSummaryLabel');
const kategoriSummaryValue = $('kategoriSummaryValue');

const rangeSummaryWrap = $('rangeSummaryWrap');
const rangePeriod = $('rangePeriod');
const rangeTotal = $('rangeTotal');
const rangeCount = $('rangeCount');

const tableTitle = $('tableTitle');
const tableCount = $('tableCount');
const filterToggleBtn = $('filterToggleBtn');
const filterPanel = $('filterPanel');
const filterActiveCount = $('filterActiveCount');
const resetFilterBtn = $('resetFilterBtn');
const actionMenu = $('actionMenu');
const txTableBody = $('txTableBody');
const emptyState = $('emptyState');
const loadingState = $('loadingState');

const fabAdd = $('fabAdd');
const modalOverlay = $('modalOverlay');
const modalTitle = $('modalTitle');
const closeModalBtn = $('closeModalBtn');
const cancelModalBtn = $('cancelModalBtn');
const txForm = $('txForm');
const txId = $('txId');
const tujuanInput = $('tujuanInput');
const kategoriInput = $('kategoriInput');
const nominalInput = $('nominalInput');
const tanggalInput = $('tanggalInput');
const keteranganInput = $('keteranganInput');
const submitTxBtn = $('submitTxBtn');

const confirmOverlay = $('confirmOverlay');
const confirmTitle = $('confirmTitle');
const confirmText = $('confirmText');
const cancelDeleteBtn = $('cancelDeleteBtn');
const confirmDeleteBtn = $('confirmDeleteBtn');

const toastEl = $('toast');
let toastTimer = null;

/* ---------------------------------------------------------
   4. UTILITAS UMUM
   --------------------------------------------------------- */
function formatRupiah(number) {
  const n = Number(number) || 0;
  return 'Rp ' + n.toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

function parseRupiahInput(str) {
  const digits = String(str || '').replace(/\D/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

function formatNumberLive(str) {
  const digits = String(str || '').replace(/\D/g, '');
  return digits ? Number(digits).toLocaleString('id-ID') : '';
}

function formatTanggalDisplay(isoDate) {
  if (!isoDate) return '-';
  const d = new Date(isoDate + 'T00:00:00');
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

function todayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60000);
  return local.toISOString().slice(0, 10);
}

// Sanitasi output: selalu lewat textContent, tidak pernah menaruh input
// pengguna langsung ke innerHTML tanpa escape.
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

function showToast(message, isError) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.toggle('toast-error', !!isError);
  toastEl.hidden = false;
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, isError ? 3200 : 2200);
}

// Terjemahkan pesan error Supabase yang umum ke Bahasa Indonesia yang
// ramah pengguna. Error asli tetap dicatat ke console untuk debugging.
function friendlyErrorMessage(error, fallback) {
  const msg = (error && error.message) || '';
  if (String(msg).startsWith('TIMEOUT')) return 'Koneksi ke server lambat atau terputus. Periksa jaringan Anda dan coba lagi.';
  if (/invalid login credentials/i.test(msg)) return 'Email atau kata sandi salah.';
  if (/email not confirmed/i.test(msg)) return 'Email belum dikonfirmasi. Cek kotak masuk email Anda.';
  if (/failed to fetch/i.test(msg) || /networkerror/i.test(msg)) return 'Tidak ada koneksi internet. Periksa jaringan Anda.';
  if (/row-level security/i.test(msg) || /permission denied/i.test(msg)) return 'Anda tidak memiliki izin untuk melakukan aksi ini.';
  if (/foreign key|violates.*constraint/i.test(msg)) return 'Data ini masih dipakai oleh data lain sehingga tidak bisa diubah/dihapus.';
  if (/jwt|token/i.test(msg) && /expired|invalid/i.test(msg)) return 'Sesi Anda berakhir. Silakan masuk kembali.';
  return fallback || 'Terjadi kesalahan. Silakan coba lagi.';
}

function logAndToastError(context, error, fallback) {
  console.error(`[TabunganNikah] ${context}:`, error);
  showToast(friendlyErrorMessage(error, fallback), true);
}

/* ---------------------------------------------------------
   5. KONFIGURASI HILANG — TAMPILKAN PESAN JELAS
   --------------------------------------------------------- */
function renderConfigMissing() {
  bootSettled = true;
  bootLoader.hidden = false;
  bootLoader.textContent = '';
  const box = document.createElement('div');
  box.style.maxWidth = '420px';
  box.style.textAlign = 'center';
  box.style.padding = '0 20px';
  box.innerHTML = `
    <p style="font-weight:700;margin-bottom:8px;">Supabase belum dikonfigurasi</p>
    <p style="color:var(--color-text-muted);font-size:0.88rem;">
      Buka file <code>config.js</code>, isi <code>url</code> dan <code>anonKey</code>
      dengan nilai dari project Supabase Anda. Lihat <code>SETUP.md</code> untuk panduan lengkap.
    </p>`;
  bootLoader.appendChild(box);
}

// Tampilkan pesan error di layar boot lengkap dengan tombol "Coba Lagi",
// supaya aplikasi TIDAK PERNAH macet selamanya di "Memuat…".
function showBootError(message) {
  bootSettled = true;
  bootLoader.hidden = false;
  bootLoader.textContent = '';
  const box = document.createElement('div');
  box.style.maxWidth = '380px';
  box.style.textAlign = 'center';
  box.style.padding = '0 20px';
  const msg = document.createElement('p');
  msg.style.fontWeight = '600';
  msg.style.marginBottom = '16px';
  msg.textContent = message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'btn btn-primary';
  retry.textContent = 'Coba Lagi';
  retry.addEventListener('click', () => location.reload());
  box.append(msg, retry);
  bootLoader.appendChild(box);
}

// Pengaman global: jika app masih juga belum memutuskan menampilkan
// login/dashboard/error dalam BOOT_WATCHDOG_MS, tampilkan pesan + tombol
// coba lagi. Menutup semua kemungkinan "hang" yang tak tertangkap.
function armBootWatchdog() {
  setTimeout(() => {
    if (!bootSettled) {
      console.error('[TabunganNikah] Boot watchdog: app tidak selesai dimuat dalam batas waktu.');
      showBootError('Aplikasi tidak dapat selesai dimuat. Periksa koneksi internet Anda, lalu coba lagi.');
    }
  }, BOOT_WATCHDOG_MS);
}

/* ---------------------------------------------------------
   6. AUTENTIKASI (Supabase Auth)
   --------------------------------------------------------- */
function showLoginScreen() {
  bootSettled = true;
  bootLoader.hidden = true;
  dashboardScreen.hidden = true;
  loginScreen.hidden = false;
  teardownDashboard();
}

function showDashboardScreen() {
  bootSettled = true;
  bootLoader.hidden = true;
  loginScreen.hidden = true;
  dashboardScreen.hidden = false;
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  loginError.hidden = true;
  const email = loginEmail.value.trim();
  const password = loginPassword.value;

  if (!email || !password) {
    loginError.textContent = 'Isi email dan kata sandi.';
    loginError.hidden = false;
    return;
  }

  loginSubmitBtn.disabled = true;
  loginSubmitBtn.textContent = 'Memproses…';

  try {
    const { error } = await withTimeout(
      supabaseClient.auth.signInWithPassword({ email, password }),
      NET_TIMEOUT_MS,
      'signIn'
    );
    if (error) {
      loginError.textContent = friendlyErrorMessage(error, 'Gagal masuk. Silakan coba lagi.');
      loginError.hidden = false;
      console.error('[TabunganNikah] signInWithPassword:', error);
      return;
    }
    // Sukses: onAuthStateChange akan menangani transisi ke dashboard.
    loginForm.reset();
  } catch (err) {
    loginError.textContent = friendlyErrorMessage(err, 'Gagal masuk. Silakan coba lagi.');
    loginError.hidden = false;
    console.error('[TabunganNikah] signInWithPassword (exception):', err);
  } finally {
    loginSubmitBtn.disabled = false;
    loginSubmitBtn.textContent = 'Masuk';
  }
}

async function handleLogout() {
  logoutBtn.disabled = true;
  try {
    const { error } = await withTimeout(supabaseClient.auth.signOut(), NET_TIMEOUT_MS, 'signOut');
    if (error) {
      logAndToastError('signOut', error, 'Gagal keluar. Coba lagi.');
    }
    // onAuthStateChange akan menampilkan layar login setelah SIGNED_OUT.
  } finally {
    logoutBtn.disabled = false;
  }
}

if (togglePasswordBtn) {
  togglePasswordBtn.addEventListener('click', () => {
    const isPassword = loginPassword.type === 'password';
    loginPassword.type = isPassword ? 'text' : 'password';
    togglePasswordBtn.textContent = isPassword ? 'Sembunyikan' : 'Tampilkan';
  });
}

/* ---------------------------------------------------------
   7. AKSES DATA (Supabase Postgres)
   --------------------------------------------------------- */
async function fetchGoals() {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('goals')
      .select('id, title, target_amount, created_at, updated_at')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }),
    NET_TIMEOUT_MS,
    'fetchGoals'
  );

  if (error) throw error;
  return data || [];
}

async function insertGoalRemote(payload) {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('goals')
      .insert(payload)
      .select()
      .single(),
    NET_TIMEOUT_MS,
    'insertGoal'
  );
  if (error) throw error;
  return data;
}

async function updateGoalRemote(id, payload) {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('goals')
      .update(payload)
      .eq('id', id)
      .select()
      .single(),
    NET_TIMEOUT_MS,
    'updateGoal'
  );
  if (error) throw error;
  return data;
}

async function deleteGoalRemote(id) {
  const { error } = await withTimeout(
    supabaseClient
      .from('goals')
      .delete()
      .eq('id', id),
    NET_TIMEOUT_MS,
    'deleteGoal'
  );
  if (error) throw error;
}

async function fetchTransactions() {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('transactions')
      .select('id, goal_id, penabung, kategori, nominal, tanggal, keterangan, created_at, updated_at')
      .order('tanggal', { ascending: false })
      .order('created_at', { ascending: false }),
    NET_TIMEOUT_MS,
    'fetchTransactions'
  );

  if (error) throw error;
  return data || [];
}

async function insertTransactionRemote(payload) {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('transactions')
      .insert(payload)
      .select()
      .single(),
    NET_TIMEOUT_MS,
    'insertTransaction'
  );
  if (error) throw error;
  return data;
}

async function updateTransactionRemote(id, payload) {
  const { data, error } = await withTimeout(
    supabaseClient
      .from('transactions')
      .update(payload)
      .eq('id', id)
      .select()
      .single(),
    NET_TIMEOUT_MS,
    'updateTransaction'
  );
  if (error) throw error;
  return data;
}

async function deleteTransactionRemote(id) {
  const { error } = await withTimeout(
    supabaseClient
      .from('transactions')
      .delete()
      .eq('id', id),
    NET_TIMEOUT_MS,
    'deleteTransaction'
  );
  if (error) throw error;
}

/* ---------------------------------------------------------
   8. COUNTDOWN TIMER
   --------------------------------------------------------- */
function updateCountdown() {
  const now = new Date();
  let diff = WEDDING_DATE.getTime() - now.getTime();
  if (diff < 0) diff = 0;

  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const minutes = Math.floor((diff / (1000 * 60)) % 60);
  const seconds = Math.floor((diff / 1000) % 60);

  $('cdDays').textContent = String(days).padStart(2, '0');
  $('cdHours').textContent = String(hours).padStart(2, '0');
  $('cdMinutes').textContent = String(minutes).padStart(2, '0');
  $('cdSeconds').textContent = String(seconds).padStart(2, '0');
}

let countdownInterval = null;
function startCountdown() {
  updateCountdown();
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(updateCountdown, 1000);
}
function stopCountdown() {
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = null;
}

/* ---------------------------------------------------------
   9. TARGET / TUJUAN TABUNGAN (BANYAK GOAL, BISA DITAMBAH)
   --------------------------------------------------------- */
function sortGoals() {
  goals.sort((a, b) => {
    const ca = String(a.created_at || '');
    const cb = String(b.created_at || '');
    if (ca && cb && ca !== cb) return ca < cb ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });
}

function goalTitleById(id) {
  const goal = goals.find((g) => g.id === id);
  return goal ? goal.title : 'Tanpa tujuan';
}

const ACTION_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' +
  '<circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>';

function computeGoalCollected(goalId) {
  let total = 0;
  transactions.forEach((tx) => {
    if (tx.goal_id !== goalId) return;
    if (activeTab !== 'gabungan' && tx.penabung !== activeTab) return;
    total += Number(tx.nominal) || 0;
  });
  return total;
}

function renderGoals() {
  closeActionMenu();
  if (!goals.length) {
    goalsList.innerHTML =
      '<p class="goals-empty">Belum ada target. Klik "Tambah Target" untuk membuat tujuan tabungan pertama.</p>';
    return;
  }

  goalsList.innerHTML = goals.map((goal) => {
    const target = Number(goal.target_amount) || 0;
    const collected = computeGoalCollected(goal.id);
    const percent = target > 0 ? Math.min((collected / target) * 100, 100) : 0;
    return `
      <article class="goal-card">
        <div class="goal-card-head">
          <h4 class="goal-title">${escapeHtml(goal.title)}</h4>
          <div class="goal-actions">
            <button type="button" class="actions-trigger icon-btn" data-kind="goal" data-id="${escapeHtml(goal.id)}"
              aria-haspopup="menu" aria-expanded="false" aria-controls="actionMenu"
              aria-label="Aksi target" title="Aksi">${ACTION_ICON_SVG}</button>
          </div>
        </div>
        <p class="goal-value">${escapeHtml(formatRupiah(collected))}
          <span class="goal-target">dari ${escapeHtml(formatRupiah(target))}</span>
        </p>
        <div class="progress-track">
          <div class="progress-fill" style="width:${percent.toFixed(1)}%"></div>
        </div>
        <div class="goal-meta">
          <span>${percent.toFixed(1)}%</span>
          <span>${escapeHtml(formatRupiah(Math.max(target - collected, 0)))} lagi</span>
        </div>
      </article>
    `;
  }).join('');
}

function openGoalModal(goal) {
  goalForm.reset();
  goalIdInput.value = '';
  if (goal) {
    goalIdInput.value = goal.id;
    goalModalTitle.textContent = 'Edit Target';
    saveGoalBtn.textContent = 'Simpan Perubahan';
    goalTitleInput.value = goal.title || '';
    goalAmountInput.value = Number(goal.target_amount || 0).toLocaleString('id-ID');
  } else {
    goalModalTitle.textContent = 'Tambah Target';
    saveGoalBtn.textContent = 'Simpan Target';
  }
  goalModalOverlay.hidden = false;
  document.body.style.overflow = 'hidden';
  goalTitleInput.focus();
}

function closeGoalModal() {
  goalModalOverlay.hidden = true;
  document.body.style.overflow = '';
  goalForm.reset();
  goalIdInput.value = '';
}

goalAmountInput.addEventListener('input', (e) => {
  e.target.value = formatNumberLive(e.target.value);
});

addGoalBtn.addEventListener('click', () => openGoalModal());
closeGoalModalBtn.addEventListener('click', closeGoalModal);
cancelGoalBtn.addEventListener('click', closeGoalModal);
goalModalOverlay.addEventListener('click', (e) => {
  if (e.target === goalModalOverlay) closeGoalModal();
});

goalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = goalTitleInput.value.trim();
  const targetAmount = parseRupiahInput(goalAmountInput.value);
  const editingGoalId = goalIdInput.value;

  if (!title) { showToast('Isi judul target', true); return; }
  if (targetAmount <= 0) { showToast('Target harus lebih dari Rp 0', true); return; }

  saveGoalBtn.disabled = true;
  saveGoalBtn.textContent = 'Menyimpan…';

  try {
    if (editingGoalId) {
      const updated = await updateGoalRemote(editingGoalId, {
        title,
        target_amount: targetAmount,
      });
      const idx = goals.findIndex((g) => g.id === editingGoalId);
      if (idx !== -1) goals[idx] = updated;
      else goals.push(updated);
      showToast('Target berhasil diperbarui');
    } else {
      const inserted = await insertGoalRemote({
        title,
        target_amount: targetAmount,
      });
      goals.push(inserted);
      showToast('Target berhasil ditambahkan');
    }
    sortGoals();
    closeGoalModal();
    renderGoals();
    renderSummary();
    renderTable();
  } catch (error) {
    // State lokal TIDAK diubah karena operasi database gagal.
    logAndToastError(editingGoalId ? 'updateGoal' : 'insertGoal', error,
      editingGoalId ? 'Gagal menyimpan perubahan target. Coba lagi.' : 'Gagal menambah target. Coba lagi.');
  } finally {
    saveGoalBtn.disabled = false;
    saveGoalBtn.textContent = editingGoalId ? 'Simpan Perubahan' : 'Simpan Target';
  }
});

/* ---------------------------------------------------------
   10. PERHITUNGAN RINGKASAN
   --------------------------------------------------------- */
function computeTotals() {
  let totalPria = 0;
  let totalWanita = 0;

  transactions.forEach((tx) => {
    const nominal = Number(tx.nominal) || 0;
    if (tx.penabung === 'pria') totalPria += nominal;
    else if (tx.penabung === 'wanita') totalWanita += nominal;
  });

  return { totalPria, totalWanita, total: totalPria + totalWanita };
}

function renderSummary() {
  const { totalPria, totalWanita, total } = computeTotals();

  sumTotal.textContent = formatRupiah(total);
  sumPria.textContent = formatRupiah(totalPria);
  sumWanita.textContent = formatRupiah(totalWanita);
}

/* ---------------------------------------------------------
   11. TAB SWITCHER
   --------------------------------------------------------- */
const TAB_LABELS = {
  pria: 'Tabungan Pria',
  wanita: 'Tabungan Wanita',
  gabungan: 'Tabungan Gabungan',
};

function syncTabView() {
  const selected = Array.from(tabButtons).filter((b) => b.classList.contains('is-active'));
  // Tidak ada pilihan atau keduanya dipilih → tampilkan gabungan.
  activeTab = selected.length === 1 ? selected[0].dataset.tab : 'gabungan';
  tableTitle.textContent = TAB_LABELS[activeTab];
  renderGoals();
  renderTable();
}

tabButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const isActive = !btn.classList.contains('is-active');
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
    syncTabView();
  });
});

/* ---------------------------------------------------------
   12. FILTER (TUJUAN, KATEGORI, RENTANG TANGGAL)
   --------------------------------------------------------- */
filterGoal.addEventListener('change', () => {
  goalFilter = filterGoal.value;
  renderTable();
});

filterKategori.addEventListener('change', () => {
  kategoriFilter = filterKategori.value;
  renderTable();
});

function applyDateFilters(changed) {
  dateFrom = filterDateFrom.value;
  dateTo = filterDateTo.value;

  // Jaga urutan rentang: jika terbalik, samakan batas yang berubah.
  if (dateFrom && dateTo && dateFrom > dateTo) {
    if (changed === 'from') {
      dateTo = dateFrom;
      filterDateTo.value = dateTo;
    } else {
      dateFrom = dateTo;
      filterDateFrom.value = dateFrom;
    }
    showToast('Rentang tanggal disesuaikan agar tidak terbalik');
  }

  renderTable();
}

filterDateFrom.addEventListener('change', () => applyDateFilters('from'));
filterDateTo.addEventListener('change', () => applyDateFilters('to'));

/* ---------------------------------------------------------
   12b. POPOVER FILTER
   --------------------------------------------------------- */
function countActiveFilters() {
  let count = 0;
  if (goalFilter !== 'semua') count += 1;
  if (kategoriFilter !== 'semua') count += 1;
  if (dateFrom) count += 1;
  if (dateTo) count += 1;
  if (activeTab !== 'gabungan') count += 1;
  return count;
}

function updateFilterBadge() {
  const count = countActiveFilters();
  filterActiveCount.hidden = count === 0;
  filterActiveCount.textContent = String(count);
  filterToggleBtn.classList.toggle('has-filters', count > 0);
}

function setFilterPanelOpen(open, returnFocus = false) {
  filterPanel.hidden = !open;
  filterToggleBtn.setAttribute('aria-expanded', String(open));
  filterToggleBtn.setAttribute('aria-label', open ? 'Tutup filter' : 'Buka filter');
  if (open) {
    filterGoal.focus();
  } else if (returnFocus) {
    filterToggleBtn.focus();
  }
}

filterToggleBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  setFilterPanelOpen(filterPanel.hidden);
});

document.addEventListener('click', (event) => {
  if (filterPanel.hidden) return;
  if (filterPanel.contains(event.target) || filterToggleBtn.contains(event.target)) return;
  setFilterPanelOpen(false);
});

function resetFilters() {
  goalFilter = 'semua';
  kategoriFilter = 'semua';
  dateFrom = '';
  dateTo = '';
  filterGoal.value = 'semua';
  filterKategori.value = 'semua';
  filterDateFrom.value = '';
  filterDateTo.value = '';

  tabButtons.forEach((btn) => {
    btn.classList.remove('is-active');
    btn.setAttribute('aria-pressed', 'false');
  });

  activeTab = 'gabungan';
  tableTitle.textContent = TAB_LABELS.gabungan;
  renderGoals();
  renderTable();
}

resetFilterBtn.addEventListener('click', resetFilters);

/* ---------------------------------------------------------
   12c. MENU AKSI (EDIT / HAPUS)
   --------------------------------------------------------- */
let actionMenuContext = { kind: null, id: null, trigger: null };

function positionActionMenu(trigger) {
  actionMenu.hidden = false;
  actionMenu.style.visibility = 'hidden';

  const rect = trigger.getBoundingClientRect();
  const menuRect = actionMenu.getBoundingClientRect();
  const gap = 6;
  const margin = 8;

  let top = rect.bottom + gap;
  if (top + menuRect.height > window.innerHeight - margin) {
    top = rect.top - menuRect.height - gap;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - menuRect.height - margin));

  let left = rect.right - menuRect.width;
  left = Math.max(margin, Math.min(left, window.innerWidth - menuRect.width - margin));

  actionMenu.style.top = `${Math.round(top)}px`;
  actionMenu.style.left = `${Math.round(left)}px`;
  actionMenu.style.visibility = '';
}

function closeActionMenu(options = {}) {
  if (actionMenu.hidden) return;
  const { trigger } = actionMenuContext;
  actionMenu.hidden = true;
  actionMenuContext = { kind: null, id: null, trigger: null };
  if (trigger && trigger.isConnected) {
    trigger.setAttribute('aria-expanded', 'false');
    if (options.returnFocus) trigger.focus({ preventScroll: true });
  }
}

function openActionMenu(trigger) {
  closeActionMenu();
  const { kind, id } = trigger.dataset;
  if (!kind || !id) return;

  actionMenuContext = { kind, id, trigger };
  trigger.setAttribute('aria-expanded', 'true');
  positionActionMenu(trigger);

  const firstItem = actionMenu.querySelector('.action-menu-item');
  if (firstItem) firstItem.focus({ preventScroll: true });
}

function toggleActionMenu(trigger) {
  if (!actionMenu.hidden && actionMenuContext.trigger === trigger) {
    closeActionMenu({ returnFocus: true });
    return;
  }
  openActionMenu(trigger);
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const trigger = target ? target.closest('.actions-trigger') : null;

  if (trigger) {
    toggleActionMenu(trigger);
    return;
  }
  if (!actionMenu.hidden && target && !actionMenu.contains(target)) {
    closeActionMenu();
  }
});

actionMenu.addEventListener('click', (event) => {
  const item = event.target instanceof Element ? event.target.closest('.action-menu-item') : null;
  if (!item || !actionMenuContext.kind) return;

  const { kind, id } = actionMenuContext;
  const action = item.dataset.action;
  closeActionMenu();

  if (kind === 'goal') {
    if (action === 'edit') {
      const goal = goals.find((g) => g.id === id);
      if (goal) openGoalModal(goal);
    } else if (action === 'delete') {
      openDeleteConfirm(id, 'goal');
    }
    return;
  }

  if (action === 'edit') {
    openEditModal(id);
  } else if (action === 'delete') {
    openDeleteConfirm(id, 'transaction');
  }
});

actionMenu.addEventListener('keydown', (event) => {
  const items = Array.from(actionMenu.querySelectorAll('.action-menu-item'));
  if (!items.length) return;
  const currentIndex = items.indexOf(document.activeElement);

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    items[(currentIndex + 1) % items.length].focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    items[(currentIndex - 1 + items.length) % items.length].focus();
  } else if (event.key === 'Home') {
    event.preventDefault();
    items[0].focus();
  } else if (event.key === 'End') {
    event.preventDefault();
    items[items.length - 1].focus();
  } else if (event.key === 'Tab') {
    event.preventDefault();
    closeActionMenu({ returnFocus: true });
  }
});

window.addEventListener('scroll', () => closeActionMenu(), true);
window.addEventListener('resize', () => closeActionMenu());

/* ---------------------------------------------------------
   13. RENDER TABEL TRANSAKSI
   --------------------------------------------------------- */
function matchesDateRange(tx) {
  const d = String(tx.tanggal || '');
  if (dateFrom && d < dateFrom) return false;
  if (dateTo && d > dateTo) return false;
  return true;
}

function matchesGoalFilter(tx) {
  return goalFilter === 'semua' ? true : tx.goal_id === goalFilter;
}

function getFilteredTransactions() {
  return transactions
    .filter((tx) => (activeTab === 'gabungan' ? true : tx.penabung === activeTab))
    .filter(matchesGoalFilter)
    .filter((tx) => (kategoriFilter === 'semua' ? true : tx.kategori === kategoriFilter))
    .filter(matchesDateRange)
    .sort((a, b) => (a.tanggal < b.tanggal ? 1 : a.tanggal > b.tanggal ? -1 : 0));
}

/* ---------------------------------------------------------
   13b. OPSI FILTER DINAMIS (TUJUAN & KATEGORI)
   --------------------------------------------------------- */
function buildFilterOptions() {
  const kategoriSet = new Set();
  transactions.forEach((tx) => {
    if (tx.kategori) kategoriSet.add(tx.kategori);
  });
  filterOptions.kategori = Array.from(kategoriSet).sort((a, b) => a.localeCompare(b));
}

function populateFilterOptions() {
  buildFilterOptions();

  // Kategori
  let kategoriHtml = '<option value="semua">Semua Kategori</option>';
  filterOptions.kategori.forEach((k) => {
    kategoriHtml += `<option value="${escapeHtml(k)}">${escapeHtml(k)}</option>`;
  });
  filterKategori.innerHTML = kategoriHtml;

  if (kategoriFilter !== 'semua' && !filterOptions.kategori.includes(kategoriFilter)) {
    kategoriFilter = 'semua';
  }
  filterKategori.value = kategoriFilter;

  // Tujuan
  let goalHtml = '<option value="semua">Semua Tujuan</option>';
  goals.forEach((goal) => {
    goalHtml += `<option value="${escapeHtml(goal.id)}">${escapeHtml(goal.title)}</option>`;
  });
  filterGoal.innerHTML = goalHtml;

  if (goalFilter !== 'semua' && !goals.some((g) => g.id === goalFilter)) {
    goalFilter = 'semua';
  }
  filterGoal.value = goalFilter;
}

/* ---------------------------------------------------------
   13c. RINGKASAN FILTER KATEGORI (total seluruh nominal kategori)
   --------------------------------------------------------- */
function computeKategoriSummary() {
  if (kategoriFilter === 'semua') return null;
  let total = 0;
  transactions.forEach((tx) => {
    if (activeTab !== 'gabungan' && tx.penabung !== activeTab) return;
    if (!matchesGoalFilter(tx)) return;
    if (!matchesDateRange(tx)) return;
    if (tx.kategori !== kategoriFilter) return;
    total += Number(tx.nominal) || 0;
  });
  return { kategori: kategoriFilter, total };
}

function renderKategoriSummary() {
  const summary = computeKategoriSummary();
  if (!summary) {
    kategoriSummaryWrap.hidden = true;
    return;
  }
  kategoriSummaryWrap.hidden = false;
  kategoriSummaryLabel.textContent = summary.kategori;
  kategoriSummaryValue.textContent = formatRupiah(summary.total);
}

/* ---------------------------------------------------------
   13d. RINGKASAN RENTANG TANGGAL
   --------------------------------------------------------- */
function formatRangePeriod() {
  if (dateFrom && dateTo) return `${formatTanggalDisplay(dateFrom)} – ${formatTanggalDisplay(dateTo)}`;
  if (dateFrom) return `sejak ${formatTanggalDisplay(dateFrom)}`;
  if (dateTo) return `sampai ${formatTanggalDisplay(dateTo)}`;
  return 'rentang tanggal';
}

function renderRangeSummary(list) {
  const hasRange = Boolean(dateFrom || dateTo);
  if (!hasRange) {
    rangeSummaryWrap.hidden = true;
    return;
  }
  const total = list.reduce((sum, tx) => sum + (Number(tx.nominal) || 0), 0);
  rangeSummaryWrap.hidden = false;
  rangePeriod.textContent = formatRangePeriod();
  rangeTotal.textContent = formatRupiah(total);
  rangeCount.textContent = `${list.length} transaksi`;
}

function renderTable() {
  closeActionMenu();
  loadingState.hidden = true;
  populateFilterOptions();
  renderKategoriSummary();

  const list = getFilteredTransactions();
  tableCount.textContent = `${list.length} transaksi`;
  renderRangeSummary(list);
  updateFilterBadge();

  if (list.length === 0) {
    txTableBody.innerHTML = '';
    emptyState.hidden = false;
    return;
  }
  emptyState.hidden = true;

  // Semua nilai yang berasal dari input pengguna (kategori, keterangan, judul
  // tujuan) di-escape lewat escapeHtml() sebelum dimasukkan ke innerHTML.
  txTableBody.innerHTML = list.map((tx) => {
    const penabungLabel = tx.penabung === 'pria' ? 'Pria' : 'Wanita';
    const penabungBadge = tx.penabung === 'pria' ? 'badge-pria' : 'badge-wanita';
    const keterangan = tx.keterangan
      ? escapeHtml(tx.keterangan)
      : '<span style="color:var(--color-text-muted)">—</span>';

    return `
      <tr>
        <td data-label="Tanggal">${escapeHtml(formatTanggalDisplay(tx.tanggal))}</td>
        <td data-label="Oleh"><span class="badge ${penabungBadge}">${penabungLabel}</span></td>
        <td data-label="Tujuan">${escapeHtml(goalTitleById(tx.goal_id))}</td>
        <td data-label="Kategori">${escapeHtml(tx.kategori || '-')}</td>
        <td data-label="Nominal" class="col-nominal" style="color:var(--color-success)">+ ${escapeHtml(formatRupiah(tx.nominal))}</td>
        <td data-label="Keterangan" class="col-keterangan">${keterangan}</td>
        <td class="col-aksi">
          <div class="row-actions">
            <button type="button" class="actions-trigger icon-btn" data-kind="transaction" data-id="${escapeHtml(tx.id)}"
              aria-haspopup="menu" aria-expanded="false" aria-controls="actionMenu"
              aria-label="Aksi transaksi" title="Aksi">${ACTION_ICON_SVG}</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

/* ---------------------------------------------------------
   14. MODAL: TAMBAH / EDIT TRANSAKSI
   --------------------------------------------------------- */
function populateTujuanOptions() {
  const current = tujuanInput.value;
  let html = '<option value="">Pilih tujuan</option>';
  goals.forEach((goal) => {
    html += `<option value="${escapeHtml(goal.id)}">${escapeHtml(goal.title)}</option>`;
  });
  tujuanInput.innerHTML = html;
  tujuanInput.value = current;
}

function openAddModal() {
  if (!goals.length) {
    showToast('Buat target tabungan dulu sebelum menambah transaksi.', true);
    openGoalModal();
    return;
  }
  editingId = null;
  modalTitle.textContent = 'Tambah Transaksi';
  txForm.reset();
  txId.value = '';
  populateTujuanOptions();
  tujuanInput.value = goalFilter !== 'semua' ? goalFilter : (goals[0] ? goals[0].id : '');
  tanggalInput.value = todayISO();
  modalOverlay.hidden = false;
  document.body.style.overflow = 'hidden';
}

function openEditModal(id) {
  const tx = transactions.find((t) => t.id === id);
  if (!tx) return;
  editingId = id;
  modalTitle.textContent = 'Edit Transaksi';
  txForm.reset();
  txId.value = tx.id;

  const penabungRadio = txForm.querySelector(`input[name="penabung"][value="${tx.penabung}"]`);
  if (penabungRadio) penabungRadio.checked = true;

  populateTujuanOptions();
  tujuanInput.value = tx.goal_id || '';
  kategoriInput.value = tx.kategori || '';
  nominalInput.value = Number(tx.nominal).toLocaleString('id-ID');
  tanggalInput.value = tx.tanggal;
  keteranganInput.value = tx.keterangan || '';

  modalOverlay.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  modalOverlay.hidden = true;
  document.body.style.overflow = '';
  editingId = null;
}

nominalInput.addEventListener('input', (e) => {
  e.target.value = formatNumberLive(e.target.value);
});

fabAdd.addEventListener('click', openAddModal);
closeModalBtn.addEventListener('click', closeModal);
cancelModalBtn.addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => {
  if (e.target === modalOverlay) closeModal();
});

txForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const penabungEl = txForm.querySelector('input[name="penabung"]:checked');
  const goalId = tujuanInput.value;
  const kategori = kategoriInput.value.trim();

  if (!penabungEl) { showToast('Pilih penabung terlebih dahulu (Pria/Wanita)', true); return; }
  if (!goalId) { showToast('Pilih tujuan tabungan', true); return; }
  if (!kategori) { showToast('Isi kategori', true); return; }

  const nominal = parseRupiahInput(nominalInput.value);
  if (nominal <= 0) { showToast('Nominal harus lebih dari Rp 0', true); return; }

  const tanggal = tanggalInput.value;
  if (!tanggal) { showToast('Isi tanggal transaksi', true); return; }

  const keterangan = keteranganInput.value.trim();

  const payload = {
    goal_id: goalId,
    penabung: penabungEl.value,
    kategori,
    nominal,
    tanggal,
    keterangan: keterangan || null,
  };

  submitTxBtn.disabled = true;
  submitTxBtn.textContent = 'Menyimpan…';

  try {
    if (editingId) {
      const updated = await updateTransactionRemote(editingId, payload);
      const idx = transactions.findIndex((t) => t.id === editingId);
      if (idx !== -1) transactions[idx] = updated;
      else transactions.unshift(updated);
      showToast('Transaksi berhasil diperbarui');
    } else {
      const inserted = await insertTransactionRemote(payload);
      transactions.unshift(inserted);
      showToast('Transaksi berhasil ditambahkan');
    }

    closeModal();
    renderGoals();
    renderSummary();
    renderTable();
  } catch (error) {
    // State lokal TIDAK diubah karena operasi database gagal.
    logAndToastError(editingId ? 'updateTransaction' : 'insertTransaction', error,
      editingId ? 'Gagal menyimpan perubahan. Coba lagi.' : 'Gagal menyimpan transaksi. Coba lagi.');
  } finally {
    submitTxBtn.disabled = false;
    submitTxBtn.textContent = 'Simpan Transaksi';
  }
});

/* ---------------------------------------------------------
   15. HAPUS (TRANSAKSI / TARGET) DENGAN KONFIRMASI
   --------------------------------------------------------- */
function openDeleteConfirm(id, mode) {
  pendingDeleteId = id;
  confirmMode = mode === 'goal' ? 'goal' : 'transaction';
  if (confirmMode === 'goal') {
    confirmTitle.textContent = 'Hapus target ini?';
    confirmText.textContent = 'Target hanya bisa dihapus jika sudah tidak memiliki transaksi.';
  } else {
    confirmTitle.textContent = 'Hapus transaksi ini?';
    confirmText.textContent = 'Data yang sudah dihapus tidak dapat dikembalikan.';
  }
  confirmOverlay.hidden = false;
}

function closeDeleteConfirm() {
  pendingDeleteId = null;
  confirmMode = 'transaction';
  confirmOverlay.hidden = true;
}

cancelDeleteBtn.addEventListener('click', closeDeleteConfirm);
confirmOverlay.addEventListener('click', (e) => {
  if (e.target === confirmOverlay) closeDeleteConfirm();
});

confirmDeleteBtn.addEventListener('click', async () => {
  if (!pendingDeleteId) return;
  const idToDelete = pendingDeleteId;
  const mode = confirmMode;

  if (mode === 'goal') {
    const hasTransactions = transactions.some((t) => t.goal_id === idToDelete);
    if (hasTransactions) {
      closeDeleteConfirm();
      showToast('Target masih memiliki transaksi. Hapus atau pindahkan transaksinya dulu.', true);
      return;
    }
  }

  confirmDeleteBtn.disabled = true;
  confirmDeleteBtn.textContent = 'Menghapus…';

  try {
    if (mode === 'goal') {
      await deleteGoalRemote(idToDelete);
      goals = goals.filter((g) => g.id !== idToDelete);
      if (goalFilter === idToDelete) goalFilter = 'semua';
      closeDeleteConfirm();
      renderGoals();
      renderSummary();
      renderTable();
      showToast('Target berhasil dihapus');
    } else {
      await deleteTransactionRemote(idToDelete);
      transactions = transactions.filter((t) => t.id !== idToDelete);
      closeDeleteConfirm();
      renderGoals();
      renderSummary();
      renderTable();
      showToast('Transaksi berhasil dihapus');
    }
  } catch (error) {
    // Jangan ubah state lokal — database belum berhasil menghapus.
    logAndToastError(mode === 'goal' ? 'deleteGoal' : 'deleteTransaction', error,
      mode === 'goal' ? 'Gagal menghapus target. Coba lagi.' : 'Gagal menghapus transaksi. Coba lagi.');
  } finally {
    confirmDeleteBtn.disabled = false;
    confirmDeleteBtn.textContent = 'Ya, Hapus';
  }
});

/* ---------------------------------------------------------
   16. REALTIME SYNC (Supabase Realtime, fallback polling)
   --------------------------------------------------------- */
function upsertLocalTransaction(row) {
  const idx = transactions.findIndex((t) => t.id === row.id);
  if (idx !== -1) transactions[idx] = row;
  else transactions.unshift(row);
}

function removeLocalTransaction(id) {
  transactions = transactions.filter((t) => t.id !== id);
}

function upsertLocalGoal(row) {
  const idx = goals.findIndex((g) => g.id === row.id);
  if (idx !== -1) goals[idx] = row;
  else goals.push(row);
  sortGoals();
}

function handleTransactionChange(payload) {
  if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
    upsertLocalTransaction(payload.new);
  } else if (payload.eventType === 'DELETE') {
    removeLocalTransaction(payload.old.id);
  }
  renderGoals();
  renderSummary();
  renderTable();
  updateSyncStatus();
}

function handleGoalChange(payload) {
  if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
    upsertLocalGoal(payload.new);
  } else if (payload.eventType === 'DELETE') {
    const removedId = payload.old.id;
    goals = goals.filter((g) => g.id !== removedId);
    if (goalFilter === removedId) goalFilter = 'semua';
  }
  renderGoals();
  renderSummary();
  renderTable();
  updateSyncStatus();
}

function startRealtime() {
  stopRealtime();
  realtimeChannel = supabaseClient
    .channel('wn-shared-data')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, handleTransactionChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'goals' }, handleGoalChange)
    .subscribe((status) => {
      realtimeConnected = status === 'SUBSCRIBED';
      updateSyncStatus();
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        // Realtime bermasalah — safety-net polling tetap berjalan di bawah.
        console.warn('[TabunganNikah] Realtime status:', status);
      }
    });

  // Safety-net polling: jaga-jaga jika koneksi realtime terputus tanpa
  // memicu event, data tetap ter-sinkron dalam interval yang wajar.
  if (safetyPollTimer) clearInterval(safetyPollTimer);
  safetyPollTimer = setInterval(safetyPoll, SAFETY_POLL_MS);
}

function stopRealtime() {
  if (realtimeChannel) {
    supabaseClient.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (safetyPollTimer) {
    clearInterval(safetyPollTimer);
    safetyPollTimer = null;
  }
  realtimeConnected = false;
}

let safetyPollInFlight = false;
async function safetyPoll() {
  if (safetyPollInFlight) return;
  safetyPollInFlight = true;
  try {
    const [remoteGoals, remoteTx] = await withTimeout(
      Promise.all([fetchGoals(), fetchTransactions()]),
      NET_TIMEOUT_MS,
      'safetyPoll'
    );
    goals = remoteGoals;
    transactions = remoteTx;
    renderGoals();
    renderSummary();
    renderTable();
    updateSyncStatus();
  } catch (error) {
    console.error('[TabunganNikah] safetyPoll:', error);
    // Tidak menampilkan toast di sini agar tidak mengganggu jika hanya
    // gangguan jaringan sesaat; status akan terlihat dari indikator sync.
  } finally {
    safetyPollInFlight = false;
  }
}

function updateSyncStatus() {
  const el = $('syncStatus');
  if (!el) return;
  const time = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  if (realtimeConnected) {
    el.textContent = `Realtime aktif · ${time}`;
    el.classList.remove('is-offline', 'is-connecting');
  } else {
    el.textContent = `Tersinkron ${time}`;
    el.classList.add('is-connecting');
    el.classList.remove('is-offline');
  }
}

/* ---------------------------------------------------------
   17. BOOTSTRAP / TEARDOWN DASHBOARD
   --------------------------------------------------------- */
async function bootDashboard() {
  if (dashboardBooted) return;
  dashboardBooted = true;

  loadingState.hidden = false;
  emptyState.hidden = true;
  txTableBody.innerHTML = '';

  try {
    const [remoteGoals, txList] = await withTimeout(
      Promise.all([fetchGoals(), fetchTransactions()]),
      NET_TIMEOUT_MS,
      'bootDashboard'
    );
    goals = remoteGoals;
    transactions = txList;
  } catch (error) {
    logAndToastError('bootDashboard', error, 'Gagal memuat data. Periksa koneksi dan coba muat ulang halaman.');
    transactions = [];
    goals = [];
  }

  loadingState.hidden = true;
  renderGoals();
  renderSummary();
  renderTable();
  startCountdown();
  startRealtime();
  updateSyncStatus();
}

function teardownDashboard() {
  dashboardBooted = false;
  stopCountdown();
  stopRealtime();
  transactions = [];
  goals = [];
  activeTab = 'gabungan';
  goalFilter = 'semua';
  kategoriFilter = 'semua';
  dateFrom = '';
  dateTo = '';
  filterOptions = { kategori: [] };
  editingId = null;
  pendingDeleteId = null;
  confirmMode = 'transaction';

  // Reset kontrol filter dinamis + sembunyikan ringkasan.
  filterKategori.value = 'semua';
  filterGoal.value = 'semua';
  filterDateFrom.value = '';
  filterDateTo.value = '';
  kategoriSummaryWrap.hidden = true;
  rangeSummaryWrap.hidden = true;
  goalsList.innerHTML = '';

  // Reset tombol toggle tab ke kondisi default (gabungan).
  tabButtons.forEach((b) => {
    b.classList.remove('is-active');
    b.setAttribute('aria-pressed', 'false');
  });
  tableTitle.textContent = TAB_LABELS.gabungan;

  // Tutup popover filter dan reset indikator filter aktif.
  setFilterPanelOpen(false);
  filterActiveCount.hidden = true;
  filterToggleBtn.classList.remove('has-filters');

  // Tutup menu aksi jika masih terbuka.
  closeActionMenu();

  // Tutup modal yang mungkin masih terbuka.
  modalOverlay.hidden = true;
  goalModalOverlay.hidden = true;
  confirmOverlay.hidden = true;
  document.body.style.overflow = '';
}

/* ---------------------------------------------------------
   18. INISIALISASI APLIKASI
   --------------------------------------------------------- */
function wireStaticListeners() {
  loginForm.addEventListener('submit', handleLoginSubmit);
  logoutBtn.addEventListener('click', handleLogout);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!actionMenu.hidden) closeActionMenu({ returnFocus: true });
      if (!filterPanel.hidden) setFilterPanelOpen(false, true);
      if (!modalOverlay.hidden) closeModal();
      if (!goalModalOverlay.hidden) closeGoalModal();
      if (!confirmOverlay.hidden) closeDeleteConfirm();
    }
  });
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`TIMEOUT:${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function initApp() {
  console.info('[TabunganNikah] initApp() mulai berjalan.');
  armBootWatchdog();

  if (CONFIG_IS_MISSING) {
    console.error('[TabunganNikah] config.js belum diisi dengan benar.');
    renderConfigMissing();
    return;
  }
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    console.error('[TabunganNikah] Pustaka supabase-js gagal dimuat dari vendor. Cek tab Network di DevTools.');
    showBootError('Gagal memuat pustaka Supabase. Muat ulang halaman. Jika tetap terjadi, hubungi pengelola aplikasi.');
    return;
  }
  if (!supabaseClient) {
    console.error('[TabunganNikah] Supabase client gagal dibuat.');
    renderConfigMissing();
    return;
  }
  console.info('[TabunganNikah] Supabase client OK, memasang listener auth…');

  wireStaticListeners();

  supabaseClient.auth.onAuthStateChange((event, session) => {
    currentSession = session;
    if (session) {
      showDashboardScreen();
      bootDashboard();
    } else {
      showLoginScreen();
    }
  });

  try {
    console.info('[TabunganNikah] Memanggil getSession()…');
    const { data, error } = await withTimeout(
      supabaseClient.auth.getSession(),
      8000,
      'getSession'
    );
    if (error) {
      console.error('[TabunganNikah] getSession:', error);
    }
    currentSession = data ? data.session : null;
    console.info('[TabunganNikah] getSession() selesai. Session:', currentSession ? 'ADA' : 'TIDAK ADA');
    if (currentSession) {
      showDashboardScreen();
      bootDashboard();
    } else {
      showLoginScreen();
    }
  } catch (error) {
    console.error('[TabunganNikah] getSession (exception/timeout):', error);
    if (String(error && error.message).startsWith('TIMEOUT')) {
      showBootError('Gagal terhubung ke Supabase (timeout). Periksa url/anon key di config.js dan koneksi internet, lalu coba lagi.');
    } else {
      showLoginScreen();
    }
  }
}

// Jaga-jaga jika app.js dimuat setelah DOMContentLoaded sudah terjadi
// (mis. dengan beberapa konfigurasi live-server/cache), tetap jalankan initApp.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
