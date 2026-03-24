import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

// === Состояние ===
let appData = { routers: [], devices: [], policies: [] };
let devicePolicies = {}; // { [mac]: { policy: string|null, loading: boolean } }
let editingRouterId = null;
let editingDeviceId = null;
let loadPoliciesTimeout = null;

// === Управление окном и инициализация ===
document.addEventListener("DOMContentLoaded", async () => {
  const appWindow = getCurrentWindow();

  // Перетаскивание окна
  const dragRegion = document.getElementById("titlebar-drag-region");
  if (dragRegion) {
    dragRegion.addEventListener("mousedown", async (e) => {
      if (e.button === 0) {
        await appWindow.startDragging();
      }
    });
  }

  // Кнопки управления окном
  const minimizeBtn = document.getElementById("titlebar-minimize");
  const closeBtn = document.getElementById("titlebar-close");

  if (minimizeBtn) {
    minimizeBtn.addEventListener("click", () => appWindow.minimize());
  }

  if (closeBtn) {
    closeBtn.addEventListener("click", () => appWindow.close());
  }

  applySavedTheme();
  setupEventListeners();
  
  // Загружаем данные и затем рендерим
  await loadData();
  renderAll();
});

// === Тема ===
function applySavedTheme() {
  const savedTheme = localStorage.getItem("theme") || "dark";
  const switchEl = document.getElementById("theme-switch");
  
  if (savedTheme === "light") {
    document.documentElement.setAttribute("data-theme", "light");
    switchEl.classList.add("light");
  } else {
    document.documentElement.removeAttribute("data-theme");
    switchEl.classList.remove("light");
  }
}

function toggleTheme() {
  const currentTheme = document.documentElement.getAttribute("data-theme");
  const newTheme = currentTheme === "light" ? "dark" : "light";
  const switchEl = document.getElementById("theme-switch");
  
  if (newTheme === "light") {
    document.documentElement.setAttribute("data-theme", "light");
    switchEl.classList.add("light");
  } else {
    document.documentElement.removeAttribute("data-theme");
    switchEl.classList.remove("light");
  }
  
  localStorage.setItem("theme", newTheme);
}

async function loadData() {
  try {
    appData = await invoke("load_data");
    
    // Загружаем сохранённые политики устройств
    const savedPolicies = await invoke("get_saved_device_policies");
    devicePolicies = {};
    savedPolicies.forEach(dp => {
      devicePolicies[dp.mac.toLowerCase()] = { policy: dp.policy, loading: false };
    });
  } catch (e) {
    console.error("Ошибка загрузки данных:", e);
    // Не прерываем работу, используем пустые данные
    appData = { routers: [], devices: [], policies: [], device_policies: [] };
    devicePolicies = {};
  }
}

async function saveData() {
  try {
    await invoke("save_data", { data: appData });
  } catch (e) {
    console.error("Ошибка сохранения данных:", e);
  }
}

// === Рендеринг ===
function renderAll() {
  renderRouters();
  renderDevices();
  renderRouterSelects();
  renderDeviceGrid();
}

function renderRouters() {
  const list = document.getElementById("routers-list");
  
  if (appData.routers.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <p>Нет добавленных роутеров</p>
        <button class="btn btn-primary" onclick="openRouterModal()">Добавить роутер</button>
      </div>
    `;
    return;
  }
  
  list.innerHTML = appData.routers
    .map(
      (router) => `
      <div class="card" data-id="${router.id}">
        <div class="card-info">
          <div class="card-title">${escapeHtml(router.name)}</div>
          <div class="card-subtitle">${escapeHtml(router.ip)}</div>
          <div class="test-result" id="test-result-${router.id}"></div>
        </div>
        <div class="card-actions">
          <button class="btn btn-small test-btn" onclick="testConnection('${router.id}')">Тест</button>
          <button class="btn btn-small btn-secondary" onclick="editRouter('${router.id}')">✏️</button>
          <button class="btn btn-small btn-danger" onclick="deleteRouter('${router.id}')">🗑️</button>
        </div>
      </div>
    `
    )
    .join("");
}

function renderDevices() {
  const list = document.getElementById("devices-list");
  
  if (appData.devices.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <p>Нет добавленных устройств</p>
        <button class="btn btn-primary" onclick="openDeviceModal()">Добавить устройство</button>
      </div>
    `;
    return;
  }
  
  list.innerHTML = appData.devices
    .map(
      (device) => {
        const router = appData.routers.find((r) => r.id === device.router_id);
        return `
        <div class="card" data-id="${device.id}">
          <div class="card-info">
            <div class="card-title">${escapeHtml(device.name)}</div>
            <div class="card-subtitle">${escapeHtml(device.mac)} ${router ? `(${router.name})` : ""}</div>
          </div>
          <div class="card-actions">
            <button class="btn btn-small btn-secondary" onclick="editDevice('${device.id}')">✏️</button>
            <button class="btn btn-small btn-danger" onclick="deleteDevice('${device.id}')">🗑️</button>
          </div>
        </div>
      `;
      }
    )
    .join("");
}

function renderRouterSelects() {
  const options = appData.routers
    .map((r) => `<option value="${r.id}">${escapeHtml(r.name)} (${r.ip})</option>`)
    .join("");

  document.getElementById("switch-router-select").innerHTML = options;
  document.getElementById("device-router-select").innerHTML = options;

  // Загрузить политики для первого роутера при инициализации
  if (appData.routers.length > 0) {
    loadPoliciesForRouter(appData.routers[0].id);
  }
}

// Иконки для категорий устройств
const DEVICE_ICONS = {
  phone: '📱',
  desktop: '🖥️',
  laptop: '💻',
  tablet: '📟'
};

// Определение иконки устройства по категории или названию
function getDeviceIcon(device) {
  // Если есть категория, используем её
  if (device.category && DEVICE_ICONS[device.category]) {
    return DEVICE_ICONS[device.category];
  }
  
  // Фоллбэк: определение по названию
  const name = device.name.toLowerCase();
  
  if (name.includes('телефон') || name.includes('phone') || name.includes('mobile') || name.includes('smartphone') || name.includes('android') || name.includes('iphone')) {
    return '📱';
  } else if (name.includes('ноут') || name.includes('laptop') || name.includes('macbook')) {
    return '💻';
  } else if (name.includes('планшет') || name.includes('tablet') || name.includes('ipad')) {
    return '📟';
  } else if (name.includes('тв') || name.includes('tv') || name.includes('телевизор') || name.includes('smart tv')) {
    return '📺';
  } else if (name.includes('консоль') || name.includes('playstation') || name.includes('xbox') || name.includes('nintendo') || name.includes('ps4') || name.includes('ps5')) {
    return '🎮';
  } else if (name.includes('принтер') || name.includes('printer')) {
    return '🖨️';
  } else if (name.includes('камера') || name.includes('camera') || name.includes('веб-камера')) {
    return '📷';
  } else if (name.includes('часы') || name.includes('watch') || name.includes('apple watch')) {
    return '⌚';
  } else if (name.includes('наушник') || name.includes('headphone') || name.includes('airpods')) {
    return '🎧';
  } else if (name.includes('роутер') || name.includes('router') || name.includes('access point')) {
    return '📡';
  } else if (name.includes('умн') || name.includes('smart') || name.includes('home') || name.includes('alexa') || name.includes('google home')) {
    return '🏠';
  }
  
  return '🔧'; // Устройство по умолчанию
}

function renderDeviceGrid() {
  const grid = document.getElementById("switch-device-grid");
  const selectedMac = grid.dataset.selectedMac || '';

  if (appData.devices.length === 0) {
    grid.innerHTML = '<div class="empty-state"><p>Нет добавленных устройств</p><button class="btn btn-primary" onclick="openDeviceModal()">Добавить устройство</button></div>';
    grid.dataset.selectedMac = '';
    return;
  }

  grid.innerHTML = appData.devices
    .map((device) => {
      const router = appData.routers.find((r) => r.id === device.router_id);
      const icon = getDeviceIcon(device);
      const isSelected = device.mac === selectedMac;
      const macLower = device.mac.toLowerCase();
      const policyState = devicePolicies[macLower] || { policy: null, loading: false };
      const policyBadge = renderPolicyBadge(policyState);

      return `
        <div class="device-card ${isSelected ? 'selected' : ''}" data-mac="${device.mac}" onclick="selectDevice('${device.mac}')">
          <div class="device-icon">${icon}</div>
          <div class="device-name">${escapeHtml(device.name)}</div>
          <div class="device-mac">${device.mac}</div>
          ${router ? `<div class="device-router">${escapeHtml(router.name)}</div>` : ''}
          ${policyBadge}
        </div>
      `;
    })
    .join("");
}

function selectDevice(mac) {
  const grid = document.getElementById("switch-device-grid");
  grid.dataset.selectedMac = mac;
  renderDeviceGrid();
}

// Рендеринг бейджа политики для устройства
function renderPolicyBadge(policyState) {
  if (policyState.loading) {
    return '<div class="policy-badge loading">⏳</div>';
  }
  
  if (policyState.policy) {
    return `<div class="policy-badge active" title="Политика: ${escapeHtml(policyState.policy)}">✓ ${escapeHtml(policyState.policy)}</div>`;
  }
  
  return '<div class="policy-badge" title="Политика не назначена">—</div>';
}

// === Переключение политик ===
async function loadPoliciesForRouter(routerId) {
  const chipsContainer = document.getElementById("switch-policy-chips");
  chipsContainer.innerHTML = '<div class="empty-state"><p>Загрузка...</p></div>';

  if (loadPoliciesTimeout) {
    clearTimeout(loadPoliciesTimeout);
  }

  loadPoliciesTimeout = setTimeout(async () => {
    try {
      // Загружаем политики
      const policies = await invoke("fetch_policies", { routerId });
      appData.policies = policies;
      renderPolicyChips();
    } catch (e) {
      chipsContainer.innerHTML = `<div class="empty-state"><p>Ошибка: ${e}</p></div>`;
    }
  }, 150);
}

function renderPolicyChips() {
  const container = document.getElementById("switch-policy-chips");
  const selectedPolicy = container.dataset.selectedPolicy || '';

  if (appData.policies.length === 0) {
    container.innerHTML = '<div class="empty-state"><p>Политики не найдены</p></div>';
    container.dataset.selectedPolicy = '';
    return;
  }

  container.innerHTML = appData.policies
    .map((policy) => {
      const isSelected = policy.name === selectedPolicy;
      
      return `
        <button 
          class="policy-chip ${isSelected ? 'selected' : ''}" 
          data-name="${policy.name}"
          onclick="selectPolicy('${policy.name}')"
        >
          ${escapeHtml(policy.name)}
          ${policy.description ? `<span class="policy-desc">${escapeHtml(policy.description)}</span>` : ''}
        </button>
      `;
    })
    .join("");
}

function selectPolicy(policyName) {
  const container = document.getElementById("switch-policy-chips");
  container.dataset.selectedPolicy = policyName;
  renderPolicyChips();
}

// === Роутеры ===
async function openRouterModal(routerId = null) {
  const modal = document.getElementById("router-modal");
  const title = document.getElementById("router-modal-title");

  editingRouterId = routerId;

  if (routerId) {
    const router = appData.routers.find((r) => r.id === routerId);
    title.textContent = "Редактировать роутер";
    document.getElementById("router-name").value = router.name;
    document.getElementById("router-ip").value = router.ip;
    document.getElementById("router-login").value = router.login;

    try {
      const password = await invoke("get_router_password", { routerId });
      document.getElementById("router-password").value = password;
    } catch (e) {
      console.warn("Не удалось загрузить пароль:", e);
      document.getElementById("router-password").value = "";
    }
  } else {
    title.textContent = "Добавить роутер";
    document.getElementById("router-name").value = "";
    document.getElementById("router-ip").value = "";
    document.getElementById("router-login").value = "";
    document.getElementById("router-password").value = "";
  }

  modal.classList.add("active");
}

function closeRouterModal() {
  document.getElementById("router-modal").classList.remove("active");
  editingRouterId = null;
}

async function saveRouter() {
  const name = document.getElementById("router-name").value.trim();
  const ip = document.getElementById("router-ip").value.trim();
  const login = document.getElementById("router-login").value.trim();
  const password = document.getElementById("router-password").value;

  if (!name || !ip || !login || !password) {
    alert("Заполните все поля");
    return;
  }

  const router = {
    id: editingRouterId || Date.now().toString(),
    name,
    ip,
    login,
    password,
  };

  try {
    if (editingRouterId) {
      await invoke("update_router", { router });
    } else {
      await invoke("add_router", { router });
    }

    await loadData();
    renderAll();
    closeRouterModal();
  } catch (e) {
    alert(`Ошибка: ${e}`);
  }
}

async function deleteRouter(id) {
  if (!confirm("Удалить роутер и все связанные устройства?")) return;
  await invoke("delete_router", { routerId: id });
  await loadData();
  renderAll();
}

async function testConnection(routerId) {
  const resultEl = document.getElementById(`test-result-${routerId}`);
  if (!resultEl) return;
  
  resultEl.textContent = "Подключение...";
  resultEl.className = "test-result";

  try {
    const output = await invoke("test_connection", { routerId });
    resultEl.textContent = "✓ Подключение успешно";
    resultEl.className = "test-result success";
  } catch (e) {
    resultEl.textContent = `✗ Ошибка: ${e}`;
    resultEl.className = "test-result error";
  }
}

// === Устройства ===
function openDeviceModal(deviceId = null) {
  const modal = document.getElementById("device-modal");
  const title = document.getElementById("device-modal-title");

  editingDeviceId = deviceId;

  if (deviceId) {
    const device = appData.devices.find((d) => d.id === deviceId);
    title.textContent = "Редактировать устройство";
    document.getElementById("device-name").value = device.name;
    document.getElementById("device-category").value = device.category || 'phone';
    document.getElementById("device-mac").value = device.mac;
    document.getElementById("device-router-select").value = device.router_id;
  } else {
    title.textContent = "Добавить устройство";
    document.getElementById("device-name").value = "";
    document.getElementById("device-category").value = 'phone';
    document.getElementById("device-mac").value = "";
    if (appData.routers.length > 0) {
      document.getElementById("device-router-select").value = appData.routers[0].id;
    }
  }

  modal.classList.add("active");
}

function closeDeviceModal() {
  document.getElementById("device-modal").classList.remove("active");
  editingDeviceId = null;
}

async function saveDevice() {
  const name = document.getElementById("device-name").value.trim();
  const category = document.getElementById("device-category").value;
  const mac = document.getElementById("device-mac").value.trim();
  const router_id = document.getElementById("device-router-select").value;

  if (!name || !mac || !router_id) {
    alert("Заполните все поля");
    return;
  }

  const device = {
    id: editingDeviceId || Date.now().toString(),
    name,
    category,
    mac,
    router_id,
  };

  try {
    if (editingDeviceId) {
      await invoke("update_device", { device });
    } else {
      await invoke("add_device", { device });
    }

    await loadData();
    renderAll();
    closeDeviceModal();
  } catch (e) {
    alert(`Ошибка: ${e}`);
  }
}

async function deleteDevice(id) {
  if (!confirm("Удалить устройство?")) return;
  await invoke("delete_device", { deviceId: id });
  await loadData();
  renderAll();
}

function editDevice(id) {
  openDeviceModal(id);
}

// === Переключение политики ===
async function switchPolicy() {
  const routerId = document.getElementById("switch-router-select").value;
  const grid = document.getElementById("switch-device-grid");
  const deviceMac = grid.dataset.selectedMac || '';
  const chipsContainer = document.getElementById("switch-policy-chips");
  const policyName = chipsContainer.dataset.selectedPolicy || '';
  const resultDiv = document.getElementById("switch-result");

  if (!routerId) {
    alert("Выберите роутер");
    return;
  }
  if (!deviceMac) {
    alert("Выберите устройство (кликните по карточке)");
    return;
  }
  if (!policyName) {
    alert("Выберите политику");
    return;
  }

  resultDiv.textContent = "Переключение...";
  resultDiv.className = "result";

  try {
    const output = await invoke("switch_policy", { routerId, deviceMac, policyName });
    resultDiv.innerHTML = formatResult(output) || "Политика успешно переключена!";
    resultDiv.classList.add("success");
    
    // Обновляем состояние политики устройства и сохраняем
    const macLower = deviceMac.toLowerCase();
    devicePolicies[macLower] = { policy: policyName, loading: false };
    await invoke("save_device_policy", { deviceMac: macLower, policy: policyName });
    renderDeviceGrid();
  } catch (e) {
    resultDiv.textContent = `Ошибка: ${e}`;
    resultDiv.classList.add("error");
  }
}

// Форматирование результата от роутера
function formatResult(output) {
  if (!output) return "";

  // Убираем управляющие символы и лишние пробелы
  const clean = output
    .replace(/\x1b\[[0-9;]*K/g, "") // Удаляем escape-последовательности [K
    .replace(/\x1b\[[0-9;]*m/g, "") // Удаляем ANSI цвета
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .join("\n");

  // Парсим сообщения о политике
  const policyMatch = clean.match(/Policy\s+"([^"]+)"\s+applied to host\s+"([^"]+)"/);
  if (policyMatch) {
    const [, policy, mac] = policyMatch;
    // Ищем имя устройства по MAC
    const device = appData.devices.find(d => d.mac.toLowerCase() === mac.toLowerCase());
    const deviceName = device ? device.name : mac;
    // Ищем описание политики
    const policyData = appData.policies.find(p => p.name === policy);
    const policyDesc = policyData && policyData.description ? policyData.description : "";

    return `✅ Устройство <b>${escapeHtml(deviceName)}</b> <span class="tech-text">(${escapeHtml(mac)})</span> переключено на политику <span class="tech-text">(${escapeHtml(policy)}${policyDesc ? ` — ${escapeHtml(policyDesc)}` : ""})</span>`;
  }

  return escapeHtml(clean);
}

// === Утилиты ===
function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function setupEventListeners() {
  // Вкладки
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.tab).classList.add("active");
    });
  });

  // Роутеры
  document.getElementById("add-router-btn").addEventListener("click", () => openRouterModal());
  document.getElementById("router-cancel-btn").addEventListener("click", closeRouterModal);
  document.getElementById("router-save-btn").addEventListener("click", saveRouter);

  // Устройства
  document.getElementById("add-device-btn").addEventListener("click", () => openDeviceModal());
  document.getElementById("device-cancel-btn").addEventListener("click", closeDeviceModal);
  document.getElementById("device-save-btn").addEventListener("click", saveDevice);

  // Переключение
  document.getElementById("switch-btn").addEventListener("click", switchPolicy);

  // Выбор роутера для переключения политики (с debounce)
  document.getElementById("switch-router-select").addEventListener("change", (e) => {
    loadPoliciesForRouter(e.target.value);
  });
}

// Глобальные функции для HTML
window.openRouterModal = openRouterModal;
window.editRouter = openRouterModal;
window.deleteRouter = deleteRouter;
window.testConnection = testConnection;
window.openDeviceModal = openDeviceModal;
window.editDevice = editDevice;
window.deleteDevice = deleteDevice;
window.toggleAccordion = toggleAccordion;
window.toggleTheme = toggleTheme;
window.selectDevice = selectDevice;
window.selectPolicy = selectPolicy;

// Аккордеоны
function toggleAccordion(accordionId) {
  const content = document.getElementById(accordionId);
  const icon = document.getElementById(accordionId + "-icon");
  content.classList.toggle("active");
  icon.classList.toggle("collapsed");
}
