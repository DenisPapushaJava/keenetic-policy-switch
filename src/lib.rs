use aes_gcm::{
    aead::{rand_core::RngCore, Aead, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use ssh2::Session;
use std::io::Read;
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    webview::{PageLoadEvent, WebviewWindowBuilder},
    Emitter, Manager, State,
};
use std::{fs, path::PathBuf};

// === Структуры данных ===

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Router {
    pub id: String,
    pub name: String,
    pub ip: String,
    pub login: String,
    pub password: String, // Зашифрованный пароль в base64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub category: Option<String>,
    pub mac: String,
    pub router_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Policy {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct AppData {
    pub routers: Vec<Router>,
    pub devices: Vec<Device>,
    pub policies: Vec<Policy>,
    #[serde(default)]
    pub device_policies: Vec<SavedDevicePolicy>, // Сохранённые политики устройств
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedDevicePolicy {
    pub mac: String,
    pub policy: Option<String>,
}

// === Хранилище состояния ===

struct AppState {
    data: Mutex<AppData>,
    config_path: PathBuf,
    encryption_key: Mutex<Option<[u8; 32]>>,
}

// === Шифрование ===

/// Генерация ключа шифрования из аппаратного RNG
fn generate_encryption_key() -> [u8; 32] {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    key
}

/// Шифрование пароля
fn encrypt_password(key: &[u8; 32], password: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("Ошибка инициализации шифра: {}", e))?;

    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, password.as_bytes())
        .map_err(|e| format!("Ошибка шифрования: {}", e))?;

    // Формируем: nonce (12 байт) + ciphertext
    let mut result = nonce_bytes.to_vec();
    result.extend_from_slice(&ciphertext);

    Ok(STANDARD.encode(&result))
}

/// Расшифровка пароля
fn decrypt_password(key: &[u8; 32], encrypted: &str) -> Result<String, String> {
    let data = STANDARD.decode(encrypted)
        .map_err(|e| format!("Ошибка декодирования base64: {}", e))?;

    if data.len() < 13 {
        return Err("Некорректные данные".to_string());
    }

    let nonce_bytes = &data[..12];
    let ciphertext = &data[12..];

    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("Ошибка инициализации шифра: {}", e))?;
    let nonce = Nonce::from_slice(nonce_bytes);

    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| "Ошибка расшифровки пароля. Возможно, пароль был изменён или повреждён.".to_string())?;

    String::from_utf8(plaintext)
        .map_err(|_| "Ошибка декодирования UTF-8".to_string())
}

// === SSH функции ===

fn connect_ssh(router: &Router, password: &str) -> Result<Session, String> {
    const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
    const IO_TIMEOUT: Duration = Duration::from_secs(20);

    let addresses = format!("{}:22", router.ip)
        .to_socket_addrs()
        .map_err(|e| format!("Не удалось определить адрес {}: {}", router.ip, e))?;
    let mut last_error = None;
    let mut tcp = None;

    for address in addresses {
        match TcpStream::connect_timeout(&address, CONNECT_TIMEOUT) {
            Ok(stream) => {
                tcp = Some(stream);
                break;
            }
            Err(error) => last_error = Some(error),
        }
    }

    let tcp = tcp.ok_or_else(|| {
        format!(
            "Не удалось подключиться к {}: {}",
            router.ip,
            last_error
                .map(|error| error.to_string())
                .unwrap_or_else(|| "адрес не найден".to_string())
        )
    })?;
    tcp.set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|e| format!("Не удалось настроить таймаут чтения: {}", e))?;
    tcp.set_write_timeout(Some(IO_TIMEOUT))
        .map_err(|e| format!("Не удалось настроить таймаут записи: {}", e))?;

    let mut session = Session::new().map_err(|e| format!("Ошибка SSH сессии: {}", e))?;
    session.set_timeout(IO_TIMEOUT.as_millis() as u32);
    session.set_tcp_stream(tcp);
    session.handshake().map_err(|e| format!("Ошибка handshake: {}", e))?;

    session
        .userauth_password(&router.login, password)
        .map_err(|e| format!("Ошибка авторизации: {}", e))?;

    Ok(session)
}

fn execute_command(session: &Session, command: &str) -> Result<String, String> {
    let mut channel = session
        .channel_session()
        .map_err(|e| format!("Ошибка канала: {}", e))?;

    channel.exec(command).map_err(|e| format!("Ошибка выполнения: {}", e))?;

    let mut output = String::new();
    channel.read_to_string(&mut output).map_err(|e| format!("Ошибка чтения: {}", e))?;
    channel.wait_close().map_err(|e| format!("Ошибка ожидания: {}", e))?;

    Ok(output)
}

fn get_policies_from_output(output: &str) -> Vec<Policy> {
    let mut policies = Vec::new();

    for line in output.lines() {
        if line.contains("policy, name =") {
            let parts: Vec<&str> = line.split(',').collect();
            if parts.len() >= 2 {
                let name = parts[1]
                    .trim()
                    .trim_start_matches("name =")
                    .trim()
                    .to_string();

                let description = if parts.len() >= 3 {
                    parts[2]
                        .trim()
                        .trim_start_matches("description =")
                        .trim()
                        .trim_end_matches(':')
                        .trim()
                        .to_string()
                } else {
                    String::new()
                };

                policies.push(Policy { name, description });
            }
        }
    }

    policies
}

// === Команды Tauri ===

#[tauri::command]
fn get_config_path(state: State<AppState>) -> Result<String, String> {
    Ok(state.config_path.to_string_lossy().to_string())
}

#[tauri::command]
fn load_data(state: State<AppState>) -> Result<AppData, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    Ok(data.clone())
}

#[tauri::command]
fn save_data(data: AppData, state: State<AppState>) -> Result<(), String> {
    save_data_inner(&state, data)
}

fn save_data_inner(state: &AppState, data: AppData) -> Result<(), String> {
    let mut current_data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    *current_data = data.clone();
    drop(current_data);

    let json = serde_json::to_string_pretty(&data).map_err(|e| format!("Ошибка сериализации: {}", e))?;
    fs::write(&state.config_path, json).map_err(|e| format!("Ошибка записи: {}", e))?;

    Ok(())
}

#[tauri::command]
fn add_router(router: Router, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    
    // Получаем ключ шифрования
    let key = state.encryption_key.lock()
        .map_err(|e| format!("Ошибка блокировки: {}", e))?
        .ok_or("Ключ шифрования не инициализирован")?;
    
    // Шифруем пароль
    let encrypted_password = encrypt_password(&key, &router.password)?;
    
    // Создаём копию роутера с зашифрованным паролем
    let router_encrypted = Router {
        id: router.id.clone(),
        name: router.name.clone(),
        ip: router.ip.clone(),
        login: router.login.clone(),
        password: encrypted_password,
    };
    
    data.routers.push(router_encrypted);
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn update_router(router: Router, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    
    // Получаем ключ шифрования
    let key = state.encryption_key.lock()
        .map_err(|e| format!("Ошибка блокировки: {}", e))?
        .ok_or("Ключ шифрования не инициализирован")?;
    
    if let Some(pos) = data.routers.iter().position(|r| r.id == router.id) {
        // Шифруем новый пароль
        let encrypted_password = encrypt_password(&key, &router.password)?;
        
        data.routers[pos] = Router {
            id: router.id.clone(),
            name: router.name.clone(),
            ip: router.ip.clone(),
            login: router.login.clone(),
            password: encrypted_password,
        };
    }
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn delete_router(router_id: String, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    data.routers.retain(|r| r.id != router_id);
    data.devices.retain(|d| d.router_id != router_id);
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn add_device(device: Device, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    data.devices.push(device);
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn update_device(device: Device, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    if let Some(pos) = data.devices.iter().position(|d| d.id == device.id) {
        data.devices[pos] = device;
    }
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn delete_device(device_id: String, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    data.devices.retain(|d| d.id != device_id);
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

/// Расшифровать пароль роутера
fn get_router_password_decrypted(router: &Router, key: &[u8; 32]) -> Result<String, String> {
    decrypt_password(key, &router.password)
}

fn get_router_and_key(router_id: &str, state: &AppState) -> Result<(Router, [u8; 32]), String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    let router = data
        .routers
        .iter()
        .find(|router| router.id == router_id)
        .ok_or("Роутер не найден")?
        .clone();
    drop(data);

    let key = state
        .encryption_key
        .lock()
        .map_err(|e| format!("Ошибка блокировки: {}", e))?
        .ok_or("Ключ шифрования не инициализирован")?;

    Ok((router, key))
}

#[tauri::command]
async fn test_connection(router_id: String, state: State<'_, AppState>) -> Result<String, String> {
    let (router, key) = get_router_and_key(&router_id, &state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let password = get_router_password_decrypted(&router, &key)?;
        let session = connect_ssh(&router, &password)?;
        execute_command(&session, "show ip policy")
    })
    .await
    .map_err(|e| format!("Ошибка фоновой задачи: {}", e))?
}

#[tauri::command]
async fn fetch_policies(
    router_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<Policy>, String> {
    let (router, key) = get_router_and_key(&router_id, &state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let password = get_router_password_decrypted(&router, &key)?;
        let session = connect_ssh(&router, &password)?;
        let output = execute_command(&session, "show ip policy")?;
        Ok(get_policies_from_output(&output))
    })
    .await
    .map_err(|e| format!("Ошибка фоновой задачи: {}", e))?
}

#[tauri::command]
async fn switch_policy(
    router_id: String,
    device_mac: String,
    policy_name: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let (router, key) = get_router_and_key(&router_id, &state)?;

    tauri::async_runtime::spawn_blocking(move || {
        let password = get_router_password_decrypted(&router, &key)?;
        let session = connect_ssh(&router, &password)?;
        let command = format!("ip hotspot host {} policy {}", device_mac, policy_name);
        execute_command(&session, &command)
    })
    .await
    .map_err(|e| format!("Ошибка фоновой задачи: {}", e))?
}

/// Получить пароль для роутера (для редактирования)
#[tauri::command]
fn get_router_password(router_id: String, state: State<AppState>) -> Result<String, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    let router = data
        .routers
        .iter()
        .find(|r| r.id == router_id)
        .ok_or("Роутер не найден")?
        .clone();

    let key = state.encryption_key.lock()
        .map_err(|e| format!("Ошибка блокировки: {}", e))?
        .ok_or("Ключ шифрования не инициализирован")?;
    drop(data);

    get_router_password_decrypted(&router, &key)
}

/// Сохранить политику для устройства
#[tauri::command]
fn save_device_policy(
    device_mac: String,
    policy: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    
    // Ищем существующую запись
    if let Some(pos) = data.device_policies.iter().position(|dp| dp.mac.to_lowercase() == device_mac.to_lowercase()) {
        data.device_policies[pos].policy = policy;
    } else {
        // Добавляем новую
        data.device_policies.push(SavedDevicePolicy {
            mac: device_mac,
            policy,
        });
    }
    
    let data_clone = data.clone();
    drop(data);
    save_data_inner(&state, data_clone)?;
    Ok(())
}

/// Получить все сохранённые политики устройств
#[tauri::command]
fn get_saved_device_policies(state: State<AppState>) -> Result<Vec<SavedDevicePolicy>, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    Ok(data.device_policies.clone())
}

// === Инициализация ===

fn get_config_file_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("keenetic-policy-witch")
        .join("config.json")
}

fn get_key_file_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("keenetic-policy-witch")
        .join("key.bin")
}

/// Загружает или создаёт ключ шифрования
fn load_or_create_encryption_key() -> [u8; 32] {
    let key_path = get_key_file_path();
    
    if let Ok(data) = fs::read(&key_path) {
        if data.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&data);
            return key;
        }
    }
    
    // Генерируем новый ключ
    let key = generate_encryption_key();
    
    // Сохраняем ключ
    if let Some(parent) = key_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&key_path, &key);
    
    key
}

fn migrate_old_passwords(data: &mut AppData, key: &[u8; 32]) -> bool {
    let mut migrated = false;

    for router in &mut data.routers {
        // Если пароль не зашифрован (не base64 или короткий), шифруем его
        if !router.password.is_empty() {
            // Проверяем, не зашифрован ли уже пароль (base64 строка с нужной длиной)
            if let Ok(decoded) = STANDARD.decode(&router.password) {
                if decoded.len() >= 25 {
                    // Пароль уже зашифрован
                    continue;
                }
            }
            // Пароль не зашифрован, шифруем
            if let Ok(encrypted) = encrypt_password(key, &router.password) {
                router.password = encrypted;
                migrated = true;
            }
        }
    }

    migrated
}

fn load_or_create_data(config_path: &PathBuf, key: &[u8; 32]) -> AppData {
    let mut data = if let Ok(json) = fs::read_to_string(config_path) {
        serde_json::from_str(&json).unwrap_or_default()
    } else {
        AppData::default()
    };
    
    // Миграция старых паролей
    if migrate_old_passwords(&mut data, key) {
        // Сохраняем обновлённые данные
        if let Some(parent) = config_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&data).unwrap_or_default();
        let _ = fs::write(config_path, json);
    }
    
    data
}

fn show_or_create_main_window(app: &tauri::AppHandle, tab_id: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("navigate-tab", tab_id);
        return;
    }

    let app_handle = app.clone();
    let target_tab = tab_id.to_string();

    // WebView2 может заблокировать event-handler при создании окна на Windows,
    // поэтому восстанавливаем выгруженное окно в отдельном потоке.
    std::thread::spawn(move || {
        let Some(config) = app_handle
            .config()
            .app
            .windows
            .iter()
            .find(|config| config.label == "main")
            .cloned()
        else {
            return;
        };

        let tab_on_load = target_tab.clone();
        let Ok(builder) = WebviewWindowBuilder::from_config(&app_handle, &config) else {
            return;
        };

        let _ = builder
            .visible(true)
            .on_page_load(move |window, payload| {
                if matches!(payload.event(), PageLoadEvent::Finished) {
                    let _ = window.emit("navigate-tab", tab_on_load.clone());
                    let _ = window.set_focus();
                }
            })
            .build();
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config_path = get_config_file_path();
    
    // Загружаем или создаём ключ шифрования
    let encryption_key = load_or_create_encryption_key();
    let data = load_or_create_data(&config_path, &encryption_key);

    let app = tauri::Builder::default()
        .manage(AppState {
            data: Mutex::new(data),
            config_path,
            encryption_key: Mutex::new(Some(encryption_key)),
        })
        .setup(|app| {
            let icon = app.default_window_icon().unwrap().clone();

            let connections =
                MenuItem::with_id(app, "connections", "Открыть подключения", true, None::<&str>)?;
            let settings =
                MenuItem::with_id(app, "settings", "Открыть настройки", true, None::<&str>)?;
            let hide =
                MenuItem::with_id(app, "hide", "Выгрузить окно в трей", true, None::<&str>)?;
            let quit =
                MenuItem::with_id(app, "quit", "Выйти из приложения", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&connections, &settings, &hide, &quit])?;

            let _tray = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Keenetic Policy Witch — управление политиками")
                .menu(&menu)
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "quit" => {
                            app.exit(0);
                        }
                        "connections" | "settings" => {
                            let tab_id = if event.id.as_ref() == "settings" {
                                "settings-tab"
                            } else {
                                "switch-tab"
                            };
                            show_or_create_main_window(app, tab_id);
                        }
                        "hide" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.destroy();
                            }
                        }
                        _ => {}
                    }
                })
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        show_or_create_main_window(app, "switch-tab");
                    }
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config_path,
            load_data,
            save_data,
            add_router,
            update_router,
            delete_router,
            add_device,
            update_device,
            delete_device,
            test_connection,
            fetch_policies,
            switch_policy,
            get_router_password,
            save_device_policy,
            get_saved_device_policies,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_, event| {
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
}
