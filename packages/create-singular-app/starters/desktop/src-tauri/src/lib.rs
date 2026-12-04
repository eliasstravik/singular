// The native side is small on purpose: the sign-in's way back (a one-time listener on this computer, RFC 8252), and a
// log line. Everything else is the business's Singular, through the client package in the window.
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;

struct Waiting(Mutex<Option<TcpListener>>);

fn credentials(key: &str) -> Result<keyring::Entry, String> {
    if key != "singular:{{name}}:tokens" && key != "singular:{{name}}:key" {
        return Err("Unknown sign-in entry".into());
    }
    keyring::Entry::new("{{appId}}.singular", key).map_err(|e| e.to_string())
}

#[tauri::command]
fn credential_get(key: String) -> Result<Option<String>, String> {
    match credentials(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn credential_set(key: String, value: String) -> Result<(), String> {
    credentials(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn credential_remove(key: String) -> Result<(), String> {
    match credentials(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// Listen on 127.0.0.1 on a port the system picks, for the one request the sign-in comes back with.
#[tauri::command]
fn sign_in_listen(state: tauri::State<Waiting>) -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    *state.0.lock().unwrap() = Some(l);
    Ok(port)
}

/// Wait for the browser to come back; answer it with a short page and hand the address to the window.
#[tauri::command]
async fn sign_in_wait(state: tauri::State<'_, Waiting>) -> Result<String, String> {
    let l = state.0.lock().unwrap().take().ok_or("Not listening")?;
    tauri::async_runtime::spawn_blocking(move || {
        let port = l.local_addr().map(|a| a.port()).unwrap_or(0);
        let (mut s, _) = l.accept().map_err(|e| e.to_string())?;
        let mut buf = [0u8; 8192];
        let n = s.read(&mut buf).map_err(|e| e.to_string())?;
        let req = String::from_utf8_lossy(&buf[..n]).to_string();
        let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/").to_string();
        let body = "<!doctype html><meta charset=utf-8><title>Signed in</title><p>Signed in. Close this tab and go back to the app.</p>";
        let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
        Ok(format!("http://127.0.0.1:{}{}", port, path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn log_line(line: String) {
    println!("{}", line);
}

/// Start signing in at once (for a test under a virtual screen): SINGULAR_SIGN_IN=1.
#[tauri::command]
fn auto_sign_in() -> bool {
    std::env::var("SINGULAR_SIGN_IN").map(|v| v == "1").unwrap_or(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .manage(Waiting(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![sign_in_listen, sign_in_wait, log_line, auto_sign_in, credential_get, credential_set, credential_remove])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
