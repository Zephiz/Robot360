package dev.robot360.field.x5

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.arashivision.sdk.common.file.InstaFileManager
import com.arashivision.sdk.media.api.work.WorkManager
import com.arashivision.sdk.media.api.work.WorkWrapper
import java.io.File
import java.io.InputStream

/**
 * Puts clips where the SDK looks for local recordings, then asks the SDK for them.
 * Only this app's own copies are ever replaced. The file you pick is opened read-only.
 */
class Clips(private val context: Context) {
    private val workDir = File(InstaFileManager.workDir().toString())

    /** The names of the files picked last, as they are on the card. */
    var opened = emptyList<String>()
        private set

    fun openPicked(uris: List<Uri>): WorkWrapper {
        val files = uris.map { it to describe(it) }
        opened = files.map { it.second.name }
        val needed = files.sumOf { it.second.size }
        clear()
        val free = context.filesDir.usableSpace
        check(free > needed + 500_000_000) {
            "Not enough space: the copy needs ${needed / 1_000_000} MB and ${free / 1_000_000} MB is free."
        }
        val previewOnly = files.all { it.second.name.startsWith("LRV_", ignoreCase = true) }
        files.forEach { (uri, info) ->
            val name = if (previewOnly) asMainRecording(info.name) else info.name
            val input = context.contentResolver.openInputStream(uri) ?: error("Android could not open ${info.name}")
            input.use { save(it, name) }
        }
        return find()
    }

    private fun find(): WorkWrapper = WorkManager.getAllLocalWorks().firstOrNull { it.isVideo() }
        ?: error("The SDK did not recognise a video in: ${workDir.list()?.joinToString().orEmpty()}")

    private fun save(input: InputStream, name: String) {
        workDir.mkdirs()
        File(workDir, File(name).name).outputStream().use { input.copyTo(it, 1 shl 20) }
    }

    fun clear() {
        workDir.listFiles()?.forEach { it.deleteRecursively() }
    }

    private data class Info(val name: String, val size: Long)

    private fun describe(uri: Uri): Info {
        context.contentResolver.query(uri, null, null, null, null)?.use { row ->
            if (row.moveToFirst()) {
                val name = row.getString(row.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME))
                val size = row.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 }?.let(row::getLong) ?: 0L
                return Info(name, size)
            }
        }
        error("Android could not read the picked file's name.")
    }

    companion object {
        /**
         * The SDK treats LRV_ files as companions of a full recording and won't open one alone.
         * A preview holds the same two-lens picture and lens data, so on its own it is offered as the recording.
         */
        fun asMainRecording(name: String): String {
            val parts = name.substringBeforeLast('.').split('_').toMutableList()
            if (parts.size != 5 || !parts[0].equals("LRV", ignoreCase = true)) return name
            parts[0] = "VID"
            parts[3] = "0" + parts[3].last().let { if (it == '1') '0' else it }
            return parts.joinToString("_") + ".insv"
        }
    }
}
