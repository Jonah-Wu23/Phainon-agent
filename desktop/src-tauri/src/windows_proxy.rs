use std::process::Command;
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, RegGetValueW, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
};

const SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn registry_value(name: &str, flags: u32) -> Option<Vec<u8>> {
    let key = wide(SETTINGS);
    let name = wide(name);
    let mut size = 0u32;
    unsafe {
        if RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) != ERROR_SUCCESS {
            return None;
        }
        let mut bytes = vec![0u8; size as usize];
        if RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), bytes.as_mut_ptr().cast(), &mut size) != ERROR_SUCCESS {
            return None;
        }
        bytes.truncate(size as usize);
        Some(bytes)
    }
}

fn registry_string(name: &str) -> Option<String> {
    let bytes = registry_value(name, RRF_RT_REG_SZ)?;
    if bytes.len() % 2 != 0 { return None; }
    let units: Vec<u16> = bytes.chunks_exact(2).map(|v| u16::from_le_bytes([v[0], v[1]])).take_while(|v| *v != 0).collect();
    String::from_utf16(&units).ok()
}

fn proxy_urls(server: &str) -> (Option<String>, Option<String>) {
    fn url(value: &str) -> Option<String> {
        let value = value.trim();
        if value.is_empty() { None } else if value.contains("://") { Some(value.to_owned()) } else { Some(format!("http://{value}")) }
    }
    if !server.contains('=') {
        let value = url(server);
        return (value.clone(), value);
    }
    let mut http = None;
    let mut https = None;
    for item in server.split(';') {
        if let Some((scheme, value)) = item.split_once('=') {
            match scheme.trim().to_ascii_lowercase().as_str() {
                "http" => http = url(value),
                "https" => https = url(value),
                _ => {}
            }
        }
    }
    (http, https)
}

fn no_proxy(existing: &str, overrides: &str) -> String {
    let mut items: Vec<&str> = existing.split(',').map(str::trim).filter(|v| !v.is_empty()).collect();
    for item in ["localhost", "127.0.0.1", "::1"].into_iter().chain(overrides.split(';').map(str::trim).filter(|v| !v.is_empty() && !v.eq_ignore_ascii_case("<local>"))) {
        if !items.iter().any(|value| value.eq_ignore_ascii_case(item)) { items.push(item); }
    }
    items.join(",")
}

fn has_proxy<'a>(names: impl IntoIterator<Item = &'a str>) -> bool {
    names.into_iter().any(|name| name.eq_ignore_ascii_case("http_proxy") || name.eq_ignore_ascii_case("https_proxy"))
}

pub fn apply(command: &mut Command) {
    if registry_value("ProxyEnable", RRF_RT_REG_DWORD).as_deref() != Some(&1u32.to_le_bytes()) { return; }
    let Some(server) = registry_string("ProxyServer").filter(|v| !v.trim().is_empty()) else { return; };
    if !has_proxy(std::env::vars_os().filter_map(|(key, _)| key.into_string().ok()).collect::<Vec<_>>().iter().map(String::as_str)) {
        let (http, https) = proxy_urls(&server);
        if let Some(value) = http { command.env("HTTP_PROXY", value); }
        if let Some(value) = https { command.env("HTTPS_PROXY", value); }
    }
    let existing = std::env::var("NO_PROXY").unwrap_or_default();
    let overrides = registry_string("ProxyOverride").unwrap_or_default();
    command.env("NO_PROXY", no_proxy(&existing, &overrides));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_and_protocol_proxies() {
        assert_eq!(proxy_urls("127.0.0.1:8080"), (Some("http://127.0.0.1:8080".into()), Some("http://127.0.0.1:8080".into())));
        assert_eq!(proxy_urls("http=one:80;https=http://two:81;socks=ignored"), (Some("http://one:80".into()), Some("http://two:81".into())));
        assert_eq!(proxy_urls("https=two:81"), (None, Some("http://two:81".into())));
    }

    #[test]
    fn merges_bypass_rules() {
        assert_eq!(no_proxy("example.com,LOCALHOST", "<local>;*.internal;example.com"), "example.com,LOCALHOST,127.0.0.1,::1,*.internal");
    }

    #[test]
    fn parent_proxy_names_take_precedence_even_when_empty() {
        assert!(has_proxy(["https_proxy"]));
        assert!(has_proxy(["Http_Proxy"]));
        assert!(!has_proxy(["NO_PROXY", "ALL_PROXY"]));
    }
}
