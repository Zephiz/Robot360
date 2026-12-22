package dev.robot360.field.x5

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Spinner
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import dev.robot360.field.R
import com.arashivision.sdk.common.exception.InstaException
import com.arashivision.sdk.media.api.common.ExportMode
import com.arashivision.sdk.media.api.common.StabType
import com.arashivision.sdk.media.api.export.ExporterManager
import com.arashivision.sdk.media.api.export.IExportCallback
import com.arashivision.sdk.media.api.listener.PlayerViewListener
import com.arashivision.sdk.media.api.listener.VideoStatusListener
import com.arashivision.sdk.media.api.params.VideoExportParams
import com.arashivision.sdk.media.api.params.VideoPlayerParams
import com.arashivision.sdk.media.api.work.WorkWrapper
import com.arashivision.sdk.media.player.video.InstaVideoPlayerView
import java.io.File
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ClipsActivity : AppCompatActivity() {
    private val clips by lazy { Clips(this) }
    private var player: InstaVideoPlayerView? = null
    private var work: WorkWrapper? = null
    private var exportId: Int? = null
    private var exporting = false
    private val results = linkedMapOf<String, String>()

    private val holder get() = findViewById<FrameLayout>(R.id.player)
    private val status get() = findViewById<TextView>(R.id.status)
    private val exportButton get() = findViewById<Button>(R.id.export)
    private val sizes get() = findViewById<Spinner>(R.id.size)
    private val seamFix get() = findViewById<CheckBox>(R.id.seam)
    private val steady get() = findViewById<CheckBox>(R.id.steady)
    private val usePreview get() = findViewById<CheckBox>(R.id.use_preview)

    private val picker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) open { clips.openPicked(uris) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.clips)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        findViewById<Button>(R.id.pick).setOnClickListener { picker.launch(arrayOf("*/*")) }
        findViewById<Button>(R.id.share).setOnClickListener { shareReport() }
        findViewById<ImageView>(R.id.frame).setOnClickListener { work?.let(::play) }
        exportButton.setOnClickListener { if (exporting) stopExport() else startExport() }
        listOf(seamFix, steady, usePreview).forEach { box -> box.setOnClickListener { work?.let(::play) } }
        intent.getStringArrayExtra("names")?.takeIf { it.isNotEmpty() }?.let { show("Pick ${it.joinToString()} from the X5 card.") }
        if (!ClipsApp.sdkReady) {
            show("The Insta360 SDK did not start: ${ClipsApp.sdkError}. Tap Share report.")
            findViewById<Button>(R.id.pick).isEnabled = false
        }
    }

    // ---- Open and play ----

    private fun open(load: () -> WorkWrapper) {
        if (exporting) return show("Stop the export first.")
        closePlayer()
        work = null
        results.clear()
        refresh()
        show("Copying the clip into the app… A long clip can take minutes.")
        lifecycleScope.launch {
            val start = SystemClock.elapsedRealtime()
            runCatching { withContext(Dispatchers.IO) { load() } }
                .onSuccess { clip ->
                    record("Copy into the app", seconds(start) + " (not part of opening)")
                    record("Clip", "${clip.getWidth()}×${clip.getHeight()}, ${clip.getDurationInMs() / 1000.0} s, ${clip.getFileSize() / 1_000_000} MB")
                    work = clip
                    usePreview.isVisible = clip.lrvUrls.isNotEmpty()
                    fillSizes(clip)
                    refresh()
                    play(clip)
                }
                .onFailure { fail("Could not open the clip", it) }
        }
    }

    /** The run names the clip it recorded. Another clip still opens, but it should not be mistaken for the run's. */
    private fun otherClip(): String {
        val wanted = intent.getStringArrayExtra("names").orEmpty()
        if (wanted.isEmpty() || clips.opened.any { name -> wanted.any { it.equals(name, ignoreCase = true) } }) return ""
        return " This is not the clip from the run, which is ${wanted.joinToString()}."
    }

    private fun play(clip: WorkWrapper) {
        if (exporting) return show("Stop the export first.")
        closePlayer()
        findViewById<ImageView>(R.id.frame).isVisible = false
        results.remove("Playback")
        val start = SystemClock.elapsedRealtime()
        show("Opening in 360…")
        lifecycleScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                runCatching {
                    if (!clip.isExtraDataLoaded()) clip.loadExtraData()
                    clip.isExtraDataLoaded()
                }
            }
            loaded.exceptionOrNull()?.let { return@launch fail("Could not read the clip's lens data", it) }
            if (loaded.getOrNull() != true) return@launch fail("The SDK could not read the clip's lens data", null)
            record("Read lens data", seconds(start))
            Report.line("Camera ${clip.getCameraType()}, panorama ${clip.isPanoramaFile()}, fps ${clip.getFps()}")
            val view = InstaVideoPlayerView(this@ClipsActivity).also { it.setLifecycle(lifecycle) }
            player = view
            holder.addView(view, FrameLayout.LayoutParams(-1, -1))
            val params = VideoPlayerParams(clip).apply {
                isAutoPlayAfterPrepared = true
                isLooping = true
                isGestureEnabled = true
                isDynamicStitch = seamFix.isChecked
                stabType = if (steady.isChecked) StabType.AUTO else StabType.STAB_OFF
                isLrvEnable = usePreview.isVisible && usePreview.isChecked
                screenRatio = intArrayOf(holder.width.coerceAtLeast(1), holder.height.coerceAtLeast(1))
            }
            runCatching {
                view.prepare(params)
                view.setListener(playerListener(view, start))
                view.setVideoStatusListener(videoListener(view))
                view.play()
            }.onFailure { fail("The player did not start", it) }
        }
    }

    private fun playerListener(owner: InstaVideoPlayerView, start: Long) = object : PlayerViewListener {
        override fun onLoadingStatusChanged(isLoading: Boolean) = Report.line("Player loading: $isLoading")
        override fun onLoadingFinish() = Report.line("Player ready after ${seconds(start)}")
        override fun onReleaseCameraPipeline() = Unit
        override fun onFirstFrameRendered() = runOnUiThread {
            if (player !== owner) return@runOnUiThread
            record("Tap to first 360 picture", "${seconds(start)}, seam fix ${seamFixState(owner)}, steady ${onOff(steady)}" +
                if (usePreview.isVisible) ", small preview ${onOff(usePreview)}" else "")
            show("Drag to look around, pinch to zoom." + otherClip())
        }

        override fun onFail(exception: InstaException) = runOnUiThread { if (player === owner) fail("The player failed", exception) }
    }

    /** The SDK switches the seam fix off by itself on devices it considers too slow. */
    private fun seamFixState(view: InstaVideoPlayerView) = when {
        !seamFix.isChecked -> "off"
        view.isDynamicStitchEnabled() -> "on"
        else -> "not supported on this device"
    }

    private fun videoListener(owner: InstaVideoPlayerView) = object : VideoStatusListener {
        override fun onProgressChanged(position: Long, length: Long) = Unit
        override fun onPlayStateChanged(isPlaying: Boolean) = Report.line("Playing: $isPlaying")
        override fun onSeekComplete() = Unit
        override fun onComplete() = Unit

        // The SDK compares how fast it decodes with how fast the clip plays. Its guide calls 0.65 and above smooth.
        override fun onPlayingFluencyResult(fluentFactor: Double, srcTime: Double, detectTime: Double) = runOnUiThread {
            if (player !== owner) return@runOnUiThread
            // Short clips loop before the SDK can measure most rounds. Keep the last real result.
            if (fluentFactor < 0 && "Playback" in results) return@runOnUiThread
            val verdict = when {
                fluentFactor < 0 -> "could not be measured"
                fluentFactor >= 0.65 -> "smooth"
                else -> "stutters"
            }
            record("Playback", String.format(Locale.US, "%s (SDK score %.2f)", verdict, fluentFactor))
        }
    }

    private fun closePlayer() {
        val view = player ?: return
        player = null
        view.destroy()
        holder.removeView(view)
    }

    // ---- Stitch and export ----

    private data class Size(val width: Int) {
        val bitrate get() = when { width <= 1920 -> 16_000_000; width <= 3840 -> 60_000_000; else -> 100_000_000 }
        override fun toString() = "$width×${width / 2}"
    }

    private fun fillSizes(clip: WorkWrapper) {
        val options = listOf(1440, 1920, 2880, 3840, 5760, 7680).filter { it <= clip.getWidth() }.ifEmpty { listOf(1440) }.map(::Size)
        sizes.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, options)
        sizes.setSelection(options.indexOfLast { it.width <= 3840 }.coerceAtLeast(0))
    }

    private fun startExport() {
        val clip = work ?: return
        if (!clip.isExtraDataLoaded()) return show("Wait for the clip to open first.")
        val size = sizes.selectedItem as Size
        val target = File(cacheDir, "export/x5-${size.width}-${System.currentTimeMillis()}.mp4").apply {
            parentFile?.deleteRecursively()
            parentFile?.mkdirs()
        }
        val params = VideoExportParams(clip).apply {
            exportMode = ExportMode.PANORAMA
            screenRatio = intArrayOf(2, 1)
            width = size.width
            height = size.width / 2
            bitrate = size.bitrate
            isDynamicStitch = seamFix.isChecked
            stabType = if (steady.isChecked) StabType.AUTO else StabType.STAB_OFF
            targetPath = target.path
        }
        // Insta360's demo stops playback first, because playing and exporting together can crash the decoder.
        closePlayer()
        exporting = true
        exportId = null
        refresh()
        show("Stitching on the phone… keep the app open.")
        val start = SystemClock.elapsedRealtime()
        val heatBefore = heat()
        Report.line("Export started: $size, ${size.bitrate} bit/s, seam fix ${onOff(seamFix)}, steady ${onOff(steady)}, heat $heatBefore")
        runCatching {
            ExporterManager.exportVideo(params, object : IExportCallback {
                override fun onStart(id: Int) = runOnUiThread { if (exporting) exportId = id else ExporterManager.stopExport(id) }
                override fun onProgress(progress: Float) = runOnUiThread {
                    if (exporting) show("Stitching on the phone… ${(progress * 100).toInt()}% after ${seconds(start)}")
                }

                override fun onSuccess() = runOnUiThread { finishExport(clip, size, target, start, heatBefore) }
                override fun onCancel() = runOnUiThread { endExport("Export stopped.") }
                override fun onFail(throwable: Throwable) = runOnUiThread { endExport(null); fail("The export failed", throwable) }
            })
        }.onFailure { endExport(null); fail("The export did not start", it) }
    }

    private fun stopExport() {
        exportId?.let { ExporterManager.stopExport(it) }
        endExport("Export stopped.")
    }

    private fun endExport(message: String?) {
        if (!exporting) return
        exporting = false
        exportId = null
        refresh()
        message?.let(::show)
    }

    private fun finishExport(clip: WorkWrapper, size: Size, target: File, start: Long, heatBefore: Int) {
        val took = SystemClock.elapsedRealtime() - start
        endExport("Checking the exported video…")
        lifecycleScope.launch {
            runCatching {
                withContext(Dispatchers.IO) { ExportCheck.of(target).also { if (it.frame != null) ExportCheck.saveToMovies(this@ClipsActivity, target) } }
            }.onSuccess { check ->
                val clipMs = clip.getDurationInMs().coerceAtLeast(1)
                record("Export $size", String.format(
                    Locale.US, "%.1f s for a %.1f s clip (%.1f× clip length), %d MB, heat %d to %d",
                    took / 1000.0, clipMs / 1000.0, took.toDouble() / clipMs, target.length() / 1_000_000, heatBefore, heat(),
                ))
                Report.line("Export read back as ${check.width}×${check.height}, ${check.durationMs} ms, frame ${check.frame != null}")
                if (check.frame == null) return@onSuccess fail("The exported video could not be read back", null)
                findViewById<ImageView>(R.id.frame).apply { setImageBitmap(check.frame); isVisible = true }
                val sameSize = check.width == size.width && check.height == size.width / 2
                show("Saved in Movies/Robot360. This is its middle frame. Tap it to look around again." +
                    if (sameSize) "" else " It came out as ${check.width}×${check.height}, not $size.")
            }.onFailure { fail("The exported video could not be checked", it) }
        }
    }

    /** Android's own scale: 0 is cool, 3 and above means it is slowing the phone down. */
    private fun heat() = (getSystemService(POWER_SERVICE) as PowerManager).currentThermalStatus

    // ---- Results ----

    private fun record(name: String, value: String) {
        results[name] = value
        Report.line("RESULT $name: $value")
        findViewById<TextView>(R.id.results).text = results.entries.joinToString("\n") { "${it.key}: ${it.value}" }
    }

    private fun refresh() {
        exportButton.isEnabled = work != null
        exportButton.text = if (exporting) "Stop export" else "Stitch and export"
        listOf(sizes, seamFix, steady, usePreview).forEach { it.isEnabled = work != null && !exporting }
        if (results.isEmpty()) findViewById<TextView>(R.id.results).text = ""
    }

    private fun show(text: String) { status.text = text }

    private fun fail(what: String, error: Throwable?) {
        if (error != null) Report.error(what, error) else Report.line("ERROR $what")
        show("$what${error?.message?.let { ": $it" }.orEmpty()} Tap Share report.")
    }

    private fun shareReport() {
        lifecycleScope.launch {
            val file = withContext(Dispatchers.IO) { Report.export(this@ClipsActivity) }
            val uri: Uri = FileProvider.getUriForFile(this@ClipsActivity, "$packageName.reports", file)
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            startActivity(Intent.createChooser(send, "Share report"))
        }
    }

    private fun seconds(start: Long) = String.format(Locale.US, "%.2f s", (SystemClock.elapsedRealtime() - start) / 1000.0)
    private fun onOff(box: CheckBox) = if (box.isChecked) "on" else "off"

    override fun onDestroy() {
        exportId?.let { ExporterManager.stopExport(it) }
        closePlayer()
        // The clip is a copy, and a long one takes gigabytes. The original stays where it was picked.
        if (isFinishing && ClipsApp.sdkReady) clips.clear()
        super.onDestroy()
    }
}
