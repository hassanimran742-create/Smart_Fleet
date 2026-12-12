/**
 * The version of this JavaScript release, sent as `X-App-Version` (API_CONTRACT §1.2, §6) and compared
 * with `app.minVersion.<variant>` by the update gate on both sides.
 *
 * appInfo.ts `APP_VERSION` takes the later of this and the APK's own version (app.config.ts `version`).
 * Over-the-air updates are off (app.config.ts), so every change is a new APK that raises `version`, and
 * the APK's version is what counts. 1.0.0 is the first production APK: it is above every pilot JS (0.1.0
 * to 0.1.2), so `app.minVersion.* = 1.0.0` retires all of them.
 *
 * This value matters only if over-the-air updates are turned on again: an update keeps the installed
 * APK's version, so the JS names its own release here (review23 contract-compat-02). Bump it with every
 * over-the-air release (1.0.1, 1.0.2 …), then raise `app.minVersion.*` to it once it is published.
 * It also moves with every new APK, because it may never be below the APK's own version (REV23
 * contract-compat-02): the 1.1.0 APK brought the shop's "Your drivers" screen, and 1.2.0 top-ups without a
 * bank account and the shop's drivers listed from the office's assignment.
 *
 * This file imports nothing, so the API's unit tests can read it.
 */
export const JS_RELEASE_VERSION = '1.2.0';
