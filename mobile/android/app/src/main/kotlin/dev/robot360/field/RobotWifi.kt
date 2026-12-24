package dev.robot360.field

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper

/**
 * Sends this app's traffic over Wi-Fi while it talks to the robot.
 * Android otherwise prefers mobile data when a Wi-Fi network has no internet, as on the robot hotspot.
 * It never joins or changes a Wi-Fi network.
 */
class RobotWifi(context: Context, private val onLost: () -> Unit) {
    private val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var callback: ConnectivityManager.NetworkCallback? = null

    /** Answers true once the app is on Wi-Fi, or false when there is none. */
    fun use(answer: (Boolean) -> Unit) {
        release()
        var waiting = true
        fun reply(ok: Boolean) {
            if (!waiting) return
            waiting = false
            answer(ok)
        }
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val mine = object : ConnectivityManager.NetworkCallback() {
            private var bound: Network? = null

            override fun onAvailable(network: Network) {
                main.post {
                    if (callback !== this) return@post
                    bound = network
                    reply(manager.bindProcessToNetwork(network))
                }
            }

            override fun onLost(network: Network) {
                main.post {
                    if (callback !== this || network != bound) return@post
                    bound = null
                    // Stay off mobile data. onAvailable takes over when Wi-Fi is back.
                    this@RobotWifi.onLost()
                }
            }
        }
        callback = mine
        manager.requestNetwork(request, mine)
        main.postDelayed({ reply(false) }, WAIT_MS)
    }

    fun release() {
        val mine = callback ?: return
        callback = null
        manager.unregisterNetworkCallback(mine)
        manager.bindProcessToNetwork(null)
    }

    private companion object {
        const val WAIT_MS = 4000L
    }
}
