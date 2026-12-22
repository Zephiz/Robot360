package dev.robot360.field.x5

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.os.Environment
import android.provider.MediaStore
import java.io.File

/** What Android itself reads back from the exported file, so "finished" means the video really decodes. */
data class ExportCheck(val width: Int, val height: Int, val durationMs: Long, val frame: Bitmap?) {
    companion object {
        fun of(file: File): ExportCheck {
            val reader = MediaMetadataRetriever()
            try {
                reader.setDataSource(file.path)
                fun number(key: Int) = reader.extractMetadata(key)?.toLongOrNull() ?: 0L
                val duration = number(MediaMetadataRetriever.METADATA_KEY_DURATION)
                return ExportCheck(
                    number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt(),
                    number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt(),
                    duration,
                    reader.getScaledFrameAtTime(duration * 500, MediaMetadataRetriever.OPTION_CLOSEST, 1920, 960),
                )
            } finally {
                reader.release()
            }
        }

        fun saveToMovies(context: Context, file: File) {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
                put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/Robot360")
            }
            val uri = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: error("Android refused to save the video in Movies.")
            val output = context.contentResolver.openOutputStream(uri) ?: error("Android could not write the video.")
            output.use { target -> file.inputStream().use { it.copyTo(target, 1 shl 20) } }
        }
    }
}
