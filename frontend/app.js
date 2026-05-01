// ── CONFIG & STATE ───────────────────────────────────────────────
const API_BASE = 'http://localhost:8000/api';
let currentBillData = null;
let monthlyChart = null;
let currentUser = null;
let authToken = localStorage.getItem('auth_token');

// ── INITIALIZATION ───────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
    if (authToken) {
        await checkAuth();
    } else {
        showAuth(true);
    }
    
    initUpload();
    initFilters();
});

async function checkAuth() {
    try {
        const res = await fetch(`${API_BASE}/auth/me`, {
            headers: { 'Authorization': `Bearer ${authToken}` }
        });
        if (res.ok) {
            currentUser = await res.json();
            updateUserUI();
            showAuth(false);
        } else {
            logout();
        }
    } catch (err) {
        console.error('Auth check failed', err);
        showAuth(true);
    }
}

function showAuth(show) {
    const overlay = document.getElementById('auth-overlay');
    overlay.style.display = show ? 'flex' : 'none';
}

function updateUserUI() {
    if (currentUser) {
        document.getElementById('nav-user-info').style.display = 'flex';
        document.getElementById('nav-spacer').style.display = 'none';
        document.getElementById('user-display-name').textContent = currentUser.full_name;
    } else {
        document.getElementById('nav-user-info').style.display = 'none';
        document.getElementById('nav-spacer').style.display = 'block';
    }
}

async function authFetch(url, options = {}) {
    if (!authToken) {
        showAuth(true);
        throw new Error('Not authenticated');
    }

    const headers = {
        ...options.headers,
        'Authorization': `Bearer ${authToken}`
    };

    const res = await fetch(url, { ...options, headers });
    
    if (res.status === 401) {
        logout();
        throw new Error('Session expired');
    }
    
    return res;
}

// ── TAB NAVIGATION ───────────────────────────────────────────────
function switchTab(tab) {
    // Update buttons
    document.querySelectorAll('.nav-tab').forEach(btn => {
        btn.classList.remove('active');
        btn.setAttribute('aria-selected', 'false');
    });
    document.getElementById(`tab-${tab}`).classList.add('active');
    document.getElementById(`tab-${tab}`).setAttribute('aria-selected', 'true');

    // Update pages
    document.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
    document.getElementById(`page-${tab}`).classList.add('active');

    // Action based on tab
    if (tab === 'history') loadHistory();
    if (tab === 'analytics') loadAnalytics();
}

// ── UPLOAD LOGIC ─────────────────────────────────────────────────
function initUpload() {
    const zone = document.getElementById('upload-zone');
    const input = document.getElementById('file-input');

    zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
        e.preventDefault();
        zone.classList.remove('dragover');
        if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
    });

    input.addEventListener('change', () => {
        if (input.files.length) handleFile(input.files[0]);
    });
}

function handleFile(file) {
    if (!file.type.startsWith('image/')) {
        showToast('Please upload an image file.', 'error');
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        document.getElementById('preview-img').src = e.target.result;
        document.getElementById('upload-zone').style.display = 'none';
        document.getElementById('preview-section').style.display = 'block';
        document.getElementById('result-section').style.display = 'none';
    };
    reader.readAsDataURL(file);
}

function clearUpload() {
    document.getElementById('file-input').value = '';
    document.getElementById('upload-zone').style.display = 'block';
    document.getElementById('preview-section').style.display = 'none';
    document.getElementById('result-section').style.display = 'none';
    currentBillData = null;
}

async function extractBill() {
    const input = document.getElementById('file-input');
    const file = input.files[0];
    if (!file) return;

    // UI State
    document.getElementById('preview-section').style.display = 'none';
    document.getElementById('loading-overlay').classList.add('show');

    const formData = new FormData();
    formData.append('file', file);

    try {
        const res = await authFetch(`${API_BASE}/extract`, {
            method: 'POST',
            body: formData
        });
        const data = await res.json();

        if (data.success) {
            currentBillData = data.data;
            renderResult(data.data);
            showToast('Bill extracted and saved!', 'success');
        } else {
            showToast(data.detail || 'Extraction failed', 'error');
            document.getElementById('preview-section').style.display = 'block';
        }
    } catch (err) {
        showToast('Error connecting to server', 'error');
        document.getElementById('preview-section').style.display = 'block';
    } finally {
        document.getElementById('loading-overlay').classList.remove('show');
    }
}

function renderResult(data) {
    const resultSec = document.getElementById('result-section');
    resultSec.style.display = 'block';

    // Info Grid
    const infoGrid = document.getElementById('info-grid');
    infoGrid.innerHTML = `
        <div class="info-card">
            <div class="label">Shop Name</div>
            <div class="value">${data.shop_name || 'N/A'}</div>
        </div>
        <div class="info-card">
            <div class="label">Date</div>
            <div class="value">${data.date || 'N/A'} ${data.time || ''}</div>
        </div>
        <div class="info-card" style="grid-column: span 2">
            <div class="label">Address</div>
            <div class="value">${data.shop_address || 'N/A'}</div>
        </div>
    `;

    // Table
    let tableHtml = `
        <table>
            <thead>
                <tr>
                    <th>Item</th>
                    <th class="text-right">Qty</th>
                    <th class="text-right">Price</th>
                    <th class="text-right">Total</th>
                </tr>
            </thead>
            <tbody>
    `;
    data.items.forEach(item => {
        tableHtml += `
            <tr>
                <td>${item.name}</td>
                <td class="text-right">${item.quantity}</td>
                <td class="text-right">${data.currency} ${item.unit_price.toFixed(2)}</td>
                <td class="text-right">${data.currency} ${item.total_price.toFixed(2)}</td>
            </tr>
        `;
    });
    tableHtml += `</tbody></table>`;
    document.getElementById('items-wrap').innerHTML = tableHtml;

    // Totals
    document.getElementById('totals-box').innerHTML = `
        <div class="total-row"><span>Subtotal</span><span>${data.currency} ${data.subtotal.toFixed(2)}</span></div>
        <div class="total-row"><span>Tax</span><span>${data.currency} ${data.tax.toFixed(2)}</span></div>
        <div class="total-row"><span>Discount</span><span>${data.currency} ${data.discount.toFixed(2)}</span></div>
        <div class="total-row grand"><span>Total</span><span class="amount">${data.currency} ${data.total.toFixed(2)}</span></div>
    `;
}

// ── HISTORY LOGIC ────────────────────────────────────────────────
function initFilters() {
    const yearSelect = document.getElementById('filter-year');
    const currentYear = new Date().getFullYear();
    for (let y = currentYear; y >= currentYear - 5; y--) {
        const opt = document.createElement('option');
        opt.value = y;
        opt.textContent = y;
        yearSelect.appendChild(opt);
    }
}

async function loadHistory() {
    const shop = document.getElementById('search-shop').value;
    const month = document.getElementById('filter-month').value;
    const year = document.getElementById('filter-year').value;

    let url = `${API_BASE}/bills?`;
    if (shop) url += `shop=${encodeURIComponent(shop)}&`;
    if (month) url += `month=${month}&`;
    if (year) url += `year=${year}&`;

    try {
        const res = await authFetch(url);
        const bills = await res.json();
        renderHistory(bills);
    } catch (err) {
        showToast('Failed to load history', 'error');
    }
}

function renderHistory(bills) {
    const grid = document.getElementById('bills-grid');
    if (!bills.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><span class="empty-icon">🧾</span><p>No records found.</p></div>`;
        return;
    }

    grid.innerHTML = bills.map(b => `
        <div class="bill-card" onclick="viewBill(${b.id})">
            ${b.image_path 
                ? `<img src="${b.image_path}" class="bill-thumb" alt="bill" onerror="this.src=''; this.className='bill-thumb-placeholder'; this.innerHTML='🧾';">` 
                : `<div class="bill-thumb-placeholder">🧾</div>`
            }
            <div class="bill-info">
                <div class="bill-shop">${b.shop_name || 'Unknown Store'}</div>
                <div class="bill-date">${b.date || 'No Date'}</div>
                <div class="bill-meta">
                    <span class="badge badge-items">${b.items_count} items</span>
                    <div class="bill-total">${b.currency} ${b.total.toFixed(2)}</div>
                </div>
            </div>
            <div class="bill-footer">
                 <span class="badge badge-pay">${b.payment_method || 'Other'}</span>
                 <button class="btn btn-danger" style="padding: 4px 8px; font-size: 0.7rem" onclick="deleteBill(event, ${b.id})">Delete</button>
            </div>
        </div>
    `).join('');
}

async function viewBill(id) {
    try {
        const res = await authFetch(`${API_BASE}/bills/${id}`);
        const data = await res.json();
        
        const modalBody = document.getElementById('modal-body');
        document.getElementById('modal-title').textContent = data.shop_name || 'Bill Details';
        
        let itemsHtml = data.items.map(i => `
            <tr>
                <td>${i.name}</td>
                <td class="text-right">${i.quantity}</td>
                <td class="text-right">${i.total_price.toFixed(2)}</td>
            </tr>
        `).join('');

        modalBody.innerHTML = `
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-bottom: 1.5rem">
                <div>
                    <div class="info-card">
                        <div class="label">Store Info</div>
                        <div class="value">${data.shop_address || 'N/A'}<br>${data.shop_phone || ''}</div>
                    </div>
                </div>
                <div>
                    <div class="info-card">
                        <div class="label">Billing Detail</div>
                        <div class="value">Date: ${data.date}<br>Time: ${data.time || 'N/A'}</div>
                    </div>
                </div>
            </div>
            <div class="items-table-wrap">
                <table>
                    <thead><tr><th>Item</th><th class="text-right">Qty</th><th class="text-right">Total</th></tr></thead>
                    <tbody>${itemsHtml}</tbody>
                </table>
            </div>
            <div class="totals-box" style="margin-top:1rem">
                <div class="total-row"><span>Subtotal</span><span>${data.currency} ${data.subtotal.toFixed(2)}</span></div>
                <div class="total-row"><span>Tax</span><span>${data.currency} ${data.tax.toFixed(2)}</span></div>
                <div class="total-row grand"><span>Total</span><span class="amount">${data.currency} ${data.total.toFixed(2)}</span></div>
            </div>
        `;
        
        document.getElementById('bill-modal').classList.add('show');
    } catch (err) {
        showToast('Error loading bill details', 'error');
    }
}

async function deleteBill(e, id) {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this record?')) return;
    
    try {
        const res = await authFetch(`${API_BASE}/bills/${id}`, { method: 'DELETE' });
        if (res.ok) {
            showToast('Bill deleted', 'success');
            loadHistory();
        }
    } catch (err) {
        showToast('Delete failed', 'error');
    }
}

// ── ANALYTICS LOGIC ──────────────────────────────────────────────
async function loadAnalytics() {
    try {
        const [summary, monthly, shops] = await Promise.all([
            authFetch(`${API_BASE}/analytics/summary`).then(r => r.json()),
            authFetch(`${API_BASE}/analytics/monthly`).then(r => r.json()),
            authFetch(`${API_BASE}/analytics/shops`).then(r => r.json())
        ]);

        renderSummary(summary);
        renderMonthlyChart(monthly);
        renderShopsList(shops);
    } catch (err) {
        showToast('Failed to load analytics', 'error');
    }
}

function renderSummary(s) {
    document.getElementById('stat-this-month').textContent = `₹${s.this_month.toLocaleString()}`;
    document.getElementById('stat-total-bills').textContent = s.total_bills;
    document.getElementById('stat-total-spent').textContent = `₹${s.total_spent.toLocaleString()}`;
    document.getElementById('stat-avg-bill').textContent = `₹${s.avg_bill.toFixed(0)}`;
    
    const changeEl = document.getElementById('stat-change');
    const symbol = s.change_pct >= 0 ? '+' : '';
    changeEl.textContent = `${symbol}${s.change_pct}% from last month`;
    changeEl.className = `stat-change ${s.change_pct >= 0 ? 'up' : 'down'}`;
}

function renderMonthlyChart(data) {
    const ctx = document.getElementById('monthly-chart').getContext('2d');
    
    if (monthlyChart) monthlyChart.destroy();
    
    const labels = data.map(d => {
        const date = new Date(d.year, d.month - 1);
        return date.toLocaleString('default', { month: 'short' });
    });
    
    monthlyChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'Spending',
                data: data.map(d => d.total),
                backgroundColor: 'rgba(124, 58, 237, 0.6)',
                borderColor: '#7c3aed',
                borderWidth: 1,
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#94a3b8' } },
                x: { grid: { display: false }, ticks: { color: '#94a3b8' } }
            },
            plugins: {
                legend: { display: false }
            }
        }
    });
}

function renderShopsList(shops) {
    const list = document.getElementById('shops-list');
    if (!shops.length) {
        list.innerHTML = '<p style="color:var(--text-3); text-align:center; padding: 2rem 0;">No shop data yet</p>';
        return;
    }
    
    list.innerHTML = shops.map(s => `
        <div style="display:flex; justify-content:space-between; align-items:center; background:var(--glass); padding: 10px 14px; border-radius: 8px;">
            <div style="font-size: 0.9rem; font-weight: 500;">${s.shop}</div>
            <div style="color:var(--purple-light); font-weight: 700;">₹${s.total.toFixed(0)}</div>
        </div>
    `).join('');
}

// ── UTILS ────────────────────────────────────────────────────────
function showToast(msg, type = 'success') {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = `show ${type}`;
    setTimeout(() => t.classList.remove('show'), 3000);
}

function closeBillModal() {
    document.getElementById('bill-modal').classList.remove('show');
}

function closeModal(e) {
    if (e.target.id === 'bill-modal') closeBillModal();
}

function copyJSON() {
    if (!currentBillData) return;
    navigator.clipboard.writeText(JSON.stringify(currentBillData, null, 2));
    showToast('JSON copied to clipboard');
}

function downloadCSV() {
    if (!currentBillData) return;
    let csv = 'Item,Quantity,Unit Price,Total\n';
    currentBillData.items.forEach(i => {
        csv += `"${i.name}",${i.quantity},${i.unit_price},${i.total_price}\n`;
    });
    
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.setAttribute('hidden', '');
    a.setAttribute('href', url);
    a.setAttribute('download', `bill_${currentBillData.date || 'export'}.csv`);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}
// ── AUTH HANDLERS ───────────────────────────────────────────────
function switchAuthTab(tab) {
    document.querySelectorAll('.auth-tab').forEach(t => t.classList.remove('active'));
    document.getElementById(`tab-${tab}`).classList.add('active');
    
    document.getElementById('login-form').style.display = tab === 'login' ? 'block' : 'none';
    document.getElementById('signup-form').style.display = tab === 'signup' ? 'block' : 'none';
}

async function handleLogin(e) {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;
    
    const formData = new URLSearchParams();
    formData.append('username', email);
    formData.append('password', password);

    try {
        const res = await fetch(`${API_BASE}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: formData
        });
        
        const data = await res.json();
        if (res.ok) {
            authToken = data.access_token;
            localStorage.setItem('auth_token', authToken);
            await checkAuth();
            showToast('Welcome back!', 'success');
        } else {
            showToast(data.detail || 'Login failed', 'error');
        }
    } catch (err) {
        showToast('Connection error', 'error');
    }
}

async function handleSignup(e) {
    e.preventDefault();
    const name = document.getElementById('signup-name').value;
    const email = document.getElementById('signup-email').value;
    const password = document.getElementById('signup-password').value;
    
    try {
        const res = await fetch(`${API_BASE}/auth/signup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ full_name: name, email, password })
        });
        
        const data = await res.json();
        if (res.ok) {
            showToast('Account created! Please login.', 'success');
            switchAuthTab('login');
        } else {
            showToast(data.detail || 'Signup failed', 'error');
        }
    } catch (err) {
        showToast('Connection error', 'error');
    }
}

function logout() {
    authToken = null;
    currentUser = null;
    localStorage.removeItem('auth_token');
    updateUserUI();
    showAuth(true);
    // Clear any sensitive data if needed
    currentBillData = null;
    document.getElementById('result-section').style.display = 'none';
    document.getElementById('upload-zone').style.display = 'block';
    document.getElementById('preview-section').style.display = 'none';
    showToast('Logged out successfully');
}
