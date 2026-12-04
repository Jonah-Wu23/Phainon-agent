import java.util.Properties

plugins {
    id("com.android.application")
}

// 签名配置文件放在仓库之外，避免密钥进入 Git。
val signingFile = file(
    System.getenv("PHAINON_ANDROID_SIGNING")
        ?: (System.getenv("LOCALAPPDATA") + "\\PhainonAgent\\android-signing\\keystore.properties")
)

android {
    namespace = "app.phainon.remote"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.phainon.remote"
        minSdk = 26
        targetSdk = 35
        versionCode = 102
        versionName = "0.1.2"
    }

    signingConfigs {
        create("release") {
            if (!signingFile.isFile) {
                throw GradleException("缺少签名配置 " + signingFile.absolutePath + "，请先生成本机签名密钥。")
            }
            val signing = Properties()
            signingFile.inputStream().use { signing.load(it) }
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity:1.10.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
