package app.phainon.remote;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;

import com.journeyapps.barcodescanner.ScanContract;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;

import java.util.ArrayList;
import java.util.List;

/** 手机远程端：把电脑上运行的画架信笺装进 WebView，配对码与鉴权仍由电脑下发。 */
public final class MainActivity extends ComponentActivity {
    private static final int REQUEST_CAMERA = 21;
    private static final int RECENT_LIMIT = 4;
    private static final String PREFS = "phainon-remote";
    private static final String KEY_ADDRESS = "address";
    private static final String KEY_RECENT = "recent";

    private final ActivityResultLauncher<ScanOptions> scanner =
        registerForActivityResult(new ScanContract(), this::onScanned);

    private SharedPreferences prefs;
    private ScrollView startScreen;
    private FrameLayout webHost;
    private View errorBar;
    private TextView errorText;
    private EditText addressInput;
    private TextView statusText;
    private TextView recentTitle;
    private LinearLayout recentList;
    private WebView webView;
    private boolean webVisible;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        startScreen = findViewById(R.id.startScreen);
        webHost = findViewById(R.id.webHost);
        errorBar = findViewById(R.id.errorBar);
        errorText = findViewById(R.id.errorText);
        addressInput = findViewById(R.id.addressInput);
        statusText = findViewById(R.id.statusText);
        recentTitle = findViewById(R.id.recentTitle);
        recentList = findViewById(R.id.recentList);

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webHost.addView(webView, 0);
        configureWebView();

        findViewById(R.id.connectButton).setOnClickListener(view -> connectFromInput());
        findViewById(R.id.scanButton).setOnClickListener(view -> scan());
        findViewById(R.id.errorAction).setOnClickListener(view -> showStartScreen(null));
        addressInput.setOnEditorActionListener((view, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            connectFromInput();
            return true;
        });
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (!webVisible) {
                    finish();
                    return;
                }
                if (webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                showStartScreen(null);
            }
        });

        String saved = prefs.getString(KEY_ADDRESS, null);
        if (saved == null) showStartScreen(null);
        else open(saved);
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(false);
        settings.setLoadWithOverviewMode(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        // 白厄的回信语音要在收到消息后直接播报，不能被自动播放策略拦下。
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptCookie(true);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (RuntimeException ignored) {
                    // 没有能处理该协议的应用时保持当前页面不动。
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                showLoadError(error.getDescription(), request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int code, String description, String failingUrl) {
                showLoadError(description, Uri.parse(failingUrl));
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                errorBar.setVisibility(View.GONE);
                String origin = originOf(Uri.parse(url));
                if (origin != null) remember(origin);
            }
        });
    }

    private void connectFromInput() {
        String address = normalize(addressInput.getText().toString());
        if (address == null) {
            setStatus(getString(R.string.address_invalid));
            return;
        }
        hideKeyboard();
        open(address);
    }

    private void open(String address) {
        setStatus(null);
        startScreen.setVisibility(View.GONE);
        webHost.setVisibility(View.VISIBLE);
        webVisible = true;
        webView.loadUrl(address);
    }

    private void showStartScreen(String message) {
        webVisible = false;
        webHost.setVisibility(View.GONE);
        errorBar.setVisibility(View.GONE);
        startScreen.setVisibility(View.VISIBLE);
        webView.loadUrl("about:blank");
        String saved = prefs.getString(KEY_ADDRESS, null);
        if (saved != null && addressInput.getText().length() == 0) addressInput.setText(saved);
        setStatus(message);
        renderRecent();
    }

    private void showLoadError(CharSequence description, Uri failed) {
        errorText.setText(getString(R.string.error_load,
            description == null ? "" : description.toString(), failed == null ? "" : failed.toString()));
        errorBar.setVisibility(View.VISIBLE);
    }

    private void setStatus(String message) {
        if (message == null) {
            statusText.setVisibility(View.GONE);
            statusText.setText("");
            return;
        }
        statusText.setText(message);
        statusText.setVisibility(View.VISIBLE);
    }

    private void scan() {
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQUEST_CAMERA);
            return;
        }
        launchScanner();
    }

    private void launchScanner() {
        scanWith(new ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt(getString(R.string.scan_prompt))
            .setBeepEnabled(false)
            .setOrientationLocked(false));
    }

    private void scanWith(ScanOptions options) {
        scanner.launch(options);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != REQUEST_CAMERA) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) launchScanner();
        else setStatus(getString(R.string.camera_denied));
    }

    private void onScanned(ScanIntentResult scanned) {
        String content = scanned.getContents();
        if (content == null) {
            setStatus(getString(R.string.scan_cancelled));
            return;
        }
        String address = normalize(content);
        if (address == null) {
            setStatus(getString(R.string.address_invalid));
            return;
        }
        addressInput.setText(address);
        open(address);
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        webHost.removeView(webView);
        webView.destroy();
        super.onDestroy();
    }

    private void renderRecent() {
        recentList.removeAllViews();
        List<String> recent = readRecent();
        recentTitle.setVisibility(recent.isEmpty() ? View.GONE : View.VISIBLE);
        for (String address : recent) {
            Button button = new Button(this);
            button.setText(address);
            button.setAllCaps(false);
            button.setTextSize(14);
            button.setTextColor(getColor(R.color.ink));
            button.setBackgroundColor(getColor(R.color.paper_deep));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            params.topMargin = dp(8);
            button.setLayoutParams(params);
            button.setOnClickListener(view -> open(address));
            recentList.addView(button);
        }
    }

    private List<String> readRecent() {
        List<String> recent = new ArrayList<>();
        for (String line : prefs.getString(KEY_RECENT, "").split("\n")) {
            String address = line.trim();
            if (!address.isEmpty()) recent.add(address);
        }
        return recent;
    }

    private void remember(String origin) {
        List<String> recent = readRecent();
        recent.remove(origin);
        recent.add(0, origin);
        while (recent.size() > RECENT_LIMIT) recent.remove(recent.size() - 1);
        prefs.edit()
            .putString(KEY_ADDRESS, origin)
            .putString(KEY_RECENT, TextUtils.join("\n", recent))
            .commit();
    }

    private static String normalize(String raw) {
        String text = raw == null ? "" : raw.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "http://" + text;
        Uri uri = Uri.parse(text);
        if (uri.getHost() == null) return null;
        return text;
    }

    /** 只记地址本身，不带配对码，下次打开让电脑重新下发鉴权。 */
    private static String originOf(Uri uri) {
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null) return null;
        if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
        int port = uri.getPort();
        return port > 0 ? scheme + "://" + host + ":" + port : scheme + "://" + host;
    }

    private void hideKeyboard() {
        View focused = getCurrentFocus();
        if (focused == null) return;
        InputMethodManager keyboard = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        keyboard.hideSoftInputFromWindow(focused.getWindowToken(), 0);
        addressInput.clearFocus();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
