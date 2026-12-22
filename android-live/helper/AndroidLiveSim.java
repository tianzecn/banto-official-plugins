import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Method;
import java.util.List;

/**
 * Prints the phone's active SIM cards as JSON: slot, carrier, phone number and ICCID.
 *
 * Run from adb shell: CLASSPATH=<dex> app_process / AndroidLiveSim
 *
 * It runs as the adb shell user, which holds READ_PHONE_NUMBERS and
 * READ_PRIVILEGED_PHONE_STATE, so no app has to be installed on the phone. The telephony
 * services are reached through their hidden binder interfaces, whose method signatures change
 * between Android versions (calling package and feature id were added over time), so arguments
 * are filled in by parameter type. Read-only: nothing on the phone is changed.
 *
 * Output: {"sims":[{"slot":1,"carrier":"...","number":"...","iccid":"..."}]}, or
 * {"error":"..."} with exit code 1.
 */
public final class AndroidLiveSim {

    private static final String CALLING_PACKAGE = "com.android.shell";

    public static void main(String[] args) {
        int exitCode = 0;
        try {
            System.out.println(new JSONObject().put("sims", readSims()).toString());
        } catch (Throwable e) {
            exitCode = 1;
            try {
                System.out.println(new JSONObject().put("error", describe(e)).toString());
            } catch (Exception jsonError) {
                System.out.println("{\"error\":\"cannot report error\"}");
            }
        }
        System.exit(exitCode);
    }

    private static JSONArray readSims() throws Exception {
        Object sub = service("isub", "com.android.internal.telephony.ISub$Stub");
        Object phoneSubInfo = optionalService("iphonesubinfo", "com.android.internal.telephony.IPhoneSubInfo$Stub");

        Method listMethod = find(sub, "getActiveSubscriptionInfoList");
        if (listMethod == null) throw new IllegalStateException("ISub.getActiveSubscriptionInfoList not found");
        List<?> infos = (List<?>) listMethod.invoke(sub, fill(listMethod, 0));

        JSONArray sims = new JSONArray();
        if (infos == null) return sims;
        for (Object info : infos) {
            Class<?> c = info.getClass();
            int subId = (Integer) c.getMethod("getSubscriptionId").invoke(info);
            JSONObject sim = new JSONObject();
            sim.put("slot", (Integer) c.getMethod("getSimSlotIndex").invoke(info) + 1);
            sim.put("carrier", text(c.getMethod("getCarrierName").invoke(info)));
            // The first source that knows the number wins: the combined lookup (Android 13+),
            // the subscription record, then the line 1 number stored on the SIM.
            sim.put("number", firstNonEmpty(
                callString(sub, "getPhoneNumberFromFirstAvailableSource", subId),
                text(c.getMethod("getNumber").invoke(info)),
                callString(phoneSubInfo, "getLine1NumberForSubscriber", subId)));
            sim.put("iccid", firstNonEmpty(
                text(c.getMethod("getIccId").invoke(info)),
                callString(phoneSubInfo, "getIccSerialNumberForSubscriber", subId)));
            sims.put(sim);
        }
        return sims;
    }

    private static Object service(String name, String stubClass) throws Exception {
        IBinder binder = (IBinder) Class.forName("android.os.ServiceManager")
                .getMethod("getService", String.class).invoke(null, name);
        if (binder == null) throw new IllegalStateException("service " + name + " is not available");
        return Class.forName(stubClass).getMethod("asInterface", IBinder.class).invoke(null, binder);
    }

    // A phone without telephony still answers isub; the per-SIM details are then left empty.
    private static Object optionalService(String name, String stubClass) {
        try {
            return service(name, stubClass);
        } catch (Exception e) {
            System.err.println("AndroidLiveSim: " + name + ": " + describe(e));
            return null;
        }
    }

    private static Method find(Object target, String name) {
        for (Method m : target.getClass().getMethods()) {
            if (m.getName().equals(name)) return m;
        }
        return null;
    }

    // The first String parameter is the calling package, later ones (feature id) stay null; int
    // parameters are the subscription id; boolean parameters ask for all user profiles.
    private static Object[] fill(Method m, int subId) {
        Class<?>[] types = m.getParameterTypes();
        Object[] values = new Object[types.length];
        boolean packageSet = false;
        for (int i = 0; i < types.length; i++) {
            if (types[i] == String.class) {
                values[i] = packageSet ? null : CALLING_PACKAGE;
                packageSet = true;
            } else if (types[i] == int.class) {
                values[i] = subId;
            } else if (types[i] == boolean.class) {
                values[i] = true;
            }
        }
        return values;
    }

    // Optional sources: a missing method or a refused call means this source has no answer,
    // and the next one is tried. The reason goes to stderr for debugging.
    private static String callString(Object target, String method, int subId) {
        if (target == null) return "";
        Method m = find(target, method);
        if (m == null) return "";
        try {
            return text(m.invoke(target, fill(m, subId)));
        } catch (Exception e) {
            System.err.println("AndroidLiveSim: " + method + ": " + describe(e));
            return "";
        }
    }

    private static String text(Object value) {
        return value == null ? "" : value.toString().trim();
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) {
            if (v != null && !v.isEmpty()) return v;
        }
        return "";
    }

    private static String describe(Throwable e) {
        Throwable cause = e.getCause() != null ? e.getCause() : e;
        return cause.getClass().getSimpleName() + ": " + cause.getMessage();
    }
}
