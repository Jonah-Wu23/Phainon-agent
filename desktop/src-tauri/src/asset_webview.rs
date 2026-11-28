use std::path::Path;
use std::sync::{Arc, mpsc};

use tauri::{App, Manager, Url, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::*, WebResourceRequestedEventHandler, take_pwstr,
};
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, Result, w};

use crate::asset_stream::stream;
use crate::assets::{ASSET_ORIGIN, Asset, Roots, Status};

pub(crate) fn start(app: &mut App, data_dir: &Path) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let roots = Roots::configured(app)?;
    app.manage(Arc::clone(&roots));
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or("缺少桌面主窗定义")?
        .clone();
    let entry = if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
    .unwrap_or(Url::parse("http://tauri.localhost/")?);
    let origin = entry.origin();
    let cors = origin.ascii_serialization();
    config.url = WebviewUrl::CustomProtocol(Url::parse("about:blank")?);
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .data_directory(data_dir.join("webview2"))
        .on_navigation(move |url| url.as_str() == "about:blank" || url.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;

    let (send, receive) = mpsc::channel();
    window.with_webview(move |view| {
        // Tauri 在 setup 的主线程上立即执行 with_webview 回调。
        let result = unsafe {
            view.controller().CoreWebView2().and_then(|webview| {
                install(&webview, view.environment(), roots, cors)?;
                webview.Navigate(&HSTRING::from(entry.as_str()))
            })
        };
        let _ = send.send(result);
    })?;
    receive.try_recv()??;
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
