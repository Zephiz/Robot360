package dev.robot360.field.x5

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Plain-text log of every measurement. Survives a crash because each line is written straight to disk. */
object Report {
    private const val TAG = "Robot360X5"
    private lateinit var file: File

    fun start(context: Context) {
        file = File(context.filesDir, "report.txt")
        if (file.length() > 500_000) file.delete()
        val memory = ActivityManager.MemoryInfo().also {
            (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it)
        }
        val chip = if (Build.VERSION.SDK_INT >= 31) "${Build.SOC_MANUFACTURER} ${Build.SOC_MODEL}" else Build.HARDWARE
        line("---- App started ----")
        line("Device: ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}, chip $chip, memory ${memory.totalMem / 1_000_000} MB")
        if (Build.VERSION.SDK_INT >= 30) logLastExit(context)
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            error("App crashed", error)
            previous?.uncaughtException(thread, error)
        }
    }

    /** Crashes inside the SDK's native code can't be caught here, but Android records them for the next start. */
    @RequiresApi(30)
    private fun logLastExit(context: Context) {
        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val exit = manager.getHistoricalProcessExitReasons(null, 0, 1).firstOrNull() ?: return
        val crash = exit.reason in listOf(
            ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE,
            ApplicationExitInfo.REASON_ANR, ApplicationExitInfo.REASON_LOW_MEMORY,
        )
        line("Previous run ended ${if (crash) "BADLY" else "normally"}: reason ${exit.reason}, ${exit.description}")
    }

    @Synchronized
    fun line(text: String) {
        Log.i(TAG, text)
        val time = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date())
        runCatching { file.appendText("$time  $text\n") }
    }

    fun error(text: String, error: Throwable) = line("ERROR $text: ${Log.getStackTraceString(error)}")

    /** Report plus this app's recent system log, which holds the SDK's own messages. */
    fun export(context: Context): File {
        val target = File(context.cacheDir, "reports/robot360-x5-report.txt").apply { parentFile?.mkdirs() }
        val log = runCatching {
            Runtime.getRuntime().exec(arrayOf("logcat", "-d", "-t", "3000")).inputStream.bufferedReader().use { it.readText() }
        }.getOrDefault("not available")
        target.writeText(file.readText() + "\n==== System log ====\n" + log)
        return target
    }
}
