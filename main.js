import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

let appData = { routers: [], devices: [], policies: [] };
let devicePolicies = {};
let editingRouterId = null;
let editingDeviceId = null;
let selectedRouterId = "";
let selectedDeviceMac = "";
let selectedPolicyName = "";
let policiesRequestId = 0;

const DEVICE_ICONS = {
  phone: "📱",
  desktop: "🖥️",
  laptop: "💻",
  tablet: "▣",
};

document.addEventListener("DOMContentLoaded", async () => {
  setupWindowControls();
  applySavedTheme();
  setupEventListeners();
  setupTrayNavigation();
  await loadData();

  selectedRouterId = appData.routers[0]?.id || "";
  renderAll();

  if (selectedRouterId) {
    await loadPoliciesForRouter(selectedRouterId);
  }
});

function setupWindowControls() {
  const appWindow = getCurrentWindow();
  const dragRegion = document.getElementById("titlebar-drag-region");
  const maximizeButton = document.getElementById("titlebar-maximize");

  dragRegion?.addEventListener("mousedown", async (event) => {
    if (event.button === 0) {
      await appWindow.startDragging();
    }
  });
  dragRegion?.addEventListener("dblclick", async () => {
    await appWindow.toggleMaximize();
    await updateMaximizeButton(appWindow);
  });

  document.getElementById("titlebar-minimize")?.addEventListener("click", () => appWindow.minimize());
  maximizeButton?.addEventListener("click", async () => {
    await appWindow.toggleMaximize();
    await updateMaximizeButton(appWindow);
  });
  maximizeButton?.addEventListener("mouseenter", () => updateMaximizeButton(appWindow));
  document.getElementById("titlebar-close")?.addEventListener("click", () => appWindow.close());
}

async function updateMaximizeButton(appWindow) {
  const button = document.getElementById("titlebar-maximize");
  const icon = document.getElementById("maximize-icon");
  if (!button || !icon) return;

  const isMaximized = await appWindow.isMaximized();
  icon.classList.toggle("restore-icon", isMaximized);
  button.setAttribute("aria-label", isMaximized ? "Восстановить окно" : "Развернуть окно");
  button.title = isMaximized ? "Восстановить" : "Развернуть";
}

async function setupTrayNavigation() {
  try {
    await listen("navigate-tab", (event) => {
      const tabId = String(event.payload || "");
      const button = document.querySelector(`[data-tab="${CSS.escape(tabId)}"]`);
      if (button) switchTab(button);
    });
  } catch (error) {
    console.warn("Не удалось подключить навигацию из трея:", error);
  }
}

function applySavedTheme() {
  const savedTheme = localStorage.getItem("theme") || "dark";
  setTheme(savedTheme);
}

function setTheme(theme) {
  const isLight = theme === "light";
  const switchElement = document.getElementById("theme-switch");
  const glyph = document.getElementById("theme-glyph");

  document.documentElement.toggleAttribute("data-theme", isLight);
  if (isLight) {
    document.documentElement.setAttribute("data-theme", "light");
  }

  switchElement?.setAttribute("aria-pressed", String(isLight));
  switchElement?.setAttribute("aria-label", isLight ? "Включить тёмную тему" : "Включить светлую тему");
  if (glyph) glyph.textContent = isLight ? "☀" : "☾";
}

function toggleTheme() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const nextTheme = isLight ? "dark" : "light";
  setTheme(nextTheme);
  localStorage.setItem("theme", nextTheme);
}

async function loadData() {
  try {
    appData = await invoke("load_data");
  } catch (error) {
    console.error("Ошибка загрузки данных:", error);
    appData = { routers: [], devices: [], policies: [], device_policies: [] };
  }

  try {
    const savedPolicies = await invoke("get_saved_device_policies");
    devicePolicies = Object.fromEntries(
      savedPolicies.map((item) => [
        item.mac.toLowerCase(),
        { policy: item.policy, loading: false },
      ]),
    );
  } catch (error) {
    console.warn("Не удалось загрузить сохранённые политики:", error);
    devicePolicies = {};
  }
}

function renderAll() {
  renderRouters();
  renderDevices();
  renderRouterSelects();
  renderDeviceGrid();
  renderPolicyChips();
  updateCounters();
  updateSwitchButton();
}

function renderRouters() {
  const list = document.getElementById("routers-list");

  if (!appData.routers.length) {
    list.innerHTML = emptyState(
      "Роутеров пока нет",
      "Добавьте Keenetic, чтобы загрузить политики маршрутизации.",
      "router",
    );
    return;
  }

  list.innerHTML = appData.routers
    .map(
      (router) => `
        <article class="card router-card" data-id="${escapeAttribute(router.id)}" data-connection="idle">
          <div class="card-avatar" aria-hidden="true">◉</div>
          <div class="card-info">
            <div class="card-title">${escapeHtml(router.name)}</div>
            <div class="card-subtitle">${escapeHtml(router.login)}@${escapeHtml(router.ip)}</div>
            <div class="connection-status" role="status" aria-live="polite" data-state="idle">
              <span class="connection-status-dot" aria-hidden="true"></span>
              <span class="connection-status-text">Подключение не проверялось</span>
            </div>
          </div>
          <div class="card-actions">
            <button class="btn btn-small btn-secondary" type="button" data-action="test-router" data-id="${escapeAttribute(router.id)}" title="Проверить SSH, авторизацию и получение политик">Проверить</button>
            <button class="icon-btn" type="button" data-action="edit-router" data-id="${escapeAttribute(router.id)}" aria-label="Редактировать ${escapeAttribute(router.name)}">✎</button>
            <button class="icon-btn danger" type="button" data-action="delete-router" data-id="${escapeAttribute(router.id)}" aria-label="Удалить ${escapeAttribute(router.name)}">×</button>
          </div>
        </article>
      `,
    )
    .join("");
}

function renderDevices() {
  const list = document.getElementById("devices-list");
  const routerMap = new Map(appData.routers.map((router) => [router.id, router]));

  if (!appData.devices.length) {
    list.innerHTML = emptyState(
      "Устройств пока нет",
      "Добавьте клиент сети и привяжите его к роутеру.",
      "device",
    );
    return;
  }

  list.innerHTML = appData.devices
    .map((device) => {
      const router = routerMap.get(device.router_id);
      return `
        <article class="card" data-id="${escapeAttribute(device.id)}">
          <div class="card-avatar" aria-hidden="true">${getDeviceIcon(device)}</div>
          <div class="card-info">
            <div class="card-title">${escapeHtml(device.name)}</div>
            <div class="card-subtitle">${escapeHtml(normalizeMac(device.mac))}${router ? ` · ${escapeHtml(router.name)}` : ""}</div>
          </div>
          <div class="card-actions">
            <button class="icon-btn" type="button" data-action="edit-device" data-id="${escapeAttribute(device.id)}" aria-label="Редактировать ${escapeAttribute(device.name)}">✎</button>
            <button class="icon-btn danger" type="button" data-action="delete-device" data-id="${escapeAttribute(device.id)}" aria-label="Удалить ${escapeAttribute(device.name)}">×</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderRouterSelects() {
  const switchSelect = document.getElementById("switch-router-select");
  const deviceSelect = document.getElementById("device-router-select");
  const options = appData.routers
    .map(
      (router) =>
        `<option value="${escapeAttribute(router.id)}">${escapeHtml(router.name)} · ${escapeHtml(router.ip)}</option>`,
    )
    .join("");

  switchSelect.innerHTML = options || '<option value="">Сначала добавьте роутер</option>';
  deviceSelect.innerHTML = options || '<option value="">Нет доступных роутеров</option>';
  switchSelect.disabled = !appData.routers.length;
  deviceSelect.disabled = !appData.routers.length;

  if (selectedRouterId && appData.routers.some((router) => router.id === selectedRouterId)) {
    switchSelect.value = selectedRouterId;
  } else {
    selectedRouterId = appData.routers[0]?.id || "";
    switchSelect.value = selectedRouterId;
  }
}

function renderDeviceGrid() {
  const grid = document.getElementById("switch-device-grid");
  const router = appData.routers.find((item) => item.id === selectedRouterId);
  const devices = appData.devices.filter((device) => device.router_id === selectedRouterId);
  document.getElementById("devices-count").textContent = String(devices.length);

  if (!selectedRouterId) {
    grid.innerHTML = emptyState("Нужен роутер", "Добавьте роутер в настройках.", "router");
    selectedDeviceMac = "";
    return;
  }

  if (!devices.length) {
    grid.innerHTML = emptyState(
      "Нет устройств для этого роутера",
      `Добавьте устройство и привяжите его к «${router?.name || "выбранному роутеру"}».`,
      "device",
    );
    selectedDeviceMac = "";
    return;
  }

  if (!devices.some((device) => device.mac.toLowerCase() === selectedDeviceMac.toLowerCase())) {
    selectedDeviceMac = "";
  }

  grid.innerHTML = devices
    .map((device) => {
      const normalizedMac = normalizeMac(device.mac);
      const isSelected = normalizedMac.toLowerCase() === selectedDeviceMac.toLowerCase();
      const policyState = devicePolicies[normalizedMac.toLowerCase()] || {
        policy: null,
        loading: false,
      };

      return `
        <button
          class="device-card ${isSelected ? "selected" : ""}"
          type="button"
          data-action="select-device"
          data-mac="${escapeAttribute(normalizedMac)}"
          aria-pressed="${isSelected}"
        >
          <span class="device-icon" aria-hidden="true">${getDeviceIcon(device)}</span>
          <span class="device-name">${escapeHtml(device.name)}</span>
          <span class="device-mac">${escapeHtml(normalizedMac)}</span>
          ${renderPolicyBadge(policyState)}
        </button>
      `;
    })
    .join("");
}

function renderPolicyChips(options = {}) {
  const container = document.getElementById("switch-policy-chips");
  const count = document.getElementById("policies-count");

  if (options.loading) {
    count.textContent = "…";
    container.innerHTML = '<div class="loading-state"><span class="spinner" aria-hidden="true"></span><span>Загружаем политики с роутера…</span></div>';
    return;
  }

  if (options.error) {
    count.textContent = "!";
    container.innerHTML = `
      <div class="empty-state">
        <strong>Не удалось загрузить политики</strong>
        <p>${escapeHtml(String(options.error))}</p>
        <button class="btn btn-secondary btn-small" type="button" data-action="retry-policies">Повторить</button>
      </div>
    `;
    return;
  }

  if (!selectedRouterId) {
    count.textContent = "0";
    container.innerHTML = '<div class="empty-state"><p>Сначала выберите роутер.</p></div>';
    selectedPolicyName = "";
    return;
  }

  if (!appData.policies.length) {
    count.textContent = "0";
    container.innerHTML = '<div class="empty-state"><p>На роутере не найдены политики.</p></div>';
    selectedPolicyName = "";
    return;
  }

  if (!appData.policies.some((policy) => policy.name === selectedPolicyName)) {
    selectedPolicyName = "";
  }
  count.textContent = String(appData.policies.length);

  container.innerHTML = appData.policies
    .map((policy) => {
      const isSelected = policy.name === selectedPolicyName;
      return `
        <button
          class="policy-chip ${isSelected ? "selected" : ""}"
          type="button"
          data-action="select-policy"
          data-policy="${escapeAttribute(policy.name)}"
          aria-pressed="${isSelected}"
          title="${escapeAttribute(policy.description || policy.name)}"
        >
          <span class="policy-name">${escapeHtml(policy.name)}</span>
          ${policy.description ? `<span class="policy-desc">${escapeHtml(policy.description)}</span>` : ""}
        </button>
      `;
    })
    .join("");
}

function renderPolicyBadge(policyState) {
  if (policyState.loading) {
    return '<span class="policy-badge loading">Обновление…</span>';
  }
  if (policyState.policy) {
    return `<span class="policy-badge active" title="Текущая политика: ${escapeAttribute(policyState.policy)}">✓ ${escapeHtml(policyState.policy)}</span>`;
  }
  return '<span class="policy-badge">Без политики</span>';
}

async function loadPoliciesForRouter(routerId) {
  const requestId = ++policiesRequestId;
  appData.policies = [];
  selectedPolicyName = "";
  renderPolicyChips({ loading: true });
  updateSwitchButton();

  try {
    const policies = await invoke("fetch_policies", { routerId });
    if (requestId !== policiesRequestId || routerId !== selectedRouterId) return;
    appData.policies = policies;
    renderPolicyChips();
  } catch (error) {
    if (requestId !== policiesRequestId || routerId !== selectedRouterId) return;
    appData.policies = [];
    renderPolicyChips({ error });
  } finally {
    if (requestId === policiesRequestId) {
      updateSwitchButton();
    }
  }
}

function handleRouterChange(routerId) {
  selectedRouterId = routerId;
  selectedDeviceMac = "";
  selectedPolicyName = "";
  hideResult();
  renderDeviceGrid();
  updateSwitchButton();

  if (routerId) {
    loadPoliciesForRouter(routerId);
  } else {
    appData.policies = [];
    renderPolicyChips();
  }
}

function selectDevice(mac) {
  selectedDeviceMac = normalizeMac(mac);
  hideResult();
  document.querySelectorAll('[data-action="select-device"]').forEach((button) => {
    const selected = button.dataset.mac.toLowerCase() === selectedDeviceMac.toLowerCase();
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  updateSwitchButton();
}

function selectPolicy(policyName) {
  selectedPolicyName = policyName;
  hideResult();
  document.querySelectorAll('[data-action="select-policy"]').forEach((button) => {
    const selected = button.dataset.policy === selectedPolicyName;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  updateSwitchButton();
}

function updateSwitchButton() {
  const button = document.getElementById("switch-btn");
  const selectedDevice = appData.devices.find(
    (device) =>
      device.router_id === selectedRouterId &&
      device.mac.toLowerCase() === selectedDeviceMac.toLowerCase(),
  );
  const selectedPolicy = appData.policies.some((policy) => policy.name === selectedPolicyName);

  button.disabled = !(selectedRouterId && selectedDevice && selectedPolicy);
  updateSelectionSummary(selectedDevice);
}

function updateSelectionSummary(selectedDevice) {
  const title = document.getElementById("summary-title");
  const meta = document.getElementById("summary-meta");
  const router = appData.routers.find((item) => item.id === selectedRouterId);
  const policy = appData.policies.find((item) => item.name === selectedPolicyName);

  if (selectedDevice && policy) {
    title.textContent = `${selectedDevice.name} → ${policy.name}`;
    meta.textContent = router?.name || "Готово к применению";
  } else if (selectedDevice) {
    title.textContent = selectedDevice.name;
    meta.textContent = "Теперь выберите политику";
  } else if (policy) {
    title.textContent = policy.name;
    meta.textContent = "Теперь выберите устройство";
  } else {
    title.textContent = "Выберите устройство и политику";
    meta.textContent = router ? `Роутер: ${router.name}` : "Сначала добавьте роутер";
  }
}

async function switchPolicy() {
  const button = document.getElementById("switch-btn");
  const result = document.getElementById("switch-result");
  const selectedDevice = appData.devices.find(
    (device) =>
      device.router_id === selectedRouterId &&
      device.mac.toLowerCase() === selectedDeviceMac.toLowerCase(),
  );

  if (!selectedRouterId || !selectedDevice || !selectedPolicyName) {
    showToast("Выберите роутер, устройство и политику.", "error");
    return;
  }

  setButtonBusy(button, true, "Применяем…");
  showResult("Подключаемся к роутеру и применяем политику…");

  try {
    const output = await invoke("switch_policy", {
      routerId: selectedRouterId,
      deviceMac: selectedDeviceMac,
      policyName: selectedPolicyName,
    });
    const macKey = selectedDeviceMac.toLowerCase();
    await invoke("save_device_policy", {
      deviceMac: macKey,
      policy: selectedPolicyName,
    });

    devicePolicies[macKey] = { policy: selectedPolicyName, loading: false };
    renderDeviceGrid();
    showResult(formatResult(output) || "Политика успешно применена.", "success", true);
    showToast("Политика применена.", "success");
  } catch (error) {
    showResult(`Ошибка: ${String(error)}`, "error");
  } finally {
    setButtonBusy(button, false);
    updateSwitchButton();
  }
}

async function openRouterModal(routerId = null) {
  const modal = document.getElementById("router-modal");
  const title = document.getElementById("router-modal-title");
  const passwordInput = document.getElementById("router-password");
  editingRouterId = routerId;
  clearFormError("router");

  if (!routerId) {
    title.textContent = "Добавить роутер";
    ["router-name", "router-ip", "router-login", "router-password"].forEach((id) => {
      document.getElementById(id).value = "";
    });
    modal.classList.add("active");
    document.getElementById("router-name").focus();
    return;
  }

  const router = appData.routers.find((item) => item.id === routerId);
  if (!router) return;

  title.textContent = "Редактировать роутер";
  document.getElementById("router-name").value = router.name;
  document.getElementById("router-ip").value = router.ip;
  document.getElementById("router-login").value = router.login;
  passwordInput.value = "";
  passwordInput.placeholder = "Загрузка…";
  passwordInput.disabled = true;
  modal.classList.add("active");

  try {
    passwordInput.value = await invoke("get_router_password", { routerId });
    passwordInput.placeholder = "";
  } catch (error) {
    showFormError("router", `Не удалось загрузить пароль: ${String(error)}`);
  } finally {
    passwordInput.disabled = false;
    passwordInput.focus();
  }
}

function closeRouterModal() {
  document.getElementById("router-modal").classList.remove("active");
  editingRouterId = null;
}

async function saveRouter() {
  const saveButton = document.getElementById("router-save-btn");
  const name = document.getElementById("router-name").value.trim();
  const ip = document.getElementById("router-ip").value.trim();
  const login = document.getElementById("router-login").value.trim();
  const password = document.getElementById("router-password").value;
  clearFormError("router");

  if (!name || !ip || !login || !password) {
    showFormError("router", "Заполните все поля.");
    return;
  }

  const router = {
    id: editingRouterId || crypto.randomUUID(),
    name,
    ip,
    login,
    password,
  };

  setButtonBusy(saveButton, true, "Сохраняем…");
  try {
    await invoke(editingRouterId ? "update_router" : "add_router", { router });
    const previousRouterId = selectedRouterId;
    await loadData();
    selectedRouterId = appData.routers.some((item) => item.id === previousRouterId)
      ? previousRouterId
      : router.id;
    renderAll();
    closeRouterModal();
    await loadPoliciesForRouter(selectedRouterId);
    showToast("Роутер сохранён.", "success");
  } catch (error) {
    showFormError("router", String(error));
  } finally {
    setButtonBusy(saveButton, false);
  }
}

async function deleteRouter(id) {
  const router = appData.routers.find((item) => item.id === id);
  if (!router || !confirm(`Удалить «${router.name}» и все связанные устройства?`)) return;

  try {
    await invoke("delete_router", { routerId: id });
    await loadData();
    selectedRouterId = appData.routers[0]?.id || "";
    selectedDeviceMac = "";
    selectedPolicyName = "";
    renderAll();
    if (selectedRouterId) await loadPoliciesForRouter(selectedRouterId);
    showToast("Роутер удалён.", "success");
  } catch (error) {
    showToast(`Не удалось удалить роутер: ${String(error)}`, "error");
  }
}

async function testConnection(routerId, button) {
  const card = button?.closest(".router-card");
  const result = card?.querySelector(".connection-status");
  const statusText = result?.querySelector(".connection-status-text");
  const router = appData.routers.find((item) => item.id === routerId);
  if (!card || !result || !statusText || !router) {
    showToast("Не удалось найти карточку роутера. Обновите список.", "error");
    return;
  }

  setButtonBusy(button, true, "Проверяем…");
  const startedAt = performance.now();
  card.dataset.connection = "checking";
  result.dataset.state = "checking";
  statusText.textContent = "Подключаемся по SSH…";
  result.title = "Проверяем доступность порта, SSH-авторизацию и команду получения политик";

  try {
    await invoke("test_connection", { routerId });
    const duration = Math.max(1, Math.round(performance.now() - startedAt));
    card.dataset.connection = "success";
    result.dataset.state = "success";
    statusText.textContent = `SSH и политики доступны · ${duration} мс`;
    result.title = `Проверка завершена успешно за ${duration} мс`;
    showToast(`«${router.name}»: подключение работает (${duration} мс).`, "success");
  } catch (error) {
    const message = formatConnectionError(error);
    card.dataset.connection = "error";
    result.dataset.state = "error";
    statusText.textContent = message;
    result.title = String(error);
    showToast(`«${router.name}»: ${message}`, "error");
  } finally {
    setButtonBusy(button, false);
  }
}

function formatConnectionError(error) {
  const message = String(error || "Неизвестная ошибка");
  const normalized = message.toLowerCase();

  if (normalized.includes("авториза") || normalized.includes("authentication")) {
    return "Ошибка авторизации — проверьте логин и пароль";
  }
  if (
    normalized.includes("timed out") ||
    normalized.includes("timeout") ||
    normalized.includes("время ожидания")
  ) {
    return "Роутер не ответил за отведённое время";
  }
  if (normalized.includes("handshake")) {
    return "SSH доступен, но согласование соединения не выполнено";
  }
  if (normalized.includes("подключ") || normalized.includes("connection")) {
    return "Роутер недоступен по SSH";
  }

  return message.length > 90 ? `${message.slice(0, 87)}…` : message;
}

function openDeviceModal(deviceId = null) {
  if (!appData.routers.length) {
    showToast("Сначала добавьте роутер.", "error");
    return;
  }

  const modal = document.getElementById("device-modal");
  const title = document.getElementById("device-modal-title");
  editingDeviceId = deviceId;
  clearFormError("device");

  if (deviceId) {
    const device = appData.devices.find((item) => item.id === deviceId);
    if (!device) return;
    title.textContent = "Редактировать устройство";
    document.getElementById("device-name").value = device.name;
    document.getElementById("device-category").value = device.category || "phone";
    document.getElementById("device-mac").value = normalizeMac(device.mac);
    document.getElementById("device-router-select").value = device.router_id;
  } else {
    title.textContent = "Добавить устройство";
    document.getElementById("device-name").value = "";
    document.getElementById("device-category").value = "phone";
    document.getElementById("device-mac").value = "";
    document.getElementById("device-router-select").value =
      selectedRouterId || appData.routers[0].id;
  }

  modal.classList.add("active");
  document.getElementById("device-name").focus();
}

function closeDeviceModal() {
  document.getElementById("device-modal").classList.remove("active");
  editingDeviceId = null;
}

async function saveDevice() {
  const saveButton = document.getElementById("device-save-btn");
  const name = document.getElementById("device-name").value.trim();
  const category = document.getElementById("device-category").value;
  const mac = normalizeMac(document.getElementById("device-mac").value);
  const router_id = document.getElementById("device-router-select").value;
  clearFormError("device");

  if (!name || !mac || !router_id) {
    showFormError("device", "Заполните все поля.");
    return;
  }
  if (!isValidMac(mac)) {
    showFormError("device", "MAC-адрес должен быть в формате AA:BB:CC:DD:EE:FF.");
    return;
  }

  const duplicate = appData.devices.find(
    (item) => item.id !== editingDeviceId && item.mac.toLowerCase() === mac.toLowerCase(),
  );
  if (duplicate) {
    showFormError("device", `Этот MAC-адрес уже используется устройством «${duplicate.name}».`);
    return;
  }

  const device = {
    id: editingDeviceId || crypto.randomUUID(),
    name,
    category,
    mac,
    router_id,
  };

  setButtonBusy(saveButton, true, "Сохраняем…");
  try {
    await invoke(editingDeviceId ? "update_device" : "add_device", { device });
    await loadData();
    selectedRouterId = router_id;
    renderAll();
    closeDeviceModal();
    await loadPoliciesForRouter(selectedRouterId);
    showToast("Устройство сохранено.", "success");
  } catch (error) {
    showFormError("device", String(error));
  } finally {
    setButtonBusy(saveButton, false);
  }
}

async function deleteDevice(id) {
  const device = appData.devices.find((item) => item.id === id);
  if (!device || !confirm(`Удалить устройство «${device.name}»?`)) return;

  try {
    await invoke("delete_device", { deviceId: id });
    await loadData();
    if (selectedDeviceMac.toLowerCase() === device.mac.toLowerCase()) {
      selectedDeviceMac = "";
    }
    renderAll();
    showToast("Устройство удалено.", "success");
  } catch (error) {
    showToast(`Не удалось удалить устройство: ${String(error)}`, "error");
  }
}

function setupEventListeners() {
  document.getElementById("theme-switch").addEventListener("click", toggleTheme);
  document.getElementById("switch-router-select").addEventListener("change", (event) => {
    handleRouterChange(event.target.value);
  });
  document.getElementById("switch-btn").addEventListener("click", switchPolicy);
  document.getElementById("refresh-policies-btn").addEventListener("click", async (event) => {
    if (!selectedRouterId) return;
    setButtonBusy(event.currentTarget, true, "");
    try {
      await loadPoliciesForRouter(selectedRouterId);
    } finally {
      setButtonBusy(event.currentTarget, false);
    }
  });
  document.getElementById("add-router-btn").addEventListener("click", () => openRouterModal());
  document.getElementById("add-device-btn").addEventListener("click", () => openDeviceModal());
  document.getElementById("router-cancel-btn").addEventListener("click", closeRouterModal);
  document.getElementById("device-cancel-btn").addEventListener("click", closeDeviceModal);
  document.getElementById("router-save-btn").addEventListener("click", saveRouter);
  document.getElementById("device-save-btn").addEventListener("click", saveDevice);

  document.addEventListener("click", (event) => {
    const tabButton = event.target.closest("[data-tab]");
    if (tabButton) switchTab(tabButton);

    const accordionButton = event.target.closest("[data-accordion]");
    if (accordionButton) toggleAccordion(accordionButton);

    const closeButton = event.target.closest("[data-close-modal]");
    if (closeButton) closeModal(closeButton.dataset.closeModal);

    const actionTarget = event.target.closest("[data-action]");
    if (!actionTarget) return;
    const { action, id, mac, policy } = actionTarget.dataset;
    const actions = {
      "add-router": () => openRouterModal(),
      "add-device": () => openDeviceModal(),
      "edit-router": () => openRouterModal(id),
      "delete-router": () => deleteRouter(id),
      "test-router": () => testConnection(id, actionTarget),
      "edit-device": () => openDeviceModal(id),
      "delete-device": () => deleteDevice(id),
      "select-device": () => selectDevice(mac),
      "select-policy": () => selectPolicy(policy),
      "retry-policies": () => loadPoliciesForRouter(selectedRouterId),
    };
    actions[action]?.();
  });

  document.querySelectorAll(".modal").forEach((modal) => {
    modal.addEventListener("mousedown", (event) => {
      if (event.target === modal) closeModal(modal.id);
    });
  });

  document.querySelectorAll("#switch-device-grid, #switch-policy-chips").forEach((list) => {
    list.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const buttons = Array.from(list.querySelectorAll("button[data-action]"));
      const currentIndex = buttons.indexOf(document.activeElement);
      if (currentIndex < 0 || !buttons.length) return;
      const direction = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
      const nextIndex = (currentIndex + direction + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[nextIndex].focus();
      buttons[nextIndex].click();
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      document.querySelectorAll(".modal.active").forEach((modal) => closeModal(modal.id));
    }
    if (
      event.key === "Enter" &&
      event.ctrlKey &&
      !document.querySelector(".modal.active") &&
      !document.getElementById("switch-btn").disabled
    ) {
      event.preventDefault();
      switchPolicy();
    }
  });
}

function switchTab(button) {
  document.querySelectorAll(".tab-btn").forEach((item) => {
    const active = item === button;
    item.classList.toggle("active", active);
    item.toggleAttribute("aria-current", active);
    if (active) item.setAttribute("aria-current", "page");
  });
  document.querySelectorAll(".tab-content").forEach((content) => {
    content.classList.toggle("active", content.id === button.dataset.tab);
  });
}

function toggleAccordion(button) {
  const content = document.getElementById(button.dataset.accordion);
  const icon = document.getElementById(`${button.dataset.accordion}-icon`);
  const expanded = !content.classList.contains("active");
  content.classList.toggle("active", expanded);
  icon?.classList.toggle("collapsed", !expanded);
  button.setAttribute("aria-expanded", String(expanded));
}

function closeModal(modalId) {
  if (modalId === "router-modal") closeRouterModal();
  if (modalId === "device-modal") closeDeviceModal();
}

function updateCounters() {
  document.getElementById("routers-count").textContent = `· ${appData.routers.length}`;
  document.getElementById("settings-devices-count").textContent = `· ${appData.devices.length}`;
}

function emptyState(title, description, action) {
  return `
    <div class="empty-state">
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(description)}</p>
      <button class="btn btn-secondary btn-small" type="button" data-action="add-${escapeAttribute(action)}">Добавить</button>
    </div>
  `;
}

function showResult(message, type = "", allowHtml = false) {
  const result = document.getElementById("switch-result");
  result.hidden = false;
  result.className = `result ${type}`.trim();
  if (allowHtml) result.innerHTML = message;
  else result.textContent = message;
}

function hideResult() {
  const result = document.getElementById("switch-result");
  result.hidden = true;
  result.textContent = "";
  result.className = "result";
}

function showFormError(form, message) {
  const error = document.getElementById(`${form}-form-error`);
  error.textContent = message;
  error.hidden = false;
}

function clearFormError(form) {
  const error = document.getElementById(`${form}-form-error`);
  error.textContent = "";
  error.hidden = true;
}

function showToast(message, type = "") {
  const region = document.getElementById("toast-region");
  const toast = document.createElement("div");
  toast.className = `toast ${type}`.trim();
  toast.textContent = message;
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3600);
}

function setButtonBusy(button, busy, text = "") {
  if (!button) return;
  if (!button.dataset.defaultHtml) button.dataset.defaultHtml = button.innerHTML;
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.classList.toggle("is-busy", busy);
  button.innerHTML = busy
    ? `<span class="spinner spinner-light" aria-hidden="true"></span><span>${escapeHtml(text)}</span>`
    : button.dataset.defaultHtml;
}

function formatResult(output) {
  if (!output) return "";
  const clean = output
    .replace(/\x1b\[[0-9;]*K/g, "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

  const match = clean.match(/Policy\s+"([^"]+)"\s+applied to host\s+"([^"]+)"/);
  if (!match) return escapeHtml(clean);

  const [, policy, mac] = match;
  const device = appData.devices.find((item) => item.mac.toLowerCase() === mac.toLowerCase());
  const policyData = appData.policies.find((item) => item.name === policy);
  const description = policyData?.description ? ` — ${escapeHtml(policyData.description)}` : "";
  return `Устройство <strong>${escapeHtml(device?.name || mac)}</strong> переключено на <span class="tech-text">${escapeHtml(policy)}${description}</span>.`;
}

function getDeviceIcon(device) {
  if (DEVICE_ICONS[device.category]) return DEVICE_ICONS[device.category];
  const name = device.name.toLowerCase();
  if (/телефон|phone|mobile|android|iphone/.test(name)) return "📱";
  if (/ноут|laptop|macbook/.test(name)) return "💻";
  if (/планшет|tablet|ipad/.test(name)) return "▣";
  if (/тв|tv|телевизор/.test(name)) return "📺";
  if (/консоль|playstation|xbox|nintendo|ps[45]/.test(name)) return "🎮";
  if (/принтер|printer/.test(name)) return "▤";
  if (/камера|camera/.test(name)) return "◉";
  if (/часы|watch/.test(name)) return "◷";
  return "◆";
}

function normalizeMac(mac = "") {
  return mac.trim().replace(/-/g, ":").toUpperCase();
}

function isValidMac(mac) {
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac);
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = String(value ?? "");
  return div.innerHTML;
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
