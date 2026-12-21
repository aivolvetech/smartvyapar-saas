"""Verify a real CI-built QA APK; never manufacture or sign a replacement."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
from zipfile import ZipFile

source = Path("apps/mobile/android/app/build/outputs/apk/release/app-release.apk")
if not source.is_file():
    raise RuntimeError("Gradle did not produce the expected release APK")

sdk = Path(os.environ["ANDROID_HOME"])
signers = list(sdk.glob("build-tools/*/apksigner"))
if not signers:
    raise RuntimeError("Android SDK build-tools/apksigner is missing")
signer = max(signers, key=lambda item: tuple(int(n) for n in re.findall(r"\d+", item.parent.name)))
subprocess.run([str(signer), "verify", str(source)], check=True)

with ZipFile(source) as archive:
    names = archive.namelist()
    if "assets/index.android.bundle" not in names:
        raise RuntimeError("APK is missing its standalone JavaScript bundle")
    for abi in ("arm64-v8a", "x86_64"):
        if not any(name.startswith(f"lib/{abi}/") for name in names):
            raise RuntimeError(f"APK is missing native libraries for {abi}")

output = Path(os.environ["RUNNER_TEMP"]) / "android-qa"
output.mkdir(parents=True, exist_ok=True)
apk = output / "smart-vyapar-qa.apk"
shutil.copy2(source, apk)
with apk.open("rb") as stream:
    checksum = hashlib.file_digest(stream, "sha256").hexdigest()
(output / "SHA256SUMS").write_text(f"{checksum}  {apk.name}\n")
(output / "BUILD-INFO.txt").write_text(
    f"Source: {os.environ['GITHUB_SHA']}\n"
    "Configured QA package: in.aivolvetech.smartvyapar.qa\n"
    f"API: {os.environ['EXPO_PUBLIC_API_ORIGIN']}\n"
    f"Client: {os.environ['EXPO_PUBLIC_CLIENT_ORIGIN']}\n"
    "Testing only; device/authentication acceptance not implied.\n"
)
print(f"Verified signed, bundled QA APK: {apk.stat().st_size} bytes; SHA-256 {checksum}")
