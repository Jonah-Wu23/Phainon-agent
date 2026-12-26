# 安卓远程端（白厄信笺）

手机端的原生外壳：全屏 WebView 加载电脑上运行的画架信笺页面。配对、鉴权、会话、审批与 Diff 都由电脑端 Sidecar 负责，手机上不保存模型凭据，也不留会话库。

使用 Android 0.2.0 连接 Windows 0.2.3 即可打开流萤的信笺。先在电脑左上角的角色收藏册选择流萤并进入会话，再在手机的「信笺菜单」切换「秘密基地 · 暮霞」或「秘密基地 · 流光」。两端分别记住每位角色的主题偏好。已安装 0.2.0 的手机无需重装。

## 为什么是外壳

手机页面由电脑托管在根路径（构建产物是 `desktop/dist/mobile`），前端发起请求时要求与页面同源，所以手机必须从电脑取页面，离线打包一份页面反而连不上电脑。外壳只做三件事：记住电脑地址、扫电脑「设置 → 远程」里的二维码、把配对码交给页面。

## 构建

需要 JDK 17 与 Android SDK（compileSdk 35、build-tools 35.0.0）。在 `android` 目录执行：

```powershell
.\gradlew.bat assembleRelease
```

产物在 `android/app/build/outputs/apk/release/app-release.apk`。`local.properties` 里的 `sdk.dir` 指向本机 Android SDK，不进 Git。

## 签名

release 包从 `%LOCALAPPDATA%\PhainonAgent\android-signing\keystore.properties` 读取 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`，也可以用环境变量 `PHAINON_ANDROID_SIGNING` 指向另一份同名配置。缺这份文件时构建直接报错，不会产出未签名的包。

密钥不进仓库。换机或重装前先备份整个 `android-signing` 目录，否则新版本无法覆盖安装旧版本。首次生成：

```powershell
& keytool -genkeypair -keystore "$env:LOCALAPPDATA\PhainonAgent\android-signing\phainon-release.jks" -alias phainon -keyalg RSA -keysize 4096 -validity 10000
```
