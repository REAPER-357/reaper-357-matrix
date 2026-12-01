import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const androidDir = path.join(root, "android");

if (!fs.existsSync(androidDir)) {
  console.error("android/ directory not found. Run `npm run android:add` first.");
  process.exit(1);
}

const packageId = "com.reaper357.matrix";
const packagePath = packageId.replace(/\./g, "/");
const javaBaseDir = path.join(androidDir, "app", "src", "main", "java", packagePath);
const manifestPath = path.join(androidDir, "app", "src", "main", "AndroidManifest.xml");

// 1. Patch AndroidManifest.xml with <queries> so Android 11+ can see installed launcher apps
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, "utf8");
  const queriesBlock = `    <queries>
        <intent>
            <action android:name="android.intent.action.MAIN" />
            <category android:name="android.intent.category.LAUNCHER" />
        </intent>
    </queries>`;

  if (!manifest.includes("android.intent.category.LAUNCHER") || !manifest.includes("<queries>")) {
    manifest = manifest.replace("</manifest>", `${queriesBlock}\n</manifest>`);
    fs.writeFileSync(manifestPath, manifest, "utf8");
    console.log("[patch-android] Added <queries> launcher visibility to AndroidManifest.xml");
  } else {
    console.log("[patch-android] AndroidManifest.xml <queries> already present");
  }
}

// 2. Write native Capacitor plugin: MatrixLauncherPlugin.java
fs.mkdirSync(javaBaseDir, { recursive: true });
const pluginFile = path.join(javaBaseDir, "MatrixLauncherPlugin.java");

const pluginSource = `package ${packageId};

import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

@CapacitorPlugin(name = "MatrixLauncher")
public class MatrixLauncherPlugin extends Plugin {

    @PluginMethod
    public void getInstalledApps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);

        List<ResolveInfo> resolvedList = pm.queryIntentActivities(mainIntent, 0);
        Collections.sort(resolvedList, new Comparator<ResolveInfo>() {
            @Override
            public int compare(ResolveInfo a, ResolveInfo b) {
                String labelA = a.loadLabel(pm).toString();
                String labelB = b.loadLabel(pm).toString();
                return labelA.compareToIgnoreCase(labelB);
            }
        });

        String selfPackage = getContext().getPackageName();
        Set<String> seenPackages = new HashSet<>();
        JSArray apps = new JSArray();

        for (ResolveInfo info : resolvedList) {
            if (info.activityInfo == null) continue;
            String pkg = info.activityInfo.packageName;
            if (pkg.equals(selfPackage) || seenPackages.contains(pkg)) {
                continue;
            }
            seenPackages.add(pkg);

            JSObject appObj = new JSObject();
            appObj.put("packageName", pkg);
            appObj.put("label", info.loadLabel(pm).toString());
            appObj.put("icon", drawableToBase64(info.loadIcon(pm)));
            apps.put(appObj);
        }

        JSObject ret = new JSObject();
        ret.put("apps", apps);
        call.resolve(ret);
    }

    @PluginMethod
    public void launchApp(PluginCall call) {
        String packageName = call.getString("packageName");
        if (packageName == null || packageName.isEmpty()) {
            call.reject("Missing packageName");
            return;
        }

        PackageManager pm = getContext().getPackageManager();
        Intent launchIntent = pm.getLaunchIntentForPackage(packageName);
        if (launchIntent == null) {
            call.reject("App not found or cannot be launched: " + packageName);
            return;
        }

        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(launchIntent);
        call.resolve();
    }

    private String drawableToBase64(Drawable drawable) {
        if (drawable == null) return "";
        int size = 96;
        Bitmap bitmap;
        if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
            Bitmap src = ((BitmapDrawable) drawable).getBitmap();
            bitmap = Bitmap.createScaledBitmap(src, size, size, true);
        } else {
            bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
            drawable.draw(canvas);
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG, 90, out);
        return "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }
}
`;

fs.writeFileSync(pluginFile, pluginSource, "utf8");
console.log("[patch-android] Wrote MatrixLauncherPlugin.java");

// 3. Register MatrixLauncherPlugin in MainActivity.java
const mainActivityPath = path.join(javaBaseDir, "MainActivity.java");
const mainActivitySource = `package ${packageId};

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MatrixLauncherPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`;

fs.writeFileSync(mainActivityPath, mainActivitySource, "utf8");
console.log("[patch-android] Patched MainActivity.java with MatrixLauncherPlugin");
