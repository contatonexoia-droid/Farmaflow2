import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(projectRoot, "android", "app", "src", "main", "AndroidManifest.xml");
const buildGradlePath = path.join(projectRoot, "android", "app", "build.gradle");

const REQUIRED_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_COARSE_LOCATION",
  "android.permission.ACCESS_FINE_LOCATION",
  "android.permission.ACCESS_BACKGROUND_LOCATION",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_LOCATION",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.WAKE_LOCK",
];

function ensureAndroidManifestPermissions() {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `AndroidManifest.xml não encontrado em ${manifestPath}. Execute "npx cap add android" primeiro.`
    );
  }

  let xml = fs.readFileSync(manifestPath, "utf8");
  const missingTags = REQUIRED_PERMISSIONS.filter(
    (perm) => !xml.includes(`android:name="${perm}"`)
  ).map((perm) => `    <uses-permission android:name="${perm}" />`);

  if (!xml.includes('android:name="android.hardware.location.gps"')) {
    missingTags.push('    <uses-feature android:name="android.hardware.location.gps" android:required="false" />');
  }

  if (missingTags.length > 0) {
    const applicationIdx = xml.indexOf("<application");
    if (applicationIdx === -1) {
      throw new Error("Tag <application> não encontrada no AndroidManifest.xml.");
    }
    const block = `${missingTags.join("\n")}\n\n    `;
    xml = xml.slice(0, applicationIdx) + block + xml.slice(applicationIdx);
    fs.writeFileSync(manifestPath, xml, "utf8");
    console.log(
      `[configure-android] Adicionadas ${missingTags.length} declarações no AndroidManifest.xml.`
    );
  } else {
    console.log("[configure-android] Todas as permissões Android 12/13/14+ já estão presentes.");
  }
}

function applyOptionalVersionOverride() {
  const rawVersion = String(process.env.APP_VERSION || "").trim();
  if (!rawVersion || !fs.existsSync(buildGradlePath)) return;

  // Aceita somente formato semver simples (ex.: 1.0.0 ou 1.2.3)
  const match = rawVersion.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    console.warn(`[configure-android] APP_VERSION "${rawVersion}" ignorada (esperado X.Y.Z).`);
    return;
  }

  const versionCode =
    Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
  let gradle = fs.readFileSync(buildGradlePath, "utf8");
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${rawVersion}"`);
  fs.writeFileSync(buildGradlePath, gradle, "utf8");
  console.log(
    `[configure-android] build.gradle atualizado para versionName="${rawVersion}" (versionCode=${versionCode}).`
  );
}

ensureAndroidManifestPermissions();
applyOptionalVersionOverride();
