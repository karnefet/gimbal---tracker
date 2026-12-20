package il.gimbal.tracker

import android.Manifest
import android.annotation.SuppressLint
import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import android.bluetooth.*
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ContextWrapper
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.*
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.*
import android.widget.FrameLayout
import com.jiangdg.ausbc.CameraClient
import com.jiangdg.ausbc.callback.IPreviewDataCallBack
import com.jiangdg.ausbc.camera.CameraUvcStrategy
import com.jiangdg.ausbc.camera.bean.CameraRequest
import com.jiangdg.ausbc.widget.AspectRatioTextureView
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.UUID

/** עוטף Context כדי שהספרייה (שנכתבה לפני Android 13) תרשום receivers עם הדגל הנדרש */
class SafeCtx(private val act: ComponentActivity) : ContextWrapper(act), LifecycleOwner {
    override val lifecycle: Lifecycle get() = act.lifecycle
    override fun getApplicationContext(): Context = this
    override fun registerReceiver(r: BroadcastReceiver?, f: IntentFilter?): Intent? = super.registerReceiver(r, f, Context.RECEIVER_EXPORTED)
    override fun registerReceiver(r: BroadcastReceiver?, f: IntentFilter?, flags: Int): Intent? = super.registerReceiver(r, f, Context.RECEIVER_EXPORTED)
    override fun registerReceiver(r: BroadcastReceiver?, f: IntentFilter?, perm: String?, h: Handler?): Intent? = super.registerReceiver(r, f, perm, h, Context.RECEIVER_EXPORTED)
    override fun registerReceiver(r: BroadcastReceiver?, f: IntentFilter?, perm: String?, h: Handler?, flags: Int): Intent? = super.registerReceiver(r, f, perm, h, Context.RECEIVER_EXPORTED)
}

class MainActivity : ComponentActivity() {
    private var safeCtx: SafeCtx? = null
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private val ui = Handler(Looper.getMainLooper())

    // ---------- BLE ----------
    private var gatt: BluetoothGatt? = null
    private var wChar: BluetoothGattCharacteristic? = null
    private val found = LinkedHashMap<String, String>()
    private var scanning = false
    private val SVC = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb")
    private val NOTIFY = UUID.fromString("0000fff4-0000-1000-8000-00805f9b34fb")
    private val WRITE = UUID.fromString("0000fff5-0000-1000-8000-00805f9b34fb")
    private val CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    // ---------- USB camera ----------
    private var camClient: CameraClient? = null
    private var camView: AspectRatioTextureView? = null
    private var lastFrame = 0L
    private var frameCount = 0

    private fun js(type: String, payload: String) {
        val code = "window.__nb&&window.__nb(" + JSONObject.quote(type) + "," + JSONObject.quote(payload) + ")"
        ui.post { web.evaluateJavascript(code, null) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this)
        web = WebView(this)
        root.addView(web, ViewGroup.LayoutParams(-1, -1))
        setContentView(root)
        WebView.setWebContentsDebuggingEnabled(false)
        val s = web.settings
        s.javaScriptEnabled = true; s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        web.addJavascriptInterface(Bridge(), "Native")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? {
                if (r.url.host != "app.local") return null
                var p = r.url.path ?: "/"
                if (p == "/" || p.isEmpty()) p = "/index.html"
                return try {
                    val st = assets.open("www" + p)
                    val ext = p.substringAfterLast('.', "")
                    val mime = when (ext) { "html" -> "text/html"; "js" -> "application/javascript"; "json" -> "application/json"; "png" -> "image/png"; "bin" -> "application/octet-stream"; else -> "application/octet-stream" }
                    WebResourceResponse(mime, "utf-8", 200, "OK", mapOf("Access-Control-Allow-Origin" to "*"), st)
                } catch (e: Exception) { WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0))) }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(req: PermissionRequest) { ui.post { req.grant(req.resources) } }
        }
        val need = ArrayList<String>()
        need.add(Manifest.permission.CAMERA)
        if (Build.VERSION.SDK_INT >= 31) { need.add(Manifest.permission.BLUETOOTH_SCAN); need.add(Manifest.permission.BLUETOOTH_CONNECT) }
        else need.add(Manifest.permission.ACCESS_FINE_LOCATION)
        val missing = need.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
        web.loadUrl("https://app.local/index.html")
    }

    override fun onWindowFocusChanged(f: Boolean) {
        super.onWindowFocusChanged(f)
        if (f) window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_STABLE)
    }

    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) }

    override fun onDestroy() {
        try { camClient?.closeCamera() } catch (e: Throwable) {}
        try { gatt?.close() } catch (e: Throwable) {}
        super.onDestroy()
    }

    inner class Bridge {
        @JavascriptInterface fun ping(): String = "native-1"

        // ----- BLE -----
        @SuppressLint("MissingPermission")
        @JavascriptInterface fun bleScan() {
            ui.post {
                val perms = if (Build.VERSION.SDK_INT >= 31) arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT) else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
                val miss = perms.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
                if (miss.isNotEmpty()) { requestPermissions(miss.toTypedArray(), 2); js("scan", "[]"); js("log", "חסרה הרשאת 'מכשירים בקרבת מקום'. אשר אותה בחלון, ולחץ התחבר שוב. אם החלון לא מופיע: הגדרות, אפליקציות, מעקב גימבל, הרשאות."); return@post }
                val ad = (getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
                if (ad == null || !ad.isEnabled) { js("scan", "[]"); js("log", "הבלוטות' כבוי. הפעל אותו ונסה שוב."); return@post }
                val sc = ad.bluetoothLeScanner
                if (sc == null) { js("scan", "[]"); return@post }
                found.clear(); scanning = true
                // מכשירים שכבר מחוברים לטלפון (גימבל מחובר לא מפרסם את עצמו בסריקה) ומכשירים מזווגים
                try {
                    val bm = getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
                    for (d in bm.getConnectedDevices(BluetoothProfile.GATT)) found[d.address] = (d.name ?: ("מכשיר " + d.address)) + " (מחובר כבר)"
                    for (d in ad.bondedDevices) if (!found.containsKey(d.address)) found[d.address] = d.name ?: ("מכשיר " + d.address)
                } catch (e: Throwable) {}
                var total = 0
                val cb = object : ScanCallback() {
                    override fun onScanResult(t: Int, r: ScanResult) { total++; val n = r.device.name ?: r.scanRecord?.deviceName; found[r.device.address] = n ?: ("מכשיר " + r.device.address) }
                    override fun onScanFailed(code: Int) { js("log", "הסריקה נכשלה, קוד " + code) }
                }
                try { sc.startScan(cb) } catch (e: Throwable) { js("log", "שגיאת סריקה: " + e.message) }
                ui.postDelayed({
                    try { sc.stopScan(cb) } catch (e: Throwable) {}
                    scanning = false
                    js("log", "הסריקה הסתיימה: " + found.size + " מכשירים נמצאו")
                    val arr = JSONArray(); for ((a, n) in found) arr.put(JSONObject().put("addr", a).put("name", n))
                    js("scan", arr.toString())
                }, 6000)
            }
        }

        @SuppressLint("MissingPermission")
        @JavascriptInterface fun bleConnect(addr: String) {
            ui.post {
                try { gatt?.close() } catch (e: Throwable) {}
                wChar = null
                val ad = (getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
                val dev = ad.getRemoteDevice(addr)
                gatt = dev.connectGatt(this@MainActivity, false, gattCb, BluetoothDevice.TRANSPORT_LE)
            }
        }

        @SuppressLint("MissingPermission")
        @JavascriptInterface fun bleDisconnect() { ui.post { try { gatt?.disconnect(); gatt?.close() } catch (e: Throwable) {}; gatt = null; wChar = null } }

        @SuppressLint("MissingPermission")
        @Suppress("DEPRECATION")
        @JavascriptInterface fun bleWrite(hex: String): Boolean {
            val g = gatt ?: return false
            val c = wChar ?: return false
            val bytes = ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
            synchronized(this) {
                return try {
                    if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(c, bytes, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) == BluetoothStatusCodes.SUCCESS
                    else { c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE; c.value = bytes; g.writeCharacteristic(c) }
                } catch (e: Throwable) { false }
            }
        }

        // ----- USB camera -----
        @JavascriptInterface fun camStart(w: Int, h: Int) { ui.post { startUsbCam(w, h) } }
        @JavascriptInterface fun camStop() { ui.post { stopUsbCam() } }
    }

    private val gattCb = object : BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, state: Int) {
            if (state == BluetoothProfile.STATE_CONNECTED) {
                if (Build.VERSION.SDK_INT >= 21) g.requestMtu(247) else g.discoverServices()
            } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                js("disc", status.toString()); try { g.close() } catch (e: Throwable) {}
                if (gatt === g) { gatt = null; wChar = null }
            }
        }
        @SuppressLint("MissingPermission")
        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) { g.discoverServices() }
        @SuppressLint("MissingPermission")
        @Suppress("DEPRECATION")
        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            val svc = g.getService(SVC)
            val n = svc?.getCharacteristic(NOTIFY); val w = svc?.getCharacteristic(WRITE)
            if (svc == null || n == null || w == null) { js("connfail", "שירות DJI (fff0) לא נמצא במכשיר, או שהגימבל מחובר לאפליקציה אחרת"); return }
            wChar = w
            g.setCharacteristicNotification(n, true)
            val d = n.getDescriptor(CCCD)
            if (d == null) { js("conn", "ok"); return }
            val ind = (n.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0
            val v = if (ind) BluetoothGattDescriptor.ENABLE_INDICATION_VALUE else BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(d, v) else { d.value = v; g.writeDescriptor(d) }
        }
        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) { js("conn", if (status == 0) "ok" else "notify-fail:$status") }
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            val v = c.value ?: return
            val sb = StringBuilder(v.size * 2); for (x in v) sb.append(String.format("%02x", x))
            js("data", sb.toString())
        }
    }

    // ---------- מצלמת USB (סוני) ----------
    private val USB_PERM = "il.gimbal.tracker.USB_PERMISSION"
    private fun startUsbCam(w: Int, h: Int) {
        try {
            stopUsbCam()
            // הספרייה מבקשת הרשאת USB בדרך שנחסמה באנדרואיד חדש, אז מבקשים אותה בעצמנו קודם
            val um = getSystemService(Context.USB_SERVICE) as UsbManager
            val devs = um.deviceList.values.toList()
            js("log", "התקני USB מחוברים: " + (if (devs.isEmpty()) "אין" else devs.joinToString { (it.productName ?: "?") + " [" + Integer.toHexString(it.vendorId) + ":" + Integer.toHexString(it.productId) + " class=" + it.deviceClass + "]" }))
            val cam = devs.firstOrNull { d -> d.deviceClass == 239 || d.deviceClass == 14 || (0 until d.interfaceCount).any { d.getInterface(it).interfaceClass == 14 } }
            if (cam != null && !um.hasPermission(cam)) {
                val rc = object : BroadcastReceiver() {
                    override fun onReceive(c: Context, i: Intent) {
                        try { unregisterReceiver(this) } catch (e: Throwable) {}
                        if (i.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) { js("log", "הרשאת USB אושרה"); ui.post { openUvc(w, h) } }
                        else js("log", "הרשאת USB נדחתה")
                    }
                }
                registerReceiver(rc, IntentFilter(USB_PERM), Context.RECEIVER_EXPORTED)
                val pi = PendingIntent.getBroadcast(this, 0, Intent(USB_PERM).setPackage(packageName), PendingIntent.FLAG_MUTABLE)
                um.requestPermission(cam, pi)
                js("log", "מבקש הרשאת USB לסוני. אשר בחלון שיופיע.")
                return
            }
            openUvc(w, h)
        } catch (e: Throwable) { js("log", "שגיאת USB: " + e.javaClass.simpleName + " " + e.message) }
    }

    private fun openUvc(w: Int, h: Int) {
        try {
            val sc = SafeCtx(this); safeCtx = sc
            val tv = AspectRatioTextureView(this)
            camView = tv
            root.addView(tv, FrameLayout.LayoutParams(8, 8).apply { leftMargin = 0; topMargin = 0 })
            tv.alpha = 0.02f
            val req = CameraRequest.Builder().setPreviewWidth(w).setPreviewHeight(h).create()
            val client = CameraClient.newBuilder(sc)
                .setEnableGLES(true)
                .setRawImage(false)
                .setCameraStrategy(CameraUvcStrategy(sc))
                .setCameraRequest(req)
                .openDebug(false)
                .build()
            camClient = client
            client.addPreviewDataCallBack(object : IPreviewDataCallBack {
                override fun onPreviewData(data: ByteArray?, format: IPreviewDataCallBack.DataFormat) {
                    if (data == null) return
                    val rq = camClient?.getCameraRequest()
                    val width = rq?.previewWidth ?: w; val height = rq?.previewHeight ?: h
                    val now = System.currentTimeMillis()
                    if (now - lastFrame < 30) return
                    lastFrame = now
                    try {
                        val jpg = ByteArrayOutputStream()
                        var fw = width; var fh = height
                        if (format.name.contains("NV21", true)) {
                            var d = data
                            if (width >= 960 && width % 4 == 0 && height % 4 == 0) {   // הקטנה פי 2: מהיר פי כמה בקידוד ובהעברה
                                val w2 = width / 2; val h2 = height / 2
                                val o = ByteArray(w2 * h2 * 3 / 2)
                                for (y in 0 until h2) { val si = y * 2 * width; val di = y * w2; for (x in 0 until w2) o[di + x] = data[si + x * 2] }
                                val cw = w2 / 2; val ch = h2 / 2; val sb = width * height; val db = w2 * h2
                                for (y in 0 until ch) { val si = sb + y * 2 * width; val di = db + y * w2; for (x in 0 until cw) { o[di + x * 2] = data[si + x * 4]; o[di + x * 2 + 1] = data[si + x * 4 + 1] } }
                                d = o; fw = w2; fh = h2
                            }
                            YuvImage(d, ImageFormat.NV21, fw, fh, null).compressToJpeg(Rect(0, 0, fw, fh), 75, jpg)
                        } else {
                            val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                            bmp.copyPixelsFromBuffer(java.nio.ByteBuffer.wrap(data))
                            bmp.compress(Bitmap.CompressFormat.JPEG, 70, jpg); bmp.recycle()
                        }
                        val b64 = android.util.Base64.encodeToString(jpg.toByteArray(), android.util.Base64.NO_WRAP)
                        if (frameCount++ == 0) js("log", "התקבלה תמונה מהסוני: " + width + "x" + height + " (נשלחת " + fw + "x" + fh + ")" + " (" + format.name + ")")
                        ui.post { web.evaluateJavascript("window.__nf&&window.__nf('$b64',$now)", null) }
                    } catch (e: Throwable) { js("log", "שגיאת פענוח תמונה: " + e.message) }
                }
            })
            frameCount = 0
            client.openCamera(tv, false)
            js("log", "מחפש מצלמת USB. אם מופיעה בקשת הרשאה, אשר אותה.")
        } catch (e: Throwable) { js("log", "שגיאת מצלמת USB: " + e.javaClass.simpleName + " " + e.message) }
    }

    private fun stopUsbCam() {
        try { camClient?.closeCamera() } catch (e: Throwable) {}
        camClient = null
        camView?.let { root.removeView(it) }; camView = null
    }
}
