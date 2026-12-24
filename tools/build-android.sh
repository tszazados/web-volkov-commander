#!/bin/sh
# Az Android-app: android/dist/web-commander.apk. Az Android SDK (build-tools, platform) és egy JDK kell hozzá;
# más könyvtár vagy Gradle nem. A GitHub gépein mindkettő gyárilag megvan.
#   ANDROID_KEYSTORE, ANDROID_KEYSTORE_PASSWORD: az aláíró kulcs (PKCS12); nélkülük próbakulccsal készül.
#   TESTING=1: titkosítatlan szervert is elfogad (az emulátoros próbához).
set -e
cd "$(dirname "$0")/../android"
sdk="${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
tools="$sdk/build-tools/$(ls "$sdk/build-tools" | grep -E '^[0-9.]+$' | sort -V | tail -1)"
platform="$sdk/platforms/$(ls "$sdk/platforms" | grep -E '^android-[0-9]+$' | sort -V | tail -1)"
version="${VERSION:-v0.0.0}"
number=$(echo "$version" | sed -E 's/^v?([0-9]+)\.([0-9]+)\.([0-9]+).*/\1 \2 \3/' | awk '{ print $1 * 1000000 + $2 * 1000 + $3 + 1 }')
rm -rf dist build && mkdir -p dist build/classes build/java
cp -r res build/res
[ -z "$TESTING" ] || sed -i 's|<bool name="cleartext">false|<bool name="cleartext">true|' build/res/values/values.xml
"$tools/aapt2" compile --dir build/res -o build/res.zip
"$tools/aapt2" link -I "$platform/android.jar" --manifest AndroidManifest.xml --java build/java -o build/app.apk \
  --min-sdk-version 28 --target-sdk-version 35 --version-code "$number" --version-name "${version#v}" build/res.zip
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$platform/android.jar:$tools/core-lambda-stubs.jar" -d build/classes \
  $(find src build/java -name '*.java')
"$tools/d8" --release --min-api 28 --lib "$platform/android.jar" --output build $(find build/classes -name '*.class')
(cd build && zip -q app.apk classes.dex)
"$tools/zipalign" -f -P 16 4 build/app.apk build/aligned.apk
if [ -z "$ANDROID_KEYSTORE" ]; then
  ANDROID_KEYSTORE="$PWD/build/test.p12" ANDROID_KEYSTORE_PASSWORD=testing
  keytool -genkeypair -keystore "$ANDROID_KEYSTORE" -storetype PKCS12 -storepass testing -alias app -keyalg RSA -keysize 2048 -validity 9999 -dname "CN=Test" 2>/dev/null
fi
export ANDROID_KEYSTORE_PASSWORD
"$tools/apksigner" sign --ks "$ANDROID_KEYSTORE" --ks-type PKCS12 --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --out dist/web-commander.apk build/aligned.apk
"$tools/apksigner" verify --print-certs dist/web-commander.apk | head -3
rm -rf build
ls -l dist
