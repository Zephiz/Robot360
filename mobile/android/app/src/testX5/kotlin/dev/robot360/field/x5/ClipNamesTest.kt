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
}
