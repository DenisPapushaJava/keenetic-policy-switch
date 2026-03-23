use serde::{Deserialize, Serialize};
use ssh2::Session;
use std::io::Read;
use std::net::TcpStream;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    Manager, State,
};
use std::{fs, path::PathBuf};

// === Структуры данных ===

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Router {
    pub id: String,
    pub name: String,
    pub ip: String,
    pub login: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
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
}

// === Хранилище состояния ===

struct AppState {
    data: Mutex<AppData>,
    config_path: PathBuf,
}

// === SSH функции ===

fn connect_ssh(router: &Router) -> Result<Session, String> {
    let tcp = TcpStream::connect(format!("{}:22", router.ip))
        .map_err(|e| format!("Не удалось подключиться к {}: {}", router.ip, e))?;
    
    let mut session = Session::new().map_err(|e| format!("Ошибка SSH сессии: {}", e))?;
    session.set_tcp_stream(tcp);
    session.handshake().map_err(|e| format!("Ошибка handshake: {}", e))?;
    
    session
        .userauth_password(&router.login, &router.password)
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
            // Парсим: policy, name = Policy0, description = amnezia:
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
    data.routers.push(router);
    let data_clone = data.clone();
    drop(data);

    save_data_inner(&state, data_clone)?;

    Ok(())
}

#[tauri::command]
fn update_router(router: Router, state: State<AppState>) -> Result<(), String> {
    let mut data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    if let Some(pos) = data.routers.iter().position(|r| r.id == router.id) {
        data.routers[pos] = router;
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

#[tauri::command]
fn test_connection(router_id: String, state: State<AppState>) -> Result<String, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    let router = data
        .routers
        .iter()
        .find(|r| r.id == router_id)
        .ok_or("Роутер не найден")?
        .clone();
    drop(data);

    let session = connect_ssh(&router)?;
    let output = execute_command(&session, "show ip policy")?;

    Ok(output)
}

#[tauri::command]
fn fetch_policies(router_id: String, state: State<AppState>) -> Result<Vec<Policy>, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    let router = data
        .routers
        .iter()
        .find(|r| r.id == router_id)
        .ok_or("Роутер не найден")?
        .clone();
    drop(data);

    let session = connect_ssh(&router)?;
    let output = execute_command(&session, "show ip policy")?;

    Ok(get_policies_from_output(&output))
}

#[tauri::command]
fn switch_policy(
    router_id: String,
    device_mac: String,
    policy_name: String,
    state: State<AppState>,
) -> Result<String, String> {
    let data = state.data.lock().map_err(|e| format!("Ошибка блокировки: {}", e))?;
    let router = data
        .routers
        .iter()
        .find(|r| r.id == router_id)
        .ok_or("Роутер не найден")?
        .clone();
    drop(data);

    let session = connect_ssh(&router)?;
    let command = format!("ip hotspot host {} policy {}", device_mac, policy_name);
    let output = execute_command(&session, &command)?;

    Ok(output)
}

// === Инициализация ===

fn get_config_file_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("keenetic-policy-witch")
        .join("config.json")
}

fn load_or_create_data(config_path: &PathBuf) -> AppData {
    if let Ok(json) = fs::read_to_string(config_path) {
        serde_json::from_str(&json).unwrap_or_default()
    } else {
        // Создаём директорию если нужно
        if let Some(parent) = config_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        AppData::default()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config_path = get_config_file_path();
    let data = load_or_create_data(&config_path);
    
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(AppState {
            data: Mutex::new(data),
            config_path,
        })
        .setup(|app| {
            // Создаём трей-иконку с контекстным меню
            let icon = app.default_window_icon().unwrap().clone();

            let quit = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "Показать", true, None::<&str>)?;
            
            let menu = Menu::with_items(app, &[&show, &quit])?;

            let _tray = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Keenetic Policy Witch")
                .menu(&menu)
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "quit" => {
                            app.exit(0);
                        }
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, .. } = event {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Показываем окно при запуске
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
