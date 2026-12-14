import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Events sent by the native CarPlay scene (ios/Runner/CarPlay).
enum CarPlayEvent {
  /// Playback started on the car screen: the phone player must pause so the
  /// two never play at the same time.
  playbackStarted,

  /// The car saved watch history: refresh Continue Watching on the phone.
  historyChanged,
}

/// Listens to the `eclipse_drama/carplay` channel. A no-op on platforms
/// without CarPlay (Android, web, tests): nothing is ever sent there.
class CarPlayBridge {
  CarPlayBridge._();

  static final CarPlayBridge instance = CarPlayBridge._();

  static const MethodChannel _channel = MethodChannel('eclipse_drama/carplay');

  final StreamController<CarPlayEvent> _events =
      StreamController<CarPlayEvent>.broadcast();
  bool _started = false;

  Stream<CarPlayEvent> get events => _events.stream;

  /// Call once after the Flutter binding is initialised.
  void start() {
    if (_started || kIsWeb) return;
    _started = true;
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'playbackStarted':
          _events.add(CarPlayEvent.playbackStarted);
        case 'historyChanged':
          _events.add(CarPlayEvent.historyChanged);
      }
      return null;
    });
  }

  @visibleForTesting
  void emit(CarPlayEvent event) => _events.add(event);
}
