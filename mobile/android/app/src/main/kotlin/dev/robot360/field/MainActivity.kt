package dev.robot360.field

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/** The few things the app needs from Android itself. */
class MainActivity : FlutterActivity() {
    private lateinit var wifi: RobotWifi
    private var picking: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "robot360/device")
        wifi = RobotWifi(this) { channel.invokeMethod("wifiLost", null) }
        channel.setMethodCallHandler(::handle)
    }

    private fun handle(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "useWifi" -> wifi.use(result::success)
            "releaseWifi" -> {
                wifi.release()
                result.success(null)
            }
            "pickCertificate" -> pickCertificate(result)
            "canOpenClips" -> result.success(hasClips())
            "openClips" -> {
                val names = call.argument<List<String>>("names").orEmpty()
                startActivity(Intent().setComponent(clips).putExtra("names", names.toTypedArray()))
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    // Only the x5 flavor contains this screen.
    private val clips get() = ComponentName(this, "dev.robot360.field.x5.ClipsActivity")

    private fun hasClips() = try {
        packageManager.getActivityInfo(clips, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    private fun pickCertificate(result: MethodChannel.Result) {
        picking?.success(null)
        picking = result
        val open = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(open, PICK_CERTIFICATE)
        } catch (_: ActivityNotFoundException) {
            picking = null
            result.error("no_picker", "This device has no file picker.", null)
        }
    }

    @Deprecated("Flutter's activity has no newer way to get a result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_CERTIFICATE) return
        val result = picking ?: return
        picking = null
        val uri = data?.data ?: return result.success(null)
        // A certificate is a few kilobytes. Anything larger is the wrong file.
        val bytes = runCatching {
            contentResolver.openInputStream(uri)?.use { input ->
                val buffer = ByteArray(MAX_CERTIFICATE + 1)
                var used = 0
                while (used < buffer.size) {
                    val read = input.read(buffer, used, buffer.size - used)
                    if (read < 0) break
                    used += read
                }
                buffer.copyOf(used)
            }
        }.getOrNull()
        if (bytes == null || bytes.size > MAX_CERTIFICATE) {
            result.error("not_certificate", "That file is not a certificate.", null)
        } else {
            result.success(bytes)
        }
    }

    override fun onDestroy() {
        wifi.release()
        super.onDestroy()
    }

    private companion object {
        const val PICK_CERTIFICATE = 360
        const val MAX_CERTIFICATE = 64 * 1024
    }
}
