plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "dev.robot360.field"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "dev.robot360.field"
        minSdk = flutter.minSdkVersion
        // From 37, Android asks for permission before an app may reach a local address such as the robot.
        // Add that request before raising this.
        targetSdk = 36
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    flavorDimensions += "clips"
    productFlavors {
        // Everything except X5 clips. Builds from the public repository alone.
        create("plain") { dimension = "clips" }
        // Adds src/x5 and the licensed Insta360 SDK. Needs the SDK login in local.properties.
        create("x5") {
            dimension = "clips"
            minSdk = 29
        }
    }

    buildTypes {
        release {
            // Test builds only. A store release needs its own private key.
            signingConfig = signingConfigs.getByName("debug")
            // The Insta360 SDK is called from native code by name. Shrinking could remove what it needs.
            isMinifyEnabled = false
            isShrinkResources = false
        }
    }
}

androidComponents {
    // The Insta360 SDK only comes for 64-bit ARM. Leftover parts for other processors would make
    // Android install the app where it cannot start.
    onVariants(selector().withFlavor("clips" to "x5")) { variant ->
        variant.packaging.jniLibs.excludes.addAll("lib/armeabi-v7a/**", "lib/x86/**", "lib/x86_64/**")
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    "x5Implementation"("androidx.appcompat:appcompat:1.7.1")
    "x5Implementation"("androidx.core:core-ktx:1.13.1")
    "x5Implementation"("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    "x5Implementation"("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // 2.3.2 is the version that opened and exported a clip on a real phone.
    "x5Implementation"("com.arashivision.sdk:sdk-camera:2.3.2")
    "x5Implementation"("com.arashivision.sdk:sdk-media:2.3.2")
    "testX5Implementation"("junit:junit:4.13.2")
}

flutter {
    source = "../.."
}
