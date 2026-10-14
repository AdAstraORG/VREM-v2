package org.vrem.sensor

import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArraySet

class SensorWebSocketServer(
    port: Int,
    private val payloadProvider: () -> String,
    private val onStateChanged: (String) -> Unit,
) : WebSocketServer(InetSocketAddress("0.0.0.0", port)) {
    private val clients = CopyOnWriteArraySet<WebSocket>()

    override fun onOpen(connection: WebSocket, handshake: ClientHandshake) {
        clients += connection
        connection.send(payloadProvider())
        onStateChanged("Cliente conectado (${clients.size})")
    }

    override fun onClose(connection: WebSocket, code: Int, reason: String, remote: Boolean) {
        clients -= connection
        onStateChanged("Servidor activo (${clients.size} clientes)")
    }

    override fun onMessage(connection: WebSocket, message: String) {
        // VREM-S is a one-way sensor publisher. Ignore client messages.
    }

    override fun onError(connection: WebSocket?, exception: Exception) {
        onStateChanged("Error WebSocket: ${exception.message ?: "desconocido"}")
    }

    override fun onStart() {
        onStateChanged("Servidor activo (0 clientes)")
    }

    fun broadcastSensorFrame() {
        val payload = payloadProvider()
        clients.forEach { client ->
            if (client.isOpen) client.send(payload)
        }
    }

    fun clientCount(): Int = clients.size
}