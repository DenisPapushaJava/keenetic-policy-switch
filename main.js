import { invoke } from "@tauri-apps/api/core";

// === Состояние ===
let appData = { routers: [], devices: [], policies: [] };
let editingRouterId = null;
let editingDeviceId = null;

// === Инициализация ===
document.addEventListener("DOMContentLoaded", async () => {
  // Применяем сохранённую тему
  applySavedTheme();
  
  // Показываем индикатор загрузки
  const containers = document.querySelectorAll(".list");
  containers.forEach(c => c.innerHTML = '<div class="empty-state"><p>Загрузка...</p></div>');
  
  await loadData();
  setupEventListeners();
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
  } catch (e) {
    console.error("Ошибка загрузки данных:", e);
    // Не прерываем работу, используем пустые данные
    appData = { routers: [], devices: [], policies: [] };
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
  renderDeviceSelect();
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

function renderDeviceSelect() {
  const options = appData.devices
    .map((d) => {
      const router = appData.routers.find((r) => r.id === d.router_id);
      return `<option value="${d.mac}">${escapeHtml(d.name)} - ${d.mac} ${router ? `(${router.name})` : ""}</option>`;
    })
    .join("");
  
  document.getElementById("switch-device-select").innerHTML = options || '<option value="">Нет устройств</option>';
}

// === Переключение политики ===

// Debounce для предотвращения частых запросов
let loadPoliciesTimeout = null;
async function loadPoliciesForRouter(routerId) {
  const policySelect = document.getElementById("switch-policy-select");
  policySelect.innerHTML = "<option>Загрузка...</option>";

  // Отменяем предыдущий запрос если был
  if (loadPoliciesTimeout) {
    clearTimeout(loadPoliciesTimeout);
  }

  // Debounce 150ms
  loadPoliciesTimeout = setTimeout(async () => {
    try {
      const policies = await invoke("fetch_policies", { routerId });
      appData.policies = policies;

      if (policies.length === 0) {
        policySelect.innerHTML = "<option value=\"\">Политики не найдены</option>";
      } else {
        policySelect.innerHTML = policies
          .map((p) => `<option value="${p.name}">${p.name} - ${p.description}</option>`)
          .join("");
      }
    } catch (e) {
      policySelect.innerHTML = `<option value="">Ошибка: ${e}</option>`;
    }
  }, 150);
}

// === Роутеры ===
function openRouterModal(routerId = null) {
  const modal = document.getElementById("router-modal");
  const title = document.getElementById("router-modal-title");
  
  editingRouterId = routerId;
  
  if (routerId) {
    const router = appData.routers.find((r) => r.id === routerId);
    title.textContent = "Редактировать роутер";
    document.getElementById("router-name").value = router.name;
    document.getElementById("router-ip").value = router.ip;
    document.getElementById("router-login").value = router.login;
    document.getElementById("router-password").value = router.password;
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
  
  if (editingRouterId) {
    await invoke("update_router", {
      router: { id: editingRouterId, name, ip, login, password },
    });
  } else {
    await invoke("add_router", {
      router: { id: Date.now().toString(), name, ip, login, password },
    });
  }
  
  await loadData();
  renderAll();
  closeRouterModal();
}

async function deleteRouter(id) {
  if (!confirm("Удалить роутер и все связанные устройства?")) return;
  await invoke("delete_router", { routerId: id });
  await loadData();
  renderAll();
}

async function testConnection(routerId) {
  const resultDiv = document.getElementById("switch-result");
  resultDiv.textContent = "Подключение...";
  resultDiv.className = "result";
  
  try {
    const output = await invoke("test_connection", { routerId });
    resultDiv.textContent = output || "Подключение успешно!";
    resultDiv.classList.add("success");
  } catch (e) {
    resultDiv.textContent = `Ошибка: ${e}`;
    resultDiv.classList.add("error");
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
    document.getElementById("device-mac").value = device.mac;
    document.getElementById("device-router-select").value = device.router_id;
  } else {
    title.textContent = "Добавить устройство";
    document.getElementById("device-name").value = "";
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
  const mac = document.getElementById("device-mac").value.trim();
  const router_id = document.getElementById("device-router-select").value;
  
  if (!name || !mac || !router_id) {
    alert("Заполните все поля");
    return;
  }
  
  if (editingDeviceId) {
    await invoke("update_device", {
      device: { id: editingDeviceId, name, mac, router_id },
    });
  } else {
    await invoke("add_device", {
      device: { id: Date.now().toString(), name, mac, router_id },
    });
  }
  
  await loadData();
  renderAll();
  closeDeviceModal();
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
  const deviceMac = document.getElementById("switch-device-select").value;
  const policyName = document.getElementById("switch-policy-select").value;
  const resultDiv = document.getElementById("switch-result");

  if (!routerId || !deviceMac || !policyName) {
    alert("Выберите роутер, устройство и политику");
    return;
  }

  resultDiv.textContent = "Переключение...";
  resultDiv.className = "result";

  try {
    const output = await invoke("switch_policy", { routerId, deviceMac, policyName });
    resultDiv.innerHTML = formatResult(output) || "Политика успешно переключена!";
    resultDiv.classList.add("success");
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

// Аккордеоны
function toggleAccordion(accordionId) {
  const content = document.getElementById(accordionId);
  const icon = document.getElementById(accordionId + "-icon");
  content.classList.toggle("active");
  icon.classList.toggle("collapsed");
}
