// Makes (once) and updates the Android project: Capacitor's own, then the app's return address as an intent filter,
// so the system's browser hands the sign-in back to this app. Run by npm run build:android.
import { execFileSync } from "node:child_process"
import fs from "node:fs"

const config = JSON.parse(fs.readFileSync("capacitor.config.json", "utf8"))
if (!fs.existsSync("android")) execFileSync("npx", ["cap", "add", "android"], { stdio: "inherit" })
execFileSync("npx", ["cap", "sync", "android"], { stdio: "inherit" })
const file = "android/app/src/main/AndroidManifest.xml"
let xml = fs.readFileSync(file, "utf8")
if (!xml.includes(`android:scheme="${config.appId}"`)) {
  const filter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="${config.appId}" />
            </intent-filter>
`
  xml = xml.replace(/(<activity[\s\S]*?<\/intent-filter>)/, `$1${filter}`)
  fs.writeFileSync(file, xml)
}
// The device powers this client offers (singular client offer): their Android permissions.
const PERMISSIONS = { camera: ["CAMERA"], microphone: ["RECORD_AUDIO"], geolocation: ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION"], bluetooth: ["BLUETOOTH_SCAN", "BLUETOOTH_CONNECT"], nfc: ["NFC"], notifications: ["POST_NOTIFICATIONS"] }
const offers = fs.existsSync("powers.json") ? JSON.parse(fs.readFileSync("powers.json", "utf8")).offers : JSON.parse(fs.readFileSync("client.json", "utf8")).offers ?? []
xml = fs.readFileSync(file, "utf8")
for (const p of offers)
  for (const perm of PERMISSIONS[p] ?? [])
    if (!xml.includes(`android.permission.${perm}"`)) xml = xml.replace("</manifest>", `    <uses-permission android:name="android.permission.${perm}" />\n</manifest>`)
fs.writeFileSync(file, xml)
