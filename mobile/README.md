# Robot360 Field on a phone

An app for Android and iPhone that shows the robot, its maps and its runs, and opens X5 clips in 360. It talks to [Field](../field/README.md) on the robot and adds no rules of its own. Field in the browser keeps working as before.

**It only reads.** The app cannot start, stop, move or delete anything on the robot. The only two requests that change something are signing in and signing out. A test checks this against the real Field server. Keep the controller in hand: there is no stop button.

This is a test version. It has opened and stitched two short X5 clips on a real phone. It has not run against a real robot yet. See [what has been checked](#what-has-been-checked).

## What it does

- **Robot:** the active map with the robot's position, the run or mapping going on, the recorders and the X5 as Field last saw it.
- **Maps:** the saved maps with floor plan, walked path and Field's warnings.
- **Runs:** each run with its route, walked path, recordings and marked locations. Needs a Field version that keeps runs.
- **X5 clips:** pick an `.insv` file from the card or the phone, also one that Android renamed while downloading, look around in 360, stitch it and save it in `Movies/Robot360`, or in Photos on an iPhone. A timeline under the picture lets you drag through the clip, play and pause, and shows the time, the file name and the camera's date, so you can check that it is the right clip. The camera's clock can be wrong. This works without the robot. It needs Insta360's licensed kit, which is in the team's own builds: the [x5 build](#build) for Android, and an iPhone app to which the kit was [added](#x5-clips-on-the-iphone). On an iPhone, keep the app open while it stitches, because iOS stops it when you leave.
- **Sample data:** every robot screen with made-up data and no connection.

When the robot stops answering, the app says how old the last answer is and hides the position. It never shows an old state as the present one.

## Connect to the robot

1. Join the office Wi-Fi or the robot hotspot in the phone's settings. Mobile data can stay on.
2. Tap **Office Wi-Fi** or **Robot hotspot**, or enter the robot's address or Field's link. The office address comes from the certificate.
3. The team's own builds have the robot's certificate [built in](#the-robots-certificate). If the app asks for one, copy `local-ca.pem`, or the same certificate as a `.cer` file, to the phone. Choose it and compare its fingerprint with the one in the team's private notes. Never copy `key.pem`.
4. Enter the robot account password. The app does not save it.

**Signing in signs out the device that used Field before**, such as the G20, when Field accepts one device at a time. A run or recording on the robot carries on. Newer versions of Field let several devices watch. The app asks them for watching only, so the device in control stays signed in and keeps control.

The app trusts only this one certificate for the robot and never skips the check. It keeps the address and a chosen certificate on the phone. **Replace** takes a renewed certificate. A later build that carries a different certificate uses its own again.

An iPhone asks once whether the app may find devices on the local network. Choose **Allow**, because the robot is one of those devices. To change it later, open Settings > Privacy & Security > Local Network. If the app is still blocked after that, restart the iPhone.

## Put it on an iPhone

The iPhone app needs iOS 15 or newer. It comes as an `.ipa` file without a signature. A free Apple account signs it while it is installed from a computer, with a program such as [Sideloadly](https://sideloadly.io) for Windows and Mac.

1. Make a separate free Apple account for this at [account.apple.com](https://account.apple.com). Sideloadly is not from Apple and asks for the account's password, so never give it a personal account.
2. On a Windows PC, install iTunes and iCloud with the two "web version" links on the Sideloadly page. The versions from the Microsoft Store do not work with it, so remove those first. Then install Sideloadly.
3. Connect the iPhone with a cable, unlock it and choose **Trust**.
4. Drag the `.ipa` file into Sideloadly, enter the separate Apple account and choose **Start**. The iPhone keeps using its own account.
5. On the iPhone, open Settings > General > VPN & Device Management and trust the separate account. On iOS 16 or newer, also turn on Settings > Privacy & Security > Developer Mode. The iPhone then restarts.
6. Open the app once while the iPhone has internet. Without that, it may not open on a robot hotspot, which can have no internet.

**The app stops opening after 7 days.** That is Apple's limit for a free account. Install the same file again with the same separate Apple account, without deleting the app first, and open it once with internet. The address and the certificate then stay. Sideloadly can also do this by itself: turn on automatic refresh when installing, and keep the iPhone on the cable or, with Wi-Fi sync on, on the same Wi-Fi as that computer.

## Build

Install Flutter 3.50.4 and the Android SDK. From this folder:

```sh
flutter pub get
flutter build apk --release --flavor plain
```

`plain` leaves out X5 clips and builds from this repository alone. The `x5` flavor adds them with the licensed Insta360 SDK. Put the SDK login in `android/local.properties`, which Git ignores:

```
insta360.user=…
insta360.password=…
```

Then run `flutter build apk --release --flavor x5 --target-platform android-arm64`. Keep that login and the finished x5 app out of this repository, because the app contains Insta360's licensed files. X5 clips need Android 10 or newer.

### The robot's certificate

Put the robot's public certificate in `assets/robot/robot.cer` before a build, as text or in binary form, and the app uses it without asking. Without that file the app asks for one. Git ignores it, because it holds the office address. Keep every app that carries it out of this repository and its public builds.

Test builds are signed with the debug key of the computer that made them. Android refuses an update signed with another key, so uninstall the old one first or build with the same key.

### iPhone

On a Mac with Xcode, `tool/build_iphone.sh build/Robot360-Field.ipa` builds the app without a signature. Without a Mac, take the file from the **iPhone app** check of a pull request on GitHub, where it stays for one day. Never build there with Insta360's kit or the robot's certificate, because everyone can download that file.

Then add the certificate on a private computer with `openssl`, `zip` and `unzip`: `tool/add_certificate.sh robot.cer Robot360-Field.ipa Robot360-Field-with-certificate.ipa`. The finished file holds the office address, so keep it away from GitHub and open links.

### X5 clips on the iPhone

The app is built without Insta360's kit and looks it up while it runs. If the kit is not inside, the app hides X5 clips. The kit is the iOS SDK that Insta360 gives after approving an application. Version 1.11.3 fits. Add it on a private computer to the finished file:

```sh
tool/add_x5_kit.sh Robot360-Field.ipa Robot360-Field-with-X5.ipa \
  <kit>/INSCoreMedia.xcframework/ios-arm64/INSCoreMedia.framework \
  <kit>/SSZipArchive.xcframework/ios-arm64/SSZipArchive.framework
```

This makes the file about 55 MB bigger. Sideloadly signs the kit along with the app, so a free Apple account is still enough. Keep the kit and the finished file away from GitHub and open links. When the app starts the kit, it first compares every call it makes with it. A kit version that does not fit is named on the clip screen and not used. The iPhone saves videos up to 3840×1920. The export always has the seam fix, because this kit has no switch for it.

## Test

```sh
flutter analyze
flutter test
```

The tests start the real Field server with made-up data, through [tool/test_robot.mjs](tool/test_robot.mjs). They need Node.js and OpenSSL. Set `FIELD_DIR` to the `field` folder of another checkout to test against that version. Run `node tool/test_robot.mjs` on its own to get an address, a certificate and a password to try the app with.

With the SDK login in place, `./gradlew :app:testX5DebugUnitTest` in `android` checks how clip names, dates and times are read.

On a Mac, `node tool/check_iphone.mjs` starts a simulated iPhone, signs in to the pretend robot with a built-in certificate, opens every screen and takes pictures. It tests the X5 clip screen with a [pretend kit](ios/PretendKit/PretendKit.m), because Insta360's own runs only on a real iPhone. It also adds a certificate and that kit to the finished app, as the team does, and starts it. GitHub runs it for each change here, together with the tests above. When GitHub has no free Mac, that check fails after 15 minutes without starting. Run it again then. A Mac checks certificates the same way as an iPhone and differently from Android.

`node tool/record_sample.mjs <field folder>` saves the sample data again from a Field version that keeps runs.

## Where things are

| Path | Contents |
| --- | --- |
| `lib/field` | Reading from Field, the certificate check and the sample |
| `lib/screens`, `lib/widgets` | The screens |
| `lib/theme.dart` | All colours and shapes. The look stays plain until the Field design is approved |
| `ios/Runner` | The iPhone's part: the local network question, noticing lost Wi-Fi, choosing the certificate |
| `ios/Runner/X5` | The X5 clip screen on the iPhone. `X5Kit.m` is the only file that talks to Insta360's kit |
| `android/app/src/main` | Staying on the robot's Wi-Fi, choosing the certificate |
| `android/app/src/x5` | The X5 clip screen. It runs in its own process, so a crash there leaves the robot view open |

## What has been checked

22 December 2026.

| Checked | How |
| --- | --- |
| Reading from Field, sign-in, a wrong password, a wrong certificate, another device taking over, only watching, a robot out of reach | 12 tests against the real Field server with made-up data. The first 11 also ran for Field on `main` and pull requests 42, 49 and 64 |
| All robot screens, a small phone, dark mode, the G20's landscape size, an old answer, a stop the robot did not confirm, a built-in certificate, a slow sign-out | 12 screen tests, most with sample data |
| The installed app on a simulated Android 11 phone with Wi-Fi and mobile data on | Signed in to the real Field server with made-up data. It refused to sign in without Wi-Fi. When Wi-Fi dropped, it said so, hid the position and sent nothing over mobile data. It carried on when Wi-Fi came back |
| The `plain` build | From a clean clone with no SDK login |
| The `x5` build | The installed app opened on a simulated Android 12 phone. A certificate chosen from its files showed the right fingerprint. The X5 clip screen opened and the Insta360 SDK loaded |
| The timeline, 23 December 2026, version 0.1.3 | On the simulated Android 12 phone with a made-up 20-second clip. Dragging jumped to the right time and picture, play and pause worked, and switching off the seam fix while paused came back to the same moment, still paused |
| X5 clips on a real phone, 23 December 2026, version 0.1.0 | Two clips on a OnePlus with Android 17, each stitched and saved at 3840×1920 with no heat warning. A 1.8-second 7680×3840 clip took 2.0 s. A 60-second 3840×1920 clip (409 MB) took 16.8 s, and the SDK wrote all 1,430 frames. Playback was scored smooth, but was only watched for a few seconds |
| The iPhone app, 23 December 2026, version 0.1.3 | The tests above also passed on a Mac. On a simulated iPhone 17 with iOS 26.5, the app signed in to the real Field server with made-up data, opened every screen and signed out. The server got nothing except reads, sign-in and sign-out. The app sent nothing to a robot with another certificate, or without Wi-Fi |
| The built-in certificate on an iPhone, 24 December 2026, version 0.1.4 | The same check on the simulated iPhone, now signing in with a certificate from the build. A finished app that got its certificate from `tool/add_certificate.sh` started and showed it as built in |
| X5 clips on the simulated iPhone, 24 December 2026, version 0.1.5 | With a pretend kit and a made-up 6-second clip: opening a clip and its small preview, the timeline, the three switches, an export to Photos, stopping an export, and closing the screen while a clip opens. The finished app found a certificate and a kit that were added later. The 61 calls to Insta360's kit match version 1.11.3 by name and type |
| Both apps on real phones, 24 December 2026, version 0.1.4 | Hafiz reported from the office that the Android and iPhone apps work. Whether either signed in to the robot is still to be confirmed |

**Not checked yet:** an X5 clip on a real iPhone, where Insta360's own kit runs for the first time, and sound in the saved video. A confirmed sign-in to a real robot, on office Wi-Fi and on the hotspot, with mobile data on and with Wi-Fi dropping out. Versions before 0.1.3 refuse the real robot's certificate, so use 0.1.3 or newer. X5 clips over a minute have not been tried, and Hafiz decided that this is not needed.
