plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.vrem.sensor"
    compileSdk = 35

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    kotlinOptions {
        jvmTarget = "21"
    }

    defaultConfig {
        applicationId = "org.vrem.sensor"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
}

dependencies {
    implementation("org.jetbrains.kotlin:kotlin-stdlib:2.0.21")
    implementation("org.java-websocket:Java-WebSocket:1.5.7")
    // Unit-test scope only. The golden-parity tests run on the JVM; JUnit is
    // a test harness, not a runtime dependency — the app itself stays on
    // Android stdlib + the WebSocket server, per the no-math-libraries rule.
    testImplementation("junit:junit:4.13.2")
}