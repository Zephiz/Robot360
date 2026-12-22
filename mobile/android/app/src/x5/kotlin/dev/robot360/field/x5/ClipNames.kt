package dev.robot360.field.x5

private val clipName = Regex("""(VID|LRV)_(\d{8}_\d{6}_\d{2}_\d{3})(\D.*)""", RegexOption.IGNORE_CASE)
private val rawFile = Regex("""\.(insv|lrv|3gpp?)\b""", RegexOption.IGNORE_CASE)

/**
 * The name the X5 gave a file. A download can change it: Android adds .3gp because of how Drive describes the
 * clip, or (1) for a second copy. The SDK only recognises the camera's own names.
 */
fun cardName(name: String): String {
    val (kind, id, rest) = clipName.matchEntire(name)?.destructured ?: return name
    if (!rawFile.containsMatchIn(rest)) return name
    return if (kind.equals("LRV", ignoreCase = true)) "LRV_$id.lrv" else "VID_$id.insv"
}

/** False for files such as photos or apps, so they are not copied for nothing. */
fun isClip(name: String) = name.endsWith(".insv", ignoreCase = true) || name.endsWith(".lrv", ignoreCase = true)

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
