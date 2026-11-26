import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.List;

/**
 * Persistent lightweight UI hierarchy dumper running over app_process stdio.
 * Keeps a single UiAutomation connection warm and reads AccessibilityNodeInfo
 * directly without waitForIdle() stalls, reducing dump latency from ~2.5s to ~10ms.
 */
public class UiDumper {
    private static void appendEscaped(StringBuilder sb, CharSequence cs) {
        if (cs == null) return;
        for (int i = 0; i < cs.length(); i++) {
            char c = cs.charAt(i);
            switch (c) {
                case '&': sb.append("&amp;"); break;
                case '<': sb.append("&lt;"); break;
                case '>': sb.append("&gt;"); break;
                case '"': sb.append("&quot;"); break;
                case '\'': sb.append("&apos;"); break;
                case '\n': sb.append("&#10;"); break;
                case '\r': sb.append("&#13;"); break;
                case '\t': sb.append("&#9;"); break;
                default:
                    if (c >= 0x20) sb.append(c);
                    break;
            }
        }
    }

    private static void dumpNode(AccessibilityNodeInfo node, StringBuilder sb, Rect r, int depth) {
        if (node == null || depth > 45) return;
        if (!node.isVisibleToUser()) return;
        node.getBoundsInScreen(r);
        boolean valid = r.right > r.left && r.bottom > r.top;
        if (valid) {
            sb.append("<node text=\"");
            appendEscaped(sb, node.getText());
            sb.append("\" resource-id=\"");
            appendEscaped(sb, node.getViewIdResourceName());
            sb.append("\" class=\"");
            appendEscaped(sb, node.getClassName());
            sb.append("\" content-desc=\"");
            appendEscaped(sb, node.getContentDescription());
            sb.append("\" clickable=\"").append(node.isClickable())
              .append("\" long-clickable=\"").append(node.isLongClickable())
              .append("\" scrollable=\"").append(node.isScrollable())
              .append("\" focusable=\"").append(node.isFocusable())
              .append("\" checked=\"").append(node.isChecked())
              .append("\" enabled=\"").append(node.isEnabled())
              .append("\" bounds=\"[").append(r.left).append(',').append(r.top)
              .append("][").append(r.right).append(',').append(r.bottom).append("]\">");
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                dumpNode(child, sb, r, depth + 1);
                try { child.recycle(); } catch (Throwable ignored) {}
            }
        }
        if (valid) {
            sb.append("</node>");
        }
    }

    public static void main(String[] args) throws Exception {
        Looper.prepareMainLooper();
        final HandlerThread ht = new HandlerThread("UiDumperThread");
        ht.start();
        final Looper looper = ht.getLooper();

        Class<?> connCls = Class.forName("android.app.IUiAutomationConnection");
        Class<?> connImplCls = Class.forName("android.app.UiAutomationConnection");
        Object conn = connImplCls.getDeclaredConstructor().newInstance();
        Constructor<UiAutomation> ctor = UiAutomation.class.getDeclaredConstructor(Looper.class, connCls);
        ctor.setAccessible(true);
        final UiAutomation uia = ctor.newInstance(looper, conn);

        try {
            Method m = UiAutomation.class.getMethod("connect", int.class);
            m.invoke(uia, UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        } catch (NoSuchMethodException e) {
            UiAutomation.class.getMethod("connect").invoke(uia);
        }

        AccessibilityServiceInfo info = uia.getServiceInfo();
        if (info != null) {
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
                       | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            uia.setServiceInfo(info);
        }

        Thread worker = new Thread(() -> {
            try {
                System.out.println("READY");
                System.out.flush();
                BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
                Rect rect = new Rect();
                String line;
                while ((line = br.readLine()) != null) {
                    if ("QUIT".equals(line)) break;
                    if (!"DUMP".equals(line)) continue;
                    StringBuilder sb = new StringBuilder(8192);
                    sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?><hierarchy>");
                    boolean dumpedAny = false;
                    try {
                        List<AccessibilityWindowInfo> wins = uia.getWindows();
                        if (wins != null && !wins.isEmpty()) {
                            for (AccessibilityWindowInfo w : wins) {
                                AccessibilityNodeInfo wr = w != null ? w.getRoot() : null;
                                if (wr != null) {
                                    dumpNode(wr, sb, rect, 0);
                                    try { wr.recycle(); } catch (Throwable ignored) {}
                                    dumpedAny = true;
                                }
                            }
                        }
                    } catch (Throwable ignored) {}
                    if (!dumpedAny) {
                        AccessibilityNodeInfo root = uia.getRootInActiveWindow();
                        if (root != null) {
                            dumpNode(root, sb, rect, 0);
                            try { root.recycle(); } catch (Throwable ignored) {}
                        }
                    }
                    sb.append("</hierarchy>");
                    System.out.println(sb.toString());
                    System.out.flush();
                }
            } catch (Throwable t) {
                t.printStackTrace(System.err);
            } finally {
                try { UiAutomation.class.getMethod("disconnect").invoke(uia); } catch (Throwable ignored) {}
                ht.quitSafely();
                System.exit(0);
            }
        });
        worker.start();
        Looper.loop();
    }
}
