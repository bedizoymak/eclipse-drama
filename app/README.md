# Eclipse Stream (Flutter app, formerly Eclipse Drama)

Private, single-user, cinematic short-drama viewer. Dark theme, full-screen
vertical player, auto next-episode, preloading, favorites, watch history with
resume, search, Turkish + English, and an "Add Drama URL" importer UI.
No ads, analytics, payments or coins.

The app talks only to your own self-hosted backend (`../backend`): on first run
enter the server URL and your password (`POST /auth/login` -> bearer token,
stored with shared_preferences — plain storage, acceptable for a personal device).

## Run
```
flutter pub get
flutter run -d chrome --dart-define=API_BASE=http://localhost:8080   # API_BASE only prefills the Connect screen
flutter test
flutter build web --release
```
HLS (`.m3u8`) plays natively on iOS/Android; Chrome desktop needs mp4.

## License / attribution
Apache-2.0. Derived from tokenstarai/short-drama-whitelabel-mobile — see
`LICENSE` and `NOTICE` for the modifications made.
