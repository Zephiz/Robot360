package dev.robot360.field.x5

import android.app.ActivityManager
import android.app.Application
import android.os.Process
import androidx.core.content.FileProvider
import com.arashivision.sdk.media.InstaMediaSDK

class ReportProvider : FileProvider()

/** Starts the Insta360 SDK, but only in the process that shows clips. */
class ClipsApp : Application() {
    override fun onCreate() {
        super.onCreate()
        if (!isClipsProcess()) return
        Report.start(this)
        // A failure here is shown on screen instead of closing the app.
        runCatching { InstaMediaSDK.init(this) }
            .onSuccess { sdkReady = true }
            .onFailure { sdkError = it.toString(); Report.error("SDK start failed", it) }
    }

    private fun isClipsProcess() = getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty()
        .any { it.pid == Process.myPid() && it.processName.endsWith(":x5") }

    companion object {
        var sdkReady = false
        var sdkError: String? = null
    }
}
