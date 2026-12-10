# Smart Fleet Android build box: one pinned toolchain for Expo SDK 51 / React Native 0.74.5.
# Android only. Build it once (see README.md in this folder); build-apk.sh then makes signed APKs in
# two separate runs of this image: build (network on, no key) and sign (--network none, the one key).
#
# Pins (from node_modules/react-native/gradle/libs.versions.toml and the Expo SDK 51 template):
#   Node 20 (base image by digest), JDK 17, Android platform 34, build-tools 34.0.0,
#   NDK 26.1.10909125, CMake 3.22.1, the prebuild template expo-template-bare-minimum 51.0.56
#   (Gradle 8.8 inside; build-apk.sh pins its checksum).
# Downloads: Debian packages, Google's public Android SDK repository (no account), the npm registry.

# node:20-bookworm (Node 20.20.2, Debian 12, amd64)
FROM node:20-bookworm@sha256:8f693eaa7e0a8e71560c9a82b55fd54c2ae920a2ba5d2cde28bac7d1c01c9ba5

# Android command-line tools 12.0 (Google's repository2-3.xml lists SHA-1 d313adb7aedccf6cf0cfca51ec180f0059f5f8f8).
ARG CMDLINE_TOOLS_ZIP=commandlinetools-linux-11076708_latest.zip
ARG CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
# The prebuild template, fetched once here so that prebuild never needs the network or Expo.
ARG EXPO_TEMPLATE_VERSION=51.0.56
ARG EXPO_TEMPLATE_SHA256=c461f8e377c455eb527375c8094db59fd35cc434052bb7bfddbe4d3ea9d55e25

ENV DEBIAN_FRONTEND=noninteractive \
    JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    SF_EXPO_TEMPLATE=/opt/sf/templates/expo-template-bare-minimum-${EXPO_TEMPLATE_VERSION}.tgz
ENV PATH=/opt/sf:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/android-sdk/build-tools/34.0.0:$PATH

RUN apt-get update \
 && apt-get install -y --no-install-recommends openjdk-17-jdk-headless unzip \
 && rm -rf /var/lib/apt/lists/* \
 && java -version 2>&1 | grep -q '"17\.'

RUN mkdir -p "$ANDROID_HOME/cmdline-tools" /tmp/clt \
 && curl -fsSL -o /tmp/clt/clt.zip "https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}" \
 && echo "${CMDLINE_TOOLS_SHA256}  /tmp/clt/clt.zip" | sha256sum -c - \
 && unzip -q /tmp/clt/clt.zip -d /tmp/clt \
 && mv /tmp/clt/cmdline-tools "$ANDROID_HOME/cmdline-tools/latest" \
 && rm -rf /tmp/clt

# sdkmanager checks each package against the repository's checksums. platform-tools (adb) has no
# version pin in sdkmanager; the build doesn't use it.
RUN yes | sdkmanager --licenses > /dev/null \
 && sdkmanager --install \
      "platform-tools" \
      "platforms;android-34" \
      "build-tools;34.0.0" \
      "ndk;26.1.10909125" \
      "cmake;3.22.1" \
 && rm -rf /root/.android/cache \
 && test -x "$ANDROID_HOME/build-tools/34.0.0/aapt2" \
 && test -x "$ANDROID_HOME/build-tools/34.0.0/apksigner" \
 && test -d "$ANDROID_HOME/ndk/26.1.10909125"

RUN mkdir -p /opt/sf/templates \
 && curl -fsSL -o "$SF_EXPO_TEMPLATE" \
      "https://registry.npmjs.org/expo-template-bare-minimum/-/expo-template-bare-minimum-${EXPO_TEMPLATE_VERSION}.tgz" \
 && echo "${EXPO_TEMPLATE_SHA256}  $SF_EXPO_TEMPLATE" | sha256sum -c -

# Last, so that editing the script rebuilds only this small layer. Step 2 (sign) needs only
# keytool (JDK) and zipalign, apksigner and aapt2 (build-tools 34.0.0). run-build.sh runs on the PC,
# not in the box.
COPY build-apk.sh /opt/sf/
RUN chmod 0755 /opt/sf/build-apk.sh && bash -n /opt/sf/build-apk.sh \
 && for tool in keytool zipalign apksigner aapt2 unzip; do command -v "$tool" > /dev/null || exit 1; done

LABEL org.opencontainers.image.title="sf-android-builder" \
      org.opencontainers.image.description="Smart Fleet Android APK build box (Expo SDK 51, RN 0.74.5)"

WORKDIR /work
CMD ["build-apk.sh", "--help"]
