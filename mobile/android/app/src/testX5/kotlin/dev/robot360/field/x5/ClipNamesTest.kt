package dev.robot360.field.x5

import org.junit.Assert.assertEquals
import org.junit.Test

class ClipNamesTest {
    @Test
    fun `a changed download name goes back to the camera's name`() {
        val clip = "VID_20260102_030405_00_001.insv"
        listOf(
            clip,
            "VID_20260102_030405_00_001.insv.3gp",
            "VID_20260102_030405_00_001.insv.3gpp",
            "VID_20260102_030405_00_001 (1).insv",
            "VID_20260102_030405_00_001.insv (1).3gp",
            "VID_20260102_030405_00_001.3gp",
            "VID_20260102_030405_00_001.INSV",
        ).forEach { assertEquals(it, clip, cardName(it)) }
        assertEquals("LRV_20260102_030405_01_001.lrv", cardName("LRV_20260102_030405_01_001.lrv.3gp"))
    }

    @Test
    fun `other files keep their name`() {
        listOf("VID_20260102_030405_00_001.mp4", "walk.insv", "VID_20260102_030405.mp4", "photo.jpg")
            .forEach { assertEquals(it, cardName(it)) }
    }

    @Test
    fun `only camera files count as clips`() {
        assertEquals(true, isClip(cardName("VID_20260102_030405_00_001.insv.3gpp")))
        assertEquals(true, isClip("LRV_20260102_030405_01_001.lrv"))
        assertEquals(false, isClip("some-app.apk"))
        assertEquals(false, isClip("VID_20260102_030405_00_001.mp4"))
    }

    @Test
    fun `a preview alone is offered as the recording`() {
        assertEquals("VID_20260102_030405_00_001.insv", asMainRecording("LRV_20260102_030405_01_001.lrv"))
    }

    @Test
    fun `the camera's date comes from the name`() {
        assertEquals("2 Jan 2026, 03:04", recordedAt("VID_20260102_030405_00_001.insv"))
        assertEquals("2 Jan 2026, 03:04", recordedAt("LRV_20260102_030405_01_001.lrv"))
        assertEquals(null, recordedAt("VID_20261302_030405_00_001.insv"))
        assertEquals(null, recordedAt("walk.insv"))
    }

    @Test
    fun `a time in the clip is short to read`() {
        assertEquals(listOf("0:00", "0:07", "12:30", "1:02:03"), listOf(999, 7_400, 750_000, 3_723_000).map(::clock))
    }
}
