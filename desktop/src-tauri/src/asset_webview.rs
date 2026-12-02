use std::path::Path;
use std::sync::{Arc, mpsc};

use tauri::{
    AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::NewWindowResponse,
};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler, take_pwstr,
};
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, Result, w};

use crate::asset_stream::stream;
use crate::assets::{ASSET_ORIGIN, Asset, Roots, Status};

pub(crate) fn start(
    app: &AppHandle,
    data_dir: &Path,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    if app.try_state::<Arc<Roots>>().is_none() {
        app.manage(Roots::configured(app, data_dir)?);
    }
    build(app, crate::MAIN_WINDOW, data_dir)?;
    Ok(())
}

pub(crate) fn build(
    app: &impl Manager<tauri::Wry>,
    label: &str,
    data_dir: &Path,
) -> std::result::Result<WebviewWindow, Box<dyn std::error::Error>> {
    let mut config = crate::window_config(app, label)?.clone();
    let WebviewUrl::App(path) = &config.url else {
        return Err(format!("窗口 {label} 需要应用内入口").into());
    };
    let path = path.to_str().ok_or("窗口入口路径不是 UTF-8")?;
    let base = if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
    .unwrap_or(Url::parse("http://tauri.localhost/")?);
    let entry = if path == "index.html" {
        base
    } else {
        base.join(path)?
    };
    let origin = entry.origin();
    let cors = origin.ascii_serialization();
    config.url = WebviewUrl::CustomProtocol(Url::parse("about:blank")?);
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .data_directory(data_dir.join("webview2"))
        .on_navigation(move |url| url.as_str() == "about:blank" || url.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;

    let roots = Arc::clone(app.state::<Arc<Roots>>().inner());
    if let Err(error) = navigate(&window, entry, roots, cors) {
        if let Err(destroy_error) = window.destroy() {
            eprintln!("关闭初始化失败的窗口 {label} 时发生错误：{destroy_error}");
        }
        return Err(error);
    }
    Ok(window)
}

fn navigate(
    window: &WebviewWindow,
    entry: Url,
    roots: Arc<Roots>,
    cors: String,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let (send, receive) = mpsc::channel();
    window.with_webview(move |view| {
        let result = unsafe {
            view.controller().CoreWebView2().and_then(|webview| {
                install(&webview, view.environment(), roots, cors)?;
                webview.Navigate(&HSTRING::from(entry.as_str()))
            })
        };
        let _ = send.send(result);
    })?;
    // setup 在主线程直接执行回调，异步开窗在工作线程等待回调。
    receive.recv()??;
    Ok(())
}

fn install(
    webview: &ICoreWebView2,
    environment: ICoreWebView2Environment,
    roots: Arc<Roots>,
    cors: String,
) -> Result<()> {
    let filter = HSTRING::from(format!("{ASSET_ORIGIN}/*"));
    let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let outcome = respond(&args, &environment, &roots, &cors);
        if let Err(error) = &outcome {
            eprintln!("WebView2 素材协议响应失败：{error}");
        }
        outcome
    }));
    unsafe {
        if let Ok(webview) = webview.cast::<ICoreWebView2_22>() {
            webview.AddWebResourceRequestedFilterWithRequestSourceKinds(
                &filter,
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
        } else {
            webview
                .AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        }
        webview.add_WebResourceRequested(&handler, &mut 0)
    }
}

fn respond(
    args: &ICoreWebView2WebResourceRequestedEventArgs,
    environment: &ICoreWebView2Environment,
    roots: &Roots,
    cors: &str,
) -> Result<()> {
    let request = unsafe { args.Request()? };
    let mut uri = PWSTR::null();
    unsafe {
        request.Uri(&mut uri)?;
    }
    let uri = take_pwstr(uri);
    if !uri
        .strip_prefix(ASSET_ORIGIN)
        .is_some_and(|suffix| suffix.starts_with('/'))
    {
        return Ok(());
    }

    let mut method = PWSTR::null();
    unsafe {
        request.Method(&mut method)?;
    }
    let method = take_pwstr(method);
    let allowed_origin = origin_matches(&request, cors)?;
    let asset = if !allowed_origin {
        Err(Status::Forbidden)
    } else if matches!(method.as_str(), "GET" | "HEAD") {
        roots.open(&uri)
    } else {
        Err(Status::MethodNotAllowed)
    };
    let (status, reason, mime, size, stream) = match asset {
        Ok(Asset { file, size, mime }) => (
            200,
            "OK",
            mime,
            size,
            (method == "GET").then(|| stream(file, size)),
        ),
        Err(error) => {
            let (status, reason) = error.response();
            (status, reason, "text/plain; charset=utf-8", 0, None)
        }
    };
    let mut headers = format!(
        "Content-Type: {mime}\r\nContent-Length: {size}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; sandbox\r\n",
    );
    if allowed_origin {
        headers.push_str(&format!(
            "Access-Control-Allow-Origin: {cors}\r\nVary: Origin\r\n"
        ));
    }
    if status == 405 {
        headers.push_str("Allow: GET, HEAD\r\n");
    }
    let response = unsafe {
        environment.CreateWebResourceResponse(
            stream.as_ref(),
            status,
            &HSTRING::from(reason),
            &HSTRING::from(headers),
        )?
    };
    unsafe { args.SetResponse(&response) }
}

fn origin_matches(request: &ICoreWebView2WebResourceRequest, allowed: &str) -> Result<bool> {
    const ORIGIN: PCWSTR = w!("Origin");
    let headers = unsafe { request.Headers()? };
    let mut present = BOOL::default();
    unsafe {
        headers.Contains(ORIGIN, &mut present)?;
    }
    if !present.as_bool() {
        return Ok(true);
    }
    let mut actual = PWSTR::null();
    unsafe {
        headers.GetHeader(ORIGIN, &mut actual)?;
    }
    Ok(take_pwstr(actual) == allowed)
}
