import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Build;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.SparseArray;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Constructor;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Prints the visible UI elements of one display as JSON.
 *
 * Run from adb shell: CLASSPATH=<dex> app_process / AndroidLiveUiDump --display <id> [--max <n>]
 *
 * It connects a UiAutomation the same way the uiautomator tool does, but without
 * suppressing the user's accessibility services, and it reads windows on every display
 * (Android 11+), so virtual displays created for background work are covered too.
 */
public final class AndroidLiveUiDump {

    private static final int FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES = 1;
    private static final long WINDOW_WAIT_MS = 2000;
    private static final int MAX_DEPTH = 80;
    private static final int MAX_TEXT = 200;
    private static final int MAX_LABEL = 120;

    private final int maxNodes;
    private final JSONArray nodes = new JSONArray();
    private boolean truncated;

    private AndroidLiveUiDump(int maxNodes) {
        this.maxNodes = maxNodes;
    }

    public static void main(String[] args) {
        int displayId = 0;
        int maxNodes = 400;
        for (int i = 0; i + 1 < args.length; i += 2) {
            if ("--display".equals(args[i])) {
                displayId = Integer.parseInt(args[i + 1]);
            } else if ("--max".equals(args[i])) {
                maxNodes = Integer.parseInt(args[i + 1]);
            }
        }

        UiAutomation automation = null;
        int exitCode = 0;
        try {
            automation = connect();
            JSONObject result = new AndroidLiveUiDump(maxNodes).dump(automation, displayId);
            System.out.println(result.toString());
        } catch (Throwable e) {
            exitCode = 2;
            JSONObject error = new JSONObject();
            try {
                error.put("error", e.getClass().getSimpleName() + ": " + e.getMessage());
            } catch (Exception ignored) {
                // JSONObject.put only throws for invalid numbers
            }
            System.out.println(error.toString());
        } finally {
            if (automation != null) {
                try {
                    UiAutomation.class.getMethod("disconnect").invoke(automation);
                } catch (Throwable ignored) {
                    // The process exits right after; the system drops the connection anyway.
                }
            }
        }
        System.exit(exitCode);
    }

    private static UiAutomation connect() throws Exception {
        // Framework classes used by the accessibility client expect a main looper.
        Looper.prepareMainLooper();
        HandlerThread thread = new HandlerThread("AndroidLiveUiDump");
        thread.start();

        Class<?> connectionClass = Class.forName("android.app.UiAutomationConnection");
        Object connection = connectionClass.getConstructor().newInstance();
        Class<?> connectionInterface = Class.forName("android.app.IUiAutomationConnection");
        Constructor<UiAutomation> constructor =
                UiAutomation.class.getDeclaredConstructor(Looper.class, connectionInterface);
        constructor.setAccessible(true);
        UiAutomation automation = constructor.newInstance(thread.getLooper(), connection);

        if (Build.VERSION.SDK_INT >= 24) {
            UiAutomation.class.getMethod("connect", int.class)
                    .invoke(automation, FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        } else {
            UiAutomation.class.getMethod("connect").invoke(automation);
        }

        AccessibilityServiceInfo info = automation.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
                | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(info);
        return automation;
    }

    private static List<AccessibilityWindowInfo> windowsOf(UiAutomation automation, int displayId) {
        if (Build.VERSION.SDK_INT >= 30) {
            SparseArray<List<AccessibilityWindowInfo>> all = automation.getWindowsOnAllDisplays();
            List<AccessibilityWindowInfo> windows = all.get(displayId);
            return windows != null ? windows : Collections.<AccessibilityWindowInfo>emptyList();
        }
        if (displayId != 0) {
            throw new UnsupportedOperationException("Reading other displays needs Android 11 or later");
        }
        return automation.getWindows();
    }

    private static boolean hasContent(List<AccessibilityWindowInfo> windows) {
        for (AccessibilityWindowInfo window : windows) {
            if (window.getRoot() != null) {
                return true;
            }
        }
        return false;
    }

    private JSONObject dump(UiAutomation automation, int displayId) throws Exception {
        // Window tracking starts when the connection asks for interactive windows, so the
        // list fills in shortly after connecting.
        long deadline = System.currentTimeMillis() + WINDOW_WAIT_MS;
        List<AccessibilityWindowInfo> windows = windowsOf(automation, displayId);
        while (!hasContent(windows) && System.currentTimeMillis() < deadline) {
            Thread.sleep(50);
            windows = windowsOf(automation, displayId);
        }
        try {
            automation.waitForIdle(100, 600);
            windows = windowsOf(automation, displayId);
        } catch (java.util.concurrent.TimeoutException ignored) {
            // A busy screen (video, animation) never goes idle; read it as it is.
        }

        List<AccessibilityWindowInfo> ordered = new ArrayList<>(windows);
        // Topmost window first, so its elements come first in the list.
        Collections.sort(ordered, (a, b) -> Integer.compare(b.getLayer(), a.getLayer()));

        JSONArray windowList = new JSONArray();
        for (int w = 0; w < ordered.size(); w++) {
            AccessibilityWindowInfo window = ordered.get(w);
            AccessibilityNodeInfo root = window.getRoot();
            JSONObject entry = new JSONObject();
            entry.put("type", windowType(window.getType()));
            CharSequence title = window.getTitle();
            if (title != null) {
                entry.put("title", clip(title.toString(), MAX_TEXT));
            }
            if (root != null && root.getPackageName() != null) {
                entry.put("pkg", root.getPackageName().toString());
            }
            entry.put("focused", window.isFocused());
            entry.put("active", window.isActive());
            windowList.put(entry);
            if (root != null) {
                walk(root, w, 0, false);
            }
        }

        JSONObject result = new JSONObject();
        result.put("sdk", Build.VERSION.SDK_INT);
        result.put("display", displayId);
        result.put("windows", windowList);
        result.put("nodes", nodes);
        result.put("truncated", truncated);
        return result;
    }

    /**
     * Emits interactive nodes and nodes that carry text. A clickable node without its own text
     * gets a label made from the texts inside it; those inner plain-text nodes are then skipped
     * so a list row appears once instead of once per text line.
     */
    private void walk(AccessibilityNodeInfo node, int window, int depth, boolean coveredByLabel) throws Exception {
        if (node == null || depth > MAX_DEPTH) {
            return;
        }
        if (!node.isVisibleToUser()) {
            return;
        }

        String text = clean(node.getText());
        String desc = clean(node.getContentDescription());
        String hint = Build.VERSION.SDK_INT >= 26 ? clean(node.getHintText()) : "";
        boolean clickable = node.isClickable();
        boolean longClickable = node.isLongClickable();
        boolean scrollable = node.isScrollable();
        boolean editable = node.isEditable();
        boolean checkable = node.isCheckable();
        boolean interactive = clickable || longClickable || scrollable || editable || checkable;
        boolean hasText = !text.isEmpty() || !desc.isEmpty() || !hint.isEmpty();

        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        boolean hasArea = bounds.width() > 1 && bounds.height() > 1;

        String label = "";
        boolean childrenCovered = coveredByLabel;
        if ((clickable || longClickable) && text.isEmpty() && desc.isEmpty()) {
            StringBuilder sb = new StringBuilder();
            collectTexts(node, sb, 0);
            label = clip(sb.toString().trim(), MAX_LABEL);
            if (!label.isEmpty()) {
                childrenCovered = true;
            }
        }

        boolean emit = hasArea && (interactive || (hasText && !coveredByLabel));
        if (emit) {
            if (nodes.length() >= maxNodes) {
                truncated = true;
                return;
            }
            JSONObject entry = new JSONObject();
            entry.put("w", window);
            if (!text.isEmpty()) entry.put("text", text);
            if (!desc.isEmpty()) entry.put("desc", desc);
            if (!hint.isEmpty() && !hint.equals(text)) entry.put("hint", hint);
            if (!label.isEmpty()) entry.put("label", label);
            CharSequence viewId = node.getViewIdResourceName();
            if (viewId != null) entry.put("rid", viewId.toString());
            CharSequence className = node.getClassName();
            if (className != null) entry.put("cls", className.toString());
            entry.put("b", new JSONArray().put(bounds.left).put(bounds.top).put(bounds.right).put(bounds.bottom));
            entry.put("f", flags(node, clickable, longClickable, scrollable, editable, checkable));
            nodes.put(entry);
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            if (truncated) {
                return;
            }
            walk(node.getChild(i), window, depth + 1, childrenCovered);
        }
    }

    private static void collectTexts(AccessibilityNodeInfo node, StringBuilder sb, int depth) {
        if (node == null || depth > 12 || sb.length() >= MAX_LABEL) {
            return;
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null || !child.isVisibleToUser()) {
                continue;
            }
            String t = clean(child.getText());
            if (t.isEmpty()) {
                t = clean(child.getContentDescription());
            }
            if (!t.isEmpty()) {
                if (sb.length() > 0) sb.append(" · ");
                sb.append(t);
            }
            collectTexts(child, sb, depth + 1);
        }
    }

    private static String flags(AccessibilityNodeInfo node, boolean clickable, boolean longClickable,
            boolean scrollable, boolean editable, boolean checkable) {
        StringBuilder f = new StringBuilder();
        if (clickable) f.append('c');
        if (longClickable) f.append('l');
        if (scrollable) f.append('s');
        if (editable) f.append('e');
        if (checkable) f.append('k');
        if (node.isChecked()) f.append('K');
        if (node.isSelected()) f.append('S');
        if (node.isFocused()) f.append('F');
        if (!node.isEnabled()) f.append('d');
        if (node.isPassword()) f.append('p');
        return f.toString();
    }

    private static String windowType(int type) {
        switch (type) {
            case AccessibilityWindowInfo.TYPE_APPLICATION:
                return "application";
            case AccessibilityWindowInfo.TYPE_INPUT_METHOD:
                return "input_method";
            case AccessibilityWindowInfo.TYPE_SYSTEM:
                return "system";
            case AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY:
                return "accessibility_overlay";
            case AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER:
                return "split_screen_divider";
            default:
                return "other";
        }
    }

    private static String clean(CharSequence value) {
        if (value == null) {
            return "";
        }
        return clip(value.toString().replaceAll("\\s+", " ").trim(), MAX_TEXT);
    }

    private static String clip(String value, int max) {
        return value.length() > max ? value.substring(0, max) + "…" : value;
    }
}
