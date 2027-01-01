package dev.uta;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Build;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Xml;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.InputStreamReader;
import org.xmlpull.v1.XmlSerializer;

/**
 * Answers with the current screen as `uiautomator dump` XML, without starting a process per read.
 *
 * UTA runs it from adb (nothing is installed) and it ends with the connection:
 *   CLASSPATH=screen-reader.jar app_process / dev.uta.ScreenReader [socket name]
 * Each `dump [quietMs] [maxMs]` line is answered by a 4-byte length and the XML (0: no readable window).
 * Rebuild screen-reader.jar with `node packages/adapter-android/device/build.mjs`.
 */
public final class ScreenReader {
    private static final int SHELL_UID = 2000;
    private static final int MAX_DEPTH = 100;
    private static final long CONNECT_TIMEOUT_MS = 15_000;
    private static final int KEEP_ACCESSIBILITY_SERVICES = 1; // UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES

    private static volatile long lastEventAt = SystemClock.uptimeMillis();
    private static volatile boolean served;

    public static void main(String[] args) throws Exception {
        Thread orphan = new Thread(() -> {
            SystemClock.sleep(CONNECT_TIMEOUT_MS);
            if (!served) System.exit(2); // Nobody asked anything: UTA died while starting.
        });
        orphan.setDaemon(true);

        UiAutomation automation = connect();
        try (LocalServerSocket server = new LocalServerSocket(args[0])) {
            orphan.start();
            System.out.println("ready");
            LocalSocket client = server.accept();
            // Any app may find the socket; only adb's own user may read the screen.
            int uid = client.getPeerCredentials().getUid();
            if (uid != SHELL_UID && uid != 0) System.exit(3);
            serveUntilClosed(client, automation);
        } finally {
            UiAutomation.class.getMethod("disconnect").invoke(automation);
        }
        System.exit(0);
    }

    /** The same hidden entry points `uiautomator` uses; adb's shell user is allowed to call them. */
    private static UiAutomation connect() throws Exception {
        HandlerThread thread = new HandlerThread("uta-screen");
        thread.start();
        Object connection = Class.forName("android.app.UiAutomationConnection").getConstructor().newInstance();
        UiAutomation automation = UiAutomation.class
            .getDeclaredConstructor(Looper.class, Class.forName("android.app.IUiAutomationConnection"))
            .newInstance(thread.getLooper(), connection);
        UiAutomation.class.getMethod("connect", int.class).invoke(automation, KEEP_ACCESSIBILITY_SERVICES);
        automation.setOnAccessibilityEventListener(event -> lastEventAt = SystemClock.uptimeMillis());
        AccessibilityServiceInfo info = automation.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(info);
        return automation;
    }

    private static void serveUntilClosed(LocalSocket client, UiAutomation automation) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(client.getInputStream()));
        DataOutputStream output = new DataOutputStream(client.getOutputStream());
        String line;
        while ((line = input.readLine()) != null) {
            served = true;
            String[] request = line.split(" ");
            if (request.length != 3 || !request[0].equals("dump")) return;
            waitForQuiet(Long.parseLong(request[1]), Long.parseLong(request[2]));
            byte[] xml = dump(automation);
            byte[] reply = new byte[4 + xml.length];
            for (int i = 0; i < 4; i++) reply[i] = (byte) (xml.length >>> (24 - 8 * i));
            System.arraycopy(xml, 0, reply, 4, xml.length);
            output.write(reply);
            output.flush();
        }
    }

    private static void waitForQuiet(long quietMs, long maxMs) {
        long deadline = SystemClock.uptimeMillis() + maxMs;
        for (;;) {
            long left = Math.min(lastEventAt + quietMs, deadline) - SystemClock.uptimeMillis();
            if (left <= 0) return;
            SystemClock.sleep(left);
        }
    }

    private static byte[] dump(UiAutomation automation) throws Exception {
        if (Build.VERSION.SDK_INT >= 34) automation.clearCache();
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null) return new byte[0];
        Object displays = Class.forName("android.hardware.display.DisplayManagerGlobal").getMethod("getInstance").invoke(null);
        Display display = (Display) displays.getClass().getMethod("getRealDisplay", int.class).invoke(displays, Display.DEFAULT_DISPLAY);
        Point size = new Point();
        display.getRealSize(size);

        ByteArrayOutputStream bytes = new ByteArrayOutputStream(64 * 1024);
        XmlSerializer xml = Xml.newSerializer();
        xml.setOutput(bytes, "UTF-8");
        xml.startDocument("UTF-8", true);
        xml.startTag("", "hierarchy");
        xml.attribute("", "rotation", String.valueOf(display.getRotation()));
        write(root, 0, new Rect(0, 0, size.x, size.y), xml, 0);
        xml.endTag("", "hierarchy");
        xml.endDocument();
        return bytes.toByteArray();
    }

    private static void write(AccessibilityNodeInfo node, int index, Rect screen, XmlSerializer xml, int depth) throws Exception {
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        if (!bounds.intersect(screen)) bounds.setEmpty();
        xml.startTag("", "node");
        put(xml, "index", index);
        put(xml, "text", node.getText());
        put(xml, "resource-id", node.getViewIdResourceName());
        put(xml, "class", node.getClassName());
        put(xml, "package", node.getPackageName());
        put(xml, "content-desc", node.getContentDescription());
        put(xml, "checkable", node.isCheckable());
        put(xml, "checked", node.isChecked());
        put(xml, "clickable", node.isClickable());
        put(xml, "enabled", node.isEnabled());
        put(xml, "focusable", node.isFocusable());
        put(xml, "focused", node.isFocused());
        put(xml, "scrollable", node.isScrollable());
        put(xml, "long-clickable", node.isLongClickable());
        put(xml, "password", node.isPassword());
        put(xml, "selected", node.isSelected());
        if (Build.VERSION.SDK_INT >= 26) put(xml, "hint", node.getHintText());
        put(xml, "bounds", "[" + bounds.left + "," + bounds.top + "][" + bounds.right + "," + bounds.bottom + "]");
        for (int i = 0; depth < MAX_DEPTH && i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null && child.isVisibleToUser()) write(child, i, screen, xml, depth + 1);
        }
        xml.endTag("", "node");
    }

    /** Characters XML 1.0 forbids make the serializer throw. */
    private static void put(XmlSerializer xml, String name, Object value) throws Exception {
        String text = value == null ? "" : value.toString();
        StringBuilder clean = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); ) {
            int code = text.codePointAt(i);
            boolean valid = code == 9 || code == 10 || code == 13 || (code >= 0x20 && code <= 0xD7FF) || (code >= 0xE000 && code <= 0xFFFD) || code >= 0x10000;
            if (valid) clean.appendCodePoint(code);
            else clean.append('.');
            i += Character.charCount(code);
        }
        xml.attribute("", name, clean.toString());
    }
}
